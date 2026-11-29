"""The integration watchdog against Home Assistant's real ConfigEntryState: what it reloads, when, and what not."""

import importlib.util
import itertools
import unittest
from pathlib import Path
from types import SimpleNamespace

from homeassistant.config_entries import ConfigEntryState

# Loaded by path: importing the custom_components package here would load it before Home Assistant's
# own loader does in the other framework tests.
_SPEC = importlib.util.spec_from_file_location(
    "podvoice_integration_watchdog",
    Path(__file__).resolve().parents[2] / "custom_components/podvoice/integration_watchdog.py",
)
wd = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(wd)


class FakeEntries:
    def __init__(self, entries):
        self.entries = entries
        self.reloaded = []

    def async_entries(self, domain):
        return [entry for entry in self.entries if entry.domain == domain]

    async def async_reload(self, entry_id):
        self.reloaded.append(entry_id)
        for entry in self.entries:
            if entry.entry_id == entry_id and entry.heals:
                entry.state = ConfigEntryState.LOADED


def entry(entry_id, domain, state, disabled_by=None, heals=False):
    return SimpleNamespace(
        entry_id=entry_id, domain=domain, state=state, disabled_by=disabled_by, heals=heals
    )


class WatchdogTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.clock = 1000.0

    def watchdog(self, *entries):
        hass = SimpleNamespace(config_entries=FakeEntries(list(entries)))
        return wd.Watchdog(hass, clock=lambda: self.clock), hass.config_entries

    async def test_failed_entry_is_reloaded_after_a_minute_and_healed(self):
        dog, entries = self.watchdog(
            entry("t", "tesla_fleet", ConfigEntryState.SETUP_ERROR, heals=True)
        )
        await dog.async_check()
        self.assertEqual(entries.reloaded, [], "never reload on the first sighting")
        self.assertEqual(dog.health()["failing"][0]["domain"], "tesla_fleet")
        self.clock += 61
        await dog.async_check()
        self.assertEqual(entries.reloaded, ["t"])
        await dog.async_check()
        self.assertEqual(dog.health()["failing"], [], "a loaded entry is no longer failing")

    async def test_backoff_grows_and_caps_at_an_hour(self):
        dog, entries = self.watchdog(entry("h", "hue", ConfigEntryState.NOT_LOADED))
        await dog.async_check()
        times = []
        for _ in range(7):
            while len(entries.reloaded) == len(times):
                self.clock += 30
                await dog.async_check()
            times.append(self.clock)
        gaps = [round(b - a) for a, b in itertools.pairwise(times)]
        self.assertEqual(gaps, [120, 300, 900, 3600, 3600, 3600])

    async def test_ignores_disabled_retrying_loaded_and_unwatched_entries(self):
        dog, entries = self.watchdog(
            entry("d", "hue", ConfigEntryState.NOT_LOADED, disabled_by="user"),
            entry("r", "roborock", ConfigEntryState.SETUP_RETRY),
            entry("l", "met", ConfigEntryState.LOADED),
            entry("a", "apple_tv", ConfigEntryState.SETUP_ERROR),
        )
        for _ in range(5):
            await dog.async_check()
            self.clock += 3600
        self.assertEqual(entries.reloaded, [])
        self.assertEqual(dog.health()["failing"], [])

    async def test_a_reload_that_raises_is_retried_on_the_backoff(self):
        dog, entries = self.watchdog(entry("p", "podconnect", ConfigEntryState.SETUP_ERROR))

        async def boom(entry_id):
            entries.reloaded.append(entry_id)
            raise RuntimeError("setup failed")

        entries.async_reload = boom
        await dog.async_check()
        self.clock += 61
        await dog.async_check()
        self.clock += 121
        await dog.async_check()
        self.assertEqual(entries.reloaded, ["p", "p"])
        self.assertEqual(dog.health()["failing"][0]["attempts"], 2)


if __name__ == "__main__":
    unittest.main()
