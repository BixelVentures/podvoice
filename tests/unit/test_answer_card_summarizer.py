"""One AI per job: the answer card is made only by the card model, from the spoken answer.

The delegation's final answer (the text GPT-Live is about to speak) starts one card call in
parallel with speech; the search results of that question are its sources. No provider calls
here: a fake card model or an httpx mock transport stands in for gpt-6-luna.
"""

import asyncio
import copy
import json

import httpx
import pytest
from jsonschema import Draft202012Validator
from unit.test_podview_presentation import context

from gatekeeper.podview_enrichment import (
    MODEL,
    PROVIDER_PAUSE_S,
    AnswerCardSummarizer,
    card_presentation,
    ungrounded_field,
)
from gatekeeper.podview_receipts import VisualReceiptOwner
from gatekeeper.provider_budget import ProviderBudgetCoordinator

QUESTION = "Hvordan gik Real Madrids kamp i går?"
# Realistic Green case: the raw search result abbreviates the club ("REA", as on a live
# score widget); the spoken answer names the club. The card must agree with the answer.
SOURCE = "REA 2 - 1 GIR · LaLiga · Slut. Mål: Vinícius Jr. 23', Bellingham 77'; Miguel 64'."
SPOKEN = (
    "Real Madrid vandt 2-1 over Girona i La Liga i går. Vinícius Jr. scorede i 23. minut, "
    "Miguel udlignede, og Bellingham afgjorde kampen i 77. minut."
)
CARD = {
    "family": "sport-result",
    "interaction": None,
    "title": "Real Madrid mod Girona",
    "summary": "Real Madrid vandt 2-1 hjemme",
    "match": {
        "home": "Real Madrid",
        "away": "Girona",
        "homeScore": 2,
        "awayScore": 1,
        "date": "I går",
        "competition": "La Liga",
    },
    "scorers": [
        {"team": "home", "name": "Vinícius Jr.", "minute": "23'"},
        {"team": "away", "name": "Miguel", "minute": "64'"},
        {"team": "home", "name": "Bellingham", "minute": "77'"},
    ],
    "points": [],
    "columns": [],
    "rows": [],
    "items": [],
    "steps": [],
    "events": [],
    "nodes": [],
    "image": "none",
}
SPORT = card_presentation(CARD)


def card(**changes):
    return {**copy.deepcopy(CARD), **changes}


class FakeSummarizer:
    available = True

    def __init__(self, presentation, delay=0.0):
        self.presentation, self.delay, self.calls = presentation, delay, []

    async def summarize(self, question, answer, sources):
        self.calls.append((question, answer, list(sources)))
        await asyncio.sleep(self.delay)
        return copy.deepcopy(self.presentation)


def search(owner, store, call_id="search-1", text=SOURCE, question=QUESTION, tool=None, **changes):
    binding = context(owner, **changes)
    return store.offer(
        owner,
        room_id="kitchen",
        session_id=binding["session_id"],
        session_epoch=binding["session_epoch"],
        turn_id=binding["turn_id"],
        provider_generation=binding["provider_generation"],
        task_id=binding["task_id"],
        input_revision=binding["input_revision"],
        call_id=call_id,
        tool_name=tool or "google_web_sogning",
        result={"ok": True, "data": {"success": True, "result": {"output": text}}},
        current=lambda: True,
        read_current=lambda completed: True,
        delegation_id=binding["delegation_id"],
        question=question,
    )


def answer(owner, store, text=SPOKEN, **changes):
    """The delegation's final result exists: Thin offers it before Live speaks it."""
    return store.offer_completed_answer(
        **context(owner, message=text, question_context=QUESTION, **changes)
    )


async def settle(store):
    for task in list(store._card_tasks.values()):
        await asyncio.gather(task, return_exceptions=True)


def card_lines(caplog):
    return [r.getMessage() for r in caplog.records if "podview card" in r.getMessage()]


async def test_club_code_on_the_sport_card_is_the_one_in_the_spoken_answer(caplog):
    caplog.set_level("INFO", logger="podvoice.podview")
    owner, store = object(), VisualReceiptOwner()
    fake = FakeSummarizer(SPORT)
    store.configure_card_summarizer(fake)
    search(owner, store)
    assert not fake.calls  # A search result alone never makes a card.
    assert answer(owner, store)
    await settle(store)
    question, spoken, sources = fake.calls[0]
    assert (question, spoken, sources) == (QUESTION, SPOKEN, [SOURCE])
    item = store.snapshot("kitchen", owner)["items"][0]
    match = item["content"]["match"]
    assert (match["home"], match["away"], match["homeScore"], match["awayScore"]) == (
        "Real Madrid",
        "Girona",
        2,
        1,
    )
    assert match["home"] in SPOKEN and "REA" not in json.dumps(item)
    assert item["content"]["sources"][0]["label"] == "Google-søgning, opsummeret af PodVoice"
    publish = [m for m in card_lines(caplog) if "stage=publish" in m]
    assert len(publish) == 1
    assert publish[0].startswith(
        "podview card stage=publish path=answer_summarizer family=sport-result room=kitchen "
        "latency_ms="
    )


async def test_a_card_that_copies_the_raw_club_code_against_the_answer_gives_no_card(caplog):
    """The Green »REA« card: the raw result's code, not the club the user heard."""
    caplog.set_level("INFO", logger="podvoice.podview")
    owner, store = object(), VisualReceiptOwner()
    wrong = card(match={**CARD["match"], "home": "REA", "away": "GIR"})
    store.configure_card_summarizer(FakeSummarizer(card_presentation(wrong)))
    search(owner, store)
    answer(owner, store)
    await settle(store)
    assert store.snapshot("kitchen", owner)["items"] == [] and store._history == {}
    lines = card_lines(caplog)
    assert any("field=match.home rule=not_in_answer" in m for m in lines)
    assert not any("stage=publish" in m for m in lines)
    assert "REA" not in " ".join(lines) and "Real" not in " ".join(lines)


@pytest.mark.parametrize(
    "change",
    [
        {"match": {**CARD["match"], "homeScore": 3}},  # A score the answer never said.
        {"summary": "Real Madrid vandt 4-1"},  # A number in neither answer nor sources.
        {"match": {**CARD["match"], "away": "Barcelona"}},  # A team the answer never named.
    ],
)
def test_grounding_rejects_facts_not_in_the_answer_or_sources(change):
    assert ungrounded_field(card_presentation(card(**change)), SPOKEN, [SOURCE]) is not None


def test_grounding_admits_the_card_that_agrees_with_the_answer():
    assert ungrounded_field(SPORT, SPOKEN, [SOURCE]) is None
    spoken_words = "FC Barcelona slog Sevilla tre-en i går."
    words = card(match={**CARD["match"], "home": "FC Barcelona", "away": "Sevilla", "homeScore": 3})
    words["summary"], words["title"], words["scorers"] = "Barcelona vandt", "Kampen", []
    assert ungrounded_field(card_presentation(words), spoken_words, []) is None


NEWS_SPOKEN = (
    "Folketinget vedtog i går finansloven for 2027 med 95 stemmer for. Den giver 2 milliarder "
    "ekstra til ældreplejen og sænker afgiften på el."
)
NEWS = card(
    family="key-points",
    title="Finansloven 2027 vedtaget",
    summary="Vedtaget med 95 stemmer",
    match=None,
    scorers=[],
    points=["95 stemmer for", "2 mia. ekstra til ældreplejen", "Lavere elafgift"],
)
COMPARE_SPOKEN = (
    "En varmepumpe koster omkring 100.000 kroner og bruger 3 gange mindre energi, mens et "
    "oliefyr koster omkring 40.000 kroner, men har langt højere driftsudgifter."
)
COMPARE = card(
    family="comparison",
    title="Varmepumpe mod oliefyr",
    summary="Varmepumpen er dyrere at købe, billigere i drift",
    match=None,
    scorers=[],
    columns=["Pris", "Drift"],
    rows=[
        {"label": "Varmepumpe", "values": ["Ca. 100.000 kr.", "3 gange mindre energi"]},
        {"label": "Oliefyr", "values": ["Ca. 40.000 kr.", "Højere driftsudgifter"]},
    ],
)


@pytest.mark.parametrize(
    "spoken,model_card,family",
    [(NEWS_SPOKEN, NEWS, "key-points"), (COMPARE_SPOKEN, COMPARE, "comparison")],
)
async def test_news_and_comparison_answers_get_the_family_the_card_model_chose(
    spoken, model_card, family
):
    owner, store = object(), VisualReceiptOwner()
    store.configure_card_summarizer(FakeSummarizer(card_presentation(model_card)))
    search(owner, store, text=spoken)
    answer(owner, store, text=spoken)
    await settle(store)
    item = store.snapshot("kitchen", owner)["items"][0]
    assert item["family"] == family and item["displaySuggested"] is True
    assert store._history["kitchen"]["items"][0]["display"]["family"] == family
    if family == "comparison":
        assert [c["label"] for c in item["content"]["columns"]] == ["Pris", "Drift"]
        assert [r["label"] for r in item["content"]["items"]] == ["Varmepumpe", "Oliefyr"]
    else:
        assert item["content"]["points"][0]["text"] == "95 stemmer for"


async def test_card_starts_with_the_final_answer_and_publishes_while_speech_runs():
    """Building is visible from the search and the card replaces it in one push, no gap."""
    owner, store = object(), VisualReceiptOwner()
    release = asyncio.Event()

    class Held(FakeSummarizer):
        async def summarize(self, question, answer, sources):
            self.calls.append((question, answer, list(sources)))
            await release.wait()
            return copy.deepcopy(self.presentation)

    fake = Held(SPORT)
    store.configure_card_summarizer(fake)
    search(owner, store)
    pending = store.snapshot("kitchen", owner)["pending"]
    assert pending["sessionId"] == "session" and pending["turnId"] == "live:1:response-final"
    answer(owner, store)
    await asyncio.sleep(0)
    assert fake.calls  # Started at once, without waiting for speech or a debounce.
    assert store.snapshot("kitchen", owner)["pending"] == pending  # One calm placeholder.
    release.set()
    await settle(store)
    snapshot = store.snapshot("kitchen", owner)
    assert "pending" not in snapshot
    assert snapshot["items"][0]["turnId"] == pending["turnId"]


@pytest.mark.parametrize("result", [None, "raise", "slow"])
async def test_failed_or_slow_card_model_gives_no_card_and_ends_the_placeholder(result):
    owner, store = object(), VisualReceiptOwner()

    class Broken(FakeSummarizer):
        async def summarize(self, question, answer, sources):
            if result == "raise":
                raise ValueError("bad output")
            if result == "slow":
                await asyncio.sleep(10)
            return None

    store.configure_card_summarizer(Broken(None))
    search(owner, store)
    assert answer(owner, store)
    if result == "slow":
        await asyncio.sleep(0.05)
        store.revoke("kitchen", owner, "session", 1)
        store._card_tasks["kitchen"].cancel()
    await settle(store)
    snapshot = store.snapshot("kitchen", owner)
    assert snapshot["items"] == [] and store._history == {}
    if result != "slow":
        assert "pending" not in snapshot


async def test_spoken_answer_without_a_delegation_or_summarizer_gives_no_card():
    owner, store = object(), VisualReceiptOwner()
    search(owner, store)
    assert not answer(owner, store)  # No card model configured.
    assert store._card_tasks == {} and store.snapshot("kitchen", owner)["items"] == []


@pytest.mark.parametrize("tool", ["weather_forecast", "podconnect_play", "HassTurnOn"])
async def test_data_answers_keep_their_own_card_and_never_call_the_card_model(tool, caplog):
    caplog.set_level("INFO", logger="podvoice.podview")
    owner, store = object(), VisualReceiptOwner()
    fake = FakeSummarizer(SPORT)
    store.configure_card_summarizer(fake)
    search(owner, store, call_id="data", tool=tool)
    assert not answer(owner, store, text="Det er gjort.")
    await settle(store)
    assert fake.calls == []
    assert not any("path=answer_summarizer" in m for m in card_lines(caplog))


async def test_one_question_answered_through_several_delegations_gives_one_updated_card():
    """Green 13 Nov: one question, four searches in four delegations, is one card."""
    owner, store = object(), VisualReceiptOwner()
    fake = FakeSummarizer(SPORT)
    store.configure_card_summarizer(fake)
    for n in range(3):
        ids = dict(
            turn_id=f"live:1:response-{n}",
            task_id=f"answer:delegation-{n}",
            delegation_id=f"delegation-{n}",
        )
        search(owner, store, call_id=f"search-{n}", text=f"{SOURCE} Kilde {n}.", **ids)
        answer(owner, store, response_id=f"response-{n}", **ids)
        await settle(store)
    assert len(store.snapshot("kitchen", owner)["items"]) == 1
    assert len(store._history["kitchen"]["items"]) == 1
    assert len(fake.calls[-1][2]) == 3  # The one card is remade from all three results.
    # The next question gets its own card, newest first.
    follow = card_presentation(card(title="Målscorere i Real Madrid mod Girona"))
    store.configure_card_summarizer(FakeSummarizer(follow))
    ids = dict(turn_id="live:1:next", task_id="answer:next", delegation_id="next", input_revision=2)
    search(owner, store, call_id="search-next", **ids)
    answer(owner, store, response_id="next", **ids)
    await settle(store)
    titles = [item["title"] for item in store.history("kitchen", owner)["items"]]
    assert titles == [follow["title"], SPORT["title"]]


async def test_explanation_without_search_gets_a_card_from_the_answer_alone():
    owner, store = object(), VisualReceiptOwner()
    steps = card(
        family="steps",
        title="Skift en cykelslange",
        summary="Fire trin",
        match=None,
        scorers=[],
        steps=["Tag hjulet af", "Træk slangen ud", "Læg den nye i", "Pump op"],
    )
    fake = FakeSummarizer(card_presentation(steps))
    store.configure_card_summarizer(fake)
    answer(owner, store, text="Tag hjulet af, træk slangen ud, læg den nye i og pump op.")
    await settle(store)
    assert fake.calls[0][2] == []
    item = store.snapshot("kitchen", owner)["items"][0]
    assert item["family"] == "steps"
    assert item["content"]["sources"][0]["label"] == "AI-forklaring fra PodVoice"


def luna_reply(payload):
    text = json.dumps(payload, ensure_ascii=False)
    return {
        "status": "completed",
        "output": [
            {"type": "message", "content": [{"type": "output_text", "text": text}]},
        ],
    }


async def test_luna_contract_sends_answer_and_sources_and_maps_the_chosen_family():
    seen = []

    def wire(request):
        seen.append(json.loads(request.content))
        return httpx.Response(200, json=luna_reply(CARD))

    async with httpx.AsyncClient(transport=httpx.MockTransport(wire)) as client:
        summarizer = AnswerCardSummarizer(client, "inert-key", budget=ProviderBudgetCoordinator())
        result = await summarizer.summarize(QUESTION, SPOKEN, [SOURCE])
    assert result == SPORT
    body = seen[0]
    assert body["model"] == MODEL == "gpt-6-luna" and body["store"] is False
    payload = json.loads(body["input"][1]["content"])
    assert payload == {
        "spørgsmål": QUESTION,
        "svar": SPOKEN,
        "søgeresultater": [{"uddrag": SOURCE}],
    }
    schema = body["text"]["format"]["schema"]
    assert set(schema["properties"]["family"]["enum"]) == {
        "concise",
        "comparison",
        "choices",
        "steps",
        "checklist",
        "sourced-image",
        "answer-timeline",
        "simple-diagram",
        "sport-result",
        "key-points",
        "ingen",
    }
    assert "præcis som i svaret" in body["input"][0]["content"]


@pytest.mark.parametrize(
    "reply",
    [
        httpx.Response(500),
        httpx.Response(200, json=luna_reply({**CARD, "family": "ingen"})),
        httpx.Response(200, json={"status": "incomplete", "output": []}),
        httpx.Response(200, text="not json"),
    ],
)
async def test_luna_failure_or_no_basis_is_no_card(reply):
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda request: reply)) as client:
        summarizer = AnswerCardSummarizer(client, "inert-key", budget=ProviderBudgetCoordinator())
        assert await summarizer.summarize(QUESTION, SPOKEN, [SOURCE]) is None


async def test_luna_budget_lease_is_accounted_and_released():
    budget = ProviderBudgetCoordinator()
    leases = []
    original = budget.release

    def release(lease):
        leases.append(lease)
        original(lease)

    budget.release = release
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json=luna_reply(CARD)))
    ) as client:
        await AnswerCardSummarizer(client, "inert-key", budget=budget).summarize(
            QUESTION, SPOKEN, [SOURCE]
        )
    assert len(leases) == 1 and leases[0] is not None


def illustrated(interaction):
    return card(
        family="concise",
        title="En forklaring",
        summary="Sådan hænger det sammen",
        match=None,
        scorers=[],
        interaction=interaction,
    )


BARS = {
    "kind": "bars",
    "items": [{"label": "A", "value": 20}, {"label": "B", "value": 13.5}],
    "unit": "km",
}
QUANTITY = {
    "kind": "quantity",
    "portions": 4,
    "items": [{"label": "Mel", "amount": 200, "unit": "g"}],
}
PART = {"kind": "breakdown", "total": 40, "part": 15, "unit": "kr.", "label": "Fragt"}
CLOCK = {"kind": "clock", "hour": 8, "minute": 5}


async def model_answer(interaction, spoken, sources):
    def wire(request):
        body = json.loads(request.content)
        assert len(request.content) <= 6 * 4096
        output = body["text"]["format"]
        assert output["strict"] and not body["store"]
        schema = output["schema"]
        assert set(schema["required"]) == set(schema["properties"])
        variants = schema["properties"]["interaction"]["anyOf"]
        assert {v["properties"]["kind"]["enum"][0] for v in variants if "properties" in v} == {
            "orbit",
            "clock",
            "quantity",
            "breakdown",
            "bars",
        }
        prompt = body["input"][0]["content"]
        assert "unit" in prompt
        assert "også ved helt korte faktasvar" in prompt
        assert "uden at brugeren beder om det" in prompt
        assert "family=ingen" in prompt
        return httpx.Response(200, json=luna_reply(illustrated(interaction)))

    async with httpx.AsyncClient(transport=httpx.MockTransport(wire)) as client:
        summarizer = AnswerCardSummarizer(client, "inert-key", budget=ProviderBudgetCoordinator())
        return await summarizer.summarize("Vis mig det", spoken, sources)


@pytest.mark.parametrize(
    "interaction, spoken, sources",
    [
        ({"kind": "orbit", "gravity": True}, "Tyngdekraften holder månen i sin bane.", []),
        (CLOCK, "Mødet begynder 08.05.", []),
        (QUANTITY, "Til 4 portioner skal du bruge 200 g mel.", []),
        (PART, "Fragt er 15 kr. af 40 kr.", []),
        (BARS, "A er længst.", ["A er 20 km, B er 13,5 km."]),
        (BARS, "A er 20 km og B er 13,5 km.", ["å" * 4000] * 4),
    ],
)
async def test_selected_interaction_is_strict_structured_output_with_grounded_data(
    interaction, spoken, sources
):
    from gatekeeper.podview_enrichment import _CARD_SCHEMA

    Draft202012Validator(_CARD_SCHEMA).validate(illustrated(interaction))
    result = await model_answer(interaction, spoken, sources)
    assert result["content"] == {"visualValue": "reference", "interaction": interaction}
    assert ungrounded_field(result, spoken, sources) is None


@pytest.mark.parametrize(
    "interaction, spoken",
    [
        (CLOCK, "Mødet begynder kl. 05.08."),
        (BARS, "A er 20 km og B er 13 km eller 5 km."),
        (BARS, "A er 20 km og B er -13,5 km."),
        (BARS, "A er 20 m og B er 13,5 m."),
        (BARS, "A er 13,5 km og B er 20 km."),
        (BARS, "A er 20 km og B er 13,5 m."),
        (
            {
                "kind": "quantity",
                "portions": 4,
                "items": [
                    {"label": "Mælk", "amount": 45, "unit": "ml"},
                    {"label": "Smør", "amount": 150, "unit": "g"},
                ],
            },
            "Til 4 portioner skal du bruge 150 ml mælk og 45 g smør.",
        ),
        (QUANTITY, "Til 4 portioner bruger du 200 g smør og 100 g mel."),
        (QUANTITY, "Til 8 portioner bruger du 200 g mel."),
        (QUANTITY, "Til 8 portioner bruger du 200 g mel og 4 g salt."),
        (PART, "Fragt er 15 kr. af 400 kr."),
        (PART, "Fragt er 15 kg af 40 kr."),
        (PART, "Fragt er 20 kr. af 40 kr., gebyret er 15 kr."),
        ({**PART, "part": 50}, "Fragt er 50 kr. af 40 kr."),
        ({**CLOCK, "hour": 25}, "Klokken er 25.05."),
        ({"kind": "orbit", "gravity": True, "extra": "Kør handling"}, "Et kredsløb."),
        ({"kind": "bars", "unit": "km"}, "Kort og godt."),
        (None, "Kort og godt."),
    ],
)
async def test_missing_malformed_or_unsupported_visual_keeps_the_useful_text(interaction, spoken):
    result = await model_answer(interaction, spoken, [])
    assert result["content"] == {"visualValue": "reference"}
    assert result["summary"] == "Sådan hænger det sammen"
    assert ungrounded_field(result, spoken, []) is None


def test_strict_schema_disallows_foreign_fields_and_non_concise_cards_keep_their_own_shape():
    from gatekeeper.podview_enrichment import _CARD_SCHEMA

    validator = Draft202012Validator(_CARD_SCHEMA)
    validator.check_schema(_CARD_SCHEMA)
    assert not validator.is_valid(illustrated({**CLOCK, "url": "x"}))
    assert not validator.is_valid(illustrated({**PART, "total": 0}))
    assert card_presentation(card(interaction=CLOCK)) == SPORT


async def test_rate_limit_pauses_cards_but_next_question_recovers_without_replaying(monkeypatch):
    from types import SimpleNamespace

    clock = SimpleNamespace(monotonic=lambda: 10.0)
    monkeypatch.setattr("gatekeeper.podview_enrichment.time", clock)
    requests = []

    def wire(request):
        requests.append(json.loads(json.loads(request.content)["input"][1]["content"])["spørgsmål"])
        if len(requests) == 1:
            return httpx.Response(429)
        return httpx.Response(200, json=luna_reply(CARD))

    async with httpx.AsyncClient(transport=httpx.MockTransport(wire)) as client:
        model = AnswerCardSummarizer(client, "inert-key", budget=ProviderBudgetCoordinator())
        assert await model.summarize("Første", SPOKEN, []) is None
        assert not model.available
        assert await model.summarize("Under pausen", SPOKEN, []) is None
        clock.monotonic = lambda: 10.0 + PROVIDER_PAUSE_S
        assert model.available
        assert await model.summarize(QUESTION, SPOKEN, [SOURCE]) == SPORT
        assert requests == ["Første", QUESTION]


async def test_selected_data_survives_real_room_publication_and_history():
    from unit.test_podview_presentation import settle

    def wire(request):
        return httpx.Response(200, json=luna_reply(illustrated(BARS)))

    owner, sink = object(), VisualReceiptOwner()
    async with httpx.AsyncClient(transport=httpx.MockTransport(wire)) as client:
        model = AnswerCardSummarizer(client, "inert-key", budget=ProviderBudgetCoordinator())
        sink.configure_card_summarizer(model)
        assert sink.offer_completed_answer(
            **context(owner, message="A er 20 km, B er 13,5 km.", question_context="Vis afstandene")
        )
        await settle(sink)
    item = sink.snapshot("kitchen", owner)["items"][0]
    assert item["allowedActions"] == []
    assert item["content"]["interaction"] == BARS
    assert sink._history["kitchen"]["items"][0]["display"]["content"]["interaction"] == BARS


@pytest.mark.parametrize(
    "reply,expected",
    [
        (httpx.Response(200, json=luna_reply(CARD)), ("card_publish", "ok", None)),
        (
            httpx.Response(200, json=luna_reply({**CARD, "family": "ingen"})),
            ("card_skip", "ok", "no_card"),
        ),
        (httpx.Response(429), ("card_skip", "blocked", "rate_limited")),
        (httpx.Response(500), ("card_skip", "blocked", "error")),
        (httpx.Response(200, text="bad json"), ("card_skip", "blocked", "malformed_response")),
    ],
)
async def test_one_sanitized_result_per_card_distinguishes_policy_from_fault(
    monkeypatch, reply, expected
):
    events = []

    def report(action, code, *, cause=None):
        events.append((action, code, cause))

    monkeypatch.setattr("gatekeeper.podview_enrichment.record_voice_event", report)
    monkeypatch.setattr("gatekeeper.podview_receipts.record_voice_event", report)
    owner, store = object(), VisualReceiptOwner()
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda request: reply)) as client:
        store.configure_card_summarizer(
            AnswerCardSummarizer(client, "inert-key", budget=ProviderBudgetCoordinator())
        )
        search(owner, store)
        assert answer(owner, store)
        await settle(store)
    assert events == [expected]
