"""podvoice.recipe_delete in the pinned HA cores, against an inert add-on on loopback."""

import unittest
from unittest.mock import patch

import ha_fixture as fixture
import voluptuous as vol
from aiohttp import ClientSession, web
from aiohttp.test_utils import TestServer
from homeassistant.core import Context
from homeassistant.exceptions import Unauthorized

URL = "https://example.org/burgerboller"


class RecipeDeleteFrameworkTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        # The integration is imported inside the test, after HA's own setup (never at the top level).
        from custom_components.podvoice import recipes_bridge

        await fixture.PodVoiceFramework.asyncSetUp(self)
        self.seen = []

        async def delete(request):
            self.seen.append((await request.json(), request.headers.get("X-PodView-Request")))
            return web.json_response({"ok": True})

        app = web.Application()
        app.router.add_post("/view/api/recipes/delete", delete)
        self.addon = TestServer(app, host="127.0.0.1")
        await self.addon.start_server()
        self.addAsyncCleanup(self.addon.close)
        patcher = patch.object(
            recipes_bridge, "ADDON_DELETE", str(self.addon.make_url("/view/api/recipes/delete"))
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        session = ClientSession()
        self.addAsyncCleanup(session.close)
        patcher = patch.object(recipes_bridge, "async_get_clientsession", return_value=session)
        patcher.start()
        self.addCleanup(patcher.stop)

    async def delete(self, context, **data):
        return await self.hass.services.async_call(
            "podvoice", "recipe_delete", data, blocking=True, return_response=True, context=context
        )

    async def test_registered_with_the_panel_services_and_signed_in_only(self):
        self.assertTrue(self.hass.services.has_service("podvoice", "recipe_delete"))
        self.assertIn("recipe_delete", self.hass.data["podvoice_panel_services"])
        with self.assertRaises(Unauthorized):
            await self.delete(Context(), url=URL)
        self.assertEqual(self.seen, [])

    async def test_a_signed_in_user_deletes_one_recipe_by_its_link(self):
        self.assertEqual(await self.delete(Context(user_id=self.viewer.id), url=URL), {"ok": True})
        self.assertEqual(self.seen, [({"url": URL}, "1")])

    async def test_the_call_names_exactly_one_link(self):
        for data in ({}, {"url": ""}, {"url": URL, "all": True}):
            with self.assertRaises(vol.Invalid):
                await self.delete(Context(user_id=self.viewer.id), **data)
        self.assertEqual(self.seen, [])
