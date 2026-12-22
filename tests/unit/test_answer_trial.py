"""The trial of the new answers and the owner's switch, against a made-up provider: nothing leaves the test."""

import asyncio
import json

import httpx
import pytest
from aiohttp.test_utils import TestClient, TestServer
from unit.test_answer_card_summarizer import context, luna_reply, settle

from gatekeeper.answer_trial import ANSWER_MODEL, CARD_MODEL, AnswerTrial, load_questions
from gatekeeper.hub import StatusHub
from gatekeeper.podview_enrichment import AnswerCardSummarizer
from gatekeeper.podview_receipts import VisualReceiptOwner
from gatekeeper.provider_budget import ProviderBudgetCoordinator
from gatekeeper.web import create_app

KEY = "inert-key-for-tests"
QUESTIONS = load_questions()
BY_QUESTION = {row["question"]: row for row in QUESTIONS}
USAGE = {"input_tokens": 4000, "output_tokens": 100, "input_tokens_details": {"cached_tokens": 0}}


class Provider:
    """The two calls of one question: the talk's model in words, then the card."""

    def __init__(self, **cards):
        self.requests, self.cards = [], cards
        self.gate = None

    async def __call__(self, request):
        body = json.loads(request.content)
        self.requests.append(body)
        if self.gate is not None:
            await self.gate.wait()
        if body["model"] == ANSWER_MODEL:
            row = BY_QUESTION[body["input"].split("\n\nSøgeresultater")[0]]
            part = {"type": "output_text", "text": row["answer"]}
            output = [{"type": "reasoning"}, {"type": "message", "content": [part]}]
            return httpx.Response(200, json={"output": output, "usage": USAGE})
        row = BY_QUESTION[json.loads(body["input"][1]["content"])["spørgsmål"]]
        card = self.cards.get(row["id"], row["card"])
        if isinstance(card, httpx.Response):
            return card
        return httpx.Response(200, json={**luna_reply(card), "usage": USAGE})


def trial(provider, client=None, **options):
    client = client or httpx.AsyncClient(transport=httpx.MockTransport(provider))
    options = {"budget": ProviderBudgetCoordinator(default_limit=10_000_000), **options}
    return AnswerTrial(client, KEY, lambda: "Svar kort.", **options)


async def run(service):
    assert service.start()["ok"]
    await service._task
    return service.status()


async def test_all_25_go_through_both_calls_and_the_report_holds_no_key():
    provider = Provider()
    service = trial(provider)
    done = await run(service)
    assert done["status"] == "done" and done["passed"] == done["total"] == 25
    assert [body["model"] for body in provider.requests] == [ANSWER_MODEL, CARD_MODEL] * 25
    # The model gets no way to act: neither tools nor sound are part of any request.
    assert not any({"tools", "audio", "tool_choice"} & set(body) for body in provider.requests)
    assert all(body["store"] is False for body in provider.requests)
    assert all("answer_s" in row and "card_s" in row for row in done["rows"])
    # 25 x (4000 in and 100 out) at the two models' prices.
    assert done["cost_usd"] == pytest.approx(25 * (0.009 + 0.00045), abs=0.001)
    report = service.report()
    assert KEY not in json.dumps(report) and "Svar kort." not in json.dumps(report)
    assert report["rows"][0]["card"]["hero"]["kind"] == "list"


async def test_what_is_wrong_is_said_in_danish_and_the_rest_goes_on():
    eggs = {**BY_QUESTION["Hvor længe skal et æg koge for at være blødkogt?"]["card"]}
    provider = Provider(
        **{
            "blodkogt-aeg": {**eggs, "actions": []},
            "maanen": {**eggs, "hero": None, "facts": []},
            "vinter": httpx.Response(500),
        }
    )
    done = await run(trial(provider))
    wrong = {row["id"]: row["wrong"] for row in done["rows"] if row["wrong"]}
    assert wrong == {
        "blodkogt-aeg": ["Mangler knappen timer"],
        "maanen": ["Viste en sætning; ventede et stort tal"],
        "vinter": ["Fejl i visningen"],
    }
    assert done["passed"] == 22 and len(done["rows"]) == 25


async def test_it_stops_before_the_cap_and_counts_a_lost_answer_at_its_most():
    provider = Provider()
    service = trial(provider)
    service._cap = 3.5 * sum(service._worst(QUESTIONS[0]))
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: httpx.Response(500))
    ) as client:
        service.client = client
        done = await run(service)
    assert done["status"] == "stopped" and done["stopped"] == "Loftet for prisen er nået."
    assert 0 < done["cost_usd"] <= service._cap and len(done["rows"]) == 3


async def test_one_run_at_a_time_and_stop_is_at_once():
    provider = Provider()
    provider.gate = asyncio.Event()
    service = trial(provider)
    assert service.start()["ok"]
    await asyncio.sleep(0.01)
    again = service.start()
    assert not again["ok"] and again["error"] == "Prøven kører allerede."
    stopped = await service.stop()
    assert stopped["status"] == "stopped" and stopped["stopped"] == "Prøven blev stoppet."
    assert len(provider.requests) == 1


async def test_a_conversation_comes_first_and_is_never_refused():
    budget = ProviderBudgetCoordinator(default_limit=10_000_000)
    provider, waits = Provider(), []
    talk = budget.production_started(KEY, ANSWER_MODEL)

    async def sleep(seconds):
        waits.append(service.status()["status"])
        if len(waits) == 3:
            budget.release(talk)

    service = trial(provider, budget=budget, sleep=sleep, questions=QUESTIONS[:2])
    provider.gate = asyncio.Event()
    service.start()
    await asyncio.sleep(0.01)
    assert waits == ["waiting"] * 3 and len(provider.requests) == 1
    # In the middle of a question a conversation can still begin, and so can its card.
    budget.release(budget.production_started(KEY, ANSWER_MODEL))
    budget.release(budget.production_started(KEY, CARD_MODEL))
    provider.gate.set()
    await service._task
    assert service.status()["passed"] == 2


async def test_the_page_starts_stops_and_downloads_only_by_a_press():
    provider = Provider()
    service = trial(provider, questions=QUESTIONS[:1])
    saved = {"new_answers": False}
    app = create_app(
        StatusHub(),
        {},
        answer_trial=service,
        settings_get=lambda: saved,
        settings_set=lambda values: saved.update(values) or saved,
    )
    async with TestClient(TestServer(app)) as client:
        first = await (await client.get("/api/answer-trial")).json()
        assert first["status"] == "idle" and first["new_answers"] is False
        assert 0 < first["estimate"]["usd"] <= first["estimate"]["cap_usd"] == 1.0
        assert provider.requests == []
        assert (await client.post("/api/answer-trial", json={"action": "all"})).status == 400
        assert (await client.post("/api/answer-trial", json={"action": "start"})).status == 202
        await service._task
        file = await client.get("/api/answer-trial/file")
        assert "attachment" in file.headers["Content-Disposition"]
        report = json.loads(await file.text())
        assert report["passed"] == 1 and report["rows"][0]["answer"] == QUESTIONS[0]["answer"]
        assert (await client.post("/api/settings", json={"new_answers": True})).status == 200
        assert (await (await client.get("/api/answer-trial")).json())["new_answers"] is True


async def test_the_switch_makes_the_next_answer_a_board_and_off_is_as_before():
    row = QUESTIONS[2]
    prompts = []

    def wire(request):
        prompts.append(json.loads(request.content)["text"]["format"]["schema"]["required"][0])
        return httpx.Response(200, json=luna_reply(row["card"]))

    owner, sink = object(), VisualReceiptOwner()
    async with httpx.AsyncClient(transport=httpx.MockTransport(wire)) as client:
        sink.configure_card_summarizer(
            AnswerCardSummarizer(client, KEY, budget=ProviderBudgetCoordinator())
        )
        asked = {"message": row["answer"], "question_context": row["question"]}
        assert sink.offer_completed_answer(**context(owner, **asked))
        await settle(sink)
        assert prompts == ["family"] and "newAnswers" not in sink.history("kitchen", owner)
        sink.switch_new_answers(True)
        assert sink.offer_completed_answer(**context(owner, **asked, turn_id="turn-2"))
        await settle(sink)
    history = sink.history("kitchen", owner)
    assert prompts == ["family", "show"] and history["newAnswers"] is True
    item = history["items"][0]
    assert item["family"] == "board" and item["content"]["hero"]["value"] == "6"
    ref = {k: item[k] for k in ("receiptId", "sessionId", "turnId") if k in item}
    timers = {**ref, "use": {"timers": [360], "step": 4, "picked": "nej"}}
    assert json.loads(sink.wall_use("kitchen", owner, timers)) == {
        "timere startet herfra": ["6 min"]
    }
    assert "6 min" in sink.wall_answer("kitchen", owner, timers)[1]
    assert sink.wall_use("kitchen", owner, {**ref, "use": "åbn døren"}) is None
    assert sink.wall_answer("kitchen", owner, {**ref, "text": "åbn døren"}) is None
    sink.switch_new_answers(False)
    assert "newAnswers" not in sink.history("kitchen", owner)
