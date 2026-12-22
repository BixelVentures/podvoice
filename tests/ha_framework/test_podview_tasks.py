"""A shared week over HA's authenticated websocket and real temporary storage."""

import asyncio
import unittest
from unittest.mock import patch

import test_podview_panel_ws as ws_fixture
from homeassistant.helpers.storage import Store

WEEK = "2026-12-14"
NEXT = "2026-12-21"
SUBSCRIBE = "podvoice/tasks_subscribe"
CHANGE = "podvoice/tasks_change"
CONFIGURE = "podvoice/tasks_configure"
NAMES = ["Alma", "Oscar", "Ida", "Emil"]
ADD = dict(op="add", days=[4, 1], what="  Tøm maskinen  ", when="Kl. 17.15", who=0)


class TaskTests(unittest.IsolatedAsyncioTestCase):
    panel_config = ws_fixture.PanelWebsocketTests.panel_config
    connect = ws_fixture.PanelWebsocketTests.connect
    send = ws_fixture.PanelWebsocketTests.send
    receive = ws_fixture.PanelWebsocketTests.receive
    call = ws_fixture.PanelWebsocketTests.call
    asyncSetUp = ws_fixture.PanelWebsocketTests.asyncSetUp

    async def subscribe(self, week=WEEK):
        reply = await self.call(type=SUBSCRIBE, week=week)
        self.assertTrue(reply["success"], reply)
        event = await self.receive()
        self.assertEqual(event["id"], reply["id"])
        return reply["id"], event["event"]

    async def change(self, revision, **fields):
        reply = await self.call(type=CHANGE, week=WEEK, revision=revision, **fields)
        self.assertTrue(reply["success"], reply)
        self.assertEqual(reply["result"]["revision"], revision + 1)
        return reply["result"]

    async def test_names_are_admin_only_to_set_and_shared_across_weeks_by_stable_index(self):
        rejected = await self.call(type=CONFIGURE, people=NAMES)
        self.assertEqual(rejected["error"]["code"], "unauthorized")
        added = await self.change(0, **ADD)
        current, before = await self.subscribe()
        following, _ = await self.subscribe(NEXT)
        self.assertEqual(before, added)
        admin = await self.connect(self.admin)
        await admin.send_json({"id": 1, "type": CONFIGURE, "people": NAMES})
        self.assertEqual((await admin.receive_json(timeout=3))["result"], {"configured": True})
        updates = {
            item["id"]: item["event"] for item in [await self.receive(), await self.receive()]
        }
        self.assertEqual(updates[current], {**added, "people": NAMES})
        self.assertEqual(updates[following]["people"], NAMES)
        self.assertEqual((await self.subscribe())[1], updates[current])
        self.assertEqual(await Store(self.hass, 1, f"podvoice.tasks.{WEEK}").async_load(), added)
        stored = await Store(self.hass, 1, "podvoice.tasks.people").async_load()
        self.assertEqual(stored, {"people": NAMES})

    async def test_names_validated_and_unconfirmed_changes_never_published(self):
        admin = await self.connect(self.admin)
        for i, people in enumerate(
            [
                [],
                NAMES[:3],
                [*NAMES, "Extra"],
                ["  ", *NAMES[1:]],
                ["Ø\n", *NAMES[1:]],
                ["osCAR", *NAMES[1:]],
                [False, *NAMES[1:]],
                ["x" * 17, *NAMES[1:]],
            ],
            start=1,
        ):
            await admin.send_json({"id": i, "type": CONFIGURE, "people": people})
            reply = await admin.receive_json(timeout=3)
            self.assertEqual(reply["error"]["code"], "invalid_people")
        with patch.object(Store, "async_save", return_value=None):
            await admin.send_json({"id": 10, "type": CONFIGURE, "people": NAMES})
            failed = await admin.receive_json(timeout=3)
        self.assertEqual(failed["error"]["code"], "unknown_error")
        self.assertNotIn("people", (await self.subscribe())[1])

    async def test_non_admin_week_shared_across_panels_and_persisted(self):
        sub, empty = await self.subscribe()
        self.assertEqual(empty, {"week": WEEK, "revision": 0, "jobs": []})
        _, untouched = await self.subscribe(NEXT)
        self.assertEqual(untouched, {**empty, "week": NEXT})
        second = await self.connect(self.viewer)
        await second.send_json({"id": 1, "type": CHANGE, "week": WEEK, "revision": 0, **ADD})
        async with asyncio.timeout(3):
            reply = await second.receive_json()
        self.assertTrue(reply["success"], reply)
        added = reply["result"]
        self.assertEqual(await self.receive(), {"type": "event", "id": sub, "event": added})
        first, other = added["jobs"]
        self.assertRegex(first["id"], "^[0-9a-f]{32}$")
        self.assertNotEqual(first["id"], other["id"])
        self.assertEqual([first["day"], other["day"]], ADD["days"])
        self.assertEqual(first["what"], "Tøm maskinen")
        self.assertFalse(first["done"])
        self.assertTrue((await self.call(type="unsubscribe_events", subscription=sub))["success"])
        update = {"op": "update", "taskId": first["id"]}
        moved = await self.change(
            1, **update, changes={"day": 0, "who": 2, "what": "Ny", "when": "I løbet af dagen"}
        )
        self.assertEqual(
            moved["jobs"],
            [
                {
                    **first,
                    "day": 0,
                    "who": 2,
                    "original": 0,
                    "previous": 0,
                    "moved": True,
                    "what": "Ny",
                    "when": "I løbet af dagen",
                },
                other,
            ],
        )
        back = await self.change(2, **update, changes={"who": 0})
        self.assertFalse(back["jobs"][0]["moved"])
        done = await self.change(3, **update, changes={"done": True})
        self.assertTrue(done["jobs"][0]["done"])
        reopened = await self.change(4, **update, changes={"done": False})
        self.assertFalse(reopened["jobs"][0]["done"])
        deleted = await self.change(5, op="delete", taskId=first["id"])
        self.assertEqual(deleted["jobs"], [other])
        self.assertEqual((await self.subscribe())[1], deleted)
        self.assertEqual((await self.subscribe(NEXT))[1], untouched)

    async def test_same_revision_writes_commit_once(self):
        for _ in range(2):
            await self.send(type=CHANGE, week=WEEK, revision=0, **ADD)
        replies = [await self.receive(), await self.receive()]
        self.assertCountEqual([r["success"] for r in replies], [True, False])
        self.assertEqual(next(r for r in replies if not r["success"])["error"]["code"], "conflict")
        _, state = await self.subscribe()
        self.assertEqual((state["revision"], len(state["jobs"])), (1, 2))

    async def test_invalid_input_never_partially_creates_a_week(self):
        for invalid in (
            {"week": "2026-12-15"},
            {"week": "2026-02-30"},
            {"days": []},
            {"days": [2, 2]},
            {"days": [0, 7]},
            {"who": True},
            {"who": 4},
            {"what": "  "},
            {"what": "a" * 51},
            {"when": "Kl. 24.00"},
            {"when": "Kl. 08.60"},
            {"revision": False},
            {"changes": {"done": True}},
        ):
            reply = await self.call(
                **{"type": CHANGE, "week": WEEK, "revision": 0, **ADD, **invalid}
            )
            self.assertEqual(reply["error"]["code"], "invalid_task", invalid)
        self.assertEqual((await self.subscribe())[1]["revision"], 0)

    async def test_unverified_write_or_unavailable_read_does_not_publish(self):
        sub, empty = await self.subscribe()
        # HA Store can return normally after a disk error.
        with patch.object(Store, "async_save", return_value=None):
            failed = await self.call(type=CHANGE, week=WEEK, revision=0, **ADD)
        self.assertEqual(failed["error"]["code"], "unknown_error")
        self.assertEqual((await self.subscribe())[1], empty)
        with patch.object(Store, "async_load", side_effect=OSError("private")):
            failed = await self.call(type=SUBSCRIBE, week=NEXT)
        self.assertEqual(failed["error"]["code"], "storage_unavailable")
        self.assertNotIn("private", str(failed))
        self.assertTrue((await self.call(type="unsubscribe_events", subscription=sub))["success"])

    async def test_lost_readback_is_unknown_even_if_write_succeeded(self):
        # The week, the repeating chores, then the readback.
        with patch.object(Store, "async_load", side_effect=[None, None, OSError("private")]):
            failed = await self.call(type=CHANGE, week=WEEK, revision=0, **ADD)
        self.assertEqual(failed["error"]["code"], "unknown_error")
        self.assertNotIn("private", str(failed))
        _, recovered = await self.subscribe()
        self.assertEqual((recovered["revision"], len(recovered["jobs"])), (1, 2))

    async def test_completed_or_unknown_jobs_cannot_be_overwritten(self):
        added = await self.change(0, **ADD)
        update = {"op": "update", "taskId": added["jobs"][0]["id"]}
        done = await self.change(1, **update, changes={"done": True})
        for invalid in (
            {"changes": {"who": 1}},
            {"changes": {"done": 0}},
            {"changes": {"id": "abc"}},
            {"changes": {"done": False}, "taskId": "a" * 32},
        ):
            result = await self.call(type=CHANGE, week=WEEK, revision=2, **(update | invalid))
            self.assertEqual(result["error"]["code"], "invalid_task")
        self.assertEqual((await self.subscribe())[1], done)
