"""Repeating chores and the family's own suggestions, over the real websocket handlers and an in-memory HA Store.

The rounds over HA's own websocket and disk are in tests/ha_framework/test_podview_tasks.py.
"""

from __future__ import annotations

import asyncio
import copy
import importlib
import json
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace

import pytest

WEEK, NEXT, NEW_YEAR = "2026-12-14", "2026-12-21", "2026-12-28"
ANY = "I løbet af dagen"
TRASH = {"op": "add", "what": "Skrald", "when": ANY, "who": 3}


class Family:
    """One HA with its disk, and as many signed-in screens as a test needs."""

    def __init__(self, monkeypatch):
        self.disk: dict[str, str] = {}
        self.writes: list[str] = []
        self.lose_writes = False
        self.dies = ""
        family = self

        class Store:
            def __init__(self, hass, version, key, *, private=False, atomic_writes=False):
                self.key = key

            async def async_load(self):
                await asyncio.sleep(0)
                saved = family.disk.get(self.key)
                return None if saved is None else json.loads(saved)

            async def async_save(self, data):
                await asyncio.sleep(0)
                family.writes.append(self.key)
                if not family.lose_writes and family.dies != "before":
                    family.disk[self.key] = json.dumps(data)
                if family.dies:
                    raise OSError("stopping")

        namespace = "podvoice_tasks_under_test"
        package = ModuleType(namespace)
        package.__path__ = [
            str(Path(__file__).resolve().parents[2] / "custom_components" / "podvoice")
        ]
        monkeypatch.setitem(sys.modules, namespace, package)
        websocket = SimpleNamespace(
            ERR_UNAUTHORIZED="unauthorized",
            # HA refuses a message with a field its schema does not name.
            websocket_command=lambda schema: lambda fn: vars(fn).update(fields=set(schema)) or fn,
            async_response=lambda fn: fn,
            require_admin=lambda fn: fn,
            event_message=lambda msg_id, event: {"id": msg_id, "event": event},
        )
        for module_name, attrs in {
            "voluptuous": {
                "Required": lambda field: field,
                "Optional": lambda field: field,
                "Exclusive": lambda field, group: field,
            },
            "homeassistant": {},
            "homeassistant.components": {"websocket_api": websocket},
            "homeassistant.config_entries": {"ConfigEntry": object},
            "homeassistant.core": {"HomeAssistant": object, "callback": lambda fn: fn},
            "homeassistant.helpers": {},
            "homeassistant.helpers.storage": {"Store": Store},
        }.items():
            module = ModuleType(module_name)
            vars(module).update(attrs)
            monkeypatch.setitem(sys.modules, module_name, module)
        sys.modules.pop(f"{namespace}.tasks", None)  # Bound to an earlier test's disk.
        self.tasks = importlib.import_module(f"{namespace}.tasks")
        self.restart()

    def restart(self):
        self.hass = SimpleNamespace(data={self.tasks._KEY: self.tasks._Tasks()})

    async def _call(self, handler, msg):
        assert msg.keys() <= handler.fields
        out: dict = {"pushed": []}
        connection = SimpleNamespace(
            user=SimpleNamespace(is_active=True),
            subscriptions={},
            send_result=lambda _, result=None: out.update(result=copy.deepcopy(result)),
            send_error=lambda _, code, text: out.update(error=code),
            send_message=lambda message: out["pushed"].append(copy.deepcopy(message["event"])),
        )
        await handler(self.hass, connection, {"id": 1, "type": "", **msg})
        return out

    async def screen(self, week=WEEK):
        """A subscribed screen: everything it has been shown, newest last."""
        out = await self._call(self.tasks.ws_tasks_subscribe, {"week": week})
        return out["pushed"]

    async def week(self, week=WEEK):
        return (await self.screen(week))[-1]

    async def change(self, msg, week=WEEK, revision=None):
        if revision is None:
            revision = (await self.week(week))["revision"]
        return await self._call(
            self.tasks.ws_tasks_change, {"week": week, "revision": revision, **msg}
        )

    async def suggestions(self, **msg):
        return await self._call(self.tasks.ws_tasks_suggestions, {"week": WEEK, **msg})


@pytest.fixture
def family(monkeypatch):
    return Family(monkeypatch)


def days(week, what="Skrald"):
    return [job["day"] for job in week["jobs"] if job["what"] == what]


async def test_every_thursday_is_on_every_coming_week_once_and_ticked_per_day(family):
    added = (await family.change({**TRASH, "days": [3], "repeat": "weekly"}))["result"]
    assert [(job["day"], job["repeat"], job["done"]) for job in added["jobs"]] == [
        (3, "weekly", False)
    ]
    assert added["revision"] == 1
    assert days(await family.week("2026-12-07")) == []  # Never backwards.
    following = await family.week(NEXT)
    assert days(following) == [3]
    assert following["jobs"][0]["id"] != added["jobs"][0]["id"]

    ticked = await family.change(
        {"op": "update", "taskId": added["jobs"][0]["id"], "changes": {"done": True}}
    )
    assert [job["done"] for job in ticked["result"]["jobs"]] == [True]
    family.restart()
    assert [job["done"] for job in (await family.week())["jobs"]] == [True]
    assert [job["done"] for job in (await family.week(NEXT))["jobs"]] == [False]
    assert await family.week(NEXT) == await family.week(NEXT)


async def test_every_day_starts_on_its_day_and_runs_across_new_year_and_clock_changes(family):
    await family.change({**TRASH, "days": [3], "repeat": "daily"})
    assert days(await family.week()) == [3, 4, 5, 6]
    for week in (NEXT, NEW_YEAR, "2027-01-04", "2027-03-22", "2027-03-29", "2027-10-25"):
        found = await family.week(week)
        assert days(found) == list(range(7)), week
        assert len({job["id"] for job in found["jobs"]}) == 7


async def test_removing_one_day_or_all_from_now_on_never_comes_back(family):
    added = (await family.change({**TRASH, "days": [0], "repeat": "daily"}))["result"]
    tuesday, thursday = added["jobs"][1]["id"], added["jobs"][3]["id"]
    one = await family.change({"op": "delete", "taskId": tuesday})
    assert days(one["result"]) == [0, 2, 3, 4, 5, 6]
    assert days(await family.week(NEXT)) == list(range(7))

    ended = await family.change({"op": "delete", "taskId": thursday, "repeat": "future"})
    assert days(ended["result"]) == [0, 2]
    # A week nobody had opened yet, a restart and a later change keep it gone.
    await family.change({**TRASH, "what": "Opvask", "days": [6]})
    family.restart()
    assert days(await family.week()) == [0, 2]
    assert days(await family.week(NEXT)) == []
    assert days(await family.week(NEW_YEAR)) == []


async def test_editing_one_day_or_all_from_now_on(family):
    added = (await family.change({**TRASH, "days": [0], "repeat": "daily"}))["result"]
    ids = [job["id"] for job in added["jobs"]]
    monday = {"op": "update", "taskId": ids[0], "changes": {"done": True}}
    await family.change(monday)
    await family.change({"op": "update", "taskId": ids[1], "changes": {"who": 0}})
    friday = {"op": "update", "taskId": ids[4], "changes": {"done": True}}
    await family.change(friday)

    renamed = await family.change(
        {
            "op": "update",
            "taskId": ids[1],
            "changes": {"what": " Skrald og pant ", "when": "Kl. 17.00"},
            "repeat": "future",
        }
    )
    jobs = renamed["result"]["jobs"]
    assert [job["what"] for job in jobs] == ["Skrald"] + ["Skrald og pant"] * 6
    assert [job["when"] for job in jobs] == [ANY] + ["Kl. 17.00"] * 6
    # Same chores on the same days: ids, ticks and one day's takeover stand.
    assert [job["id"] for job in jobs] == ids
    assert [job["done"] for job in jobs] == [True, False, False, False, True, False, False]
    assert [job["who"] for job in jobs] == [3, 0, 3, 3, 3, 3, 3]

    everyone = await family.change(
        {"op": "update", "taskId": ids[1], "changes": {"who": 2}, "repeat": "future"}
    )
    jobs = everyone["result"]["jobs"]
    assert [job["who"] for job in jobs] == [3, 2, 2, 2, 2, 2, 2]
    assert not any(job.get("moved") for job in jobs)
    assert {job["who"] for job in (await family.week(NEXT))["jobs"]} == {2}

    gone = await family.change({"op": "delete", "taskId": ids[0], "repeat": "future"})
    assert gone["result"]["jobs"] == []
    assert (await family.week(NEXT))["jobs"] == []


async def test_the_present_message_keeps_its_meaning_and_old_weeks_stay_readable(family):
    old = {
        "id": "a" * 32,
        "what": "Dæk bord",
        "when": "Kl. 17.15",
        "who": 0,
        "day": 1,
        "done": True,
    }
    before = {"week": WEEK, "revision": 7, "jobs": [old]}
    family.disk[f"podvoice.tasks.{WEEK}"] = json.dumps(before)
    assert await family.week() == before
    await family.change({**TRASH, "days": [3], "repeat": "weekly"})
    added = (await family.change({**TRASH, "days": [4, 2]}))["result"]
    # New chores are still the last ones, one per day in the order asked, and only for that week.
    assert added["revision"] == 9
    assert [(job["day"], "repeat" in job) for job in added["jobs"]] == [
        (3, True),
        (1, False),
        (4, False),
        (2, False),
    ]
    assert days(await family.week(NEXT)) == [3]
    alone = await family.change({"op": "delete", "taskId": added["jobs"][0]["id"]})
    assert days(alone["result"]) == [4, 2]
    assert days(await family.week(NEXT)) == [3]


async def test_two_screens_at_once_commit_one_and_both_show_it(family):
    one, two, later = await family.screen(), await family.screen(), await family.screen(NEXT)
    msg = {**TRASH, "days": [3], "repeat": "weekly"}
    replies = await asyncio.gather(family.change(msg, revision=0), family.change(msg, revision=0))
    assert sorted(reply.get("error", "ok") for reply in replies) == ["conflict", "ok"]
    assert one[-1] == two[-1] == await family.week()
    assert days(one[-1]) == [3]
    assert days(later[-1]) == [3]
    assert later[-1]["revision"] == 1


async def test_an_unconfirmed_write_is_never_shown_as_saved(family):
    screen = await family.screen()
    family.lose_writes = True
    failed = await family.change({**TRASH, "days": [3], "repeat": "weekly"})
    assert failed["error"] == "unknown_error"
    assert (await family.suggestions(hide="Skrald"))["error"] == "unknown_error"
    assert len(screen) == 1
    assert (await family.suggestions())["result"]["hidden"] == []


@pytest.mark.parametrize(
    "msg",
    [
        {**TRASH, "days": [3], "repeat": "monthly"},
        {**TRASH, "days": [2, 3], "repeat": "daily"},
        {**TRASH, "days": [], "repeat": "weekly"},
        {**TRASH, "days": [3], "what": " ", "repeat": "weekly"},
        {"op": "delete", "taskId": "b" * 32, "repeat": "future"},
        {"op": "delete", "taskId": "a" * 32, "repeat": "future"},
        {"op": "delete", "repeat": "future"},
    ],
)
async def test_a_wrong_repeat_changes_nothing(family, msg):
    old = {"id": "a" * 32, "what": "Dæk bord", "when": ANY, "who": 0, "day": 1, "done": False}
    family.disk[f"podvoice.tasks.{WEEK}"] = json.dumps({"week": WEEK, "revision": 1, "jobs": [old]})
    assert (await family.change(msg))["error"] == "invalid_task"
    assert family.writes == []


async def test_suggestions_are_the_familys_most_used_and_a_removed_one_stays_removed(family):
    await family.change({**TRASH, "days": [3], "repeat": "weekly"}, week="2026-11-30")
    await family.change({**TRASH, "what": "Fodr kat", "days": [0, 1, 2, 4]}, week="2026-12-07")
    await family.change({**TRASH, "what": "Køb gave", "days": [2]})
    assert (await family.suggestions())["result"] == {"used": ["Fodr kat", "Skrald"], "hidden": []}

    before = await family.week()
    assert (await family.suggestions(hide="skrald "))["result"]["hidden"] == ["skrald"]
    assert (await family.suggestions(hide="Opvask"))["result"]["hidden"] == ["skrald", "Opvask"]
    # Only the suggestion: the board and its repeating chore are untouched.
    assert await family.week() == before
    family.restart()
    assert (await family.suggestions())["result"]["hidden"] == ["skrald", "Opvask"]
    assert (await family.suggestions(show="Skrald"))["result"]["hidden"] == ["Opvask"]
    assert (await family.suggestions(hide=" "))["error"] == "invalid_task"


async def test_repeating_chores_never_fill_a_coming_week_beyond_what_a_screen_can_show(family):
    """Added on a Sunday, a daily chore is one row now and seven from Monday on."""
    for number in range(40):
        await family.change(
            {**TRASH, "what": f"Pligt {number}", "days": [6], "repeat": "daily"}, revision=number
        )
    coming = await family.week(NEXT)
    assert len(coming["jobs"]) == 189
    refused = await family.change({**TRASH, "days": [6], "repeat": "daily"})
    assert refused["error"] == "invalid_task"
    # The week still has room for its own, and an ended series gives its room back.
    assert "error" not in await family.change({**TRASH, "days": [1]}, week=NEXT)
    first = coming["jobs"][0]["id"]
    await family.change({"op": "delete", "taskId": first, "repeat": "future"}, week=NEXT)
    assert "error" not in await family.change({**TRASH, "days": [6], "repeat": "daily"})


async def test_ending_a_series_keeps_the_days_already_ticked_and_drops_later_ticks(family):
    added = (await family.change({**TRASH, "days": [0], "repeat": "daily"}))["result"]
    for day in (0, 1, 5):
        await family.change(
            {"op": "update", "taskId": added["jobs"][day]["id"], "changes": {"done": True}}
        )
    ended = await family.change(
        {"op": "delete", "taskId": added["jobs"][2]["id"], "repeat": "future"}
    )
    assert [(job["day"], job["done"]) for job in ended["result"]["jobs"]] == [(0, True), (1, True)]
    # The same chore again is a new series: no old tick or removal follows it.
    again = await family.change({**TRASH, "days": [2], "repeat": "daily"})
    assert [job["done"] for job in again["result"]["jobs"]] == [True, True] + [False] * 5


@pytest.mark.parametrize("written", [False, True])
async def test_a_restart_in_the_middle_of_a_write_leaves_the_old_or_the_new_board(family, written):
    before = (await family.change({**TRASH, "days": [3], "repeat": "weekly"}))["result"]
    msg = {"op": "delete", "taskId": before["jobs"][0]["id"], "repeat": "future"}
    family.dies = "after" if written else "before"
    assert (await family.change(msg))["error"] == "unknown_error"
    family.dies = ""
    family.restart()
    assert days(await family.week()) == ([] if written else [3])
    assert days(await family.week(NEXT)) == ([] if written else [3])


async def test_an_edit_across_the_week_border_splits_the_series_on_that_date(family):
    sunday = (await family.change({**TRASH, "days": [6], "repeat": "daily"}))["result"]["jobs"][0]
    monday = (await family.week(NEXT))["jobs"][0]
    assert (sunday["day"], monday["day"]) == (6, 0)
    changed = {"op": "update", "taskId": monday["id"], "changes": {"who": 1}, "repeat": "future"}
    await family.change(changed, week=NEXT)
    assert [job["who"] for job in (await family.week())["jobs"]] == [3]
    assert {job["who"] for job in (await family.week(NEXT))["jobs"]} == {1}
    # From Sunday on again: both parts of the series go.
    await family.change({"op": "delete", "taskId": sunday["id"], "repeat": "future"})
    for week in (WEEK, NEXT, NEW_YEAR):
        assert (await family.week(week))["jobs"] == []
