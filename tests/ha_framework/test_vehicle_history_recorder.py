"""»Seneste hændelser« read from HA's real recorder (SQLite) in the pinned HA cores: the rows Tesla Fleet writes
when HA starts or its entry reloads while the car is away are no events (Green, 29 Nov 10.48 and 11.26)."""

import time
import unittest
from contextlib import AsyncExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

import ha_fixture as fixture
from homeassistant import bootstrap, loader
from homeassistant.config_entries import ConfigEntries
from homeassistant.const import __version__
from homeassistant.core import HomeAssistant
from homeassistant.helpers.recorder import async_initialize_recorder, get_instance
from homeassistant.setup import async_setup_component

ENTITIES = {
    "trunk": "cover.fixture_car_trunk",
    "locked": "lock.fixture_car_lock",
    "climate": "climate.fixture_car_climate",
    "status": "binary_sensor.fixture_car_status",
}


class VehicleHistoryRecorderTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.assertIn(__version__, {"2026.8.2", "2026.11.1"})  # both CI-pinned versions
        stack = AsyncExitStack()
        await stack.__aenter__()
        self.addAsyncCleanup(stack.aclose)
        temp = stack.enter_context(TemporaryDirectory())
        (Path(temp) / "custom_components").symlink_to(fixture.ROOT / "custom_components")
        self.hass = HomeAssistant(temp)
        stack.push_async_callback(self.hass.async_stop, force=True)
        self.hass.config.skip_pip = True
        loader.async_setup(self.hass)
        self.hass.config_entries = ConfigEntries(self.hass, {})
        # As HA's bootstrap: the recorder's hooks before the registries load.
        async_initialize_recorder(self.hass)
        self.assertTrue(await bootstrap.async_load_base_functionality(self.hass))
        db = self.hass.config.path("recorder-fixture.db")
        config = {"recorder": {"db_url": f"sqlite:///{db}", "commit_interval": 0}}
        self.assertTrue(await async_setup_component(self.hass, "recorder", config))
        await get_instance(self.hass).async_db_ready
        await self.hass.async_start()
        await self.hass.async_block_till_done()
        self.car = SimpleNamespace(entities=ENTITIES)

    async def record(self, rows):
        for ago, role, value in rows:
            self.hass.states.async_set(ENTITIES[role], value, timestamp=time.time() - ago)
        await self.hass.async_block_till_done()
        await self.hass.async_add_executor_job(get_instance(self.hass).block_till_done)

    async def events(self):
        # The integration's own module, imported as HA imports it (the config directory mounted by the loader).
        await loader.async_get_integration(self.hass, "podvoice")
        from custom_components.podvoice import vehicle_control

        page = await vehicle_control.history(self.hass, self.car, 20)
        self.assertEqual(page["status"], "observed")
        return [(item["field"], item["value"]) for item in page["items"]]

    async def test_a_reload_while_the_car_is_offline_writes_no_trunk_event(self):
        # The car reported (status on): a real unlock. Then Tesla Fleet reloaded with the car away: the status
        # sensor turned unknown and the rear cover rendered the missing rt as open, the lock unknown.
        await self.record(
            [
                (5000, "status", "on"),
                (5000, "trunk", "closed"),
                (5000, "locked", "locked"),
                (4000, "locked", "unlocked"),
                (3000, "status", "unknown"),
                (2999.97, "trunk", "open"),
                (2999.96, "locked", "unknown"),
                # The car is back: its real values, after a minute.
                (1000, "status", "on"),
                (999.99, "trunk", "closed"),
                (999.98, "locked", "locked"),
            ]
        )
        self.assertEqual(await self.events(), [("locked", "unlocked")])

    async def test_an_ha_start_with_the_car_asleep_is_dated_by_the_recorder_run(self):
        # The status sensor says off before and after the start (no unknown row); HA's start is the recorder's run,
        # which began when this HA did, moments ago.
        await self.record(
            [
                (7000, "status", "off"),
                (7000, "trunk", "closed"),
                (7000, "climate", "off"),
                (1, "trunk", "open"),
                (1, "climate", "heat_cool"),
            ]
        )
        self.assertEqual(await self.events(), [])

    async def test_changes_while_the_car_reports_stay_events(self):
        await self.record(
            [
                (7000, "status", "on"),
                (7000, "trunk", "closed"),
                (7000, "climate", "off"),
                (6000, "trunk", "open"),
                (5000, "trunk", "closed"),
                (4000, "climate", "heat_cool"),
            ]
        )
        self.assertEqual(
            await self.events(),
            [("climate", "heat_cool"), ("trunk", "closed"), ("trunk", "open")],
        )


if __name__ == "__main__":
    unittest.main()
