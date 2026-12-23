"""PodView's Kø against PodConnect's real queue answers, through podvoice.music_queue in a real HA core.

tests/fixtures/podconnect_queue_contract.json is written by PodConnect's own test (podconnect
tests/ha_framework/test_queue_contract.py) from the actual Control services against the Speakers wire shapes; the
same file lives in both repos. tests/fixtures/podconnect_playback_snapshot_green.json is a read-only capture from HA
Green. If PodConnect changes what it answers, this test fails before the Kø screen goes empty.
"""

import copy
import json
import unittest
from pathlib import Path
from unittest.mock import patch

import ha_fixture as fixture
from custom_components.podvoice import music_bridge
from homeassistant.core import Context, SupportsResponse

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
CONTRACT = json.loads((FIXTURES / "podconnect_queue_contract.json").read_text())
GREEN = json.loads((FIXTURES / "podconnect_playback_snapshot_green.json").read_text())
SAMPLE = {"int": 4000, "str": "x", "float": 1.0e10}
ENTRY = CONTRACT["get_room_queue_controls"]["config_entry_id"]
ROOM = CONTRACT["get_playback_snapshot"]["output"]["binding"]["native_room_id"]
ENTITY = "media_player.kokkenalrum_homepod"


def real(value):
    """The contract's answer with its per-run values (written as their type) filled in."""
    if isinstance(value, dict):
        return {k: real(v) for k, v in value.items()}
    if isinstance(value, list):
        return [real(v) for v in value]
    return SAMPLE.get(value, value) if isinstance(value, str) else value


class PodViewQueueContractTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        await fixture.PodVoiceFramework.asyncSetUp(self)
        self.calls = []
        self.answers = {
            "get_playback_snapshot": real(CONTRACT["get_playback_snapshot"]),
            "get_room_queue_controls": real(CONTRACT["get_room_queue_controls"]),
            "prepare_room_queue": None,
            "control_room_queue": {"ok": True, "outcome": "accepted"},
        }
        for name in self.answers:
            self.hass.services.async_register(
                "podconnect", name, self.answer(name), supports_response=SupportsResponse.ONLY
            )
        self.hass.states.async_set(
            ENTITY,
            "playing",
            {
                "podconnect_source": "spotify",
                "podconnect_account": "own",
                "media_title": "Stronger",
            },
        )

        def room_of(hass, entity_id):
            if entity_id != ENTITY:
                return None
            return music_bridge.Room(entity_id, ENTRY, ROOM, hass.states.get(entity_id))

        patcher = patch.object(music_bridge, "room_of", room_of)
        patcher.start()
        self.addCleanup(patcher.stop)

    def answer(self, name):
        async def handler(call):
            self.calls.append((name, dict(call.data)))
            value = self.answers[name]
            if name == "prepare_room_queue":
                return {"ok": True, "prepare_id": "d" * 32, "request_id": call.data["request_id"]}
            return copy.deepcopy(value)

        return handler

    async def call(self, service, data):
        return await self.hass.services.async_call(
            "podvoice",
            service,
            data,
            blocking=True,
            return_response=True,
            context=Context(user_id=self.viewer.id),
        )

    async def test_the_real_queue_answer_is_the_rows_podview_shows(self):
        result = await self.call("music_queue", {"entity_id": ENTITY})
        self.assertEqual(result["status"], "ready")
        self.assertTrue(result["selectable"])
        self.assertEqual(
            [(row["title"], row["artist"], row["order"]) for row in result["items"]],
            [("Holocene", "Bon Iver", 1), ("Re: Stacks", "Bon Iver", 2)],
        )
        for row in result["items"]:
            self.assertRegex(row["id"], r"^[a-f0-9]{24}$")
            self.assertRegex(row["uri"], r"^spotify:track:[A-Za-z0-9]{22}$")
            self.assertTrue(row["artwork"].startswith("https://i.scdn.co/"))
        read = dict(self.calls)["get_room_queue_controls"]
        self.assertIs(read["autoplay_preview"], True)
        self.assertEqual(read["room_id"], ROOM)
        # The panel's own schema (podview/src/lib/ha/podconnect.ts queueSchema) reads exactly these keys.
        self.assertEqual(set(result), {"ok", "status", "items", "selectable", "truncated"})
        self.assertEqual(
            {key for row in result["items"] for key in row},
            {"id", "title", "artist", "artwork", "uri", "order", "origin"},
        )
        self.assertEqual([row["origin"] for row in result["items"]], ["autoplay", "autoplay"])

    async def test_autoplay_pending_is_a_read_that_passes(self):
        self.answers["get_room_queue_controls"] = real(CONTRACT["get_room_queue_controls_pending"])
        result = await self.call("music_queue", {"entity_id": ENTITY})
        self.assertEqual(result["status"], "pending")
        self.assertIn(result["status"], music_bridge.TRANSIENT)

    async def test_greens_snapshot_without_a_binding_is_a_read_that_passes(self):
        # Captured on Green: the account observation has no binding (here: radio; after a start: not yet).
        self.answers["get_playback_snapshot"] = real(GREEN["get_playback_snapshot"])
        result = await self.call("music_queue", {"entity_id": ENTITY})
        self.assertEqual(result["status"], "unobserved")
        self.assertIn(result["status"], music_bridge.TRANSIENT)

    async def test_a_row_tap_is_the_rooms_own_jump_on_the_real_answer(self):
        rows = (await self.call("music_queue", {"entity_id": ENTITY}))["items"]
        self.calls.clear()
        result = await self.call(
            "music_queue_play",
            {"entity_id": ENTITY, "option_id": rows[1]["id"], "uri": rows[1]["uri"]},
        )
        self.assertEqual(result, {"ok": True, "outcome": "accepted"})
        services = [name for name, _ in self.calls]
        self.assertEqual(
            services,
            [
                "get_playback_snapshot",
                "get_room_queue_controls",
                "prepare_room_queue",
                "control_room_queue",
            ],
        )
        commit = self.calls[-1][1]
        controls = CONTRACT["get_room_queue_controls"]
        self.assertEqual(commit["args"]["occurrence_id"], rows[1]["id"])
        self.assertEqual(commit["args"]["observation_id"], controls["queue"]["observation_id"])
        self.assertEqual(commit["args"]["queue_revision"], controls["queue"]["queue_revision"])
        self.assertEqual(commit["native"], controls["native"])
        self.assertEqual(commit["route"], controls["route"])
        self.assertEqual(commit["homepod_id"], controls["native"]["homepod_id"])
