"""The answers saved before »Nye svar« are made once more from their own words: the same answers, a new picture.

A made-up provider answers with the example cards of the 25 everyday questions; nothing leaves the test.
"""

import asyncio
import json
import time

import httpx
import pytest

from gatekeeper import podview_remake as remake
from gatekeeper.answer_trial import ANSWER_MODEL, load_questions
from gatekeeper.history import History
from gatekeeper.podview_enrichment import card_presentation
from gatekeeper.podview_presentation import explanation_content
from gatekeeper.podview_receipts import VisualReceiptOwner
from gatekeeper.provider_budget import ProviderBudgetCoordinator

KEY = "inert-key-for-tests"
ROOM, START = "kitchen", 1_760_000_000.0
QUESTIONS = {row["id"]: row for row in load_questions()}
MOON, CREAM, PANCAKES = (QUESTIONS[name] for name in ("maanen", "creme-fraiche", "pandekager"))
USAGE = {"input_tokens": 2500, "output_tokens": 300, "input_tokens_details": {"cached_tokens": 0}}


def old_display(receipt, family, summary, at, title="Hvad blev der spurgt om?", **fields):
    card = {"family": family, "title": title, "summary": summary, "interaction": None, **fields}
    return {
        "receiptId": receipt,
        "family": family,
        "title": title,
        "observedAt": at,
        "content": explanation_content(
            card_presentation(card), receipt, source_label="Google-søgning, opsummeret af PodVoice"
        ),
        "provenance": {"kind": "ai_explanation"},
    }


def moon(receipt="a" * 32, at=START + 6):
    return old_display(receipt, "concise", "Månen er 384.400 kilometer væk", at)


def cream(receipt="b" * 32, at=START + 6):
    return old_display(
        receipt,
        "key-points",
        "Græsk yoghurt er nemmest",
        at,
        points=["Græsk yoghurt røres i til sidst", "Piskefløde tåler at koge"],
    )


class Home:
    """One saved history with a provider, a store and a clock that only the test moves."""

    def __init__(self, tmp_path, provider=None):
        self.path, self.record = tmp_path / "history.jsonl", tmp_path / "remade.json"
        self.requests, self.waits, self.busy = [], [], False
        self.provider = provider or (lambda question: question["card"])
        self.on_wait = lambda: None
        self.open()

    def open(self):
        """As after a restart of the add-on."""
        self.history = History(self.path)
        self.store = VisualReceiptOwner()
        self.store.bind_history(self.history)
        self.store.switch_new_answers(True)
        self.budget = ProviderBudgetCoordinator(default_limit=10_000_000)
        return self

    def said(self, session, question, answer, at=START, generation=1, room=ROOM):
        for direction, text, ts in (("in", question, at), ("out", answer, at + 5)):
            self.history.append_fragment(
                room, direction, text, session=session, generation=generation, ts=ts
            )
        return self

    def saved(self, session, display, turn="live:1:r1", room=ROOM, thread="talk:root"):
        assert self.history.save_visual_snapshot(
            room, session, 3, display, turn=turn, thread=thread
        )
        return self

    async def wire(self, request):
        body = json.loads(request.content)
        asked = json.loads(body["input"][1]["content"])
        self.requests.append(asked)
        question = next(
            (row for row in QUESTIONS.values() if row["question"] == asked["spørgsmål"]), None
        )
        card = self.provider(question)
        if asyncio.iscoroutine(card):
            card = await card
        if isinstance(card, httpx.Response):
            return card
        content = [{"type": "output_text", "text": json.dumps(card)}]
        output = [{"type": "message", "content": content}]
        return httpx.Response(200, json={"status": "completed", "output": output, "usage": USAGE})

    async def sleep(self, seconds):
        self.waits.append(seconds)
        assert len(self.waits) < 500
        self.on_wait()
        await asyncio.sleep(0)

    def job(self, key=KEY):
        self.history._last_append = time.monotonic() - 1000
        return remake.AnswerRemake(
            httpx.AsyncClient(transport=httpx.MockTransport(self.wire)),
            key,
            self.store,
            self.history,
            self.record,
            busy=lambda: self.busy,
            budget=self.budget,
            sleep=self.sleep,
        )

    async def run(self, key=KEY):
        job = self.job(key)
        await job.run()
        return job.counts

    def rows(self):
        return History(self.path).visual_snapshots()


async def test_an_old_answer_becomes_a_board_from_its_own_words_and_is_the_same_answer(
    tmp_path, caplog
):
    caplog.set_level("INFO")
    home = Home(tmp_path)
    home.said("kitchen:1", MOON["question"], MOON["answer"]).saved("kitchen:1", moon())
    home.said("kitchen:2", CREAM["question"], CREAM["answer"], at=START + 900)
    home.saved("kitchen:2", cream(at=START + 906))
    owner = object()
    before = home.store.history(ROOM, owner)
    wake = home.store.subscribe(ROOM)
    assert await home.run() == {"made": 2, "kept": 0, "unsure": 0, "refused": 0}
    # Only what was said is sent: no old card, no search result.
    assert home.requests == [
        {"spørgsmål": row["question"], "svar": row["answer"], "søgeresultater": []}
        for row in (CREAM, MOON)
    ]
    after = home.store.history(ROOM, owner)
    assert [row["family"] for row in after["items"]] == ["board", "board"]
    kept = ("receiptId", "observedAt", "sessionId", "turnId", "threadId", "provenance")
    assert [[row[key] for key in kept] for row in after["items"]] == [
        [row[key] for key in kept] for row in before["items"]
    ]
    assert after["items"][1]["title"] == MOON["card"]["title"]
    assert after["items"][1]["content"]["hero"]["value"] == "384.400"
    assert after["items"][1]["content"]["sources"] == before["items"][1]["content"]["sources"]
    # The wall reads its history again, but nothing is new: no live answer, nothing being made.
    assert after["revision"] > before["revision"] and wake.is_set()
    assert after["removalRevision"] == before["removalRevision"]
    live = home.store.snapshot(ROOM, owner)
    assert live["items"] == [] and "pending" not in live
    assert [row["display"] for row in home.rows()] == [
        {k: row[k] for k in ("receiptId", "family", "title", "observedAt", "content", "provenance")}
        for row in after["items"]
    ]
    log = " ".join(record.getMessage() for record in caplog.records)
    assert "podview remake made=2 kept=0" in log
    assert set(json.loads(home.record.read_text())) == {"version", "calls", "done"}
    for secret in ("Månen", "yoghurt", "fraiche", "384", "a" * 32, KEY):
        assert secret not in log


async def test_a_full_shelf_of_twenty_is_made_in_one_run_at_a_calm_pace(tmp_path):
    home = Home(tmp_path)
    for n in range(20):
        at = START + 100 * n
        home.said(f"s{n}", MOON["question"], MOON["answer"], at=at)
        home.saved(f"s{n}", moon(f"{n:032x}", at + 6))
    assert (await home.run())["made"] == 20
    assert len(home.requests) == 20 and len(home.rows()) == 20
    assert home.waits == [remake.START_S] + [remake.BETWEEN_S] * 20


async def test_the_words_stay_and_the_order_in_the_file_holds(tmp_path):
    """The file's order decides which answer is pushed out next: a remade old one does not become the newest."""
    home = Home(tmp_path)
    home.said("s1", MOON["question"], MOON["answer"]).saved("s1", moon())
    home.said("s2", "Tænd lyset", "Så er der lys.", at=START + 50)
    home.saved("s2", old_display("c" * 32, "concise", "Lyset er tændt", START + 56))
    words = home.history.conversations()
    await home.run()
    assert [row["display"]["receiptId"][0] for row in home.rows()] == ["c", "a"]
    assert home.rows()[1]["display"]["family"] == "board"
    assert History(home.path).conversations() == words


async def test_each_answer_is_asked_about_once_also_after_a_restart(tmp_path):
    home = Home(tmp_path, lambda question: {**question["card"], "show": False})
    home.said("s1", MOON["question"], MOON["answer"]).saved("s1", moon())
    assert (await home.run())["kept"] == 1
    assert (await home.open().run())["kept"] == 0
    assert len(home.requests) == 1 and home.rows()[0]["display"] == moon()


async def test_a_stop_in_the_middle_leaves_the_old_answer_whole_and_never_pays_twice(tmp_path):
    begun = asyncio.Event()

    async def slow():
        begun.set()
        await asyncio.sleep(60)

    home = Home(tmp_path, lambda question: slow())
    home.said("s1", MOON["question"], MOON["answer"]).saved("s1", moon())
    task = asyncio.create_task(home.run())
    await begun.wait()
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert home.rows()[0]["display"] == moon()
    await home.open().run()
    assert len(home.requests) == 1


async def test_a_disk_that_fails_leaves_the_old_answer_whole(tmp_path, monkeypatch):
    home = Home(tmp_path)
    home.said("s1", MOON["question"], MOON["answer"]).saved("s1", moon())
    before = home.path.read_bytes()
    replace = remake.os.replace

    def full(source, target):
        if target == home.path:
            raise OSError("full")
        return replace(source, target)

    monkeypatch.setattr(remake.os, "replace", full)
    assert (await home.run())["made"] == 0
    assert home.path.read_bytes() == before
    assert home.store.history(ROOM, object())["items"][0]["family"] == "concise"


@pytest.mark.parametrize("content", ["{", '{"version": 1}', '{"calls": 0, "done": [1]}'])
async def test_without_its_own_record_nothing_is_asked(tmp_path, content):
    home = Home(tmp_path)
    home.said("s1", MOON["question"], MOON["answer"]).saved("s1", moon())
    home.record.write_text(content)
    await home.run()
    assert not home.requests and home.record.read_text() == content


async def test_no_record_can_be_written_nothing_is_asked(tmp_path):
    home = Home(tmp_path)
    home.said("s1", MOON["question"], MOON["answer"]).saved("s1", moon())
    home.record = tmp_path / "missing" / "remade.json"
    await home.run()
    assert not home.requests


async def test_no_key_and_the_switch_off_do_nothing(tmp_path):
    home = Home(tmp_path)
    home.said("s1", MOON["question"], MOON["answer"]).saved("s1", moon())
    await home.run(key="")
    home.store.switch_new_answers(False)

    def on():
        assert not home.requests and not home.record.exists()
        if len(home.waits) == 20:
            home.store.switch_new_answers(True)

    home.on_wait = on
    assert (await home.run())["made"] == 1


@pytest.mark.parametrize("talk", ["session", "provider", "words"])
async def test_it_waits_while_somebody_talks(tmp_path, talk):
    home = Home(tmp_path)
    home.said("s1", MOON["question"], MOON["answer"]).saved("s1", moon())
    job = home.job()
    lease = home.budget.production_started(KEY, ANSWER_MODEL) if talk == "provider" else None
    home.busy = talk == "session"
    if talk == "words":
        home.history._last_append = time.monotonic()

    def over():
        assert not home.requests
        if len(home.waits) == 5:
            home.busy = False
            home.budget.release(lease)
            home.history._last_append -= 1000

    home.on_wait = over
    await job.run()
    assert job.counts["made"] == 1


async def test_a_talk_that_begins_meanwhile_gets_its_own_card_and_the_picture_waits(tmp_path):
    home = Home(tmp_path)

    async def talk_begins():
        home.busy = True
        home.budget.release(home.budget.production_started(KEY, remake.CARD_MODEL))
        return MOON["card"]

    home.provider = lambda question: talk_begins()
    home.said("s1", MOON["question"], MOON["answer"]).saved("s1", moon())
    held = []

    def talking():
        if home.busy:
            held.append(home.rows()[0]["display"] == moon())
            home.busy = len(held) < 4

    home.on_wait = talking
    assert (await home.run())["made"] == 1
    assert held == [True] * 4


@pytest.mark.parametrize("room", [ROOM, None])
@pytest.mark.parametrize("when", ["during", "before"])
async def test_cleared_answers_never_come_back_and_their_words_are_not_sent(tmp_path, room, when):
    home = Home(tmp_path)

    async def cleared():
        assert home.history.clear(room)
        return MOON["card"]

    home.said("s1", MOON["question"], MOON["answer"]).saved("s1", moon())
    home.said("s2", CREAM["question"], CREAM["answer"], at=START + 900)
    home.saved("s2", cream(at=START + 906))
    if when == "during":
        home.provider = lambda question: cleared()
    else:
        read = home.history.saved_answers

        def clear_after_reading():
            result = read()
            home.history.clear(room)
            return result

        home.history.saved_answers = clear_after_reading
    counts = await home.run()
    assert counts["made"] == 0 and len(home.requests) == (1 if when == "during" else 0)
    assert home.rows() == [] and home.store.history(ROOM, object())["items"] == []


async def test_a_withdrawn_answer_is_not_written_back(tmp_path):
    home = Home(tmp_path)

    async def withdrawn():
        assert home.history.remove_visual_snapshots(ROOM, session="s1", epoch=3)
        return MOON["card"]

    home.provider = lambda question: withdrawn()
    home.said("s1", MOON["question"], MOON["answer"]).saved("s1", moon())
    assert (await home.run())["made"] == 0
    assert home.rows() == []


@pytest.mark.parametrize("status,asked", [(429, 3), (500, 3), (401, 1)])
async def test_a_refusal_is_tried_a_few_times_with_long_pauses_and_not_forever(
    tmp_path, status, asked
):
    home = Home(tmp_path, lambda question: httpx.Response(status))
    home.said("s1", MOON["question"], MOON["answer"]).saved("s1", moon())
    job = home.job()

    def later():
        job._cards._paused_until = 0.0  # The pause itself: the test does not wait half an hour.

    home.on_wait = later
    await job.run()
    assert len(home.requests) == asked
    assert home.waits.count(remake.REFUSED_PAUSE_S) == asked - 1
    assert home.rows()[0]["display"] == moon()
    # Nothing was made and nothing paid: the next start may ask again, within the life's own limit.
    record = json.loads(home.record.read_text())
    assert record == {"version": 1, "calls": asked, "done": []}
    home.record.write_text(json.dumps({**record, "calls": remake.MAX_CALLS}))
    home.provider = lambda question: question["card"]
    await home.open().run()
    assert len(home.requests) == asked


async def test_what_is_not_an_old_explanation_is_left_alone(tmp_path):
    home = Home(tmp_path)
    sport = old_display(
        "d" * 32,
        "sport-result",
        "Barcelona vandt 3-1 hjemme",
        START + 6,
        match={
            "home": "Barcelona",
            "away": "Getafe",
            "homeScore": 3,
            "awayScore": 1,
            "date": "I går",
            "competition": "La Liga",
        },
        scorers=[],
    )
    light = {
        **old_display("e" * 32, "concise", "Lys tændt", START + 60),
        "family": "fact-card",
        "content": {
            "summary": "Lys tændt",
            "facts": [
                {
                    "id": "home:light",
                    "label": "Lys · Køkken",
                    "value": "Tændt",
                    "detail": "Via Home Assistant",
                    "sourceId": "source:" + "e" * 32,
                }
            ],
            "sources": [
                {
                    "id": "source:" + "e" * 32,
                    "kind": "owner_receipt",
                    "receiptId": "e" * 32,
                    "label": "HA-værktøjets resultat",
                    "scope": "tool_result",
                }
            ],
        },
        "provenance": {"kind": "home_result"},
    }
    home.said("s1", "Hvordan gik Barcelonas kamp?", "Barcelona vandt 3-1 hjemme over Getafe.")
    home.saved("s1", sport)
    home.said("s2", "Tænd lyset i køkkenet", "Lyset er tændt.", at=START + 54).saved("s2", light)
    assert await home.run() == {"made": 0, "kept": 0, "unsure": 0, "refused": 0}
    assert not home.requests and not home.record.exists()


# ---- Which words belong to an answer -------------------------------------------------------------


def matched(home):
    found, unsure = remake.old_answers(*home.history.saved_answers())
    return [(old.display["receiptId"][0], old.question, old.answer) for old in found], unsure


def test_two_questions_in_one_talk_each_keep_their_own_words(tmp_path):
    home = Home(tmp_path)
    home.said("s1", MOON["question"], MOON["answer"])
    home.said("s1", CREAM["question"], CREAM["answer"], at=START + 40)
    home.saved("s1", moon()).saved("s1", cream(at=START + 47), turn="live:1:r2")
    assert matched(home) == (
        [
            ("b", CREAM["question"], CREAM["answer"]),
            ("a", MOON["question"], MOON["answer"]),
        ],
        0,
    )


def test_words_that_came_in_pieces_and_a_word_on_the_way_are_one_exchange(tmp_path):
    home = Home(tmp_path)
    for n, (direction, text) in enumerate(
        [("in", "Hvor langt "), ("in", "er der til Månen?"), ("out", "Lad mig se.")]
    ):
        home.history.append_fragment(
            ROOM, direction, text, session="s1", generation=1, ts=START + n
        )
    home.history.append_fragment(
        ROOM, "out", MOON["answer"], session="s1", generation=1, ts=START + 9
    )
    home.saved("s1", moon(at=START + 8))
    found, unsure = matched(home)
    assert found == [("a", "Hvor langt er der til Månen?", "Lad mig se. " + MOON["answer"])]
    assert unsure == 0


@pytest.mark.parametrize(
    "case",
    [
        "no words",
        "another talk",
        "another room",
        "another connection",
        "never answered",
        "before the question",
        "long after",
        "asked again meanwhile",
        "two answers",
        "about something else",
        "another figure",
        "said better elsewhere",
        "words without a talk",
    ],
)
def test_an_unsure_match_is_left_alone(tmp_path, case):
    home = Home(tmp_path)
    display, session, words = moon(), "s1", True
    if case == "another talk":
        session = "s2"
    elif case == "before the question":
        display = moon(at=START - 1)
    elif case == "long after":
        display = moon(at=START + 60)
    elif case == "about something else":
        display = cream()
    elif case == "another figure":
        display = old_display("a" * 32, "concise", "Månen er 384.401 kilometer væk", START + 6)
    elif case in {"no words", "never answered", "said better elsewhere", "words without a talk"}:
        words = False
    if words:
        generation = 2 if case == "another connection" else 1
        room = "bedroom" if case == "another room" else ROOM
        home.said(session, MOON["question"], MOON["answer"], generation=generation, room=room)
    if case == "never answered":
        home.history.append_fragment(
            ROOM, "in", MOON["question"], session="s1", generation=1, ts=START
        )
    if case == "words without a talk":
        home.history.append(ROOM, "in", MOON["question"], ts=START)
        home.history.append(ROOM, "out", MOON["answer"], ts=START + 5)
    if case == "said better elsewhere":
        home.said("s1", "Og kilometer?", "Der er 384.400 kilometer.")
        home.said("s1", MOON["question"], "Månen er 384.400 kilometer væk.", at=START + 40)
    if case == "asked again meanwhile":
        home = Home(tmp_path / "again")
        for direction, text, at in (
            ("in", MOON["question"], 0),
            ("in", "Og til Mars?", 7),
            ("out", MOON["answer"], 9),
        ):
            home.history.append_fragment(
                ROOM, direction, text, session="s1", generation=1, ts=START + at
            )
    if case == "two answers":
        home.saved("s1", cream(at=START + 7))
    home.saved("s1", display)
    found, unsure = matched(home)
    assert found == [] and unsure >= 1


# ---- Whether the new picture is better ----------------------------------------------------------


STEPS = ["Skær løgene fint", "Steg dem i smør", "Tilsæt fløde"]


@pytest.mark.parametrize(
    "family,fields,hero,made",
    [
        ("steps", {"steps": STEPS}, ("steps", [*STEPS[:2], "Hæld fløde ved"]), True),
        ("steps", {"steps": STEPS}, ("steps", STEPS[::-1]), False),
        ("steps", {"steps": STEPS}, ("steps", STEPS[:2]), False),
        ("steps", {"steps": STEPS}, None, False),
        ("key-points", {"points": STEPS[:2]}, None, False),
        ("key-points", {"points": STEPS[:2]}, ("list", STEPS), True),
        ("checklist", {"items": [{"label": t} for t in STEPS]}, ("check", STEPS), True),
        ("checklist", {"items": [{"label": t} for t in STEPS]}, ("list", STEPS), False),
        ("concise", {}, None, True),
    ],
)
def test_the_new_picture_shows_at_least_as_much_and_keeps_each_place(family, fields, hero, made):
    old = old_display("a" * 32, family, "Løgsovs på tre trin", START, **fields)
    if hero and hero[0] == "steps":
        hero = {"kind": "steps", "steps": [{"text": t, "seconds": None} for t in hero[1]]}
    elif hero:
        rows = [{"label": t, "detail": None} for t in hero[1]]
        hero = {"kind": "list", "check": hero[0] == "check", "items": rows}
    presentation = {
        "family": "board",
        "title": "Løgsovs",
        "summary": "Løgsovs på tre trin",
        "origin": "ai_explanation",
        "content": {"topic": "mad", "hero": hero, "facts": [], "actions": []},
        "sourceCalls": [],
    }
    board = remake.as_board(old, presentation)
    assert (board is not None) is made
    if board:
        assert (board["receiptId"], board["observedAt"]) == (old["receiptId"], old["observedAt"])


async def test_a_dishonest_title_or_line_keeps_the_old_answer(tmp_path):
    for n, change in enumerate(({"title": "Månen på 99 måder"}, {"summary": "400.000 km væk"})):
        folder = tmp_path / str(n)
        folder.mkdir()
        home = Home(folder, lambda question, change=change: {**question["card"], **change})
        home.said("s1", MOON["question"], MOON["answer"]).saved("s1", moon())
        assert (await home.run())["kept"] == 1
        assert home.rows()[0]["display"] == moon()


def test_twenty_answers_cost_at_most_ten_oere():
    assert 20 * remake.MOST_USD * 7 < 0.10
    assert remake.MAX_CALLS * remake.MOST_USD < 0.05
