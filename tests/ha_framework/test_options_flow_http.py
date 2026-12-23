"""Real HA HTTP options requests: PodView's panel settings, for administrators only.

Run inside the pinned HA image with no network, mounted read-only at /candidate.
No HA packages/classes/auth/request middleware are replaced or stubbed.
"""

import copy
import json
import unittest
from contextlib import AsyncExitStack
from pathlib import Path
from tempfile import TemporaryDirectory

import ha_fixture as fixture
from aiohttp import FormData
from aiohttp.test_utils import TestClient, TestServer
from homeassistant import auth, bootstrap, loader
from homeassistant.auth.const import GROUP_ID_ADMIN, GROUP_ID_USER
from homeassistant.components.config.config_entries import (
    OptionManagerFlowIndexView,
    OptionManagerFlowResourceView,
)
from homeassistant.components.file_upload import FileUploadView
from homeassistant.components.http import HomeAssistantHTTP
from homeassistant.config_entries import ConfigEntries
from homeassistant.const import __version__
from homeassistant.core import HomeAssistant

ROOT = Path(__file__).resolve().parents[2]
URL = "/api/config/config_entries/options/flow"
# A made-up house: the family's own plan is never in the repository.
HOUSE = {
    "schema_version": 1,
    "storeys": [
        {
            "name": "Dækket",
            "outline": [[0, 0], [4321, 0], [4321, 200], [0, 200]],
            "rooms": [{"name": "Styrehus", "outline": [[0, 0], [100, 0], [100, 200], [0, 200]]}],
            "stairs": [],
            "openings": [],
        }
    ],
}


class OptionsHTTPTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.assertIn(__version__, fixture.PINNED_VERSIONS)
        self.stack = AsyncExitStack()
        await self.stack.__aenter__()
        self.addAsyncCleanup(self.stack.aclose)
        temp = self.stack.enter_context(TemporaryDirectory())
        (Path(temp) / "custom_components").symlink_to(ROOT / "custom_components")
        self.hass = HomeAssistant(temp)
        self.stack.push_async_callback(self.hass.async_stop, force=True)
        self.hass.config.skip_pip = True
        loader.async_setup(self.hass)
        self.hass.config_entries = ConfigEntries(self.hass, {})
        self.assertTrue(await bootstrap.async_load_base_functionality(self.hass))
        self.hass.auth = await auth.auth_manager_from_config(self.hass, [], [])
        self.owner = await self.hass.auth.async_create_user(
            "Owner fixture", group_ids=[GROUP_ID_ADMIN]
        )
        self.admin = await self.hass.auth.async_create_user(
            "Admin fixture", group_ids=[GROUP_ID_ADMIN]
        )
        self.assertTrue(self.owner.is_owner)
        self.assertFalse(self.admin.is_owner)
        self.other = await self.hass.auth.async_create_user(
            "Other admin", group_ids=[GROUP_ID_ADMIN]
        )
        self.viewer = await self.hass.auth.async_create_user(
            "Viewer fixture", group_ids=[GROUP_ID_USER]
        )
        self.headers = {}
        for user in (self.admin, self.other, self.viewer):
            refresh = await self.hass.auth.async_create_refresh_token(
                user, client_id="http://localhost"
            )
            self.headers[user.id] = {
                "Authorization": "Bearer " + self.hass.auth.async_create_access_token(refresh)
            }
        from homeassistant.setup import async_setup_component

        self.assertTrue(
            await async_setup_component(
                self.hass,
                "podvoice",
                {
                    "podvoice": {
                        "endpoints": [
                            {
                                "endpoint": "configured-alpha",
                                "name": "Configured room label",
                                "kind": "voice_pe",
                                "identity": "02:00:00:00:00:01",
                            },
                            {
                                "endpoint": "talk",
                                "name": "Talk fixture",
                                "kind": "talk",
                                "identity": "inert-talk",
                            },
                        ]
                    }
                },
            )
        )
        await self.hass.async_block_till_done()
        self.entry = self.hass.config_entries.async_entries("podvoice")[0]
        self.original = copy.deepcopy(dict(self.entry.data))
        self.hass.config_entries.async_update_entry(self.entry, options={"retained": "unchanged"})
        self.hass.http = HomeAssistantHTTP(
            self.hass, None, None, None, ["127.0.0.1"], 0, [], "modern"
        )
        await self.hass.http.async_initialize(
            cors_origins=[],
            use_x_forwarded_for=False,
            login_threshold=-1,
            is_ban_enabled=False,
            use_x_frame_options=True,
        )
        self.hass.http.register_view(OptionManagerFlowIndexView(self.hass.config_entries.options))
        self.hass.http.register_view(
            OptionManagerFlowResourceView(self.hass.config_entries.options)
        )
        self.hass.http.register_view(FileUploadView)
        self.client = TestClient(TestServer(self.hass.http.app, host="127.0.0.1"))
        await self.client.start_server()
        self.stack.push_async_callback(self.client.close)

    async def request(self, path=URL, data=None, user=None, method="POST"):
        async with self.client.request(
            method, path, json=data, headers=self.headers[(user or self.admin).id]
        ) as response:
            return response.status, await response.json()

    async def open(self, user=None):
        """The options flow opens on PodView's panel settings (pairing and its profiles are gone)."""
        status, body = await self.request(data={"handler": self.entry.entry_id}, user=user)
        self.assertEqual(status, 200, body)
        return URL + "/" + body["flow_id"], body

    async def test_viewer_http_and_direct_no_request_context_cannot_start(self):
        # Real HA require_admin returns a plaintext 401 before the flow runs.
        # Keep the shared helper strict JSON for normal flow responses.
        async with self.client.post(
            URL,
            json={"handler": self.entry.entry_id},
            headers=self.headers[self.viewer.id],
        ) as response:
            self.assertEqual(response.status, 401)
            self.assertEqual(response.content_type, "text/plain")
            self.assertTrue((await response.text()).strip())
        result = await self.hass.config_entries.options.async_init(
            self.entry.entry_id, context={"user_id": self.admin.id}
        )
        self.assertEqual(result["reason"], "admin_required")

    async def test_podview_settings_are_stored_beside_existing_options(self):
        path, body = await self.open()
        self.assertEqual((body["type"], body["step_id"]), ("form", "podview"))
        fields = {field["name"]: field for field in body["data_schema"]}
        self.assertEqual(
            set(fields),
            {
                "weather_entity",
                "default_area",
                "idle_home_seconds",
                "photo_album_url",
                "house_plan",
            },
        )
        # Last, and never asked for: the form as it was is filled in and saved as before.
        self.assertEqual(body["data_schema"][-1]["name"], "house_plan")
        self.assertTrue(fields["house_plan"]["optional"])
        self.assertEqual(
            fields["house_plan"]["selector"]["file"]["accept"], ".json,application/json"
        )
        self.assertEqual(fields["photo_album_url"]["selector"]["text"]["type"], "url")
        self.assertEqual(fields["weather_entity"]["selector"]["entity"]["domain"], ["weather"])
        self.assertIn("area", fields["default_area"]["selector"])
        number = fields["idle_home_seconds"]["selector"]["number"]
        self.assertEqual((number["min"], number["max"], number["step"]), (0, 3600, 10))
        self.assertEqual(fields["idle_home_seconds"]["default"], 120)
        status, body = await self.request(
            path, {"weather_entity": "weather.home", "idle_home_seconds": 300}
        )
        self.assertEqual((status, body["type"]), (200, "create_entry"), body)
        self.assertEqual(
            dict(self.entry.options),
            {"retained": "unchanged", "weather_entity": "weather.home", "idle_home_seconds": 300},
        )
        self.assertEqual(dict(self.entry.data), self.original)
        # Clearing a selection removes the setting; other options stay.
        path, body = await self.open()
        status, body = await self.request(path, {"idle_home_seconds": 0})
        self.assertEqual((status, body["type"]), (200, "create_entry"), body)
        self.assertEqual(
            dict(self.entry.options), {"retained": "unchanged", "idle_home_seconds": 0}
        )

    async def test_the_shared_album_link_is_checked_and_an_old_one_refused_in_danish(self):
        path, _ = await self.open()
        old = "https://www.icloud.com/sharedalbum/#B0aGWZuqDGJjmgk"
        status, body = await self.request(path, {"idle_home_seconds": 120, "photo_album_url": old})
        self.assertEqual((status, body["type"]), (200, "form"), body)
        self.assertEqual(body["errors"], {"photo_album_url": "old_album_link"})
        status, body = await self.request(
            path, {"idle_home_seconds": 120, "photo_album_url": "https://example.com/album"}
        )
        self.assertEqual(body["errors"], {"photo_album_url": "invalid_album_link"})
        self.assertEqual(dict(self.entry.options), {"retained": "unchanged"})
        link = "https://photos.icloud.com/shared/album/0TestGuid0Abcdefghijk"
        status, body = await self.request(path, {"idle_home_seconds": 120, "photo_album_url": link})
        self.assertEqual((status, body["type"]), (200, "create_entry"), body)
        self.assertEqual(self.entry.options["photo_album_url"], link)
        # An empty link is no album: the option goes and Ro keeps its own photo.
        path, _ = await self.open()
        status, body = await self.request(path, {"idle_home_seconds": 120, "photo_album_url": ""})
        self.assertNotIn("photo_album_url", self.entry.options)
        translations = json.loads(
            (ROOT / "custom_components/podvoice/translations/da.json").read_text(encoding="utf-8")
        )
        self.assertIn("Kopiér link", translations["options"]["error"]["old_album_link"])

    async def upload(self, raw, name="hus.json"):
        """The file as Home Assistant's own form sends it, before the form itself is saved."""
        form = FormData()
        form.add_field("file", raw, filename=name, content_type="application/json")
        async with self.client.post(
            "/api/file_upload", data=form, headers=self.headers[self.admin.id]
        ) as response:
            self.assertEqual(response.status, 200)
            return (await response.json())["file_id"]

    async def save(self, **fields):
        path, opened = await self.open()
        status, body = await self.request(path, {"idle_home_seconds": 120, **fields})
        self.assertEqual(status, 200, body)
        return path, opened, body

    def stored(self):
        """What a restart would read back."""
        file = Path(self.hass.config.path(".storage", "podvoice.house"))
        return json.loads(file.read_text(encoding="utf-8"))["data"] if file.exists() else None

    async def test_the_house_plan_is_chosen_replaced_and_removed(self):
        logs = self.stack.enter_context(self.assertLogs(level="DEBUG"))
        _, opened, body = await self.save(house_plan=await self.upload(json.dumps(HOUSE)))
        self.assertEqual(body["type"], "create_entry", body)
        self.assertEqual(self.stored(), HOUSE)
        # Never among the settings: those are shown to every administrator and sent to the panel.
        self.assertEqual(
            dict(self.entry.options), {"retained": "unchanged", "idle_home_seconds": 120}
        )
        self.assertNotIn("remove_house_plan", [field["name"] for field in opened["data_schema"]])
        # Saving the form for something else leaves the plan alone.
        _, opened, _ = await self.save()
        self.assertEqual(
            [field["name"] for field in opened["data_schema"]][-2:],
            ["house_plan", "remove_house_plan"],
        )
        self.assertEqual(self.stored(), HOUSE)
        other = copy.deepcopy(HOUSE)
        other["storeys"][0]["rooms"][0]["name"] = "Lastrum"
        # A new file wins over the tick.
        await self.save(house_plan=await self.upload(json.dumps(other)), remove_house_plan=True)
        self.assertEqual(self.stored(), other)
        await self.save(remove_house_plan=False)
        self.assertEqual(self.stored(), other)
        await self.save(remove_house_plan=True)
        self.assertIsNone(self.stored())
        # The uploads themselves are gone, and nothing of the plan reached the log.
        self.assertEqual(self.hass.data["file_upload"].files, {})
        said = "\n".join(record.getMessage() for record in logs.records)
        for secret in ("Styrehus", "Lastrum", "4321"):
            self.assertNotIn(secret, said)

    async def test_a_wrong_house_file_is_told_and_changes_nothing(self):
        await self.save(house_plan=await self.upload(json.dumps(HOUSE)))
        for raw, error in (
            ("hej", "house_unreadable"),
            (json.dumps({**HOUSE, "schema_version": 9}), "house_version"),
            (json.dumps({**HOUSE, "storeys": []}), "house_invalid"),
            (" " * 70_000, "house_too_large"),
        ):
            path, _, body = await self.save(
                house_plan=await self.upload(raw), photo_album_url="", weather_entity="weather.home"
            )
            self.assertEqual((body["type"], body["errors"]), ("form", {"house_plan": error}))
            self.assertEqual(self.stored(), HOUSE)
            self.assertNotIn("weather_entity", self.entry.options)
            # What else was filled in stands, and the form can be saved without the file.
            fields = {field["name"]: field for field in body["data_schema"]}
            self.assertEqual(
                fields["weather_entity"]["description"]["suggested_value"], "weather.home"
            )
            self.assertNotIn("description", fields["house_plan"])
        _, body = await self.request(path, {"idle_home_seconds": 120})
        self.assertEqual(body["type"], "create_entry")
        self.assertEqual(self.stored(), HOUSE)
        # An upload that is not there (Home Assistant restarted under the form).
        _, _, body = await self.save(house_plan="0" * 32)
        self.assertEqual(body["errors"], {"house_plan": "house_unreadable"})

    async def test_a_chosen_house_file_waits_while_the_album_link_is_corrected(self):
        path, _, body = await self.save(
            house_plan=await self.upload(json.dumps(HOUSE)), photo_album_url="https://example.com/a"
        )
        self.assertEqual(body["errors"], {"photo_album_url": "invalid_album_link"})
        self.assertIsNone(self.stored())
        kept = next(field for field in body["data_schema"] if field["name"] == "house_plan")
        chosen = kept["description"]["suggested_value"]
        _, body = await self.request(path, {"idle_home_seconds": 120, "house_plan": chosen})
        self.assertEqual(body["type"], "create_entry")
        self.assertEqual(self.stored(), HOUSE)

    async def test_podview_settings_refused_for_viewer_and_other_admin(self):
        async with self.client.post(
            URL, json={"handler": self.entry.entry_id}, headers=self.headers[self.viewer.id]
        ) as response:
            self.assertEqual(response.status, 401)
        path, body = await self.open()
        self.assertEqual(body["step_id"], "podview")
        _, body = await self.request(path, {"idle_home_seconds": 600}, user=self.other)
        self.assertEqual(body["reason"], "admin_required")
        self.assertEqual(dict(self.entry.options), {"retained": "unchanged"})


if __name__ == "__main__":
    unittest.main()
