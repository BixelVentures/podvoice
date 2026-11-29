"""Self-healing for the integrations PodView shows: reload one that fell out, with backoff.

After a restart or a network drop an integration can end in ``setup_error`` or ``not_loaded`` and stay there,
so a widget would say »ikke forbundet« until someone reloads it by hand. Every minute this checks the config
entries of the domains PodView depends on. An entry the user did not disable that is not loaded (and that Home
Assistant is not already retrying itself) is reloaded, after 1, 2, 5 and 15 minutes and then every hour. A
loaded entry resets its backoff. Each reload is logged once; ``podvoice.integration_health`` answers what is
being healed, so the panel can say why a widget is not connected.
"""

from __future__ import annotations

import logging
import time
from datetime import timedelta

from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.core import HomeAssistant, ServiceCall, SupportsResponse, callback
from homeassistant.helpers.event import async_track_time_interval

_LOGGER = logging.getLogger(__name__)
DOMAIN = "podvoice"
DATA_KEY = "podvoice_integration_watchdog"
WATCHED = ("hue", "tesla_fleet", "roborock", "podconnect", "met")
BACKOFF = (60, 120, 300, 900, 3600)
CHECK = timedelta(minutes=1)
# Home Assistant retries these itself; reloading would only race its own retry.
_SELF_HEALING = {ConfigEntryState.SETUP_RETRY, ConfigEntryState.SETUP_IN_PROGRESS}
_BROKEN = {
    ConfigEntryState.SETUP_ERROR,
    ConfigEntryState.NOT_LOADED,
    ConfigEntryState.FAILED_UNLOAD,
}


class Watchdog:
    def __init__(self, hass: HomeAssistant, clock=time.monotonic) -> None:
        self.hass = hass
        self._clock = clock
        # entry_id -> {"attempts": n, "next": monotonic, "since": wall time, "domain": str}
        self.failing: dict[str, dict] = {}
        self.reloads = 0

    def _due(self, entry: ConfigEntry, now: float) -> bool:
        row = self.failing.get(entry.entry_id)
        if row is None:
            self.failing[entry.entry_id] = {
                "attempts": 0,
                "next": now + BACKOFF[0],
                "since": time.time(),
                "domain": entry.domain,
            }
            return False
        return now >= row["next"]

    async def async_check(self, _now=None) -> None:
        now = self._clock()
        seen = set()
        for domain in WATCHED:
            for entry in self.hass.config_entries.async_entries(domain):
                if entry.disabled_by is not None:
                    continue
                seen.add(entry.entry_id)
                if entry.state is ConfigEntryState.LOADED or entry.state in _SELF_HEALING:
                    if entry.state is ConfigEntryState.LOADED and entry.entry_id in self.failing:
                        _LOGGER.info("PodView watchdog: %s is loaded again", entry.domain)
                    self.failing.pop(entry.entry_id, None)
                    continue
                if entry.state not in _BROKEN or not self._due(entry, now):
                    continue
                row = self.failing[entry.entry_id]
                row["attempts"] += 1
                row["next"] = now + BACKOFF[min(row["attempts"], len(BACKOFF) - 1)]
                self.reloads += 1
                _LOGGER.warning(
                    "PodView watchdog: reloading %s (state %s, attempt %d)",
                    entry.domain,
                    entry.state.value,
                    row["attempts"],
                )
                try:
                    await self.hass.config_entries.async_reload(entry.entry_id)
                except Exception:  # a failed reload is retried on the backoff
                    _LOGGER.debug(
                        "PodView watchdog: reload of %s failed", entry.domain, exc_info=True
                    )
        for entry_id in set(self.failing) - seen:
            self.failing.pop(entry_id, None)

    def health(self) -> dict:
        return {
            "watched": list(WATCHED),
            "reloads": self.reloads,
            "failing": [
                {"domain": row["domain"], "since": row["since"], "attempts": row["attempts"]}
                for row in self.failing.values()
            ],
        }


async def async_setup_services(hass: HomeAssistant, entry: ConfigEntry) -> list[str]:
    watchdog = Watchdog(hass)
    hass.data[DATA_KEY] = watchdog
    hass.data[DATA_KEY + "_unsub"] = async_track_time_interval(
        hass, watchdog.async_check, CHECK, name="PodView integration watchdog"
    )

    async def integration_health(call: ServiceCall) -> dict:
        return watchdog.health()

    hass.services.async_register(
        DOMAIN, "integration_health", integration_health, supports_response=SupportsResponse.ONLY
    )
    return ["integration_health"]


@callback
def async_unload(hass: HomeAssistant) -> None:
    remove = hass.data.pop(DATA_KEY + "_unsub", None)
    if remove is not None:
        remove()
    hass.data.pop(DATA_KEY, None)
