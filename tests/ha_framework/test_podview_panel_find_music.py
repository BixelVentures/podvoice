"""Find musik's panel services (search, Stemning/Humør, AI picks) in a real HA core, for a non-admin user."""

import unittest
from types import SimpleNamespace
from unittest.mock import patch

import ha_fixture as fixture
import voluptuous as vol
from aiohttp import ClientSession, web
from aiohttp.test_utils import TestServer
from custom_components.podvoice import find_music
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import Context, SupportsResponse
from homeassistant.exceptions import HomeAssistantError, Unauthorized

ACCOUNT = "podconnect-entry"
TRACK = "spotify:track:" + "A" * 22
COVER = {"kind": "album_cover", "provider": "spotify", "url": "https://i.scdn.co/image/abc"}
PLAN = {
    "ok": True,
    "schema": "podview.find_music_picks.v1",
    "shelves": [
        {
            "slot": "moment",
            "title": "Regnvejr og torsdag aften",
            "why": "Fordi det regner og det er torsdag aften.",
            "queries": ["rainy evening jazz", "cozy acoustic"],
        },
        {
            "slot": "season",
            "title": "Op mod jul",
            "why": "Fordi der er 35 dage til jul.",
            "queries": ["jul"],
        },
    ],
}


def playlist(index):
    return "spotify:playlist:" + str(index).rjust(22, "P")


class FindMusicFrameworkTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        await fixture.PodVoiceFramework.asyncSetUp(self)
        self.calls = []
        self.limited = False

        async def search_tracks(call):
            self.calls.append(("search_tracks", dict(call.data)))
            if self.limited:
                raise HomeAssistantError("Spotify rate limited search; try again later")
            return {
                "ok": True,
                "schema": "podconnect.search_tracks.v1",
                "config_entry_id": call.data["config_entry_id"],
                "source": "spotify_web_api",
                "query": call.data["query"],
                "coverage": "spotify_search_sample",
                "limit": call.data["limit"],
                "tracks": [
                    {"name": "Holocene", "artist": "Bon Iver", "uri": TRACK, "artwork": COVER}
                ],
            }

        async def search_playlists(call):
            self.calls.append(("search_playlists", dict(call.data)))
            base = len([c for c in self.calls if c[0] == "search_playlists"]) * 10
            return {
                "ok": True,
                "schema": "podconnect.search_playlists.v1",
                "config_entry_id": call.data["config_entry_id"],
                "owner_epoch": "epoch",
                "source": "spotify_web_api",
                "query": call.data["query"],
                "limit": call.data["limit"],
                "playlists": [
                    {"uri": playlist(base + i), "name": f"{call.data['query']} {i}"}
                    for i in range(3)
                ],
                "returned_count": 3,
            }

        async def top_artists(call):
            self.calls.append(("top_artists", dict(call.data)))
            return {
                "ok": True,
                "schema": "podconnect.top_artists.v1",
                "config_entry_id": call.data["config_entry_id"],
                "artists": [
                    {"id": "x" * 22, "uri": "spotify:artist:" + "x" * 22, "name": "Bon Iver"}
                ],
            }

        for name, handler in (
            ("search_tracks", search_tracks),
            ("search_playlists", search_playlists),
            ("top_artists", top_artists),
        ):
            self.hass.services.async_register(
                "podconnect", name, handler, supports_response=SupportsResponse.ONLY
            )
        self.hass.states.async_set("weather.hjem", "rainy", {"temperature": 6.4})
        patcher = patch.object(find_music, "podconnect_account", lambda hass: ACCOUNT)
        patcher.start()
        self.addCleanup(patcher.stop)

        self.addon_requests = []
        self.addon_answer = PLAN

        async def picks(request):
            self.addon_requests.append((dict(request.headers), await request.json()))
            return web.json_response(self.addon_answer)

        app = web.Application()
        app.router.add_post("/view/api/find-music/picks", picks)
        self.addon = TestServer(app, host="127.0.0.1")
        await self.addon.start_server()
        self.addAsyncCleanup(self.addon.close)
        patcher = patch.object(
            find_music, "ADDON_PICKS", str(self.addon.make_url("/view/api/find-music/picks"))
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        # HA's shared session resolves through zeroconf, which a networkless CI container lacks.
        session = ClientSession()
        self.addAsyncCleanup(session.close)
        patcher = patch.object(find_music, "async_get_clientsession", return_value=session)
        patcher.start()
        self.addCleanup(patcher.stop)

    async def call(self, service, data, context=None):
        return await self.hass.services.async_call(
            "podvoice",
            service,
            data,
            blocking=True,
            return_response=True,
            context=context or Context(user_id=self.viewer.id),
        )

    async def test_registered_and_refused_without_a_user(self):
        for name in ("music_search", "music_moods", "music_picks"):
            self.assertIn(name, self.hass.data["podvoice_panel_services"])
            with self.assertRaises(Unauthorized):
                await self.call(name, {"query": "x"} if name == "music_search" else {}, Context())
        self.assertEqual(self.calls, [])

    async def test_a_non_admin_searches_spotify_with_at_most_ten_rows_once(self):
        self.assertFalse(self.viewer.is_admin)
        result = await self.call("music_search", {"query": "  bon   iver "})
        self.assertEqual(
            result,
            {
                "ok": True,
                "kind": "track",
                "query": "bon iver",
                "items": [
                    {
                        "kind": "track",
                        "uri": TRACK,
                        "name": "Holocene",
                        "byline": "Bon Iver",
                        "artwork": "https://i.scdn.co/image/abc",
                    }
                ],
            },
        )
        await self.call("music_search", {"query": "Bon Iver"})
        self.assertEqual(
            self.calls,
            [("search_tracks", {"config_entry_id": ACCOUNT, "query": "bon iver", "limit": 10})],
        )

    async def test_a_theme_searches_its_playlists(self):
        moods = await self.call("music_moods", {})
        self.assertEqual([group["label"] for group in moods["groups"]], ["Stemning", "Humør"])
        self.assertEqual(
            moods["groups"][0]["themes"][0], {"id": "morning_acoustic", "title": "En rolig morgen"}
        )
        self.assertEqual(self.calls, [])
        result = await self.call("music_search", {"theme": "evening_jazz"})
        self.assertTrue(result["ok"])
        self.assertEqual(
            (result["kind"], result["query"], result["theme"]),
            ("playlist", "evening jazz", "evening_jazz"),
        )
        self.assertEqual(len(result["items"]), 3)
        self.assertEqual(self.calls[0][1]["limit"], 10)
        with self.assertRaises(vol.Invalid):
            await self.call("music_search", {"theme": "invented"})
        with self.assertRaises(vol.Invalid):
            await self.call("music_search", {"theme": "calm", "query": "x"})

    async def test_a_rate_limit_is_said_and_pauses_spotify_reads(self):
        self.limited = True
        self.assertEqual((await self.call("music_search", {"query": "a"}))["error"], "rate_limited")
        self.limited = False
        self.assertEqual((await self.call("music_search", {"query": "b"}))["error"], "rate_limited")
        self.assertEqual(len(self.calls), 1)

    def too_soon(self, times, answer):
        """PodConnect's own budget: the first calls are never sent, and it says how long they must wait."""
        left = [times]

        async def handler(call):
            if left[0]:
                left[0] -= 1
                too_soon = RuntimeError("rate limited (retry-after=1s, local budget)")
                too_soon.status, too_soon.retry_after, too_soon.local_budget = 429, 0.01, True
                raise HomeAssistantError("Spotify rate limited it; try again later") from too_soon
            return await answer(call)

        return handler

    async def test_podconnects_own_wait_is_not_spotifys(self):
        service = self.hass.services.async_services_internal()["podconnect"]["search_tracks"]
        self.hass.services.async_register(
            "podconnect",
            "search_tracks",
            self.too_soon(2, service.job.target),
            supports_response=SupportsResponse.ONLY,
        )
        found = await self.call("music_search", {"query": "a"})
        self.assertEqual(
            (found["ok"], len(found["items"])), (True, 1)
        )  # A moment later, by itself.
        self.assertNotIn("stale", found)

    async def test_podconnects_own_wait_never_pauses_find_musik(self):
        real = self.hass.services.async_services_internal()["podconnect"][
            "search_tracks"
        ].job.target
        self.hass.services.async_register(
            "podconnect",
            "search_tracks",
            self.too_soon(10_000, real),
            supports_response=SupportsResponse.ONLY,
        )
        with patch.object(find_music, "READ_BUDGET_S", 0.1):
            found = await self.call("music_search", {"query": "a"})
        self.assertEqual(found["error"], "rate_limited")
        self.hass.services.async_register(
            "podconnect", "search_tracks", real, supports_response=SupportsResponse.ONLY
        )
        self.assertTrue((await self.call("music_search", {"query": "b"}))["ok"])

    async def test_a_lost_login_is_what_every_list_says_and_whose_it_is(self):
        """An older PodConnect does not name the account (`account`), and may not say why at all."""
        reads = (
            ("music_search", {"query": "a"}),
            ("music_search", {"query": "a", "kind": "all"}),
            ("music_search", {"theme": "evening_jazz"}),
            ("music_recent", {}),
            ("music_playlists", {}),
            ("music_collection", {"uri": "spotify:playlist:" + "B" * 22, "offset": 0}),
            ("music_top_artists", {}),
            ("music_picks", {}),
            ("music_shelf", {"shelf": "top_tracks"}),
            ("music_shelf", {"shelf": "recently_played"}),
        )
        services = "search_tracks search_playlists recent_contexts get_user_playlists "
        services += "get_collection_tracks top_artists top_tracks recently_played"
        for account, told in (("Nora", {"login": "Nora"}), (None, {}), ("  ", {}), (7, {})):

            async def refuse(call, account=account):
                error = HomeAssistantError("Spotify login ended")
                error.translation_domain = "podconnect"
                error.translation_key = "spotify_login_needed"
                named = {} if account is None else {"account": account}
                error.translation_placeholders = {"outcome": "nothing_happened", **named}
                raise error

            for name in services.split():
                self.hass.services.async_register(
                    "podconnect", name, refuse, supports_response=SupportsResponse.ONLY
                )
            self.hass.services.async_register(
                "media_player", "search_media", refuse, supports_response=SupportsResponse.ONLY
            )
            speaker = patch.object(
                find_music.FindMusic, "_search_speaker", lambda *_: "media_player.x"
            )
            with speaker, patch.object(find_music, "PICKS_FAILED_TTL_S", -1.0):
                for service, data in reads:
                    with self.subTest(service=service, data=data, account=account):
                        answer = await self.call(service, data)
                        said = {k: v for k, v in answer.items() if k in ("ok", "error", "login")}
                        self.assertEqual(
                            said, {"ok": False, "error": "spotify_login_needed", **told}
                        )

    async def test_a_search_says_why_while_the_speaker_that_searches_is_away(self):
        """The chosen account's own speaker is unavailable once its login has ended: PodConnect is never reached."""

        async def refuse(call):
            error = HomeAssistantError("Spotify login ended")
            error.translation_domain = "podconnect"
            error.translation_key = "spotify_login_needed"
            error.translation_placeholders = {"outcome": "nothing_happened", "account": "Nora"}
            raise error

        async def silent(call):
            raise HomeAssistantError("did not match any entities")

        self.hass.services.async_register(
            "media_player", "search_media", silent, supports_response=SupportsResponse.ONLY
        )
        self.hass.states.async_set("media_player.x", "unavailable")
        speaker = patch.object(find_music.FindMusic, "_search_speaker", lambda *_: "media_player.x")
        speaker.start()
        self.addCleanup(speaker.stop)
        away = await self.call("music_search", {"query": "a", "kind": "all"})
        self.assertEqual(away["error"], "podconnect_unavailable")  # Nobody knows more.
        self.hass.services.async_register(
            "podconnect", "search_tracks", refuse, supports_response=SupportsResponse.ONLY
        )
        told = await self.call("music_search", {"query": "b", "kind": "all"})
        self.assertEqual((told["error"], told["login"]), ("spotify_login_needed", "Nora"))

    async def test_while_spotify_asks_us_to_wait_the_last_answers_stay_marked(self):
        # Every answer is already past its cache time when it is read again.
        for name in ("SEARCH_TTL_S", "PICKS_TTL_S"):
            patcher = patch.object(find_music, name, -1.0)
            patcher.start()
            self.addCleanup(patcher.stop)
        first = await self.call("music_search", {"query": "jazz"})
        self.assertTrue(first["ok"])
        picks = await self.call("music_picks", {"weather_entity": "weather.hjem"})
        self.assertTrue(picks["ok"])
        self.limited = True
        again = await self.call("music_search", {"query": "jazz"})
        self.assertEqual(
            (again["ok"], again["stale"], again["items"]), (True, "rate_limited", first["items"])
        )
        # A query that never got through says so, as before.
        other = await self.call("music_search", {"query": "never-read"})
        self.assertEqual(other["error"], "rate_limited")
        # The AI picks: the last shelves, marked (their searches are rate limited now).
        later = await self.call("music_picks", {"weather_entity": "weather.hjem"})
        self.assertEqual((later["ok"], later["stale"]), (True, "rate_limited"))
        self.assertEqual(
            [(s["id"], s["items"]) for s in later["shelves"]],
            [(s["id"], s["items"]) for s in picks["shelves"]],
        )
        self.assertNotIn("torsdag", str(later))

    async def test_ai_picks_are_real_playlists_with_the_addons_reasons(self):
        result = await self.call("music_picks", {"weather_entity": "weather.hjem"})
        self.assertTrue(result["ok"])
        self.assertEqual([shelf["id"] for shelf in result["shelves"]], ["ai_moment", "ai_season"])
        moment = result["shelves"][0]
        self.assertEqual(moment["why"], "Fordi det regner og det er torsdag aften.")
        self.assertEqual(len(moment["items"]), 6)
        self.assertTrue(all(item["kind"] == "playlist" for item in moment["items"]))
        headers, facts = self.addon_requests[0]
        self.assertEqual(headers.get("X-PodView-Request"), "1")
        self.assertEqual(set(facts), {"date", "hour", "weather", "artists"})
        self.assertEqual(facts["weather"], {"condition": "rainy", "temperature": 6.4})
        self.assertEqual(facts["artists"], ["Bon Iver"])
        searches = [data for name, data in self.calls if name == "search_playlists"]
        self.assertEqual({data["limit"] for data in searches}, {10})
        # Cached: a reopened panel asks neither the add-on nor Spotify again.
        await self.call("music_picks", {"weather_entity": "weather.hjem"})
        self.assertEqual(len(self.addon_requests), 1)
        self.assertEqual(len([c for c in self.calls if c[0] == "search_playlists"]), len(searches))

    async def test_picks_survive_restart_for_one_account_without_old_facts(self):
        fresh = await self.call("music_picks", {"weather_entity": "weather.hjem"})
        self.addon_answer = {"ok": False, "error": "ai_failed"}
        owner = find_music.FindMusic(self.hass)
        before = len(self.addon_requests)
        earlier = await owner.picks(None)
        self.assertEqual((earlier["ok"], earlier.get("stale")), (True, "ai_failed"))
        self.assertEqual(
            [s["items"] for s in earlier["shelves"]], [s["items"] for s in fresh["shelves"]]
        )
        self.assertNotIn("torsdag", str(earlier))
        self.assertNotIn("35 dage", str(earlier))
        self.assertEqual(await owner.picks(None), earlier)
        self.assertEqual(len(self.addon_requests), before + 1)
        with patch.object(find_music, "podconnect_account", return_value="other"):
            self.assertEqual((await owner.picks(None))["shelves"], [])
        with patch.object(find_music, "PICKS_MAX_AGE_S", 0):
            self.assertEqual((await find_music.FindMusic(self.hass).picks(None))["shelves"], [])

    async def test_partial_lookup_keeps_good_playlists_without_replacing_a_full_set(self):
        owner = find_music.FindMusic(self.hass)
        read = owner.search_items

        async def partial(account, kind, query):
            if query == "cozy acoustic":
                raise find_music._Unavailable("podconnect_unavailable")
            return await read(account, kind, query)

        with patch.object(owner, "search_items", side_effect=partial):
            first = await owner.picks(None)
        self.assertEqual((first["ok"], first.get("stale")), (True, "ai_failed"))
        self.assertEqual(len(first["shelves"][0]["items"]), 3)
        full = await self.call("music_picks", {})
        with patch.object(owner, "search_items", side_effect=partial):
            kept = await owner.picks("weather.hjem")
        self.assertEqual(kept["shelves"][0]["items"], full["shelves"][0]["items"])
        self.addon_answer = {"ok": False, "error": "ai_unavailable"}
        restarted = await find_music.FindMusic(self.hass).picks(None)
        self.assertEqual(restarted["shelves"][0]["items"], full["shelves"][0]["items"])

    async def test_restart_keeps_theme_names_and_safe_images_but_no_private_facts(self):
        self.addon_answer = {
            **PLAN,
            "shelves": [
                PLAN["shelves"][0],
                {"slot": "daypart", "title": "Køkkenhygge", "why": "Vejr", "queries": ["q1"]},
                {"slot": "season", "title": "Vinterro", "why": "Sæson", "queries": ["q2"]},
                {
                    "slot": "artist",
                    "title": "Fordi I hører Bon Iver",
                    "why": "Bon Iver",
                    "queries": ["q3"],
                },
            ],
        }
        owner = find_music.FindMusic(self.hass)
        fresh = await owner.picks(None)
        stored = await owner._picks_store.async_load()
        for private in ("Bon Iver", "torsdag", "Vejr", "Sæson", "queries"):
            self.assertNotIn(private, str(stored))
        stored["rows"]["ai_moment"]["items"][0]["artwork"] = "https://example.org/image"
        stored["rows"]["ai_moment"]["items"][1]["artwork"] = COVER["url"]
        await owner._picks_store.async_save(stored)
        self.addon_answer = {"ok": False, "error": "ai_failed"}
        earlier = await find_music.FindMusic(self.hass).picks(None)
        self.assertEqual(len(fresh["shelves"]), 4)
        self.assertEqual(
            [s["title"] for s in earlier["shelves"]],
            ["Tidligere forslag", "Køkkenhygge", "Vinterro", "Fra jeres musiksmag"],
        )
        self.assertIsNone(earlier["shelves"][0]["items"][0]["artwork"])
        self.assertEqual(earlier["shelves"][0]["items"][1]["artwork"], COVER["url"])

    async def test_shorter_plan_cannot_replace_the_last_full_set(self):
        full = await self.call("music_picks", {})
        self.addon_answer = {**PLAN, "shelves": PLAN["shelves"][:1]}
        later = await find_music.FindMusic(self.hass).picks(None)
        self.assertEqual(later.get("stale"), "ai_failed")
        self.assertEqual(
            [s["items"] for s in later["shelves"]], [s["items"] for s in full["shelves"]]
        )

    async def test_rate_limit_in_top_artists_skips_the_addon(self):
        owner = find_music.FindMusic(self.hass)

        async def limited(call):
            raise HomeAssistantError("Spotify rate limited")

        self.hass.services.async_register(
            "podconnect", "top_artists", limited, supports_response=SupportsResponse.ONLY
        )
        self.assertEqual((await owner.picks(None))["error"], "rate_limited")
        self.assertEqual(self.addon_requests, [])

    async def test_without_the_addon_ai_picks_say_so_and_search_still_works(self):
        await self.addon.close()
        result = await self.call("music_picks", {})
        self.assertEqual(result, {"ok": False, "error": "addon_unavailable", "shelves": []})
        self.assertTrue((await self.call("music_search", {"query": "jazz"}))["ok"])

    async def test_ai_unavailable_in_the_addon_is_passed_on(self):
        self.addon_answer = {"ok": False, "error": "ai_unavailable"}
        result = await self.call("music_picks", {})
        self.assertEqual(result, {"ok": False, "error": "ai_unavailable", "shelves": []})
        self.assertFalse(any(name == "search_playlists" for name, _ in self.calls))

    async def test_todays_spent_ai_allowance_in_the_addon_is_passed_on(self):
        self.addon_answer = {"ok": False, "error": "ai_spent_today"}
        result = await self.call("music_picks", {})
        self.assertEqual(result, {"ok": False, "error": "ai_spent_today", "shelves": []})

    async def test_the_months_spent_ai_allowance_in_the_addon_is_passed_on(self):
        self.addon_answer = {"ok": False, "error": "ai_spent_month"}
        result = await self.call("music_picks", {})
        self.assertEqual(result, {"ok": False, "error": "ai_spent_month", "shelves": []})

    def recent_reply(self, call, contexts):
        return {
            "ok": True,
            "schema": "podconnect.recent_contexts.v1",
            "config_entry_id": call.data["config_entry_id"],
            "owner_epoch": "epoch",
            "source": "spotify_web_api",
            "coverage": "recently_played_window",
            "limit": call.data["limit"],
            "contexts": contexts,
        }

    def register_recent(self, contexts):
        async def recent_contexts(call):
            self.calls.append(("recent_contexts", dict(call.data)))
            if self.limited:
                raise HomeAssistantError("Spotify rate limited recent contexts; try again later")
            return self.recent_reply(call, contexts)

        self.hass.services.async_register(
            "podconnect",
            "recent_contexts",
            recent_contexts,
            supports_response=SupportsResponse.ONLY,
        )

    async def test_continue_listening_is_the_recent_contexts_newest_first_each_once(self):
        album = "spotify:album:" + "B" * 22
        show = "spotify:show:" + "C" * 22
        self.register_recent(
            [
                {
                    "type": "album",
                    "uri": album,
                    "name": "Kind of Blue",
                    "artwork": COVER,
                    "last_played_at": "2026-11-28T19:02:11.123Z",
                },
                {"type": "playlist", "uri": playlist(1), "name": "Søndagsmorgen"},
                {"type": "show", "uri": show, "name": "Radiofortællinger"},
            ]
        )
        self.assertIn("music_recent", self.hass.data["podvoice_panel_services"])
        with self.assertRaises(Unauthorized):
            await self.call("music_recent", {}, Context())
        result = await self.call("music_recent", {})
        self.assertEqual(
            result["items"],
            [
                {
                    "kind": "album",
                    "uri": album,
                    "name": "Kind of Blue",
                    "byline": None,
                    "artwork": "https://i.scdn.co/image/abc",
                    "played_at": "2026-11-28T19:02:11.123Z",
                },
                {
                    "kind": "playlist",
                    "uri": playlist(1),
                    "name": "Søndagsmorgen",
                    "byline": None,
                    "artwork": None,
                    "played_at": None,
                },
                {
                    "kind": "show",
                    "uri": show,
                    "name": "Radiofortællinger",
                    "byline": None,
                    "artwork": None,
                    "played_at": None,
                },
            ],
        )
        self.assertTrue(result["ok"])
        self.assertNotIn("stale", result)
        self.assertEqual(
            self.calls, [("recent_contexts", {"config_entry_id": ACCOUNT, "limit": 10})]
        )
        # Cached: a reopened page does not read Spotify again.
        await self.call("music_recent", {})
        self.assertEqual(len(self.calls), 1)

    async def test_a_context_outside_the_closed_shape_makes_the_read_unreadable(self):
        self.register_recent([{"type": "album", "uri": playlist(1), "name": "Forkert"}])
        result = await self.call("music_recent", {})
        self.assertEqual(result, {"ok": False, "error": "unreadable", "items": []})

    async def test_a_rate_limit_keeps_the_last_shelves_marked_stale(self):
        self.register_recent([{"type": "playlist", "uri": playlist(1), "name": "Søndagsmorgen"}])
        clock = [1000.0]
        owner = find_music.FindMusic(self.hass, monotonic=lambda: clock[0])
        fresh = await owner.recent()
        theme = await owner.search({"theme": "evening_jazz"})
        picks = await owner.picks("weather.hjem")
        self.assertTrue(fresh["ok"] and theme["ok"] and picks["ok"])
        clock[0] += 4 * 3600
        self.limited = True
        later = await owner.recent()
        self.assertEqual(
            (later["ok"], later["stale"], later["items"]), (True, "rate_limited", fresh["items"])
        )
        # Paused: neither Spotify nor the add-on's model is asked again for picks it could not fill.
        asked = len(self.addon_requests)
        again = await owner.search({"theme": "evening_jazz"})
        self.assertEqual((again["stale"], again["items"]), ("rate_limited", theme["items"]))
        earlier = await owner.picks("weather.hjem")
        self.assertEqual(earlier["stale"], "rate_limited")
        self.assertEqual(
            [(s["id"], s["items"]) for s in earlier["shelves"]],
            [(s["id"], s["items"]) for s in picks["shelves"]],
        )
        self.assertNotIn("35 dage", str(earlier))
        self.assertEqual(len(self.addon_requests), asked)
        self.assertEqual((await owner.search({"query": "aldrig set"}))["items"], [])

    def register_collection(self, tracks, *, total, next_offset=None, override=None):
        async def get_collection_tracks(call):
            self.calls.append(("get_collection_tracks", dict(call.data)))
            if self.limited:
                raise HomeAssistantError("Spotify rate limited collection")
            return {
                "ok": True,
                "schema": "podconnect.collection_tracks.v1",
                "source": "spotify_web_api",
                "owner_epoch": "epoch",
                **call.data,
                "tracks": tracks,
                "total": total,
                "next_offset": next_offset,
                **(override or {}),
            }

        self.hass.services.async_register(
            "podconnect",
            "get_collection_tracks",
            get_collection_tracks,
            supports_response=SupportsResponse.ONLY,
        )

    async def test_collection_opens_without_playback_and_preserves_repeat_tracks_and_source_offsets(
        self,
    ):
        track = {
            "uri": TRACK,
            "name": "Holocene",
            "artist": "Bon Iver",
            "artwork": COVER,
            "extra": "private",
        }
        other = {"uri": "spotify:track:" + "B" * 22, "name": "Perth", "artist": "Bon Iver"}
        tracks = [track, {**other, "artwork": {"url": "https://example.org/private"}}, track]
        self.register_collection(tracks, total=23, next_offset=20)
        self.assertIn("music_collection", self.hass.data["podvoice_panel_services"])
        with self.assertRaises(Unauthorized):
            await self.call("music_collection", {"uri": playlist(1)}, Context())
        self.assertEqual(self.calls, [])
        data = {"uri": playlist(1)}
        first = await self.call("music_collection", data)
        item = {
            "kind": "track",
            "uri": TRACK,
            "name": "Holocene",
            "byline": "Bon Iver",
            "artwork": COVER["url"],
        }
        self.assertEqual(
            first,
            {
                "ok": True,
                "uri": playlist(1),
                "offset": 0,
                "items": [
                    item,
                    {**item, "uri": other["uri"], "name": "Perth", "artwork": None},
                    item,
                ],
                "total": 23,
                "next_offset": 20,
            },
        )
        self.assertEqual(await self.call("music_collection", {**data, "offset": 0}), first)
        self.assertEqual(
            self.calls,
            [
                (
                    "get_collection_tracks",
                    {"config_entry_id": ACCOUNT, "uri": playlist(1), "offset": 0, "limit": 20},
                )
            ],
        )

    async def test_collection_filtered_page_can_be_empty_and_next_album_page_can_end(self):
        changes = {}
        self.register_collection([], total=21, next_offset=20, override=changes)
        uri = "spotify:album:" + "A" * 22
        result = await self.call("music_collection", {"uri": uri})
        self.assertEqual((result["items"], result["next_offset"]), ([], 20))
        changes.update(
            next_offset=None, tracks=[{"uri": TRACK, "name": "Holocene", "artist": "Bon Iver"}]
        )
        last = await self.call("music_collection", {"uri": uri, "offset": 20})
        self.assertEqual(
            (last["offset"], last["items"][0]["uri"], last["next_offset"]), (20, TRACK, None)
        )
        self.assertEqual([data["offset"] for _, data in self.calls], [0, 20])

    async def test_collection_rejects_bad_requests_before_reading(self):
        for data in (
            {},
            {"uri": TRACK},
            {"uri": "spotify:artist:" + "x" * 22},
            {"uri": playlist(1) + "\n"},
            {"uri": playlist(1), "config_entry_id": ACCOUNT},
            {"uri": playlist(1), "limit": 5},
            *({"uri": playlist(1), "offset": offset} for offset in (-1, 10000, False, "1", 1.5)),
        ):
            with self.subTest(data=data), self.assertRaises(vol.Invalid):
                await self.call("music_collection", data)
        self.assertEqual(self.calls, [])

    async def test_collection_rejects_wrong_owner_unreadable_tracks_and_broken_page_cursors(self):
        changes = {}
        track = {"uri": TRACK, "name": "Holocene", "artist": "Bon Iver"}
        self.register_collection([track], total=23, next_offset=20, override=changes)
        for override in (
            {"config_entry_id": "other"},
            {"schema": "wrong"},
            {"source": "other"},
            {"uri": playlist(2)},
            {"offset": False},
            {"offset": 1},
            {"limit": 50},
            {"tracks": [{**track, "uri": playlist(1)}]},
            {"tracks": [track] * 21},
            {"total": 10001},
            {"total": 20},
            {"next_offset": None},
            {"next_offset": 0},
            {"next_offset": True},
            {"next_offset": 21},
        ):
            changes.clear()
            changes.update(override)
            with self.subTest(override=override):
                self.assertEqual(
                    (await self.call("music_collection", {"uri": playlist(1)}))["error"],
                    "unreadable",
                )

    async def test_collection_cache_is_account_scoped_and_respects_the_shared_rate_limit(self):
        data = {"uri": playlist(1)}
        self.assertEqual(
            (await self.call("music_collection", data))["error"], "podconnect_unavailable"
        )
        self.register_collection([], total=0)
        clock = [0.0]
        owner = find_music.FindMusic(self.hass, monotonic=lambda: clock[0])
        with patch.object(find_music, "podconnect_account", return_value=None):
            self.assertEqual(
                (await owner.collection(playlist(1), 0))["error"], "account_unavailable"
            )
        fresh = await owner.collection(playlist(1), 0)
        self.assertTrue(fresh["ok"])
        self.limited = True
        clock[0] += 3600
        self.assertEqual(await owner.collection(playlist(1), 0), {**fresh, "stale": "rate_limited"})
        with patch.object(find_music, "podconnect_account", return_value="other"):
            self.assertEqual((await owner.collection(playlist(1), 0))["error"], "rate_limited")
        self.assertEqual((await owner.search({"query": "Perth"}))["error"], "rate_limited")
        self.assertEqual(len(self.calls), 2)

    def register_context(self, answer):
        async def get_context(call):
            self.calls.append(("get_context", dict(call.data)))
            if self.limited:
                raise HomeAssistantError("Spotify rate limited context")
            if isinstance(answer, Exception):
                raise answer
            return answer

        self.hass.services.async_register(
            "podconnect", "get_context", get_context, supports_response=SupportsResponse.ONLY
        )

    @staticmethod
    def context(uri, **changes):
        item = {
            "uri": uri,
            "type": uri.split(":")[1],
            "name": "Fredagsbar",
            "byline": "Mor",
            "image": COVER["url"],
            **changes,
        }
        return {"ok": True, "item": item}

    async def test_the_queues_list_is_named_once_and_opening_its_page_costs_no_second_read(self):
        uri, track = playlist(1), {"uri": TRACK, "name": "Holocene", "artist": "Bon Iver"}
        self.register_context(self.context(uri))
        self.register_collection([track], total=1)
        with self.assertRaises(Unauthorized):
            await self.call("music_context", {"uri": uri}, Context())
        with self.assertRaises(vol.Invalid):
            await self.call("music_context", {"uri": TRACK})
        self.assertEqual(self.calls, [])
        result = await self.call("music_context", {"uri": uri})
        self.assertEqual(
            result,
            {
                "ok": True,
                "uri": uri,
                "kind": "playlist",
                "name": "Fredagsbar",
                "byline": None,
                "artwork": COVER["url"],
                "can_open": True,
            },
        )
        self.assertEqual(await self.call("music_context", {"uri": uri}), result)
        self.assertEqual(len((await self.call("music_collection", {"uri": uri}))["items"]), 1)
        self.assertEqual(
            sorted(name for name, _ in self.calls), ["get_collection_tracks", "get_context"]
        )

    @staticmethod
    def spotify_error(status):
        """PodConnect's failure as it raises it: the same words for every status, Spotify's own as the cause."""
        cause = Exception("spotify")
        cause.status = status
        error = HomeAssistantError("Spotify Web API collection failed")
        error.__cause__ = cause
        return error

    async def test_only_spotifys_own_no_means_that_a_list_cannot_be_opened(self):
        clock = [0.0]
        for index, (status, can_open, again) in enumerate(
            ((403, False, 0), (404, False, 0), (500, None, 1), (None, None, 1))
        ):
            uri, songs = playlist(index), []
            self.register_context(self.context(uri))

            async def tracks(call, status=status, songs=songs):
                songs.append(call.data["uri"])
                raise self.spotify_error(status)

            self.hass.services.async_register(
                "podconnect",
                "get_collection_tracks",
                tracks,
                supports_response=SupportsResponse.ONLY,
            )
            owner = find_music.FindMusic(self.hass, monotonic=lambda: clock[0])
            self.calls.clear()
            for _ in range(3):
                result = await owner.context(uri)
                self.assertEqual((result["name"], result["can_open"]), ("Fredagsbar", can_open))
            self.assertEqual(len(songs), 1)
            # Two minutes later only what nobody answered is asked for again; the name stays read once.
            clock[0] += 121
            await owner.context(uri)
            self.assertEqual((len(songs), len(self.calls)), (1 + again, 1))
            clock[0] += 901
            await owner.context(uri)
            self.assertEqual((len(songs), len(self.calls)), (2 + again, 2))

    async def test_a_list_with_no_songs_to_show_cannot_be_opened(self):
        self.register_context(self.context(playlist(1)))
        self.register_collection([], total=0)
        result = await self.call("music_context", {"uri": playlist(1)})
        self.assertEqual((result["name"], result["can_open"]), ("Fredagsbar", False))

    async def test_no_name_is_invented_for_the_queues_list(self):
        uri = "spotify:album:" + "E" * 22
        self.register_collection([], total=0)
        clock = [0.0]
        owner = find_music.FindMusic(self.hass, monotonic=lambda: clock[0])
        # An older PodConnect has no such service: nothing at all is read.
        self.assertEqual((await owner.context(uri))["error"], "podconnect_unavailable")
        self.assertEqual(self.calls, [])
        for answer in (
            self.spotify_error(404),
            {"ok": False},
            self.context(uri, name=" "),
            self.context(playlist(1)),
            self.context(uri, type="playlist"),
        ):
            clock[0] += 901
            self.calls.clear()
            self.register_context(answer)
            for _ in range(3):
                self.assertIsNone((await owner.context(uri))["name"])
            self.assertEqual([name for name, _ in self.calls].count("get_context"), 1)
        clock[0] += 901
        self.register_context(self.context(uri, image="https://example.org/private"))
        result = await owner.context(uri)
        self.assertEqual((result["byline"], result["artwork"]), ("Mor", None))

    async def test_the_lists_name_waits_for_spotify_and_belongs_to_one_profile(self):
        uri = playlist(1)
        self.register_context(self.context(uri))
        self.register_collection([], total=0)
        clock = [0.0]
        owner = find_music.FindMusic(self.hass, monotonic=lambda: clock[0])
        with patch.object(find_music, "account_key", return_value="mor"):
            self.assertEqual((await owner.context(uri))["name"], "Fredagsbar")
        self.limited = True
        clock[0] += 901
        await owner.search({"query": "Perth"})
        self.limited = False
        self.calls.clear()
        # The other profile does not see the name, the profile's own stays, and nobody is asked during the pause.
        for _ in range(3):
            result = await owner.context(uri)
            self.assertEqual((result["name"], result["can_open"]), (None, None))
            with patch.object(find_music, "account_key", return_value="mor"):
                self.assertEqual((await owner.context(uri))["name"], "Fredagsbar")
        self.assertEqual(self.calls, [])

    def register_playlists(self, playlists):
        async def get_user_playlists(call):
            self.calls.append(("get_user_playlists", dict(call.data)))
            if self.limited:
                raise HomeAssistantError("Spotify rate limited playlists; try again later")
            return {
                "ok": True,
                "schema": "podconnect.user_playlists.v1",
                "config_entry_id": call.data["config_entry_id"],
                "owner_epoch": "epoch",
                "source": "spotify_web_api",
                "coverage": "first_page",
                "limit": call.data["limit"],
                "returned_count": len(playlists),
                "source_has_more": False,
                "playlists": playlists,
            }

        self.hass.services.async_register(
            "podconnect",
            "get_user_playlists",
            get_user_playlists,
            supports_response=SupportsResponse.ONLY,
        )

    async def test_your_playlists_are_read_once_per_quarter_and_kept_while_spotify_waits(self):
        self.register_playlists(
            [
                {"uri": playlist(1), "name": "Fredagsbar", "artwork": COVER},
                {"uri": playlist(2), "name": "Søndagsmorgen"},
            ]
        )
        self.assertIn("music_playlists", self.hass.data["podvoice_panel_services"])
        with self.assertRaises(Unauthorized):
            await self.call("music_playlists", {}, Context())
        clock = [1000.0]
        owner = find_music.FindMusic(self.hass, monotonic=lambda: clock[0])
        fresh = await owner.playlists()
        self.assertEqual(
            fresh,
            {
                "ok": True,
                "items": [
                    {
                        "kind": "playlist",
                        "uri": playlist(1),
                        "name": "Fredagsbar",
                        "byline": None,
                        "artwork": "https://i.scdn.co/image/abc",
                    },
                    {
                        "kind": "playlist",
                        "uri": playlist(2),
                        "name": "Søndagsmorgen",
                        "byline": None,
                        "artwork": None,
                    },
                ],
            },
        )
        self.assertEqual(
            self.calls, [("get_user_playlists", {"config_entry_id": ACCOUNT, "limit": 20})]
        )
        # Within 15 minutes a reopened page reads nothing from Spotify.
        clock[0] += 14 * 60
        await owner.playlists()
        self.assertEqual(len(self.calls), 1)
        clock[0] += 2 * 60
        self.limited = True
        later = await owner.playlists()
        self.assertEqual(
            (later["ok"], later["stale"], later["items"]), (True, "rate_limited", fresh["items"])
        )

    async def test_without_podconnects_playlists_the_shelf_says_so(self):
        result = await self.call("music_playlists", {})
        self.assertEqual(result, {"ok": False, "error": "podconnect_unavailable", "items": []})

    async def test_the_moments_shelf_searches_its_ideas_in_order_until_it_has_ten(self):
        self.addon_answer = {
            **PLAN,
            "shelves": [
                {
                    **PLAN["shelves"][0],
                    "line": "Regnvejr og torsdag aften",
                    "queries": ["a", "b", "c", "d", "e", "evening jazz"],
                },
                PLAN["shelves"][1],
            ],
        }
        result = await self.call("music_picks", {"weather_entity": "weather.hjem"})
        moment = result["shelves"][0]
        self.assertEqual(moment["line"], "Regnvejr og torsdag aften")
        self.assertEqual(len(moment["items"]), 10)
        self.assertEqual(len({item["uri"] for item in moment["items"]}), 10)
        # Three playlists a search: four ideas fill the row, the fifth and sixth are never searched.
        asked = [data["query"] for name, data in self.calls if name == "search_playlists"]
        self.assertEqual(asked, ["a", "b", "c", "d", "jul"])
        # An older add-on without the short line: the long reason stands in its place.
        self.assertEqual(result["shelves"][1]["line"], "Fordi der er 35 dage til jul.")

    def answer_with(self, lists):
        """Spotify's playlists for each query, in its own order."""

        async def search_playlists(call):
            query = call.data["query"]
            self.calls.append(("search_playlists", dict(call.data)))
            return {
                "ok": True,
                "schema": "podconnect.search_playlists.v1",
                "config_entry_id": call.data["config_entry_id"],
                "source": "spotify_web_api",
                "query": query,
                "playlists": [
                    {"uri": playlist(f"{query}{i}".replace(" ", "")), "name": name}
                    for i, name in enumerate(lists.get(query, ()))
                ],
            }

        self.hass.services.async_register(
            "podconnect",
            "search_playlists",
            search_playlists,
            supports_response=SupportsResponse.ONLY,
        )

    async def test_the_moments_row_mixes_the_ideas_with_what_the_family_plays_first(self):
        self.answer_with(
            {
                "rainy jazz": [f"Rainy Jazz {i}" for i in range(10)],
                "indie folk": ["Indie Folk", "This Is Bon Iver", "Folk Mix", "Quiet Folk"],
                "dansk pop": ["Dansk Pop", "Ny Dansk Pop", "Fredagsbar"],
                "evening jazz": ["Evening Jazz", "Late Jazz"],
            }
        )
        queries = ["rainy jazz", "indie folk", "dansk pop", "evening jazz", "never asked"]
        self.addon_answer = {**PLAN, "shelves": [{**PLAN["shelves"][0], "queries": queries}]}
        owner = find_music.FindMusic(self.hass)
        # Already read for »Jeres musik«: the order costs no Spotify read of its own.
        saved = {"uri": playlist("danskpop2"), "name": "Fredagsbar"}
        owner._last[("playlists", ACCOUNT)] = [saved]
        result = await owner.picks(None)
        moment = result["shelves"][0]["items"]
        self.assertEqual(
            [(item["idea"], item["name"]) for item in moment],
            [
                (0, "Rainy Jazz 0"),
                (1, "This Is Bon Iver"),
                (2, "Fredagsbar"),
                (3, "Evening Jazz"),
                (0, "Rainy Jazz 1"),
                (1, "Indie Folk"),
                (2, "Dansk Pop"),
                (3, "Late Jazz"),
                (0, "Rainy Jazz 2"),
                (1, "Folk Mix"),
            ],
        )
        asked = [data["query"] for name, data in self.calls if name == "search_playlists"]
        self.assertEqual(asked, queries[:4])
        # A restart without AI still knows which of them belong together.
        self.addon_answer = {"ok": False, "error": "ai_failed"}
        earlier = await find_music.FindMusic(self.hass).picks(None)
        self.assertEqual(earlier["shelves"][0]["items"], moment)

    async def test_one_idea_alone_still_fills_the_moments_row(self):
        self.answer_with({"rainy jazz": [f"Rainy Jazz {i}" for i in range(10)]})
        self.addon_answer = {
            **PLAN,
            "shelves": [{**PLAN["shelves"][0], "queries": ["rainy jazz"]}],
        }
        result = await find_music.FindMusic(self.hass).picks(None)
        self.assertEqual(len(result["shelves"][0]["items"]), 10)

    async def test_the_mixed_search_is_one_spotify_search_shown_by_type_with_a_top_result(self):
        speaker = "media_player.podconnect_kokken"
        album = "spotify:album:" + "L" * 22
        artist = "spotify:artist:" + "x" * 22
        show = "spotify:show:" + "S" * 22
        asked = []

        async def search_media(call):
            asked.append(dict(call.data))
            rows = [
                {
                    "title": "Holocene — Bon Iver",
                    "media_content_id": TRACK,
                    "thumbnail": COVER["url"],
                },
                {"title": "Bon Iver", "media_content_id": artist, "thumbnail": None},
                {"title": "For Emma, Forever Ago", "media_content_id": album},
                {"title": "Bon Iver Radio", "media_content_id": playlist(1)},
                {
                    "title": "Bon Iver-podcasten",
                    "media_content_id": show,
                    "thumbnail": COVER["url"],
                },
                {"title": "Et afsnit", "media_content_id": "spotify:episode:" + "E" * 22},
            ]
            return {speaker: {"result": rows}}

        self.hass.services.async_register(
            "media_player", "search_media", search_media, supports_response=SupportsResponse.ONLY
        )
        patcher = patch.object(
            find_music.FindMusic, "_search_speaker", lambda self, account: speaker
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        result = await self.call("music_search", {"query": "Bon Iver", "kind": "all"})
        self.assertTrue(result["ok"])
        # The artist named as searched leads; each type its own row (a podcast is its show); an episode alone is not
        # shown.
        self.assertEqual(result["top"]["uri"], artist)
        self.assertEqual(
            result["tracks"],
            [
                {
                    "kind": "track",
                    "uri": TRACK,
                    "name": "Holocene",
                    "byline": "Bon Iver",
                    "artwork": "https://i.scdn.co/image/abc",
                }
            ],
        )
        self.assertEqual([item["uri"] for item in result["albums"]], [album])
        self.assertEqual([item["uri"] for item in result["playlists"]], [playlist(1)])
        self.assertEqual([item["kind"] for item in result["artists"]], ["artist"])
        self.assertEqual(
            result["shows"],
            [
                {
                    "kind": "show",
                    "uri": show,
                    "name": "Bon Iver-podcasten",
                    "byline": None,
                    "artwork": "https://i.scdn.co/image/abc",
                }
            ],
        )
        self.assertEqual(
            asked,
            [
                {
                    "entity_id": speaker,
                    "search_query": "Bon Iver",
                    "media_filter_classes": ["track", "playlist", "album", "artist", "podcast"],
                }
            ],
        )
        # Cached like every search: the same query again reads nothing.
        await self.call("music_search", {"query": "bon iver", "kind": "all"})
        self.assertEqual(len(asked), 1)

    async def test_without_a_searching_speaker_the_mixed_search_says_podconnect_is_away(self):
        patcher = patch.object(find_music.FindMusic, "_search_speaker", lambda self, account: None)
        patcher.start()
        self.addCleanup(patcher.stop)
        result = await self.call("music_search", {"query": "jazz", "kind": "all"})
        self.assertEqual((result["ok"], result["error"]), (False, "podconnect_unavailable"))

    async def test_the_top_artists_fill_most_played_from_one_read_shared_with_the_picks(self):
        self.assertIn("music_top_artists", self.hass.data["podvoice_panel_services"])
        with self.assertRaises(Unauthorized):
            await self.call("music_top_artists", {}, Context())
        result = await self.call("music_top_artists", {})
        self.assertEqual(
            result,
            {
                "ok": True,
                "items": [
                    {
                        "kind": "artist",
                        "uri": "spotify:artist:" + "x" * 22,
                        "name": "Bon Iver",
                        "byline": None,
                        "artwork": None,
                    }
                ],
            },
        )
        await self.call("music_picks", {"weather_entity": "weather.hjem"})
        self.assertEqual(len([c for c in self.calls if c[0] == "top_artists"]), 1)
        self.assertEqual(self.addon_requests[0][1]["artists"], ["Bon Iver"])

    async def test_one_persons_lists_are_never_shown_under_another_name(self):
        """Nora, then Emil, then Nora again on the same wall: PodConnect's entry stays, the Spotify login changes."""
        whose = ["nora"]
        names = {"nora": "Noras jazz", "emil": "Emils metal"}

        def rows():
            return [{"uri": playlist(1), "name": names[whose[0]]}]

        async def user_playlists(call):
            self.calls.append(("get_user_playlists", dict(call.data)))
            return {
                "ok": True,
                "schema": "podconnect.user_playlists.v1",
                "config_entry_id": ACCOUNT,
                "owner_epoch": whose[0],
                "source": "spotify_web_api",
                "coverage": "first_page",
                "limit": 20,
                "returned_count": 1,
                "source_has_more": False,
                "playlists": rows(),
            }

        self.hass.services.async_register(
            "podconnect",
            "get_user_playlists",
            user_playlists,
            supports_response=SupportsResponse.ONLY,
        )
        patcher = patch.object(find_music, "account_key", lambda hass, entry_id: whose[0])
        patcher.start()
        self.addCleanup(patcher.stop)
        owner = find_music.FindMusic(self.hass)
        mine = await owner.playlists()
        self.assertEqual([row["name"] for row in mine["items"]], ["Noras jazz"])
        picks = await owner.picks(None)
        whose[0] = "emil"
        self.assertEqual((await owner.playlists())["items"][0]["name"], "Emils metal")
        # Emil's request never gets Nora's saved plan, and names him only by PodConnect's opaque key.
        await owner.picks(None)
        self.assertEqual([body["account"] for _, body in self.addon_requests], ["nora", "emil"])
        # Spotify asks us to wait: Emil's own last list, never Nora's.
        self.limited = True
        self.addon_answer = {"ok": False, "error": "ai_failed"}
        self.assertEqual((await owner.playlists())["items"][0]["name"], "Emils metal")
        # Back on Nora's: at once, without a new read.
        whose[0], before = "nora", len(self.calls)
        self.assertEqual(await owner.playlists(), mine)
        self.assertEqual(await owner.picks(None), picks)
        self.assertEqual(len(self.calls), before)

    async def test_an_answer_that_arrives_after_the_switch_is_not_shown(self):
        whose = ["nora"]

        async def top_artists(call):
            whose[0] = "emil"  # The wall changed profile while Spotify answered.
            return {
                "ok": True,
                "schema": "podconnect.top_artists.v1",
                "config_entry_id": ACCOUNT,
                "artists": [{"uri": "spotify:artist:" + "x" * 22, "name": "Noras artist"}],
            }

        self.hass.services.async_register(
            "podconnect", "top_artists", top_artists, supports_response=SupportsResponse.ONLY
        )
        with patch.object(find_music, "account_key", lambda hass, entry_id: whose[0]):
            owner = find_music.FindMusic(self.hass)
            late = await owner.artists()
            self.assertNotIn("Noras artist", str(late))
            self.assertEqual((late["ok"], late["error"]), (False, "account_unavailable"))

    async def test_a_home_with_one_account_asks_the_addon_exactly_as_before(self):
        await self.call("music_picks", {"weather_entity": "weather.hjem"})
        self.assertEqual(set(self.addon_requests[0][1]), {"date", "hour", "weather", "artists"})


class PodConnectAccountTests(unittest.TestCase):
    def test_a_waiting_profile_is_never_taken_for_the_home(self):
        """The home's own entry reloads: the one entry left loaded is a profile that only keeps a login."""

        def entry(entry_id, state, active):
            return SimpleNamespace(
                entry_id=entry_id, state=state, runtime_data=SimpleNamespace(active=active)
            )

        entries = [
            entry("home", ConfigEntryState.SETUP_IN_PROGRESS, False),
            entry("nora", ConfigEntryState.LOADED, False),
        ]
        hass = SimpleNamespace(
            config_entries=SimpleNamespace(async_entries=lambda domain: list(entries))
        )
        self.assertIsNone(find_music.podconnect_account(hass))
        entries[0] = entry("home", ConfigEntryState.LOADED, True)
        self.assertEqual(find_music.podconnect_account(hass), "home")
