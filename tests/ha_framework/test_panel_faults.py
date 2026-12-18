"""PodView incidents through the actual panel websocket and private HA storage."""

import time
import unittest
from unittest.mock import patch

import test_podview_panel_ws as ws_fixture
from homeassistant.helpers.storage import Store

WRITE = "podvoice/panel_faults"
READ = "podvoice/panel_fault_summary"
ROW = {"screen": "find", "action": "start", "code": "unknown", "count": 2, "max_ms": 1000}


class FaultTests(unittest.IsolatedAsyncioTestCase):
    panel_config = ws_fixture.PanelWebsocketTests.panel_config
    connect = ws_fixture.PanelWebsocketTests.connect
    send = ws_fixture.PanelWebsocketTests.send
    receive = ws_fixture.PanelWebsocketTests.receive
    call = ws_fixture.PanelWebsocketTests.call
    asyncSetUp = ws_fixture.PanelWebsocketTests.asyncSetUp

    def message(self, number=1):
        return {
            "type": WRITE,
            "batch": f"{number:032x}",
            "bundle": self.digest,
            "at": int(time.time()),
            "rows": [ROW],
        }

    async def test_panel_writes_but_only_admin_reads_and_retries_do_not_inflate_counts(self):
        msg = self.message()
        self.assertEqual((await self.call(**msg))["result"], {"stored": True})
        self.assertEqual((await self.call(type=READ))["error"]["code"], "unauthorized")
        saved = await Store(self.hass, 1, "podvoice.panel_faults").async_load()
        self.assertTrue(saved)
        self.assertNotIn(self.viewer.id, str(saved))
        # Send another batch at the same time as a retry of the original.
        await self.send(**msg)
        await self.send(**self.message(2))
        for _ in range(2):
            self.assertEqual((await self.receive())["result"], {"stored": True})
        admin = await self.connect(self.admin)
        await admin.send_json({"id": 1, "type": READ})
        groups = (await admin.receive_json(timeout=3))["result"]["groups"]
        self.assertEqual([g["count"] for g in groups], [4])

    async def test_no_ack_on_failed_or_unconfirmed_write_and_no_stale_summary(self):
        msg = self.message()
        with patch.object(Store, "async_save", return_value=None):
            self.assertEqual((await self.call(**msg))["result"], {"stored": False})
        with patch.object(Store, "async_save", side_effect=OSError):
            self.assertEqual((await self.call(**msg))["result"], {"stored": False})
        self.assertEqual((await self.call(**msg))["result"], {"stored": True})
        admin = await self.connect(self.admin)
        with patch.object(Store, "async_load", side_effect=OSError):
            await admin.send_json({"id": 1, "type": READ})
            self.assertFalse((await admin.receive_json(timeout=3))["success"])
        await admin.send_json({"id": 2, "type": READ})
        groups = (await admin.receive_json(timeout=3))["result"]["groups"]
        self.assertEqual([g["count"] for g in groups], [2])

    async def test_unknown_fields_or_too_many_rows_are_never_saved(self):
        for invalid in (
            {"rows": [{**ROW, "detail": "private"}]},
            {"rows": [ROW] * 33},
            {"rows": [{**ROW, "code": "private"}]},
            {"rows": "private"},
            {"detail": "private"},
            {"batch": None},
        ):
            response = await self.call(**{**self.message(), **invalid})
            self.assertEqual(response["result"], {"stored": False})
        self.assertIsNone(await Store(self.hass, 1, "podvoice.panel_faults").async_load())

    async def test_summary_expires_old_data_even_if_the_disk_is_read_only(self):
        from custom_components.podvoice import panel_faults

        msg = self.message()
        self.assertTrue((await self.call(**msg))["result"]["stored"])
        admin = await self.connect(self.admin)
        with patch.object(panel_faults, "time", return_value=msg["at"] + 15 * 86400):
            with patch.object(Store, "async_save", side_effect=OSError):
                await admin.send_json({"id": 1, "type": READ})
                self.assertEqual((await admin.receive_json(timeout=3))["result"]["groups"], [])
            await admin.send_json({"id": 2, "type": READ})
            self.assertEqual((await admin.receive_json(timeout=3))["result"]["groups"], [])
        data = await Store(self.hass, 1, "podvoice.panel_faults").async_load()
        self.assertFalse(data.get("buckets"))
        self.assertFalse(data.get("receipts"))

    async def test_worker_stall_without_tap_labels_or_raw_payloads(self):
        from custom_components.podvoice import panel_ws

        refresh = await self.hass.auth.async_create_refresh_token(
            self.viewer, client_id="http://localhost"
        )
        token = self.hass.auth.async_create_access_token(refresh)
        crumb = {"bundle": self.digest, "screen": "find", "tap": "sensitive-title"}
        with self.assertLogs("custom_components.podvoice.panel", level="INFO") as logs:
            for kind in ("stall", "recovered", "died"):
                response = await self.client.post(
                    "/api/podvoice/panel_stall",
                    headers={"Authorization": f"Bearer {token}"},
                    json={"kind": kind, "gapMs": 6300, "crumb": crumb, "payload": "sensitive-data"},
                )
                self.assertEqual(response.status, 200)
                self.assertTrue((await response.json())["logged"])
        admin = await self.connect(self.admin)
        await admin.send_json({"id": 1, "type": READ})
        report = (await admin.receive_json(timeout=3))["result"]
        self.assertEqual(len(report["groups"]), 1)
        group = report["groups"][0]
        self.assertEqual(
            (group["screen"], group["action"], group["code"]), ("find", "page", "stall")
        )
        self.assertEqual((group["count"], group["max_ms"], group["recovered"]), (1, 6300, 1))
        saved = await Store(self.hass, 1, "podvoice.panel_faults").async_load()
        self.assertNotIn("crumb", str(saved))
        for record in (saved, report, logs.output, panel_ws.panel_health(self.hass).stalls):
            self.assertNotIn("sensitive-", str(record))

    async def test_a_burst_is_limited_per_user_and_the_batch_can_be_retried(self):
        from custom_components.podvoice import panel_faults

        with patch.object(panel_faults, "monotonic", return_value=0):
            for n in range(1, 13):
                self.assertEqual((await self.call(**self.message(n)))["result"], {"stored": True})
            msg = self.message(13)
            self.assertEqual((await self.call(**msg))["result"], {"stored": False})
            second = await self.connect(self.viewer)
            await second.send_json({"id": 1, **msg})
            self.assertFalse((await second.receive_json(timeout=3))["result"]["stored"])
            admin = await self.connect(self.admin)
            await admin.send_json({"id": 1, **self.message(14)})
            self.assertTrue((await admin.receive_json(timeout=3))["result"]["stored"])
        with patch.object(panel_faults, "monotonic", return_value=61):
            self.assertTrue((await self.call(**msg))["result"]["stored"])

    async def test_device_fault_records_only_transitions_and_never_identifiers(self):
        from custom_components.podvoice.panel_faults import record_device_fault

        record_device_fault(self.hass, "private token")
        record_device_fault(self.hass, "dim_restore_failed", bundle="private")
        record_device_fault(self.hass, "dim_unconfirmed", active=False)
        for _ in range(60):
            record_device_fault(self.hass, "dim_unconfirmed")
        record_device_fault(self.hass, "dim_unconfirmed", active=False)
        record_device_fault(self.hass, "dim_unconfirmed", active=False)
        await self.hass.async_block_till_done()
        admin = await self.connect(self.admin)
        await admin.send_json({"id": 1, "type": READ})
        groups = (await admin.receive_json(timeout=3))["result"]["groups"]
        self.assertEqual(len(groups), 1)
        self.assertEqual(groups[0]["action"], "dim_unconfirmed")
        self.assertEqual(groups[0]["count"], 1)
        self.assertEqual(groups[0]["recovered"], 1)
        self.assertEqual(groups[0]["bundle"], self.digest)

    async def test_admin_reads_both_owners_without_recounting_or_assuming_empty_when_addon_down(
        self,
    ):
        from custom_components.podvoice import panel_faults

        admin = await self.connect(self.admin)
        now = int(time.time())
        voice = {
            "rows": [
                [
                    now // 900,
                    "2.1.153",
                    "voice_music_start",
                    "rejected",
                    "setup",
                    "unavailable",
                    3,
                    now,
                    now,
                ]
            ],
            "limited": False,
        }
        with patch.object(panel_faults, "_read_voice", side_effect=[voice, voice, None]) as reader:
            self.assertEqual((await self.call(type=READ))["error"]["code"], "unauthorized")
            reader.assert_not_called()
            self.assertTrue((await self.call(**self.message()))["result"]["stored"])
            for index in (1, 2):
                await admin.send_json({"id": index, "type": READ})
                result = (await admin.receive_json(timeout=3))["result"]
                assert result["voice_status"] == "ok"
                assert {g["action"]: g["count"] for g in result["groups"]} == {
                    "voice_music_start": 3,
                    "start": 2,
                }
            await admin.send_json({"id": 3, "type": READ})
            result = (await admin.receive_json(timeout=3))["result"]
            assert result["voice_status"] == "unavailable"
            assert [g["action"] for g in result["groups"]] == ["start"]
