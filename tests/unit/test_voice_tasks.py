"""Chad reads, ticks off and adds chores on Pligter's own contract, and never writes twice."""

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime

import pytest
from unit.test_ha_tasks import Family

from gatekeeper import voice_tasks
from gatekeeper.data_result import tool_result_size
from gatekeeper.tools import ToolRouter

NOW = datetime.fromisoformat("2026-12-22T16:00:00+01:00")  # tirsdag
PEOPLE = ["Alma", "Bo", "Carla", "David"]


def job(number, what, who, day=1, done=False, when="I løbet af dagen"):
    return {
        "id": f"{number:032x}",
        "what": what,
        "who": who,
        "day": day,
        "done": done,
        "when": when,
    }


class Home:
    """The integration's side of podvoice/tasks_subscribe and podvoice/tasks_change."""

    def __init__(self, jobs, answers=()):
        self.jobs, self.answers = jobs, list(answers)
        self.revision, self.changes, self.weeks = 4, [], []

    @asynccontextmanager
    async def connect(self):
        self.out = [{"type": "auth_required"}]
        yield self

    async def receive_json(self):
        if not self.out:
            raise ConnectionError("closed")
        return self.out.pop(0)

    def push(self):
        event = {"week": self.weeks[-1], "revision": self.revision, "jobs": self.jobs}
        self.out.append({"id": 1, "type": "event", "event": {**event, "people": PEOPLE}})

    async def send_json(self, message):
        if message["type"] == "auth":
            self.out.append(
                {"type": "auth_ok" if message["access_token"] == "t" else "auth_invalid"}
            )
        elif message["type"] == "podvoice/tasks_subscribe":
            self.weeks.append(message["week"])
            self.out.append({"id": 1, "type": "result", "success": True, "result": None})
            self.push()
        else:
            self.changes.append(message)
            code = self.answers.pop(0) if self.answers else "ok"
            if code == "lost":
                return
            if code == "conflict":
                self.revision += 1
                self.push()
            result = {"id": message["id"], "type": "result", "success": code == "ok"}
            self.out.append(result if code == "ok" else {**result, "error": {"code": code}})

    async def ask(self, **args):
        return await voice_tasks.run(self.connect, "t", args, lambda: True, NOW)


async def test_the_day_is_read_with_names_and_what_is_left():
    home = Home(
        [job(1, "Tøm opvasker", 0), job(2, "Støvsug", 1, done=True), job(3, "Gå tur", 0, day=3)]
    )
    data = (await home.ask(op="read"))["data"]
    assert (data["date"], data["weekday"], data["count"], data["left"]) == (
        "2026-12-22",
        "tirsdag",
        2,
        1,
    )
    assert data["tasks"][0] == {
        "id": "00000000",
        "what": "Tøm opvasker",
        "person": "Alma",
        "done": False,
    }
    assert (await home.ask(op="read", day="torsdag"))["data"]["tasks"][0]["what"] == "Gå tur"
    assert (await home.ask(op="read", person="Bos"))["data"]["count"] == 1
    await home.ask(op="read", day="mandag")
    assert home.weeks == ["2026-12-21"] * 3 + ["2026-12-28"]
    assert home.changes == []


async def test_a_chore_is_ticked_off_once_and_a_done_one_is_left_alone():
    home = Home([job(1, "Tøm opvasker", 0), job(2, "Støvsug stuen", 1, done=True)])
    result = await home.ask(op="done", task="opvaskeren")
    assert result["ok"] and result["data"]["task"]["done"] is True
    assert home.changes == [
        {
            "id": 2,
            "type": "podvoice/tasks_change",
            "week": "2026-12-21",
            "revision": 4,
            "op": "update",
            "taskId": f"{1:032x}",
            "changes": {"done": True},
        }
    ]
    assert (await home.ask(op="done", task="Støvsug stuen"))["data"]["already"] is True
    assert len(home.changes) == 1


async def test_a_weekday_in_the_past_of_this_week_is_the_one_ticked_off():
    # Tuesday: »kryds skraldet af for mandag« is yesterday's, never the coming Monday's.
    home = Home([job(1, "Skrald ud", 0, day=0)])
    result = await home.ask(op="done", task="skrald", day="mandag")
    assert result["ok"] and result["data"]["date"] == "2026-12-21"
    assert home.weeks == ["2026-12-21"]
    await home.ask(op="undo", task="skrald", day="i mandags")
    assert home.weeks == ["2026-12-21"] * 2
    assert (await home.ask(op="read", day="i aften"))["data"]["date"] == "2026-12-22"
    assert (await home.ask(op="read", day="i torsdags"))["data"]["date"] == "2026-12-17"
    assert (await home.ask(op="read", day="til jul"))["error_kind"] == "bad_args"


async def test_a_day_that_has_not_come_is_asked_about_before_a_chore_is_ticked_off():
    # Tuesday: »skraldet er taget, søndag« may be the Sunday that was; the coming one is never ticked in silence.
    home = Home([job(1, "Skrald ud", 0, day=6)])
    asked = await home.ask(op="done", task="skrald", day="søndag")
    assert (asked["error_kind"], asked["date"]) == ("coming_day", "2026-12-27")
    assert "Spørg" in asked["error"] and home.weeks == home.changes == []
    # The answer is a date, ahead or back.
    assert (await home.ask(op="done", task="skrald", day="2026-12-27"))["ok"]
    past = await home.ask(op="done", task="skrald", day="i søndags")
    assert past["data"]["date"] == "2026-12-20" and len(home.changes) == 2


async def test_a_chore_said_in_other_words_can_be_chosen_from_the_days_list():
    home = Home([job(1, "Skrald ud", 0), job(2, "Støvsug", 1)])
    missed = await home.ask(op="done", task="skraldespanden")
    assert [row["what"] for row in missed["tasks"]] == ["Skrald ud", "Støvsug"]
    # The backend may only try again when the result says so; two rows are never both changed.
    assert missed["retry_allowed"] is True and "prøv igen" in missed["error"] and home.changes == []
    home.jobs = [job(0x1234567890ABCDEF << 64, "Skrald ud", 0), job(2, "Støvsug", 1)]
    found = (await home.ask(op="read"))["data"]["tasks"][0]["id"]
    assert (await home.ask(op="done", task=found))["ok"] and len(home.changes) == 1
    empty = await home.ask(op="done", task="skraldespanden", day="mandag")
    assert empty["tasks"] == [] and empty["retry_allowed"] is False


async def test_a_long_day_is_offered_whole_and_a_name_may_carry_an_apostrophe():
    chores = [job(n << 100, f"Pligt {n}", n % 4) for n in range(1, 15)]
    missed = await Home(chores).ask(op="done", task="skraldespanden")
    assert len(missed["tasks"]) == 14 and tool_result_size(missed) <= 2048
    assert (await Home(chores).ask(op="read", person="Bo's"))["data"]["count"] == 4


async def test_several_chores_done_in_one_breath_are_each_ticked_off_once(monkeypatch):
    family = Family(monkeypatch)
    router = ToolRouter(
        None, supervisor_token="t", home_event_connect=lambda: RealBoard(family).connect()
    )
    router.integration_rules.services = frozenset({"robot_panel_state"})

    async def ask(**args):
        return await router.dispatch("podview_tasks", args)

    names = ["Skrald", "Opvask", "Støvsug", "Dæk bord", "Red seng"]
    for name in names:
        assert (await ask(op="add", what=name, person="Barn 1"))["ok"]
    done = await asyncio.gather(*(ask(op="done", task=name) for name in names))
    assert [row["ok"] for row in done] == [True] * 5
    assert (await ask(op="read"))["data"]["left"] == 0


async def test_two_matching_chores_are_asked_about_and_nothing_is_written():
    home = Home([job(1, "Støvsug stuen", 0), job(2, "Støvsug gangen", 1)])
    result = await home.ask(op="done", task="støvsug")
    assert result["error_kind"] == "ambiguous" and len(result["tasks"]) == 2
    assert (await home.ask(op="done", task="hund"))["error_kind"] == "unknown_task"
    assert home.changes == []


async def test_a_chore_is_added_to_a_person_and_day():
    home = Home([])
    result = await home.ask(
        op="add", what="Handle ind", person="Carla", day="i morgen", time="17:05"
    )
    assert result["data"]["added"]["time"] == "17.05" and result["data"]["weekday"] == "onsdag"
    sent = home.changes[0]
    assert (sent["op"], sent["days"], sent["who"], sent["when"]) == ("add", [2], 2, "Kl. 17.05")
    assert (await home.ask(op="add", what="Handle ind"))["error_kind"] == "missing_detail"
    assert (await home.ask(op="add", what="Leg", person="Egon"))["people"] == PEOPLE
    assert len(home.changes) == 1


class RealBoard:
    """The integration's own handlers (custom_components/podvoice/tasks.py) behind one socket."""

    def __init__(self, family):
        self.family = family

    @asynccontextmanager
    async def connect(self):
        self.out = [{"type": "auth_required"}]
        yield self

    async def receive_json(self):
        return self.out.pop(0)

    async def send_json(self, message):
        if message["type"] == "auth":
            self.out.append({"type": "auth_ok"})
        elif message["type"] == "podvoice/tasks_subscribe":
            self.out.append({"id": 1, "type": "result", "success": True, "result": None})
            for event in await self.family.screen(message["week"]):
                self.out.append({"id": 1, "type": "event", "event": event})
        else:
            sent = {k: v for k, v in message.items() if k not in ("id", "type", "week", "revision")}
            reply = await self.family.change(sent, message["week"], message["revision"])
            error = {"error": {"code": reply["error"]}} if "error" in reply else {}
            self.out.append({"id": message["id"], "type": "result", "success": not error, **error})

    async def ask(self, **args):
        return await voice_tasks.run(self.connect, "t", args, lambda: True, NOW)


async def test_every_thursday_and_every_day_live_on_the_real_board(monkeypatch):
    board = RealBoard(Family(monkeypatch))
    skrald = {"op": "add", "what": "Skrald", "person": "Voksen 2", "day": "torsdag"}
    added = await board.ask(**skrald, repeat="weekly")
    assert added["ok"] and added["data"]["added"]["repeat"] == "weekly"
    assert (await board.ask(**skrald, repeat="weekly"))["data"]["already"] is True
    next_week = await board.ask(op="read", day="2026-12-31")
    assert [(row["what"], row["repeat"]) for row in next_week["data"]["tasks"]] == [
        ("Skrald", "weekly")
    ]
    assert (await board.ask(op="add", what="Opvask", person="Barn 1", repeat="daily"))["ok"]
    assert (await board.ask(op="read", day="i morgen"))["data"]["count"] == 1

    # A repeating chore is ticked, and unticked, for that day alone.
    assert (await board.ask(op="done", task="skrald", day="2026-12-24"))["data"]["task"]["done"]
    assert (await board.ask(op="read", day="torsdag"))["data"]["left"] == 1
    assert (await board.ask(op="read", day="2026-12-31"))["data"]["left"] == 2
    assert (await board.ask(op="undo", task="skrald", day="torsdag"))["ok"]
    assert (await board.ask(op="read", day="torsdag"))["data"]["left"] == 2
    plain = await board.ask(op="add", what="Pak tasker", person="Barn 2", day="torsdag")
    assert plain["ok"] and "repeat" not in plain["data"]["added"]
    assert (await board.ask(op="read", day="2026-12-31"))["data"]["count"] == 2


async def test_an_integration_without_repeats_says_nothing_was_saved():
    home = Home([], ["invalid_format"])
    result = await home.ask(op="add", what="Skrald", person="Bo", repeat="weekly")
    assert result["error_kind"] == "rejected" and len(home.changes) == 1


async def test_a_conflict_is_worked_out_again_on_the_newer_week_but_only_once():
    home = Home([job(1, "Tøm opvasker", 0)], ["conflict"])
    assert (await home.ask(op="done", task="opvasker"))["ok"] is True
    assert [change["revision"] for change in home.changes] == [4, 5]
    home = Home([job(1, "Tøm opvasker", 0)], ["conflict", "conflict"])
    assert (await home.ask(op="done", task="opvasker"))["error_kind"] == "conflict"
    assert len(home.changes) == 2


@pytest.mark.parametrize("answer", ["lost", "unknown_error"])
async def test_an_unproven_write_is_unknown_and_never_sent_again(answer):
    home = Home([], [answer])
    result = await home.ask(op="add", what="Handle ind", person="Bo")
    assert (result["error_kind"], result["retry_allowed"]) == ("unknown_outcome", False)
    assert len(home.changes) == 1


async def test_a_refused_write_and_an_unreachable_board_say_nothing_was_changed():
    home = Home([], ["invalid_task"])
    assert (await home.ask(op="add", what="Handle ind", person="Bo"))["error_kind"] == "rejected"
    denied = await voice_tasks.run(home.connect, "x", {"op": "read"}, lambda: True, NOW)
    assert denied["error_kind"] == "tasks_unavailable"


async def test_a_talk_that_ended_writes_nothing():
    home = Home([job(1, "Tøm opvasker", 0)])
    args = {"op": "done", "task": "opvasker"}
    result = await voice_tasks.run(home.connect, "t", args, lambda: False, NOW)
    assert result["error_kind"] == "stale" and home.changes == []


async def test_a_full_day_is_read_in_pieces():
    home = Home(
        [job(n << 96, "Ærlig dansk pligt med langt navn " + str(n), n % 4) for n in range(90)]
    )
    seen, start = set(), 0
    while start is not None:
        result = await home.ask(op="read", **{"from": start})
        assert tool_result_size(result) <= 2048
        seen |= {row["what"] for row in result["data"]["tasks"]}
        start = result["data"].get("more_from")
    assert len(seen) == 90


async def test_the_tool_is_offered_only_with_the_integration_and_runs_without_a_yes(caplog):
    caplog.set_level("INFO")
    home = Home([])
    router = ToolRouter(None, supervisor_token="t", home_event_connect=home.connect)
    assert "podview_tasks" not in {row["name"] for row in router.declarations()}
    router.integration_rules.services = frozenset({"robot_panel_state"})
    assert "podview_tasks" in {row["name"] for row in router.declarations()}
    result = await router.dispatch(
        "podview_tasks", {"op": "add", "what": "Køb mælk", "person": "Bo"}
    )
    assert result["ok"] is True and len(home.changes) == 1
    assert "podview_tasks -> ok" in caplog.text
    assert "mælk" not in caplog.text and "Bo" not in caplog.text
    deleting = await router.dispatch("podview_tasks", {"op": "delete", "task": "Køb mælk"})
    assert deleting["error_kind"] == "bad_args"
