"""The wall's screen (»Skærm og enhed«): which Companion device is the wall, and its Natskærm.

The wall is the iPad running the Home Assistant Companion app in kiosk mode. It is the ``mobile_app`` device the
signed-in Home Assistant user registered (the mobile_app config entry's data holds the user id), not the first one
by name: the Green has the family iPad and iPhones that also expose kiosk sensors. Only when the asking user has no
such device is the old rule used (the device in kiosk mode first, then by name).

``podvoice.wall`` (any signed-in user) answers which device that is, and takes the wall's screen settings:
``auto_dim`` (Natskærm, on by default), its hours ``night_from`` and ``night_until`` (»HH:MM«, Home Assistant's time
zone; 21:00 and 07:00 by default, never the same), ``night_brightness`` (0 to 100, 10 by default) and
``day_brightness`` (the last level set with the slider). Asked by a user whose device is in kiosk mode, it also
remembers that device as the wall the schedule dims.

With Natskærm on, the wall's level follows one rule (``WallScreen.async_reconcile``): the wanted level is a pure
function of the night's hours, the clock and the levels (the night level at night, or the level set with the slider
this night; the day level by day). It is sent with ``notify.mobile_app_<device>`` / ``kiosk_set_brightness`` whenever
it differs from the last level sent, and once more on a sync (Home Assistant starting). Only to a wall that has
settled (its page has run for ``SETTLED_S``): the panel never asks for a send on loading or coming back, because a
level that reached the Companion app while it returned from the home screen froze it (6 Dec 2026). A sent level is confirmed by the iPad's kiosk
brightness sensor; one the sensor does not follow within ``FOLLOW`` is sent again, at most ``RESENDS`` times, so it
never loops. The time listeners at the two hours, the 5-minute check and a check ``FOLLOW`` after each send all run
the same rule; a failed send is tried again at the next check. Without kiosk mode nothing is sent; only Ro's night
screen changes (Rest.tsx).
"""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any

import voluptuous as vol
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, ServiceCall, SupportsResponse, callback
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import (
    async_call_later,
    async_track_time_change,
    async_track_time_interval,
)
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util import slugify

DOMAIN = "podvoice"
DATA_KEY = "podvoice_wall_screen"
STORE_KEY = "podvoice.wall_screen"
NIGHT_BRIGHTNESS = 10
NIGHT_FROM, NIGHT_UNTIL = "21:00", "07:00"
CHECK = timedelta(minutes=5)
# How long the iPad's sensor has to report a sent level before it is sent again, how many times, how close counts, and
# how soon a sync may send the same level again.
FOLLOW = timedelta(minutes=2)
RESENDS = 2
TOLERANCE = 2
SYNC_GAP = timedelta(seconds=60)
# The wall counts as live while its panel's heartbeat (every minute while shown) is this young. Only a live wall is
# sent a level: the Companion app takes it at once over its open connection. A wall that is closed or in the
# background would get it as an Apple push instead, and those pile up and all land at once when the app opens
# (6 Dec 2026: »push/lysstyrke panik«). The panel asks for a sync itself when it is shown again.
LIVE = timedelta(seconds=150)
# How long the wall's page must have run before the schedule sends it a level (heartbeat uptime, seconds).
SETTLED_S = 30
# The settings a podvoice.wall call can change; a call with none of them only reads.
_SETTINGS = frozenset(
    {"auto_dim", "day_brightness", "night_brightness", "night_from", "night_until"}
)
# panel_ws.PanelHealth's place in hass.data (read here, so this module needs no websocket imports).
HEALTH_KEY = "podvoice_panel_health"
SEND_TIMEOUT_S = 20.0
_KIOSK = re.compile(r"^sensor\.([a-z0-9_]+)_kiosk_brightness$")
_TIME = re.compile(r"^([01][0-9]|2[0-3]):([0-5][0-9])$")
_LOGGER = logging.getLogger(__name__)


def clock_time(value: object) -> tuple[int, int] | None:
    """»21:00« as (21, 0); None for anything else."""
    match = _TIME.match(value) if isinstance(value, str) else None
    return (int(match.group(1)), int(match.group(2))) if match else None


def is_night(now: datetime, start: str = NIGHT_FROM, end: str = NIGHT_UNTIL) -> bool:
    """Whether ``now`` is in the night from ``start`` to ``end`` (across midnight when ``end`` is earlier)."""
    begin, finish = clock_time(start), clock_time(end)
    if begin is None or finish is None or begin == finish:
        return False
    minute = now.hour * 60 + now.minute
    first, last = begin[0] * 60 + begin[1], finish[0] * 60 + finish[1]
    if first < last:
        return first <= minute < last
    return minute >= first or minute < last


def _level(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 100


def _when(value: object) -> datetime | None:
    try:
        return datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


def _device_info(hass: HomeAssistant, slug: str, device_id: str | None, source: str) -> dict:
    device = dr.async_get(hass).async_get(device_id) if device_id else None
    notify = f"mobile_app_{slug}"
    return {
        "slug": slug,
        "device_id": device_id,
        "name": (device.name_by_user or device.name) if device else None,
        "model": device.model if device else None,
        "notify": notify if hass.services.has_service("notify", notify) else None,
        "brightness": f"sensor.{slug}_kiosk_brightness",
        "kiosk_mode": f"binary_sensor.{slug}_kiosk_mode",
        "source": source,
    }


def _kiosk_on(hass: HomeAssistant, device: dict) -> bool:
    state = hass.states.get(device["kiosk_mode"])
    return state is not None and state.state == "on"


def devices_of_user(hass: HomeAssistant, user_id: str | None) -> list[dict]:
    """The Companion devices the user registered that have a kiosk brightness sensor (kiosk mode on first)."""
    if not user_id:
        return []
    devices = dr.async_get(hass)
    entities = er.async_get(hass)
    found: list[dict] = []
    for entry in hass.config_entries.async_entries("mobile_app"):
        data = entry.data or {}
        if data.get("user_id") != user_id:
            continue
        # The Companion app's own device: scoped to its config entry (identifiers are no longer unique
        # across entries, so the global identifier lookup is deprecated).
        device = next(iter(dr.async_entries_for_config_entry(devices, entry.entry_id)), None)
        if device is None:
            continue
        for item in er.async_entries_for_device(entities, device.id):
            if match := _KIOSK.match(item.entity_id):
                found.append(_device_info(hass, match.group(1), device.id, "user"))
                break
        else:
            # No kiosk sensor is registered: the notify service still names the device.
            name = data.get("device_name")
            if isinstance(name, str) and name:
                found.append(_device_info(hass, slugify(name), device.id, "user"))
    return sorted(found, key=lambda item: (not _kiosk_on(hass, item), item["slug"]))


def devices_by_rule(hass: HomeAssistant) -> list[dict]:
    """The old rule: every device with a kiosk brightness sensor, the one in kiosk mode first, then by name."""
    registry = er.async_get(hass)
    found = []
    for state in hass.states.async_all("sensor"):
        if match := _KIOSK.match(state.entity_id):
            entry = registry.async_get(state.entity_id)
            found.append(
                _device_info(hass, match.group(1), entry.device_id if entry else None, "rule")
            )
    return sorted(found, key=lambda item: (not _kiosk_on(hass, item), item["slug"]))


def wall_for_user(hass: HomeAssistant, user_id: str | None) -> dict | None:
    try:
        mine = devices_of_user(hass, user_id)
    except Exception:  # The registries could not be read: the old rule.
        _LOGGER.debug("PodView wall lookup by user failed", exc_info=True)
        mine = []
    if mine:
        return mine[0]
    rule = devices_by_rule(hass)
    return rule[0] if rule else None


class WallScreen:
    """The stored settings and the dimming schedule."""

    def __init__(
        self, hass: HomeAssistant, store: Store, now: Callable[[], datetime] = dt_util.now
    ) -> None:
        self.hass = hass
        self._store = store
        self._now = now
        self.auto_dim = True
        self.night_from = NIGHT_FROM
        self.night_until = NIGHT_UNTIL
        self.night_brightness = NIGHT_BRIGHTNESS
        self.day_brightness: int | None = None
        self.wall: dict | None = None
        # The schedule's phase (»day«/»night«) the wall is in, and the level set with the slider this night.
        self.applied = "day"
        self.override: int | None = None
        # The last level sent: {"level", "at" (ISO time), "tries", "confirmed"}.
        self.sent: dict | None = None
        self._follow: Callable[[], None] | None = None
        self._saved: dict | None = None
        self._lock = asyncio.Lock()
        self._listeners: list[Callable[[], None]] = []

    def _data(self) -> dict:
        return {
            "auto_dim": self.auto_dim,
            "night_from": self.night_from,
            "night_until": self.night_until,
            "night_brightness": self.night_brightness,
            "day_brightness": self.day_brightness,
            "wall": self.wall,
            "applied": self.applied,
            "override": self.override,
            "sent": dict(self.sent) if self.sent else None,
        }

    async def async_load(self) -> None:
        try:
            data = await self._store.async_load()
        except Exception:
            data = None
        if isinstance(data, dict):
            self._saved = data
            self.auto_dim = data.get("auto_dim") is not False
            level = data.get("day_brightness")
            self.day_brightness = level if isinstance(level, int) and 0 <= level <= 100 else None
            start, end = data.get("night_from"), data.get("night_until")
            if clock_time(start) and clock_time(end) and start != end:
                self.night_from, self.night_until = start, end
            night = data.get("night_brightness")
            if isinstance(night, int) and not isinstance(night, bool) and 0 <= night <= 100:
                self.night_brightness = night
            self.wall = data.get("wall") if isinstance(data.get("wall"), dict) else None
            self.applied = "night" if data.get("applied") == "night" else "day"
            override = data.get("override")
            self.override = override if _level(override) and self.applied == "night" else None
            sent = data.get("sent")
            if isinstance(sent, dict) and _level(sent.get("level")) and _when(sent.get("at")):
                self.sent = {
                    "level": sent["level"],
                    "at": sent["at"],
                    "tries": sent.get("tries") if isinstance(sent.get("tries"), int) else 1,
                    "confirmed": sent.get("confirmed") is True,
                }

    async def _async_save(self) -> None:
        data = self._data()
        if data != self._saved:
            try:
                await self._store.async_save(data)
                self._saved = data
            except Exception:
                _LOGGER.warning("PodView wall settings could not be saved")

    def kiosk(self) -> bool:
        return self.wall is not None and _kiosk_on(self.hass, self.wall)

    async def _send(self, level: int) -> bool:
        wall = self.wall
        notify = f"mobile_app_{wall['slug']}" if wall else None
        if not wall or not notify or not self.hass.services.has_service("notify", notify):
            return False
        try:
            async with asyncio.timeout(SEND_TIMEOUT_S):
                await self.hass.services.async_call(
                    "notify",
                    notify,
                    {"message": "kiosk_set_brightness", "data": {"level": level}},
                    blocking=True,
                )
        except Exception as err:  # Never raise out of the schedule; the next check tries again.
            _LOGGER.info("PodView wall brightness not sent: %s", type(err).__name__)
            return False
        return True

    def wall_live(self) -> bool:
        """Whether the wall's panel is shown now and has settled: its heartbeat is recent and its page has run for
        SETTLED_S (a page that just loaded, often the app coming back from the home screen, is left alone)."""
        health = self.hass.data.get(HEALTH_KEY)
        last = getattr(health, "last_heartbeat", None)
        uptime = getattr(health, "uptime_s", None)
        return (
            isinstance(last, datetime)
            and dt_util.utcnow() - last < LIVE
            and isinstance(uptime, int)
            and uptime >= SETTLED_S
        )

    def _reading(self) -> int | None:
        if not self.wall:
            return None
        state = self.hass.states.get(self.wall["brightness"])
        try:
            value = round(float(state.state)) if state else None
        except ValueError:
            return None
        return value if value is not None and 0 <= value <= 100 else None

    def phase(self) -> str:
        """»night« in Natskærm's hours (when it is on), else »day«."""
        night = self.auto_dim and is_night(self._now(), self.night_from, self.night_until)
        return "night" if night else "day"

    def wanted(self) -> int | None:
        """The level the wall should have now; None by day before any day level is known."""
        if self.applied == "night":
            return self.override if self.override is not None else self.night_brightness
        return self.day_brightness

    def _turn(self) -> None:
        """Moves to the phase the clock is in: the night forgets the slider's night level, and keeps the wall's own
        level as the day level when none was set."""
        phase = self.phase()
        if phase == self.applied:
            return
        self.applied, self.override = phase, None
        if phase == "night" and self.day_brightness is None:
            reading = self._reading()
            if reading is not None and reading > self.night_brightness:
                self.day_brightness = reading

    def _need(self, level: int, now: datetime, sync: bool) -> bool:
        sent = self.sent
        if sent is None or sent["level"] != level:
            return True
        since = now - (_when(sent["at"]) or now)
        if sync:
            return since >= SYNC_GAP
        reading = self._reading()
        if reading is not None and abs(reading - level) <= TOLERANCE:
            sent["confirmed"] = True
        return not sent["confirmed"] and sent["tries"] <= RESENDS and since >= FOLLOW

    async def async_reconcile(
        self, _now: Any = None, *, sync: bool = False, shown: bool = False
    ) -> None:
        """The one rule: send the wanted level when it differs from the last one sent, on a sync, or when the iPad's
        sensor has not followed the last send in time (bounded by RESENDS). Only to a live wall: ``shown`` when the
        panel itself asked (it is on screen), else its heartbeat must be recent; a level not sent now is sent on the
        panel's next sync."""
        async with self._lock:
            self._turn()
            level = self.wanted()
            if level is not None and self.kiosk() and (shown or self.wall_live()):
                now = self._now()
                if self._need(level, now, sync) and await self._send(level):
                    self.note_sent(level, now)
            await self._async_save()

    async def async_sync(self, _now: Any = None) -> None:
        await self.async_reconcile(sync=True)

    def note_sent(self, level: int, now: datetime) -> None:
        """Records a level the wall was sent (here or by the panel's slider), and checks on it after FOLLOW."""
        sent = self.sent
        again = sent is not None and sent["level"] == level and not sent["confirmed"]
        tries = sent["tries"] + 1 if again and sent is not None else 1
        self.sent = {"level": level, "at": now.isoformat(), "tries": tries, "confirmed": False}
        if self._follow is not None:
            self._follow()
        self._follow = async_call_later(self.hass, FOLLOW.total_seconds() + 5, self.async_reconcile)

    def schedule(self) -> None:
        """Time listeners at the night's two hours; registered again whenever the hours change."""
        self.cancel_schedule()
        for value in (self.night_from, self.night_until):
            hour, minute = clock_time(value) or (0, 0)
            self._listeners.append(
                async_track_time_change(
                    self.hass, self.async_reconcile, hour=hour, minute=minute, second=0
                )
            )

    def cancel_schedule(self) -> None:
        for remove in self._listeners:
            remove()
        self._listeners = []
        if self._follow is not None:
            self._follow()
            self._follow = None

    async def async_update(self, data: dict) -> None:
        """Takes the settings a call carries, then runs the rule (a sync when the call asks for one)."""
        start = data.get("night_from", self.night_from)
        end = data.get("night_until", self.night_until)
        if clock_time(start) is None or clock_time(end) is None or start == end:
            raise ServiceValidationError(
                "Natskærmen skal starte og slutte på to forskellige tidspunkter"
            )
        hours = (start, end) != (self.night_from, self.night_until)
        night_level = data.get("night_brightness", self.night_brightness)
        if night_level != self.night_brightness:
            self.override = None  # A new night level is the night's level from now on.
        self.night_from, self.night_until, self.night_brightness = start, end, night_level
        if "auto_dim" in data:
            self.auto_dim = data["auto_dim"]
        if "day_brightness" in data:
            self.remember_day_level(data["day_brightness"])
        await self._async_save()
        if hours:
            self.schedule()
        # A call that changes no setting (the panel reading, or an older panel's »sync« on load or on coming back) never
        # sends: a kiosk_set_brightness that reaches the Companion app while it returns from the home screen froze the
        # app (owner, 6 Dec 2026). The schedule's own check sends a missed level once the wall has settled.
        if not (_SETTINGS & data.keys()):
            async with self._lock:
                self._turn()
                await self._async_save()
            return
        # A setting changed on the panel on screen (the slider, Natskærm's hours or levels): the rule runs now.
        await self.async_reconcile(shown=True)

    def remember_day_level(self, level: int) -> None:
        """The slider's level (the panel has sent it): the day level by day, the night's own level while dimmed."""
        self._turn()
        if self.applied == "night":
            self.override = level
        else:
            self.day_brightness = level
        if self.kiosk():
            self.note_sent(level, self._now())

    def answer(self, device: dict | None) -> dict:
        kiosk = device is not None and _kiosk_on(self.hass, device)
        return {
            "ok": True,
            "device": device,
            "auto_dim": self.auto_dim,
            "day_brightness": self.day_brightness,
            "night_brightness": self.night_brightness,
            "night_from": self.night_from,
            "night_until": self.night_until,
            "kiosk": kiosk,
            "dims_screen": kiosk and device is not None and device.get("notify") is not None,
        }


async def async_setup_services(hass: HomeAssistant, entry: ConfigEntry) -> list[str]:
    """Register ``podvoice.wall`` and start the dimming schedule."""
    screen = WallScreen(hass, Store(hass, 1, STORE_KEY, private=True))
    await screen.async_load()
    hass.data[DATA_KEY] = screen
    screen.schedule()
    unsubscribe = [
        screen.cancel_schedule,
        async_track_time_interval(hass, screen.async_reconcile, CHECK, name="PodView wall dimming"),
        async_call_later(hass, 30, screen.async_sync),
    ]
    hass.data[DATA_KEY + "_unsub"] = unsubscribe

    async def wall(call: ServiceCall) -> dict:
        user_id = call.context.user_id
        user = await hass.auth.async_get_user(user_id) if user_id else None
        if user is None or not user.is_active:
            raise Unauthorized(context=call.context)
        device = wall_for_user(hass, user.id)
        if device is not None and device["source"] == "user" and _kiosk_on(hass, device):
            screen.wall = device
        elif screen.wall is None and device is not None and _kiosk_on(hass, device):
            screen.wall = device
        await screen.async_update(dict(call.data))
        return screen.answer(device)

    hass.services.async_register(
        DOMAIN,
        "wall",
        wall,
        schema=vol.Schema(
            {
                vol.Optional("auto_dim"): bool,
                vol.Optional("day_brightness"): vol.All(int, vol.Range(min=0, max=100)),
                vol.Optional("night_brightness"): vol.All(int, vol.Range(min=0, max=100)),
                vol.Optional("night_from"): vol.Match(_TIME.pattern),
                vol.Optional("night_until"): vol.Match(_TIME.pattern),
                vol.Optional("sync"): bool,
            }
        ),
        supports_response=SupportsResponse.ONLY,
    )
    return ["wall"]


@callback
def async_unload(hass: HomeAssistant) -> None:
    for remove in hass.data.pop(DATA_KEY + "_unsub", []):
        remove()
    hass.data.pop(DATA_KEY, None)
