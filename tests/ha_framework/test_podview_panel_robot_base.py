"""The panel's dock actions and Forstyr ikke in the pinned HA cores: HA's own dock switches (the dock device found by
the robot's identifier, as HA 2026.11 registers it without a via link) and the robot's DND switch and times, set by
a signed-in viewer from the state they saw, sent once."""

import unittest

import ha_fixture as fixture
import voluptuous as vol
from homeassistant.core import Context
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er

FEATURES = 4 | 8 | 16 | 256 | 8192


class PodViewRobotBaseTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        await fixture.PodVoiceFramework.asyncSetUp(self)
        self.entry = self.hass.config_entries.async_entries("podvoice")[0]
        self.calls = []

        async def record(call):
            self.calls.append((call.domain, call.service, dict(call.data)))

        for service in ("turn_on", "turn_off"):
            self.hass.services.async_register("switch", service, record)
        self.hass.services.async_register("time", "set_value", record)
        self.hass.services.async_register("vacuum", "send_command", record)
        self.viewer_context = Context(user_id=self.viewer.id)

    async def call(self, service, context=None, **data):
        return await self.hass.services.async_call(
            "podvoice",
            service,
            data,
            blocking=True,
            return_response=True,
            context=context or self.viewer_context,
        )

    def add_robot(self, state="docked"):
        devices = dr.async_get(self.hass)
        robot = devices.async_get_or_create(
            config_entry_id=self.entry.entry_id,
            identifiers={("podvoice_test", "DUID")},
            name="Qrevo",
        )
        dock = devices.async_get_or_create(
            config_entry_id=self.entry.entry_id,
            identifiers={("podvoice_test", "DUID_dock")},
            name="Qrevo Dock",
        )
        registry = er.async_get(self.hass)
        registry.async_get_or_create(
            "vacuum", "podvoice_test", "duid", device_id=robot.id, suggested_object_id="qrevo"
        )
        for domain, key, device, object_id in (
            ("sensor", "dock_error", dock, "qrevo_dock_error"),
            ("switch", "dust_emptying", dock, "qrevo_dock_dust_emptying"),
            ("switch", "mop_washing", dock, "qrevo_dock_mop_washing"),
            ("switch", "dnd_switch", robot, "qrevo_forstyr_ikke"),
            ("time", "dnd_start_time", robot, "qrevo_dnd_begin"),
            ("time", "dnd_end_time", robot, "qrevo_dnd_end"),
        ):
            registry.async_get_or_create(
                domain,
                "podvoice_test",
                f"{key}_duid",
                device_id=device.id,
                suggested_object_id=object_id,
                translation_key=key,
            )
        self.hass.states.async_set(
            "vacuum.qrevo", state, {"supported_features": FEATURES, "friendly_name": "Qrevo"}
        )
        for entity_id, value in (
            ("sensor.qrevo_dock_error", "ok"),
            ("switch.qrevo_dock_dust_emptying", "off"),
            ("switch.qrevo_dock_mop_washing", "off"),
            ("switch.qrevo_forstyr_ikke", "on"),
            ("time.qrevo_dnd_begin", "22:00:00"),
            ("time.qrevo_dnd_end", "08:00:00"),
        ):
            self.hass.states.async_set(entity_id, value)

    async def test_viewer_reads_the_dock_actions_and_dnd_entities(self):
        self.add_robot()
        [robot] = (await self.call("robot_panel_state"))["robots"]
        # This dock has no drying: only the actions HA made a switch for.
        self.assertEqual(
            robot["dock"],
            [
                {"key": "empty", "entityId": "switch.qrevo_dock_dust_emptying"},
                {"key": "wash", "entityId": "switch.qrevo_dock_mop_washing"},
            ],
        )
        self.assertEqual(robot["dockActions"], ["empty_start", "wash_start"])
        self.assertEqual(
            robot["dnd"],
            {
                "enabled": "switch.qrevo_forstyr_ikke",
                "start": "time.qrevo_dnd_begin",
                "end": "time.qrevo_dnd_end",
            },
        )
        self.assertTrue(any(row["key"] == "dock_error" for row in robot["telemetry"]))

    async def test_dock_action_turns_has_switch_on_once_and_never_for_anonymous(self):
        self.add_robot()
        with self.assertRaises(Unauthorized):
            await self.call(
                "robot_dock",
                Context(),
                entity_id="vacuum.qrevo",
                operation="empty_start",
                expected_state="docked",
            )
        answer = await self.call(
            "robot_dock", entity_id="vacuum.qrevo", operation="empty_start", expected_state="docked"
        )
        self.assertEqual(answer, {"outcome": "accepted"})
        self.assertEqual(
            self.calls, [("switch", "turn_on", {"entity_id": "switch.qrevo_dock_dust_emptying"})]
        )

    async def test_dock_refuses_unsent_what_the_dock_does_not_admit(self):
        self.add_robot("cleaning")
        for operation, expected in (("empty_start", "cleaning"), ("dry_start", "cleaning")):
            answer = await self.call(
                "robot_dock",
                entity_id="vacuum.qrevo",
                operation=operation,
                expected_state=expected,
            )
            self.assertEqual(answer, {"outcome": "rejected", "reason": "unsupported_action"})
        answer = await self.call(
            "robot_dock", entity_id="vacuum.qrevo", operation="wash_start", expected_state="docked"
        )
        self.assertEqual(answer["reason"], "changed_observation")
        with self.assertRaises((HomeAssistantError, vol.Invalid)):
            await self.call(
                "robot_dock", entity_id="vacuum.qrevo", operation="explode", expected_state="docked"
            )
        self.assertEqual(self.calls, [])

    async def test_dnd_switch_and_window_from_the_values_the_viewer_saw(self):
        self.add_robot()
        answer = await self.call(
            "robot_dnd", entity_id="vacuum.qrevo", enabled=False, expected_enabled=True
        )
        self.assertEqual(answer, {"outcome": "accepted", "applied": ["enabled"]})
        answer = await self.call(
            "robot_dnd",
            entity_id="vacuum.qrevo",
            start="21:30",
            expected_start="22:00",
            end="07:00",
            expected_end="08:00",
        )
        self.assertEqual(answer, {"outcome": "accepted", "applied": ["start", "end"]})
        self.assertEqual(
            self.calls,
            [
                ("switch", "turn_off", {"entity_id": "switch.qrevo_forstyr_ikke"}),
                ("time", "set_value", {"entity_id": "time.qrevo_dnd_begin", "time": "21:30:00"}),
                ("time", "set_value", {"entity_id": "time.qrevo_dnd_end", "time": "07:00:00"}),
            ],
        )

    async def test_dnd_refuses_a_changed_value_and_half_a_window(self):
        self.add_robot()
        answer = await self.call(
            "robot_dnd", entity_id="vacuum.qrevo", enabled=True, expected_enabled=False
        )
        self.assertEqual(answer["reason"], "changed_observation")
        with self.assertRaises((HomeAssistantError, vol.Invalid)):
            await self.call("robot_dnd", entity_id="vacuum.qrevo", start="21:30")
        with self.assertRaises((HomeAssistantError, vol.Invalid)):
            await self.call(
                "robot_dnd",
                entity_id="vacuum.qrevo",
                start="25:00",
                expected_start="22:00",
                end="07:00",
                expected_end="08:00",
            )
        self.assertEqual(self.calls, [])
