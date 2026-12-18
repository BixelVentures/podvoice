"""Actual Live event → Thin owner → answer card wiring. Offline SDK, no audible claim.

One AI per job: GPT-Live and its backend only answer. The delegation's final result (what Live
is about to speak) starts the card model in parallel with speech; the search results are its
sources. A fake card model stands in for gpt-6-luna.
"""

import asyncio
import json

from integration.test_thin_live import build, emit, until
from unit.test_answer_card_summarizer import CARD, SOURCE, SPOKEN, SPORT, FakeSummarizer
from unit.test_openai_live import call, created, envelope, terminal

from gatekeeper.podview_enrichment import card_presentation
from gatekeeper.podview_receipts import VisualReceiptOwner

SEARCH = {
    "name": "google_web_sogning",
    "parameters": {
        "type": "object",
        "properties": {"query": {"type": "string"}},
        "required": ["query"],
        "additionalProperties": False,
    },
}


def assistant_item(text, **updates):
    item = {
        "type": "message",
        "id": "message-one",
        "role": "assistant",
        "status": "completed",
        "content": [{"type": "output_text", "text": text, "annotations": []}],
    }
    item.update(updates)
    return envelope("response.output_item.done", item=item, output_index=0, sequence_number=2)


async def test_search_then_final_answer_makes_one_card_from_the_spoken_answer(caplog):
    caplog.set_level("INFO", logger="podvoice.podview")
    session, sdk, _, tools, _ = build()
    store = tools.podview_receipts = VisualReceiptOwner()
    fake = FakeSummarizer(SPORT)
    store.configure_card_summarizer(fake)
    tools.declarations = lambda: [SEARCH]

    async def dispatch(*args, **kwargs):
        return {"ok": True, "data": {"success": True, "result": {"output": SOURCE}}}

    tools.dispatch = dispatch
    await session.start()
    try:
        await session.wake()
        await session.submit_text("Hvordan gik Real Madrids kamp i går?", command_id="q1")
        await emit(
            sdk,
            created(),
            call(name="google_web_sogning", arguments=json.dumps({"query": "Real Madrid i går"})),
            terminal(),
        )
        # The search result alone: Svar shows that a card is on its way, the model is not called.
        await until(lambda: "pending" in store.snapshot(session.room, session))
        assert fake.calls == []
        await emit(sdk, created("r2"), assistant_item(SPOKEN), terminal("r2"))
        await until(lambda: bool(store.snapshot(session.room, session)["items"]))
        question, spoken, sources = fake.calls[0]
        assert question == "Hvordan gik Real Madrids kamp i går?"
        assert spoken == SPOKEN and sources == [SOURCE]
        snapshot = store.snapshot(session.room, session)
        row = snapshot["items"][0]
        assert row["family"] == "sport-result" and row["taskId"] == "answer:d1"
        assert row["content"]["match"]["home"] == "Real Madrid" and "pending" not in snapshot
        # The card adds no voice round: typed question + tool continuation only.
        assert sdk.response.create.await_count == 2
        lines = [r.getMessage() for r in caplog.records if "stage=publish" in r.getMessage()]
        assert len(lines) == 1 and "path=answer_summarizer family=sport-result" in lines[0]
    finally:
        await session.aclose()


async def test_a_json_presentation_from_the_backend_is_not_a_card_any_more():
    """Path A is gone: whatever the backend writes, only the card model makes cards."""
    session, sdk, _, tools, _ = build()
    store = tools.podview_receipts = VisualReceiptOwner()
    await session.start()
    try:
        await session.wake()
        legacy = {
            "spoken": "Sådan virker det.",
            "presentation": {
                "family": "steps",
                "title": "Trin",
                "summary": "Tre trin",
                "origin": "ai_explanation",
                "content": {"steps": ["Et", "To"]},
                "sourceCalls": [],
            },
        }
        await emit(sdk, created(), assistant_item(json.dumps(legacy)), terminal())
        await until(lambda: session.brain.backend_sequence >= 1 and not session.brain._responses)
        assert store.snapshot(session.room, session)["items"] == [] and store._history == {}
        config = sdk.session.start.await_args.kwargs["session"]
        assert "presentation" not in config["delegation"]["responses"]["instructions"]
    finally:
        await session.aclose()


async def test_delegated_explanation_without_tools_gets_its_card_from_the_answer():
    session, sdk, _, tools, _ = build()
    store = tools.podview_receipts = VisualReceiptOwner()
    steps = card_presentation(
        {
            **CARD,
            "family": "steps",
            "title": "Papirfly",
            "summary": "Tre trin",
            "match": None,
            "scorers": [],
            "steps": ["Fold på langs", "Fold hjørnerne ind", "Fold vingerne ned"],
        }
    )
    fake = FakeSummarizer(steps)
    store.configure_card_summarizer(fake)
    await session.start()
    try:
        await session.wake()
        text = "Fold arket på langs, fold hjørnerne ind og fold vingerne ned."
        await emit(sdk, created(), assistant_item(text), terminal())
        await until(lambda: bool(store.snapshot(session.room, session)["items"]))
        assert fake.calls[0][1:] == (text, [])
        assert store.snapshot(session.room, session)["items"][0]["family"] == "steps"
    finally:
        await session.aclose()


async def test_live_output_continues_while_the_separate_card_model_is_stuck_then_fails():
    session, sdk, _, tools, _ = build()
    store = tools.podview_receipts = VisualReceiptOwner()
    started, release = asyncio.Event(), asyncio.Event()

    class Held(FakeSummarizer):
        async def summarize(self, question, answer, sources):
            started.set()
            await release.wait()
            raise ValueError("unavailable card")

    store.configure_card_summarizer(Held(None))
    await session.start()
    try:
        await session.wake()
        await emit(sdk, created(), assistant_item(SPOKEN), terminal())
        await until(started.is_set)
        rounds = sdk.response.create.await_count
        for n, word in enumerate(("Real Madrid", " vandt.")):
            await emit(
                sdk,
                {
                    "type": "session.output_transcript.delta",
                    "delta": word,
                    "start_ms": n * 250,
                    "end_ms": (n + 1) * 250,
                },
            )
            await until(lambda word=word: (session._live_output_tail or "").endswith(word))
            release.set()
            await until(lambda: "pending" not in store.snapshot(session.room, session))
        assert sdk.response.create.await_count == rounds
        assert session._active and not store.snapshot(session.room, session)["items"]
    finally:
        release.set()
        await session.aclose()
