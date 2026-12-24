"""The wall's screen (»Skærm og enhed«): which Companion device is the wall, and its Natskærm.

The wall is the iPad running the Home Assistant Companion app in kiosk mode. It is the ``mobile_app`` device the
signed-in Home Assistant user registered (the mobile_app config entry's data holds the user id), not the first one
by name: the Green has the family iPad and iPhones that also expose kiosk sensors. A login that is also on a phone
gets its iPad. Only when the asking user has no such device is the old rule used (the device in kiosk mode first, then
by name). The answer also names the battery sensors of the user's iPads (``batteries``), as the app registered them.

``podvoice.wall`` (any signed-in user) answers which device that is, and takes Natskærm's settings: ``auto_dim``
(Natskærm, on by default), its hours ``night_from`` and ``night_until`` (»HH:MM«, Home Assistant's time zone; 21:00 and
07:00 by default, never the same) and ``night_brightness`` (0 to 100, 10 by default). Asked by a user whose device is in
kiosk mode, it also remembers that device as the wall Natskærm dims.

One rule holds the light, for the native kiosk and the web kiosk alike:

* At night in Ro (including the photo peek) the iPad is at exactly the night level, up or down. Whenever its
  brightness sensor says something else the level is sent again (``notify.mobile_app_<device>`` /
  ``kiosk_set_brightness``). An unanswered command is repeated with growing pauses, never given up for the night.
* At night outside Ro, while the web kiosk says that the lamps in its room are off: at most ``DARK_HOME``.
* Leaving that (a lit room, the morning, Natskærm off) gives back the level from before, unless someone chose another.
  The level and what was sent survive a restart of Home Assistant.
* By day only the web kiosk on battery is touched: idle Hjem at most 50 %, Ro at most 30 %, never raised. A level
  changed meanwhile wins until the next visit; charging or a touch gives the old one back.

Commands go only to a wall whose panel is on screen and settled (a recent heartbeat from a page that has run
``SETTLED_S``): a level that reached the Companion app while it came back from the home screen froze it, and one sent to
a closed app arrives as Apple pushes that land all at once. A page that says goodbye gets nothing until it is back.
Heartbeats, the brightness and battery sensors, the hours' two ends, a changed setting, the 5-minute check and the
rule's own alarm all run the same rule.
"""

from __future__ import annotations

import asyncio
import logging
import re
from collections import deque
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any, NamedTuple

import voluptuous as vol
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, ServiceCall, SupportsResponse, callback
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import (
    async_call_later,
    async_track_state_change_event,
    async_track_time_change,
    async_track_time_interval,
)
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util import slugify

from .panel_faults import record_device_fault

DOMAIN = "podvoice"
DATA_KEY = "podvoice_wall_screen"
STORE_KEY = "podvoice.wall_screen"
NIGHT_BRIGHTNESS = 10
NIGHT_FROM, NIGHT_UNTIL = "21:00", "07:00"
CHECK = timedelta(minutes=5)
# The pause before the first, second … command for the same level while the iPad does not answer. The first waits only
# for the sensor: it reports up to a second after the change.
GAPS = (3, 50, 50, 110, 290, 290, 290, 590)
# A level that is confirmed and moved away again and again (auto-brightness) is put back less and less eagerly.
FIGHTS = (
    (600, 5, 120),
    (3600, 20, 180),
)  # Within so many seconds, after so many commands, wait this long.
# The wall counts as live while its panel's heartbeat (every minute while shown) is this young, and settled once its
# page has run SETTLED_S (heartbeat uptime).
LIVE = timedelta(seconds=150)
SETTLED_S = 30
BATTERY_HOME, BATTERY_REST = 50, 30
# At night with the room's lamps off PodView outside Ro lights up faintly (owner, 23 Dec 2026), never below Ro.
DARK_HOME = 20
# A battery cap is a courtesy: it is not worth more than this many unanswered commands.
CAP_TRIES = 4
# Without a brightness reading nothing can be confirmed.
BLIND_TRIES = 3
# Auto-brightness, or an iPad that rounds, may have moved a level Home Assistant set this little: still ours.
DRIFT = 5
# Moved away from a confirmed level more often than this in ten minutes: the iPad moves by itself, and a level in Ro is nobody's choice.
RESTLESS = 2
# A command that was never confirmed may still land this long after the level was given back.
LATE = timedelta(minutes=15)
# Long enough for a command to land and the sensor to say so.
ANSWER = timedelta(seconds=5)
# A reading that changes shows an iPad that is awake: worth one command ahead of its turn, this rarely.
AHEAD = timedelta(hours=1)
BATTERY_AGE = timedelta(days=1)


class _View(NamedTuple):
    """What the wall's last heartbeat said."""

    user: str
    client: str | None
    device: str | None  # The iPad the panel asks to have dimmed (web kiosk).
    rest: bool
    idle: bool
    dark: bool  # Outside Ro in a room whose lamps are off (web kiosk).
    ran: int
    at: datetime
    began: datetime  # When it came on screen, as far as Home Assistant heard.


# Natskærm's settings; a podvoice.wall call with none of them only reads (an older panel's »sync« and »day_brightness«
# are accepted and ignored).
_SETTINGS = frozenset({"auto_dim", "night_brightness", "night_from", "night_until"})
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


def _aware(value: object) -> datetime | None:
    try:
        when = datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None
    return when if when and when.tzinfo else None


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
    """The Companion devices the user registered, the wall first: an iPad before a phone, then kiosk mode on."""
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
    return sorted(
        found,
        key=lambda item: (
            _is_phone(item),
            not _kiosk_on(hass, item),
            not _is_ipad(item["model"]),
            item["slug"],
        ),
    )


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


def _web_ipad_identity(hass: HomeAssistant, user_id: str) -> dict | None:
    """Resolve the one registered iPad. Never infer ownership from entity names or fall back to another user."""
    devices = dr.async_get(hass)
    entities = er.async_get(hass)
    entries = hass.config_entries.async_entries("mobile_app")
    tablets = [
        (entry, device)
        for entry in entries
        if entry.data.get("user_id") == user_id
        for device in dr.async_entries_for_config_entry(devices, entry.entry_id)
        if _is_ipad(device.model)
    ]
    if len(tablets) != 1:
        return None
    entry, tablet = tablets[0]
    # Companion names the notify service from device_name. A collision, rename or ambiguous registry fails closed.
    slug = slugify(entry.data.get("device_name") or "")
    if not slug or sum(slugify(e.data.get("device_name") or "") == slug for e in entries) != 1:
        return None
    device = _device_info(hass, slug, tablet.id, "user")
    if not device["notify"]:
        return None
    if not _registered(entities, device["kiosk_mode"], tablet.id, entry.entry_id):
        return None
    mode = hass.states.get(device["kiosk_mode"])
    if not mode or mode.state != "off" or mode.attributes.get("restored"):
        return None
    return {**device, "entry_id": entry.entry_id}


def _registered(entities: Any, entity_id: str, device_id: str, entry_id: str) -> bool:
    entity = entities.async_get(entity_id)
    return bool(
        entity
        and entity.device_id == device_id
        and entity.platform == "mobile_app"
        and entity.config_entry_id == entry_id
    )


def _brightness(hass: HomeAssistant, device: dict) -> int | None:
    """The iPad's last reported level. It reports changes only, so an old reading is as good as a new one."""
    state = hass.states.get(device["brightness"])
    if state is None or state.attributes.get("restored"):
        return None
    try:
        value = round(float(state.state))
    except (ValueError, OverflowError, TypeError):
        return None
    return value if 0 <= value <= 100 else None


def _is_phone(device: dict) -> bool:
    return (device.get("model") or "").lower().startswith("iphone")


def _is_ipad(model: str | None) -> bool:
    return (model or "").lower().startswith("ipad")


def _battery_sensors(hass: HomeAssistant, device_id: str) -> dict[str, str | None]:
    """The device's own battery sensors by the names the app gives them (mobile_app's unique id is
    ``<webhook>_battery_state``). Their entity ids need not follow the kiosk sensors': they were registered earlier,
    under an older device name, or renamed. None: not registered, or disabled (switched off in the app)."""
    hooks = {
        entry.entry_id: entry.data.get("webhook_id")
        for entry in hass.config_entries.async_entries("mobile_app")
    }
    found: dict[str, str | None] = {"state": None, "level": None}
    for item in er.async_entries_for_device(er.async_get(hass), device_id):
        hook = hooks.get(item.config_entry_id) if item.platform == "mobile_app" else None
        for part in found:
            if hook and item.unique_id == f"{hook}_battery_{part}":
                found[part] = item.entity_id
    return found


def batteries_of_user(hass: HomeAssistant, user_id: str | None) -> list[dict]:
    """The battery sensors of every iPad the user registered. The panel cannot say which of several it runs on, so
    all are named. ``reported_at`` is when the app last sent one of them, also when nothing had changed (the panel
    itself only sees changes)."""
    found = []
    for device in devices_of_user(hass, user_id):
        if not _is_ipad(device["model"]):
            continue
        sensors = _battery_sensors(hass, device["device_id"])
        states = [hass.states.get(entity_id) for entity_id in sensors.values() if entity_id]
        times = [
            state.last_reported
            for state in states
            if state is not None and state.state not in ("unavailable", "unknown")
        ]
        found.append(
            {
                "device_id": device["device_id"],
                **sensors,
                "reported_at": max(times).isoformat() if times else None,
            }
        )
    return found


def _native_ipad(hass: HomeAssistant, user_id: str) -> dict | None:
    """The user's one device in native kiosk mode. Two of them fail closed."""
    kiosks = [d for d in devices_of_user(hass, user_id) if _kiosk_on(hass, d) and not _is_phone(d)]
    return kiosks[0] if len(kiosks) == 1 else None


def _on_battery(hass: HomeAssistant, device: dict) -> bool:
    """Only the bound iPad's Companion battery state can authorize a battery cap."""
    try:
        entity_id = _battery_sensors(hass, device["device_id"])["state"]
        state = hass.states.get(entity_id) if entity_id else None
        return bool(
            state
            and not state.attributes.get("restored")
            and state.state.lower().replace("_", " ") == "not charging"
            and timedelta(0) <= dt_util.utcnow() - state.last_reported < BATTERY_AGE
        )
    except Exception:
        return False


def _new_hold(prior: int | None) -> dict:
    """``prior`` is the level to give back. ``level``/``at``/``tries``/``ok`` are the last command, how many times it
    went out unanswered, and whether the iPad confirmed it. ``levels`` are the ones Home Assistant itself set in this
    hold, the last one last. ``visit`` is what it holds for (None: it is giving the level back, ``since`` then).
    ``low`` is the last of them the iPad confirmed. ``loose``: an unconfirmed command may
    still land. ``done``: given back, and only watching for that."""
    return {
        "prior": prior,
        "level": None,
        "at": None,
        "tries": 0,
        "ok": True,
        "levels": [],
        "visit": None,
        "since": None,
        "low": None,
        "manual": False,
        "rounded": None,
        "loose": False,
        "done": None,
    }


def _stored_hold(stored: object) -> dict | None:
    if not isinstance(stored, dict):
        return None
    hold = _new_hold(None)
    hold.update({key: stored[key] for key in hold if key in stored})
    fine = (
        all(hold[key] is None or _level(hold[key]) for key in ("prior", "level", "low"))
        and all(hold[key] is None or _aware(hold[key]) for key in ("at", "since", "done"))
        and _level(min(hold["tries"], 100) if isinstance(hold["tries"], int) else None)
        and isinstance(hold["levels"], list)
        and all(_level(level) for level in hold["levels"])
    )
    return hold if fine else None


class _Light:
    """One iPad's light: what Home Assistant did to it and must undo. Kept per device, so another iPad in the home
    never touches the wall's."""

    def __init__(self) -> None:
        self.hold: dict | None = None  # See _new_hold.
        self.day: int | None = None  # The level before the last hold.
        # A restored sensor looks fresh, so the first night check after a start sends without trusting it.
        self.doubt = True
        self.moved_at: datetime | None = None  # When the brightness sensor last changed.
        self.ahead_at: datetime | None = None  # The last command sent ahead of its turn.
        self.recent: deque[datetime] = deque(maxlen=32)
        self.strays: deque[datetime] = deque(maxlen=8)  # When it left a level it had confirmed.

    def data(self) -> dict | None:
        if self.hold is None and self.day is None:
            return None
        hold = {**self.hold, "levels": list(self.hold["levels"])} if self.hold else None
        return {"hold": hold, "day": self.day}


def _stored_lights(data: dict) -> dict[str, _Light]:
    lights: dict[str, _Light] = {}
    stored = data.get("lights")
    for device_id, item in stored.items() if isinstance(stored, dict) else ():
        if isinstance(item, dict):
            light = lights[device_id] = _Light()
            light.hold = _stored_hold(item.get("hold"))
            light.day = item["day"] if _level(item.get("day")) else None
    # 2.1.165 and older: a dimmed web kiosk is still owed its level.
    old = data.get("web_attempt")
    if (
        isinstance(old, dict)
        and isinstance(old.get("device_id"), str)
        and old["device_id"] not in lights
        and _level(old.get("prior"))
        and _level(old.get("level"))
        and not old.get("overridden")
    ):
        light = lights[old["device_id"]] = _Light()
        light.hold = _new_hold(old["prior"])
        light.hold["level"], light.hold["levels"] = old["level"], [old["level"]]
    return lights


def _stored_wall(wall: object) -> dict | None:
    names = ("slug", "device_id", "brightness", "kiosk_mode")
    fine = isinstance(wall, dict) and all(isinstance(wall.get(name), str) for name in names)
    return wall if fine and "notify" in wall else None


class WallScreen:
    """Natskærm's stored settings and its one rule."""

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
        self.wall: dict | None = None
        self.lights: dict[str, _Light] = {}  # By device id.
        # Each user's panel's last word. Never kept across a restart: a wall must beat again before it is sent anything.
        self._views: dict[str, _View] = {}
        self._saved: dict | None = None
        self._lock = asyncio.Lock()
        self._listeners: list[Callable[[], None]] = []
        self._watch: Callable[[], None] | None = None
        self._watched: set[str] = set()
        self._alarm: Callable[[], None] | None = None
        self._soon: float | None = None  # When the rule wants to run again.
        self._said: str | None = None
        self._closed = False

    def _data(self) -> dict:
        return {
            "auto_dim": self.auto_dim,
            "night_from": self.night_from,
            "night_until": self.night_until,
            "night_brightness": self.night_brightness,
            "wall": self.wall,
            "lights": {key: data for key, light in self.lights.items() if (data := light.data())},
        }

    async def async_load(self) -> None:
        try:
            data = await self._store.async_load()
        except Exception:
            data = None
        if isinstance(data, dict):
            self._saved = data
            self.auto_dim = data.get("auto_dim") is not False
            start, end = data.get("night_from"), data.get("night_until")
            if clock_time(start) and clock_time(end) and start != end:
                self.night_from, self.night_until = start, end
            night = data.get("night_brightness")
            if _level(night):
                self.night_brightness = night
            self.wall = _stored_wall(data.get("wall"))
            self.lights = _stored_lights(data)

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

    async def _send(self, level: int, device: dict) -> bool:
        notify = f"mobile_app_{device['slug']}"
        try:
            async with asyncio.timeout(SEND_TIMEOUT_S):
                await self.hass.services.async_call(
                    "notify",
                    notify,
                    # Companion iOS KioskPushCommand.level treats 0..1 as fractions (1 = full).
                    {
                        "message": "kiosk_set_brightness",
                        "data": {"level": 0.01 if level == 1 else level},
                    },
                    blocking=True,
                )
        except Exception as err:  # Never raise out of the rule; the next check tries again.
            _LOGGER.info("PodView wall brightness not sent: %s", type(err).__name__)
            return False
        return True

    def _web_device(self, user_id: str | None) -> dict | None:
        if not user_id:
            return None
        try:
            device = _web_ipad_identity(self.hass, user_id)
            entry_id = device.pop("entry_id") if device else ""
            if not device or not _registered(
                er.async_get(self.hass), device["brightness"], device["device_id"], entry_id
            ):
                return None
        except Exception:
            # Missing/invalid states or registries never grant brightness access.
            return None
        # A native kiosk elsewhere in the house is the wall.
        bound = self.wall
        if bound and bound.get("slug") != device["slug"] and _kiosk_on(self.hass, bound):
            return None
        return device

    def _device(self, view: _View) -> tuple[dict | None, bool]:
        """The iPad behind the view, and whether it runs the native kiosk."""
        try:
            native = _native_ipad(self.hass, view.user)
        except Exception:
            _LOGGER.debug("PodView heartbeat device lookup failed", exc_info=True)
            return None, False
        if native:
            bound = self.wall
            if bound and bound.get("slug") != native["slug"] and _kiosk_on(self.hass, bound):
                return None, True
            return (native if native["notify"] else None), True
        return self._web_device(view.user), False

    def _report_dim(self, state: str) -> None:
        # Report only the decision, never the identity, prior brightness or command payload.
        self._said = state

    def _seen(
        self,
        user: str,
        client: str | None,
        device: str | None,
        rest: bool,
        idle: bool,
        ran: int,
        dark: bool = False,
    ) -> bool:
        now, last = dt_util.utcnow(), self._views.get(user)
        began = last.began if last and now - last.at < LIVE else now
        self._views[user] = _View(user, client, device, rest, idle, dark, ran, now, began)
        return True

    @callback
    def web_dim_activity(
        self,
        user_id: str,
        device_id: str | None,
        rest: bool,
        uptime_s: int,
        visible_s: int,
        client_id: str | None = None,
        idle_home: bool | None = None,
        dark: bool = False,
    ) -> bool:
        """A heartbeat from an iPad that is not in native kiosk mode. True asks for a check, never a direct send."""
        ran = min(uptime_s, visible_s)
        idle = bool(idle_home) and not rest
        return self._seen(user_id, client_id, device_id, rest, idle, ran, bool(dark) and not rest)

    @callback
    def panel_activity(self, user_id: str, rest: bool, uptime_s: int, visible_s: int) -> bool:
        """A heartbeat from the Companion app on an iPad that asks for nothing itself (the native kiosk)."""
        return self._seen(user_id, None, None, rest, False, min(uptime_s, visible_s))

    @callback
    def panel_left(self, user_id: str, client_id: str | None, stays: bool = False) -> bool:
        """The page said goodbye. Only when the app stays on screen (another Home Assistant view) can the light be
        given back now; else it waits for the next visit, for the app is closing or the page is loading."""
        view = self._views.get(user_id)
        if view is None or view.client != client_id:
            return False
        if not stays:
            del self._views[user_id]
            return False
        ran = view.ran + int((dt_util.utcnow() - view.at).total_seconds())
        self._views[user_id] = view._replace(
            rest=False, idle=False, dark=False, ran=ran, at=dt_util.utcnow()
        )
        return True

    def night(self) -> bool:
        """Natskærm is on and the clock is in its hours."""
        return self.auto_dim and is_night(self._now(), self.night_from, self.night_until)

    def _wake(self, seconds: float) -> None:
        """The rule's own alarm: when the page has settled, or a command may go out again."""
        self._soon = seconds if self._soon is None else min(self._soon, seconds)

    @callback
    def _set_alarm(self) -> None:
        if self._alarm is not None:
            self._alarm()
            self._alarm = None
        if self._soon is not None and not self._closed:

            async def ring(now: datetime) -> None:
                self._alarm = None
                await self.async_reconcile(now)

            self._alarm = async_call_later(self.hass, self._soon, ring)

    async def async_reconcile(self, _now: Any = None) -> None:
        """The one rule, run by every trigger, for each panel on screen."""
        async with self._lock:
            if self._closed:
                return
            self._soon = self._said = None
            # The panel that asks for something has the last word in the report.
            for view in sorted(self._views.values(), key=lambda v: (v.device is not None, v.at)):
                await self._rule(view, dt_util.utcnow())
            self._set_alarm()
            await self._async_save()
            health = self.hass.data.get(HEALTH_KEY)
            if self._said and health is not None:
                health.report_dim(self._said)

    async def _rule(self, view: _View, now: datetime) -> None:
        if not timedelta(0) <= now - view.at < LIVE:
            return
        ran = view.ran + (now - view.at).total_seconds()
        if ran < SETTLED_S:
            self._report_dim("settling")
            self._wake(SETTLED_S - ran + 1)
            return
        device, native = self._device(view)
        asked = native or view.device is not None
        if device is None or (view.device and view.device != device["device_id"]):
            if asked:
                self._report_dim("sensor_unavailable")
                if view.client:
                    record_device_fault(self.hass, "dim_unavailable")
            else:
                self._tell_idle(view)
            return
        if view.client and view.device:
            record_device_fault(self.hass, "dim_unavailable", active=False)
        self.watch(device)
        light = self.lights.setdefault(device["device_id"], _Light())
        if hold := light.hold:
            if hold["done"] and view.began > datetime.fromisoformat(hold["done"]):
                hold["done"] = (
                    view.began.isoformat()
                )  # A command that waited for the app can land now.
            if hold["visit"] == "night":
                hold["since"] = None if view.rest else hold["since"] or view.at.isoformat()
        level = _brightness(self.hass, device)
        light.moved_at = getattr(self.hass.states.get(device["brightness"]), "last_changed", None)
        if asked and view.rest and self.night():
            await self._hold_night(light, device, level, now)
        elif asked and view.client and not native and view.dark and self.night():
            cap = max(DARK_HOME, self.night_brightness)
            await self._hold_cap(light, device, level, now, cap, "dark")
        elif (
            asked
            and view.client
            and not native
            and self.auto_dim
            and (view.rest or view.idle)
            and _on_battery(self.hass, device)
        ):
            cap, visit = (BATTERY_REST, "rest") if view.rest else (BATTERY_HOME, "home")
            await self._hold_cap(light, device, level, now, cap, visit)
        elif light.hold:
            await self._give_back(light, device, level, now)
        else:
            self._tell_idle(view)

    def _tell_idle(self, view: _View) -> None:
        self._report_dim(
            "not_in_ro" if not view.rest else "no_request" if self.night() else "outside_hours"
        )

    def _entered(self, light: _Light, level: int | None) -> dict:
        """The hold to work in, its ``prior`` the level the iPad had by itself."""
        hold = light.hold
        if hold is None:
            hold = light.hold = _new_hold(level if level is not None else light.day)
        elif hold["done"]:
            if level is not None and level not in hold["levels"]:
                hold["prior"] = level
            hold["done"] = None
        elif self._theirs(light, level):
            hold["prior"] = level
        return hold

    def _theirs(self, light: _Light, level: int | None) -> bool:
        """Whether the level the iPad has now is someone else's choice, to be left alone from now on."""
        hold, now = light.hold, dt_util.utcnow()
        if level is None or level == hold["prior"] or level in hold["levels"]:
            return False
        ours = [hold["low"], hold["level"] if hold["level"] != hold["prior"] else None]
        if any(low is not None and abs(level - low) <= DRIFT for low in ours):
            return False  # Auto-brightness nudged it. Nobody asked for a dark wall.
        if hold["visit"] in ("rest", "home", "dark"):
            return True
        since = _aware(hold["since"])
        if since and light.moved_at is not None and light.moved_at > since:
            return True
        if sum(now - at < timedelta(minutes=10) for at in light.strays) > RESTLESS:
            return False
        # A reading from before Ro closed, or one a command did not change: it had its chance to.
        return hold["at"] is None or (
            hold["ok"] or hold["tries"] > 1 or now - datetime.fromisoformat(hold["at"]) >= ANSWER
        )

    async def _hold_night(
        self, light: _Light, device: dict, level: int | None, now: datetime
    ) -> None:
        hold = light.hold
        if hold is None or hold["visit"] != "night":
            if level is None and hold is None and light.day is None:
                # Dimming without knowing the way back would leave the iPad dark.
                self._report_dim("sensor_unavailable")
                record_device_fault(self.hass, "dim_unavailable")
                return
            hold = self._entered(light, level)
            hold["visit"], hold["manual"], hold["since"] = "night", False, None
        there = await self._drive(light, self.night_brightness, device, level, now, light.doubt)
        self._tell(hold, there, "at_target", "dim_requested", "dim_unconfirmed", now)

    async def _hold_cap(
        self,
        light: _Light,
        device: dict,
        level: int | None,
        now: datetime,
        cap: int,
        visit: str,
    ) -> None:
        """At most ``cap``, never raised, and a level chosen meanwhile wins until the next visit."""
        hold = light.hold
        if level is None:
            self._report_dim("sensor_unavailable")
            return
        if hold is None and level <= cap:
            self._report_dim("at_target" if level == cap else "already_darker")
            return
        if hold is None or hold["visit"] != visit:
            hold = self._entered(light, level)
            hold["visit"], hold["manual"], hold["since"] = visit, False, None
            hold["tries"] = 0
        elif self._theirs(light, level) or (
            level == hold["prior"] and level > cap == hold["level"] and hold["ok"]
        ):  # Also when the level they chose is the one from before.
            hold["prior"], hold["manual"] = level, True
            hold["level"] = hold["low"] = None  # It is no longer at a level of ours.
        if hold["manual"]:
            self._report_dim("manual_override")
            return
        want = min(hold["prior"] if hold["prior"] is not None else cap, cap)
        nudged = 0 < want - level <= DRIFT and want == hold["level"] == cap
        if nudged and (visit != "dark" or hold["low"] == cap):  # Ro's level can be this near.
            hold["ok"], hold["tries"], hold["low"] = True, 0, want  # Never raised for a nudge.
            self._report_dim("at_target")
            return
        # Only the dimming is a courtesy. An iPad that is darker than this is still owed its light.
        capped = level > want == hold["level"] == cap
        if capped and not hold["ok"] and hold["tries"] >= CAP_TRIES:
            self._report_dim("dim_unconfirmed")
            return
        there = await self._drive(light, want, device, level, now)
        self._tell(hold, there, "at_target", "dim_requested", "dim_unconfirmed", now)

    async def _give_back(
        self, light: _Light, device: dict, level: int | None, now: datetime
    ) -> None:
        hold = light.hold
        if self._theirs(light, level):
            hold["prior"] = level
        hold["visit"], hold["manual"] = None, False
        hold["since"] = hold["since"] or now.isoformat()
        prior = hold["prior"]
        if prior is None:
            light.hold = None
            return
        if hold["done"]:
            if level not in hold["levels"] or level == prior:
                if now - datetime.fromisoformat(hold["done"]) >= LATE:
                    light.hold = None
                return
            hold["done"] = None  # A late command darkened it after all.
        there = await self._drive(light, prior, device, level, now)
        self._tell(hold, there, "restored", "restore_requested", "dim_restore_failed", now)
        if there:
            light.day, hold["low"] = prior, None
            if hold["loose"]:
                hold["done"] = now.isoformat()
            else:
                light.hold = None

    def _tell(
        self, hold: dict, there: bool | None, good: str, sent: str, fault: str, now: datetime
    ) -> None:
        if there:
            self._report_dim(good)
            record_device_fault(self.hass, fault, active=False)
            return
        # The third attempt starts the confirmation window. Check again at its end without
        # changing the command backoff, even if another heartbeat arrives in the meantime.
        overdue = hold["tries"] > 2 and not hold["ok"]
        if hold["tries"] == 3 and hold["at"]:
            remaining = ANSWER - (now - datetime.fromisoformat(hold["at"]))
            if timedelta(0) < remaining <= ANSWER:
                self._wake(remaining.total_seconds())
                overdue = False
        if overdue:
            record_device_fault(self.hass, fault)
        self._report_dim("send_failed" if there is None else fault if overdue else sent)

    async def _drive(
        self,
        light: _Light,
        want: int,
        device: dict,
        level: int | None,
        now: datetime,
        doubt: bool = False,
    ) -> bool | None:
        """True when the sensor confirms the level, False while pending, None on notify failure."""
        hold = light.hold
        same = hold["level"] == want
        near = level is not None and (level == want or (same and level == hold["rounded"]))
        if level is not None and not near and same and hold["tries"] > 1:
            # An iPad that answers twice with the level next to it cannot come closer.
            near = abs(level - want) == 1
            hold["rounded"] = level if near else None
        if near and not doubt and (same or hold["ok"]):
            hold["level"], hold["ok"], hold["tries"] = want, True, 0
            hold["low"] = want if want != hold["prior"] else None
            return True
        if not same:
            hold["rounded"] = None
        if not same or (hold["ok"] and level is not None):
            hold["tries"] = 0  # Another level, or one that was there and moved away.
        if level is None and hold["tries"] >= BLIND_TRIES:
            return False
        if not device["notify"]:
            return False
        wait = self._pause(light, want, now)
        if wait > 0:
            self._wake(wait)
            return False
        if not hold["ok"]:
            hold["loose"] = True
        elif same and not doubt:
            light.strays.append(now)
        hold["level"], hold["at"], hold["ok"] = want, now.isoformat(), False
        hold["tries"] += 1
        if want != hold["prior"]:
            hold["levels"] = [*(level for level in hold["levels"] if level != want), want]
        light.recent.append(now)
        light.doubt = False
        # What was sent must be known after a restart in the middle of it.
        await self._async_save()
        sent = await self._send(want, device)
        self._wake(GAPS[min(hold["tries"], len(GAPS) - 1)])
        return False if sent else None

    def _pause(self, light: _Light, want: int, now: datetime) -> float:
        """Seconds until the next command may go out."""
        hold = light.hold
        if hold["at"] is None:
            return 0
        gap = GAPS[min(hold["tries"], len(GAPS) - 1)]
        if hold["tries"] == 0 and hold["level"] == want:
            for within, most, pause in FIGHTS:
                if sum((now - at).total_seconds() < within for at in light.recent) > most:
                    gap = max(gap, pause)
        sent = datetime.fromisoformat(hold["at"])
        since = (now - sent).total_seconds()
        if (
            hold["tries"] > 1
            and GAPS[1] <= since < gap
            and light.moved_at is not None
            and light.moved_at - sent > ANSWER
            and (light.ahead_at is None or now - light.ahead_at >= AHEAD)
        ):
            light.ahead_at = now
            return 0
        return gap - since if 0 <= since < gap else 0

    async def async_sync(self, _now: Any = None) -> None:
        await self.async_reconcile()

    @callback
    def _sensor_changed(self, _event: Any) -> None:
        self.hass.async_create_task(self.async_reconcile())

    def watch(self, device: dict) -> None:
        """Holds the level: the iPad's brightness or battery changing runs the rule."""
        battery = _battery_sensors(self.hass, device["device_id"])["state"]
        wanted = {device["brightness"], *([battery] if battery else [])}
        if self._closed or wanted <= self._watched:
            return
        self._watched |= wanted
        if self._watch is not None:
            self._watch()
        self._watch = async_track_state_change_event(
            self.hass, sorted(self._watched), self._sensor_changed
        )

    def schedule(self) -> None:
        """The time listeners at the night's two ends; registered again whenever the hours change."""
        self.cancel_schedule()
        for text in (self.night_from, self.night_until):
            hour, minute = clock_time(text) or (0, 0)
            self._listeners.append(
                async_track_time_change(
                    self.hass, self.async_reconcile, hour=hour, minute=minute, second=0
                )
            )
        if self.wall:
            self.watch(self.wall)

    def cancel_schedule(self) -> None:
        for remove in self._listeners:
            remove()
        self._listeners = []

    def close(self) -> None:
        """For good: a command that is still on its way starts nothing new."""
        self._closed, self._soon = True, None
        self.cancel_schedule()
        self._set_alarm()
        if self._watch is not None:
            self._watch()
            self._watch = None

    async def async_update(self, data: dict) -> None:
        """Takes Natskærm's settings a call carries, then runs the rule; a call with none of them only reads."""
        if not (_SETTINGS & data.keys()):
            return
        start = data.get("night_from", self.night_from)
        end = data.get("night_until", self.night_until)
        if clock_time(start) is None or clock_time(end) is None or start == end:
            raise ServiceValidationError(
                "Natskærmen skal starte og slutte på to forskellige tidspunkter"
            )
        hours = (start, end) != (self.night_from, self.night_until)
        self.night_from, self.night_until = start, end
        self.night_brightness = data.get("night_brightness", self.night_brightness)
        if "auto_dim" in data:
            self.auto_dim = data["auto_dim"]
        await self._async_save()
        if hours:
            self.schedule()
        await self.async_reconcile()

    def answer(self, device: dict | None, user_id: str | None = None) -> dict:
        kiosk = device is not None and _kiosk_on(self.hass, device)
        tablet = self._web_device(user_id) if device and device.get("source") == "user" else None
        try:
            batteries = batteries_of_user(self.hass, user_id)
        except Exception:  # The registries could not be read: the rest of the answer still stands.
            _LOGGER.debug("PodView battery lookup failed", exc_info=True)
            batteries = []
        return {
            "ok": True,
            "device": device,
            "batteries": batteries,
            "web_dim_device_id": tablet["device_id"] if tablet and tablet == device else None,
            "auto_dim": self.auto_dim,
            "day_brightness": None,  # Gone (the iPad's own); kept for panels that still read it.
            "night_brightness": self.night_brightness,
            "dims_dark_home": True,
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
        screen.close,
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
        # A phone in kiosk mode, or a second kiosk opening PodView, does not take the wall over.
        if device is not None and _kiosk_on(hass, device) and not _is_phone(device):
            bound = screen.wall
            if not bound or bound["slug"] == device["slug"] or not _kiosk_on(hass, bound):
                if screen.wall != device:
                    screen.wall = device
                    screen.watch(device)
        await screen.async_update(dict(call.data))
        return screen.answer(device, user.id)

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
