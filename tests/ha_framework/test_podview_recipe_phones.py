"""An iPhone's way into Opskrifter in the pinned HA cores: scan, connect, send, over HA's own HTTP and websocket."""

import json
import unittest
from unittest.mock import patch

import test_podview_panel as panel_fixture
import test_podview_panel_ws as ws_fixture
from aiohttp import ClientSession, web
from aiohttp.test_utils import TestClient, TestServer

CODE = "u" * 40
SIGNED = b"AEA1 a signed shortcut"
RECEIPT = {"id": "a" * 64, "status": "saved", "message": "Gemt: Boller", "title": "Boller"}


class RecipePhonesFrameworkTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        # Imported after HA's own setup, as the other framework tests do.
        await panel_fixture.PodViewPanelTests.asyncSetUp(self)
        from custom_components.podvoice import (
            recipe_phones,
            recipe_upload,
            recipes_bridge,
        )

        self.phones = recipe_phones
        self.hass.data[recipes_bridge.SHORTCUT_KEY] = SIGNED

        async def uploads(request):
            return web.json_response(
                {
                    "uploads": [],
                    "shortcut": {"version": 4, "uploadCode": CODE, "outdated": None},
                }
            )

        async def submit(request):
            known = request.headers["Authorization"] == f"Bearer {CODE}"
            answer = RECEIPT if known else {"message": "Forkert uploadkode."}
            return web.json_response(answer, status=200 if known else 403)

        app = web.Application()
        app.router.add_get("/uploads", uploads)
        app.router.add_post("/submissions", submit)
        addon = TestServer(app, host="127.0.0.1")
        await addon.start_server()
        self.addAsyncCleanup(addon.close)
        session = ClientSession()
        self.addAsyncCleanup(session.close)
        for module, name, value in (
            (recipes_bridge, "ADDON_UPLOADS", str(addon.make_url("/uploads"))),
            (recipes_bridge, "async_get_clientsession", lambda hass: session),
            (recipe_upload, "_ADDON", str(addon.make_url("")).rstrip("/")),
            (recipe_upload, "async_get_clientsession", lambda hass: session),
        ):
            patcher = patch.object(module, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.hass.config.external_url = "https://hjem.example.org"
        self.client = TestClient(TestServer(self.hass.http.app, host="127.0.0.1"))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    connect = ws_fixture.PanelWebsocketTests.connect

    async def test_scan_connect_and_send_without_a_login_on_the_iphone(self):
        wall = await self.connect(self.viewer)
        await wall.send_json({"id": 1, "type": "podvoice/recipe_phones_subscribe"})
        self.assertTrue((await wall.receive_json())["success"])
        self.assertEqual((await wall.receive_json())["event"], {"event": "phones", "phones": []})
        # Only an administrator gets the code.
        await wall.send_json({"id": 2, "type": "podvoice/recipe_setup_link"})
        self.assertEqual((await wall.receive_json())["error"]["code"], "unauthorized")
        admin = await self.connect(self.admin)
        await admin.send_json({"id": 1, "type": "podvoice/recipe_setup_link"})
        path = (await admin.receive_json())["result"]["path"]

        scan = await self.client.get(path, allow_redirects=False)
        self.assertEqual(scan.status, 303)
        visit = scan.headers["Location"]
        self.assertEqual((await wall.receive_json())["event"], {"event": "scanned"})
        page = await self.client.get(visit)
        self.assertEqual(page.status, 200)
        text = await page.text()
        shortcut = visit + "/genvej/Gem%20i%20PodView.shortcut"
        self.assertIn(f'href="{shortcut}"', text)
        file = await self.client.get(shortcut)
        self.assertEqual((file.status, await file.read()), (200, SIGNED))
        self.assertEqual(file.content_disposition.type, "attachment")
        self.assertEqual(file.content_disposition.filename, "Gem i PodView.shortcut")
        self.assertNotIn(CODE, text)
        self.assertNotIn("hjem.example.org", text)

        answer = await self.client.post(visit, json={"phone": "Mors iPhone", "shortcut": "4"})
        self.assertEqual(answer.status, 200)
        kept = json.loads((await answer.json())["keep"])
        self.assertEqual(kept["code"], CODE)
        self.assertEqual(
            kept["address"], "https://hjem.example.org/api/podvoice/recipe-submissions"
        )
        self.assertEqual(
            (await wall.receive_json())["event"],
            {"event": "connected", "phones": ["Mors iPhone"]},
        )
        state = await self.client.get(visit + "/state")
        self.assertEqual(await state.json(), {"connected": True})

        for code, status in (("z" * 40, 403), (CODE, 200)):
            sent = await self.client.post(
                "/api/podvoice/recipe-submissions",
                json={"url": "https://example.org/boller", "shortcut": "4"},
                headers={"Authorization": f"Bearer {code}", "X-PodView-Shortcut": "4"},
            )
            self.assertEqual(sent.status, status)
        # The stranger's code made no sound; the iPhone's own recipe did.
        self.assertEqual(
            (await wall.receive_json())["event"], {"event": "receipt", "id": RECEIPT["id"]}
        )

        # Kept in HA's storage without the code, and read again after a restart.
        self.hass.data.pop(self.phones._KEY)
        again = self.phones.recipe_phones(self.hass)
        self.assertEqual(await again.names(CODE), ["Mors iPhone"])
        self.assertEqual(await again.names("n" * 40), [])


if __name__ == "__main__":
    unittest.main()
