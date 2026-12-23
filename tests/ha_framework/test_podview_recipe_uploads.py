"""podvoice.recipe_uploads in the pinned HA cores, against an inert add-on on loopback."""

import unittest
from unittest.mock import patch

import ha_fixture as fixture
from aiohttp import ClientSession, web
from aiohttp.test_utils import TestServer
from homeassistant.core import Context
from homeassistant.exceptions import Unauthorized

CODE = "u" * 40
UPLOADS = {
    "uploads": [
        {
            "id": "a" * 64,
            "url": "https://example.org/boller",
            "title": "Boller",
            "status": "saved",
            "message": "Gemt",
            "receivedAt": 1700000000000,
            "updatedAt": 1700000001000,
            "private": "never relayed",
        }
    ],
    "shortcut": {"version": 2, "uploadCode": CODE, "outdated": None},
}


class RecipeUploadsFrameworkTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        # The integration is imported inside the test, after HA's own setup (never at the top level).
        from custom_components.podvoice import recipes_bridge

        await fixture.PodVoiceFramework.asyncSetUp(self)

        async def uploads(request):
            return web.json_response(UPLOADS)

        app = web.Application()
        app.router.add_get("/view/api/recipe-uploads", uploads)
        self.addon = TestServer(app, host="127.0.0.1")
        await self.addon.start_server()
        self.addAsyncCleanup(self.addon.close)
        for name, value in (
            ("ADDON_UPLOADS", str(self.addon.make_url("/view/api/recipe-uploads"))),
        ):
            patcher = patch.object(recipes_bridge, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        session = ClientSession()
        self.addAsyncCleanup(session.close)
        patcher = patch.object(recipes_bridge, "async_get_clientsession", return_value=session)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.hass.config.external_url = "https://hjem.example.org"

    async def uploads(self, context):
        return await self.hass.services.async_call(
            "podvoice", "recipe_uploads", {}, blocking=True, return_response=True, context=context
        )

    async def test_registered_with_the_panel_services_and_signed_in_only(self):
        self.assertTrue(self.hass.services.has_service("podvoice", "recipe_uploads"))
        self.assertIn("recipe_uploads", self.hass.data["podvoice_panel_services"])
        with self.assertRaises(Unauthorized):
            await self.uploads(Context())

    async def test_the_history_for_everyone_and_the_upload_code_for_administrators_only(self):
        viewer = await self.uploads(Context(user_id=self.viewer.id))
        self.assertTrue(viewer["ok"])
        self.assertEqual(
            viewer["uploads"],
            [{key: value for key, value in UPLOADS["uploads"][0].items() if key != "private"}],
        )
        self.assertEqual(
            viewer["shortcut"],
            {
                "version": 2,
                "outdated": False,
                "ready": False,
                "address": "https://hjem.example.org/api/podvoice/recipe-submissions",
                "external": True,
                "uploadCodeSet": True,
                "uploadCode": None,
            },
        )
        admin = await self.uploads(Context(user_id=self.admin.id))
        self.assertEqual(admin["shortcut"]["uploadCode"], CODE)
