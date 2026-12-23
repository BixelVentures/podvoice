"""The panel's music services (queue, room move, radio) registered in a real HA core."""

import unittest
from types import SimpleNamespace
from unittest.mock import patch

import ha_fixture as fixture
import voluptuous as vol
from custom_components.podvoice import music_bridge
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import Context, State, SupportsResponse
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError, Unauthorized

ENTRY = "podconnect-entry"
OPTION = "a" * 24
URI = "spotify:track:" + "A" * 22
ROOMS = {"media_player.kokken": "kitchen", "media_player.stue": "living"}


class PodViewPanelMusicTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        await fixture.PodVoiceFramework.asyncSetUp(self)
        self.calls = []
        for name, answer in {
            "get_playback_snapshot": {
                "output": {
                    "status": "observed",
                    "binding": {
                        "target_id": "engine",
                        "native_room_id": "kitchen",
                        "homepod_id": "hp1",
                    },
                }
            },
            "get_room_queue_controls": {
                "ok": True,
                "config_entry_id": ENTRY,
                "owner_epoch": "epoch",
                "poll_sequence": 3,
                "next_command_sequence": 5,
                "queue": {"observation_id": "c" * 32, "session_id": "s", "queue_revision": 1},
                "native": {},
                "route": {},
                "actions": ["play_queue_occurrence"],
                "truncated": False,
                "items": [
                    {
                        "option_id": OPTION,
                        "index": 0,
                        "uri": URI,
                        "name": "Holocene",
                        "artist": "Bon Iver",
                    }
                ],
            },
            "prepare_room_queue": {"ok": True, "prepare_id": "d" * 32, "request_id": "epoch:5"},
            "control_room_queue": {"ok": True, "outcome": "accepted"},
            "move_playback": {"kind": "configured_alias"},
        }.items():
            self.hass.services.async_register(
                "podconnect",
                name,
                self.answer(name, answer),
                supports_response=SupportsResponse.ONLY,
            )
        self.hass.states.async_set(
            "media_player.kokken",
            "playing",
            {"podconnect_source": "spotify", "podconnect_account": "own"},
        )
        self.hass.states.async_set("media_player.stue", "idle", {})

        def room_of(hass, entity_id):
            if entity_id not in ROOMS:
                return None
            return music_bridge.Room(entity_id, ENTRY, ROOMS[entity_id], hass.states.get(entity_id))

        # The registry lookup itself is unit-tested; here the rooms are given so the services run end to end.
        patcher = patch.object(music_bridge, "room_of", room_of)
        patcher.start()
        self.addCleanup(patcher.stop)

    def answer(self, name, value):
        async def handler(call):
            self.calls.append((name, dict(call.data)))
            return value

        return handler

    async def call(self, service, data, context=None):
        # The wall iPad's kiosk user is not an admin: every panel service answers it.
        return await self.hass.services.async_call(
            "podvoice",
            service,
            data,
            blocking=True,
            return_response=True,
            context=context or Context(user_id=self.viewer.id),
        )

    async def test_anonymous_calls_are_refused(self):
        with self.assertRaises(Unauthorized):
            await self.call("speaker_rooms", {}, Context())

    async def test_speaker_rooms_follow_podconnect_room_rules_for_a_non_admin(self):
        self.assertFalse(self.viewer.is_admin)
        targets = [
            {
                "kind": "configured_alias",
                "target_id": "kitchen",
                "ha_area": {"id": "kokken", "name": "Køkkenalrum"},
            },
            {"kind": "configured_alias", "target_id": "living"},
        ]
        self.hass.services.async_register(
            "podconnect",
            "get_targets_with_room_context",
            self.answer("get_targets_with_room_context", {"targets": targets}),
            supports_response=SupportsResponse.ONLY,
        )
        accounts = [type("Entry", (), {"entry_id": ENTRY})()]
        rooms = {"kitchen": "media_player.kokken", "living": "media_player.stue"}
        with (
            patch.object(self.hass.config_entries, "async_entries", lambda domain=None: accounts),
            patch.object(music_bridge, "entity_for_room", lambda hass, room: rooms.get(room)),
        ):
            result = await self.call("speaker_rooms", {})
        self.assertEqual(
            result,
            {
                "ok": True,
                "speakers": [
                    {
                        "entity_id": "media_player.kokken",
                        "area_id": "kokken",
                        "area_name": "Køkkenalrum",
                    }
                ],
                "errors": [],
            },
        )

    async def test_services_are_registered_with_responses(self):
        for name in (
            "music_queue",
            "music_queue_play",
            "music_queue_add",
            "music_move",
            "radio_state",
            "radio_command",
            "speaker_rooms",
            "music_shelf",
        ):
            self.assertTrue(self.hass.services.has_service("podvoice", name), name)

    async def test_queue_and_choice_reach_podconnect_once(self):
        queue = await self.call("music_queue", {"entity_id": "media_player.kokken"})
        self.assertEqual(queue["status"], "ready")
        self.assertEqual(queue["items"][0]["title"], "Holocene")
        result = await self.call(
            "music_queue_play",
            {"entity_id": "media_player.kokken", "option_id": OPTION, "uri": URI},
        )
        self.assertEqual(result, {"ok": True, "outcome": "accepted"})
        self.assertEqual([name for name, _ in self.calls].count("control_room_queue"), 1)

    async def test_queue_add_requires_a_user_and_a_native_offer(self):
        data = {"entity_id": "media_player.kokken", "uri": URI}
        with self.assertRaises(Unauthorized):
            await self.call("music_queue_add", data, Context())
        self.assertEqual(self.calls, [])
        result = await self.call("music_queue_add", data)
        self.assertEqual(result, {"ok": False, "outcome": "rejected", "reason": "read_only"})
        self.assertEqual(
            [name for name, _ in self.calls], ["get_playback_snapshot", "get_room_queue_controls"]
        )
        self.assertTrue(self.calls[-1][1]["queue_edit"])
        self.assertNotIn("autoplay_preview", self.calls[-1][1])

    async def test_move_and_the_other_account_guard(self):
        moved = await self.call(
            "music_move",
            {"entity_id": "media_player.kokken", "target_entity_id": "media_player.stue"},
        )
        self.assertEqual(moved, {"ok": True, "outcome": "accepted"})
        self.assertEqual(
            self.calls[-1],
            (
                "move_playback",
                {"config_entry_id": ENTRY, "kind": "configured_alias", "target_id": "living"},
            ),
        )
        self.hass.states.async_set(
            "media_player.kokken", "playing", {"podconnect_account": "other"}
        )
        refused = await self.call(
            "music_move",
            {"entity_id": "media_player.kokken", "target_entity_id": "media_player.stue"},
        )
        self.assertEqual(refused["reason"], "other_account")
        self.assertIsInstance(self.hass.states.get("media_player.kokken"), State)

    async def test_bad_input_is_refused_by_the_schema(self):
        with self.assertRaises((ServiceValidationError, Exception)):
            await self.call(
                "music_queue_play", {"entity_id": "light.x", "option_id": "nope", "uri": "x"}
            )

    async def test_radio_without_podconnect_says_so(self):
        state = await self.call("radio_state", {})
        self.assertEqual(state, {"ok": True, "available": False, "reason": "not_configured"})
        result = await self.call("radio_command", {"action": "stop"})
        self.assertEqual(result["outcome"], "rejected")

    def profiles(self, key):
        """PodConnect's loaded home; `key` is the profile whose lists it reads now."""
        home = SimpleNamespace(
            entry_id=ENTRY,
            state=ConfigEntryState.LOADED,
            runtime_data=SimpleNamespace(active=True, account_key=key),
        )
        patcher = patch.object(
            self.hass.config_entries, "async_entries", lambda domain=None, *a, **k: [home]
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        return home.runtime_data

    async def test_choosing_a_profile_reaches_podconnect_once_and_says_how_it_went(self):
        self.profiles(ENTRY)
        chosen = {"chosen": "nora", "playing": ENTRY, "phase": "next_start", "reason": None}
        self.hass.services.async_register(
            "podconnect",
            "choose_profile",
            self.answer("choose_profile", {"ok": True, **chosen, "secret": "x"}),
            supports_response=SupportsResponse.ONLY,
        )
        with self.assertRaises(Unauthorized):
            await self.call("music_choose_profile", {"profile_id": "nora"}, Context())
        self.assertEqual(self.calls, [])
        result = await self.call("music_choose_profile", {"profile_id": "nora"})
        self.assertEqual(result, {"ok": True, **chosen})
        self.assertEqual(
            self.calls, [("choose_profile", {"config_entry_id": ENTRY, "profile_id": "nora"})]
        )
        for wrong in ("", "a b", "x" * 65):
            with self.assertRaises(vol.Invalid):
                await self.call("music_choose_profile", {"profile_id": wrong})
        self.assertEqual(len(self.calls), 1)

    async def test_making_a_profile_the_standard_reaches_podconnect_once(self):
        self.profiles(ENTRY)
        lost = {"ok": False, "phase": "failed", "chosen": None, "playing": None}
        self.assertEqual(  # An older PodConnect.
            await self.call("music_choose_standard", {"profile_id": "nora"}),
            {**lost, "reason": "needs_update"},
        )
        said = {"ok": False, "phase": "failed", "reason": "needs_phone", "chosen": ENTRY}
        self.hass.services.async_register(
            "podconnect",
            "choose_standard",
            self.answer("choose_standard", {**said, "playing": ENTRY, "secret": "x"}),
            supports_response=SupportsResponse.ONLY,
        )
        with self.assertRaises(Unauthorized):
            await self.call("music_choose_standard", {"profile_id": "nora"}, Context())
        result = await self.call("music_choose_standard", {"profile_id": "nora"})
        self.assertEqual(result, {**said, "playing": ENTRY})
        self.assertEqual(
            self.calls, [("choose_standard", {"config_entry_id": ENTRY, "profile_id": "nora"})]
        )
        with self.assertRaises(vol.Invalid):
            await self.call("music_choose_standard", {"profile_id": "a b"})

    async def test_a_shelf_waits_the_few_seconds_podconnect_asks_for(self):
        self.profiles(ENTRY)
        tries = []

        async def shelf(call):
            tries.append(1)
            if len(tries) < 3:
                too_soon = RuntimeError("local budget")
                too_soon.local_budget, too_soon.retry_after = True, 0.01
                raise HomeAssistantError("Spotify rate limited top_tracks") from too_soon
            return {"tracks": [{"name": "Holocene", "artist": "Bon Iver", "uri": URI}]}

        self.hass.services.async_register(
            "podconnect", "top_tracks", shelf, supports_response=SupportsResponse.ONLY
        )
        found = await self.call("music_shelf", {"shelf": "top_tracks"})
        self.assertEqual((found["ok"], len(found["tracks"]), len(tries)), (True, 1, 3))

    async def test_a_lost_answer_is_unknown_and_never_sent_again(self):
        self.profiles(ENTRY)
        lost = {"ok": False, "phase": "failed", "reason": "unknown", "chosen": None}
        lost["playing"] = None
        for outcome in (TimeoutError(), HomeAssistantError("a name"), {"ok": "yes"}):
            self.calls.clear()

            async def choose(call, outcome=outcome):
                self.calls.append("choose_profile")
                if isinstance(outcome, Exception):
                    raise outcome
                return outcome

            self.hass.services.async_register(
                "podconnect", "choose_profile", choose, supports_response=SupportsResponse.ONLY
            )
            self.assertEqual(await self.call("music_choose_profile", {"profile_id": "nora"}), lost)
            self.assertEqual(len(self.calls), 1)

    async def test_every_list_says_whose_it_is_and_a_late_one_is_dropped(self):
        data = self.profiles("nora")
        rows = {"tracks": [{"name": "Holocene", "artist": "Bon Iver", "uri": URI}]}
        self.hass.services.async_register(
            "podconnect",
            "top_tracks",
            self.answer("top_tracks", rows),
            supports_response=SupportsResponse.ONLY,
        )
        noras = await self.call("music_shelf", {"shelf": "top_tracks"})
        self.assertEqual((noras["account"], noras["tracks"][0]["name"]), ("nora", "Holocene"))
        self.assertEqual((await self.call("music_playlists", {}))["account"], "nora")
        data.account_key = (
            ENTRY  # The first account: the answer is exactly as in a home with one account.
        )
        self.assertNotIn("account", await self.call("music_shelf", {"shelf": "top_tracks"}))

        async def late(call):
            data.account_key = "emil"
            return rows

        self.hass.services.async_register(
            "podconnect", "top_tracks", late, supports_response=SupportsResponse.ONLY
        )
        dropped = await self.call("music_shelf", {"shelf": "top_tracks"})
        self.assertEqual(dropped, {"ok": False, "error": "account_unavailable", "tracks": []})
