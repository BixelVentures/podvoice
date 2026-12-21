"""The wall's screen (»Skærm og enhed«): which Companion device is the wall, and its Natskærm.

The wall is the iPad running the Home Assistant Companion app in kiosk mode. It is the ``mobile_app`` device the
signed-in Home Assistant user registered (the mobile_app config entry's data holds the user id), not the first one
by name: the Green has the family iPad and iPhones that also expose kiosk sensors. Only when the asking user has no
such device is the old rule used (the device in kiosk mode first, then by name).

``podvoice.wall`` (any signed-in user) answers which device that is, and takes Natskærm's settings: ``auto_dim``
(Natskærm, on by default), its hours ``night_from`` and ``night_until`` (»HH:MM«, Home Assistant's time zone; 21:00 and
07:00 by default, never the same) and ``night_brightness`` (0 to 100, 10 by default). Asked by a user whose device is in
kiosk mode, it also remembers that device as the wall Natskærm dims.

For native kiosk, by day nothing is sent; the iPad keeps its own brightness and its own logic. In
Natskærm's hours while Ro is showing (including the photo peek) the wall is set to the night level and held there:
whenever the iPad's kiosk brightness sensor reports another level, the night level is sent again (with
``notify.mobile_app_<device>`` / ``kiosk_set_brightness``), at most once per ``HOLD_GAP`` during a hold. Only to a
wall whose panel is on screen and settled (a recent heartbeat from a page that has run ``SETTLED_S``): a level that
reached the Companion app while it came back from the home screen froze it, and one sent to a closed app arrives as
Apple pushes that land all at once. The time listener at ``night_from``, the sensor, the settled panel heartbeat,
the 5-minute check and Home Assistant's start all run the same rule.

With native kiosk explicitly off, only an opted-in, settled iPad Companion heartbeat can request a single
check. On battery, cap idle Hjem at 50% and daytime Ro at 30%. Natskærm still owns Ro at night.
Restore the original level only while the iPad still reports our change. Manual overrides win.
"""

from __future__ import annotations

import asyncio
import logging
import re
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
# Limit repeat sends of the same target, never small adjustments to the requested percentage.
HOLD_GAP = timedelta(minutes=2)
# The wall counts as live while its panel's heartbeat (every minute while shown) is this young, and settled once its
# page has run SETTLED_S (heartbeat uptime).
LIVE = timedelta(seconds=150)
SETTLED_S = 30
HOME_IDLE_S = 60
BATTERY_HOME, BATTERY_REST = 50, 30
# Companion updates this sensor on changes, not on every panel heartbeat. A bound, live panel can
# use an unchanged reading from the last day, never a restored state or proof of a later command.
WEB_READING_AGE = timedelta(days=1)


class _WebRequest(NamedTuple):
    user: str
    device: str
    client: str | None
    at: datetime
    release: bool
    battery_limit: int | None = None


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
        if (device.model or "").lower().startswith("ipad")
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


def _web_ipad(hass: HomeAssistant, user_id: str, max_age: timedelta) -> dict | None:
    device = _web_ipad_identity(hass, user_id)
    if not device:
        return None
    entry_id = device.pop("entry_id")
    if not _registered(er.async_get(hass), device["brightness"], device["device_id"], entry_id):
        return None
    reading = hass.states.get(device["brightness"])
    if not reading or reading.attributes.get("restored"):
        return None
    value = float(reading.state)
    if (
        not 0 <= value <= 100
        or not timedelta(0) <= dt_util.utcnow() - reading.last_reported < max_age
    ):
        return None
    return device


def _on_battery(hass: HomeAssistant, device: dict) -> bool:
    """Only the bound iPad's Companion battery state can authorize a battery cap."""
    try:
        entities = er.async_get(hass)
        entity_id = f"sensor.{device['slug']}_battery_state"
        entry_id = entities.async_get(device["brightness"]).config_entry_id
        if not _registered(entities, entity_id, device["device_id"], entry_id):
            return False
        state = hass.states.get(entity_id)
        return bool(
            not entities.async_get(entity_id).disabled_by
            and state
            and not state.attributes.get("restored")
            and state.state.lower().replace("_", " ") == "not charging"
            and timedelta(0) <= dt_util.utcnow() - state.last_reported < WEB_READING_AGE
        )
    except Exception:
        return False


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
        # The last night level sent: {"level", "at" (ISO time)}.
        self.sent: dict | None = None
        self._web_request: _WebRequest | None = None
        self._web_attempt: dict | None = None
        # None until a panel reports Ro. Never persist view/liveness across HA restarts.
        self._in_ro: bool | None = None
        self._settled_at: datetime | None = None
        self._apply_on_entry = False
        self._held_on_exit = False
        self._saved: dict | None = None
        self._lock = asyncio.Lock()
        self._listeners: list[Callable[[], None]] = []
        self._watch: Callable[[], None] | None = None

    def _data(self) -> dict:
        return {
            "auto_dim": self.auto_dim,
            "night_from": self.night_from,
            "night_until": self.night_until,
            "night_brightness": self.night_brightness,
            "wall": self.wall,
            "sent": dict(self.sent) if self.sent else None,
            "web_attempt": dict(self._web_attempt) if self._web_attempt else None,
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
            self.wall = data.get("wall") if isinstance(data.get("wall"), dict) else None
            sent = data.get("sent")
            if isinstance(sent, dict) and _level(sent.get("level")) and _when(sent.get("at")):
                self.sent = {"level": sent["level"], "at": sent["at"]}
            attempt = data.get("web_attempt")
            if (
                isinstance(attempt, dict)
                and _level(attempt.get("level"))
                and (at := _when(attempt.get("at")))
                and at.tzinfo is not None
            ):
                self._web_attempt = dict(attempt)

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

    async def _send(self, level: int, wall: dict | None = None) -> bool:
        if wall is None:
            wall = self.wall
        notify = f"mobile_app_{wall['slug']}" if wall else None
        if not wall or not notify or not self.hass.services.has_service("notify", notify):
            return False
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

    def _web_device(self, user_id: str | None, max_age: timedelta = WEB_READING_AGE) -> dict | None:
        if not user_id:
            return None
        try:
            device = _web_ipad(self.hass, user_id, max_age)
        except Exception:
            # Missing/invalid states or registries never grant brightness access.
            return None
        if (
            device
            and self.wall
            and (
                self.wall.get("device_id") != device["device_id"]
                or self.wall.get("slug") != device["slug"]
            )
        ):
            return None
        return device

    def _night_date(self) -> str:
        """Local start date of this night. Midnight alone must never re-arm a command."""
        now = self._now()
        hour, minute = clock_time(self.night_from) or (0, 0)
        if (now.hour, now.minute) < (hour, minute):
            now -= timedelta(days=1)
        return now.date().isoformat()

    def _report_dim(self, state: str) -> None:
        # Report only the decision, never the identity, prior brightness or command payload.
        health = self.hass.data.get(HEALTH_KEY)
        if health is not None:
            health.report_dim(state)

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
    ) -> bool:
        """One heartbeat authorizes one check. Only the same client can undo a confirmed hold."""
        pending = self._web_request
        if pending and (pending.user, pending.client) == (user_id, client_id):
            self._web_request = None
        elif pending and pending.client:
            return False
        last = self._web_attempt
        if (
            last
            and last.get("client")
            and (
                not client_id
                or (last.get("client") != client_id and last.get("night") == self._night_date())
                or last.get("user") != user_id
                or (device_id and last.get("device_id") != device_id)
            )
        ):
            if client_id:
                self._report_dim("different_owner")
            return False
        night_rest = rest and self.night()
        battery_limit = None
        if device_id and client_id and self.auto_dim and not night_rest and idle_home is not None:
            if rest:
                battery_limit = BATTERY_REST
            elif idle_home:
                battery_limit = BATTERY_HOME
        release = not device_id or (not night_rest and battery_limit is None)
        if release:
            if not client_id or not last or last.get("client") != client_id:
                if client_id:
                    self._report_dim(
                        "not_in_ro"
                        if not rest
                        else "outside_hours"
                        if not self.night()
                        else "no_request"
                    )
                return False
            device_id = last["device_id"]
        elif min(uptime_s, visible_s) < (SETTLED_S if rest else HOME_IDLE_S):
            if client_id:
                self._report_dim("settling")
            return False
        device = self._web_device(user_id, WEB_READING_AGE if client_id else LIVE)
        if not device or device["device_id"] != device_id:
            if client_id:
                self._report_dim("sensor_unavailable")
                record_device_fault(self.hass, "dim_unavailable")
            return False
        self._web_request = _WebRequest(
            user_id, device_id, client_id, dt_util.utcnow(), release, battery_limit
        )
        return True

    async def _apply_web_request(self, request: _WebRequest) -> None:
        user_id, device_id, client_id, at, release, battery_limit = request
        now = dt_util.utcnow()
        if not timedelta(0) <= now - at < LIVE or (
            not release and battery_limit is None and not self.night()
        ):
            return
        device = self._web_device(user_id, WEB_READING_AGE if client_id else LIVE)
        if not device or device["device_id"] != device_id:
            return
        reading = self.hass.states.get(device["brightness"])
        value = round(float(reading.state))
        target = self.night_brightness
        if client_id:
            record_device_fault(self.hass, "dim_unavailable", active=False)
            if battery_limit is not None:
                if battery_limit == BATTERY_REST and self.night():
                    request = request._replace(battery_limit=None)
                elif not self.auto_dim or not _on_battery(self.hass, device):
                    if not self._web_attempt or self._web_attempt.get("client") != client_id:
                        return
                    request = request._replace(release=True, battery_limit=None)
            await self._apply_bound_dim(request, device, reading, value, now)
            return
        # Older panels have no client identity and cannot acquire a reversible hold.
        last = self._web_attempt
        if last and last.get("device_id") == device_id and last["level"] == target:
            sent_at = datetime.fromisoformat(last["at"])
            if reading.last_reported <= sent_at:
                return
            if value == target:
                last["confirmed"] = True
            if last.get("confirmed") is not True or now - sent_at < HOLD_GAP:
                return
        if value == target:
            return
        # A notify return (even success) is not evidence that the iPad changed. Reserve the attempt before
        # dispatch, including on timeout. No retry until this device actually reported the requested level.
        self._web_attempt = {"device_id": device_id, "level": target, "at": now.isoformat()}
        await self._send(target, device)

    async def _apply_bound_dim(
        self, request: _WebRequest, device: dict, reading: Any, value: int, now: datetime
    ) -> None:
        """Save the pre-Ro level once. Never fight an intervening adjustment or retry an unknown send."""
        last = self._web_attempt
        prior = value
        if last and not request.release:
            sent = datetime.fromisoformat(last["at"])
            expired = (
                (last["night"] != self._night_date())
                if last.get("night")
                else now - sent >= WEB_READING_AGE
            )
            # A continuous daytime hold may cross into Natskærm. Keep its original level.
            if expired and not (last.get("battery") and last.get("client") == request.client):
                # A new night is a distinct request, and still needs newer device evidence.
                if reading.last_reported <= sent:
                    self._report_dim("awaiting_reading")
                    return
                self._web_attempt = last = None
        if last and last.get("device_id") == request.device:
            sent = datetime.fromisoformat(last["at"])
            restoring = last.get("restoring", False)
            fault = "dim_restore_failed" if restoring else "dim_unconfirmed"
            if not last.get("confirmed"):
                # The sensor may still carry the previous value after notify returned. A late unrelated
                # change to the same level is not confirmation of our command.
                if value != last["level"] or not sent < reading.last_reported < sent + LIVE:
                    if now - sent >= LIVE:
                        self._report_dim(fault)
                        record_device_fault(self.hass, fault)
                    else:
                        self._report_dim("restore_requested" if restoring else "dim_requested")
                    return
                last["confirmed"] = True
                last["changed"] = getattr(
                    reading, "last_changed", reading.last_reported
                ).isoformat()
                record_device_fault(self.hass, fault, active=False)
            if restoring:
                self._report_dim("restored")
                self._web_attempt = None
                if request.release:
                    return
            elif not last.get("client"):
                # An older panel never saved the pre-Ro value. Do not invent a restoration.
                self._web_attempt = None
                return
            else:
                changed = getattr(reading, "last_changed", None)
                if value != last["level"] or (
                    changed and changed.isoformat() != last.get("changed")
                ):
                    last["overridden"] = True
                if last.get("overridden"):
                    self._report_dim("manual_override")
                    if request.release:
                        self._web_attempt = None
                    return
                prior = last.get("prior")
                if not _level(prior):
                    return
        elif request.release:
            return
        ceiling = request.battery_limit or self.night_brightness
        target = prior if request.release else min(prior, ceiling)
        if target == value:
            self._report_dim(
                "restored"
                if request.release
                else "at_target"
                if value == ceiling
                else "already_darker"
            )
            return
        self._web_attempt = {
            "device_id": request.device,
            "user": request.user,
            "client": request.client,
            "night": self._night_date(),
            "level": target,
            "at": now.isoformat(),
            "prior": prior,
            "restoring": request.release,
            "battery": request.battery_limit is not None,
        }
        self._report_dim("restore_requested" if request.release else "dim_requested")
        if not await self._send(target, device):
            self._report_dim("send_failed")
            record_device_fault(
                self.hass, "dim_restore_failed" if request.release else "dim_unconfirmed"
            )

    @callback
    def panel_activity(self, user_id: str, rest: bool, uptime_s: int, visible_s: int) -> bool:
        """Record only the selected kiosk user's view. True asks for a check, never a direct send."""
        if self._in_ro is None:
            # From now on an unrelated panel's global health cannot stand in for this wall.
            self._in_ro = False
        if not self.wall:
            return False
        try:
            devices = devices_of_user(self.hass, user_id)
        except Exception:
            _LOGGER.debug("PodView heartbeat device lookup failed", exc_info=True)
            return False
        if not devices or devices[0]["slug"] != self.wall["slug"]:
            return False
        settled = min(uptime_s, visible_s) >= SETTLED_S
        if self._in_ro and not rest:
            self._held_on_exit = self.sent is not None and self._reading() == self.sent["level"]
        # The last reading may still be from before the wall was opened. Apply once on
        # entry, still respecting the repeat guard and the foreground settling time.
        if rest and (not self._in_ro or not settled or not self.wall_live()):
            self._apply_on_entry = True
        self._in_ro = rest
        self._settled_at = dt_util.utcnow() if settled else None
        return rest and settled and self.night()

    def wall_live(self) -> bool:
        """Whether the wall's panel is on screen and settled: its heartbeat is recent and its page has run SETTLED_S
        (a page that just loaded, often the app coming back from the home screen, is left alone)."""
        if self._in_ro is not None:
            return self._settled_at is not None and dt_util.utcnow() - self._settled_at < LIVE
        # Older panels have no Ro field. Keep their clock-based policy.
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
        except (ValueError, OverflowError, TypeError):
            return None
        return value if value is not None and 0 <= value <= 100 else None

    def night(self) -> bool:
        """Natskærm is on and the clock is in its hours."""
        return self.auto_dim and is_night(self._now(), self.night_from, self.night_until)

    def wanted(self) -> int | None:
        """Only Ro at night. In the active panel leave brightness to iPadOS."""
        return self.night_brightness if self.night() and self._in_ro is not False else None

    def _need(self, level: int, now: datetime) -> bool:
        sent = self.sent
        # A reversal may still match the old sensor value while a different level is in flight.
        if sent is not None and sent["level"] != level:
            return True
        reading = self._reading()
        if self._apply_on_entry and self._held_on_exit and reading is not None and reading != level:
            # iPadOS changed a previously confirmed level while in Hjem. This is a new hold,
            # not a retry of an unanswered command.
            return True
        if not self._apply_on_entry and reading == level:
            return False
        if sent is None:
            return True
        return now - (_when(sent["at"]) or now) >= HOLD_GAP

    async def async_reconcile(self, _now: Any = None) -> None:
        """The one rule: at night, send the night level when the wall is not at it (at most once per HOLD_GAP), and
        only to a live, settled wall. By day nothing."""
        async with self._lock:
            if self._web_request:
                request, self._web_request = self._web_request, None
                await self._apply_web_request(request)
                await self._async_save()
                return
            level = self.wanted()
            if level is not None and self.kiosk() and self.wall_live():
                now = self._now()
                target = self.wall
                needed = self._need(level, now)
                self._apply_on_entry = False
                self._held_on_exit = False
                if needed and await self._send(level) and target == self.wall:
                    self.sent = {"level": level, "at": now.isoformat()}
            await self._async_save()

    async def async_sync(self, _now: Any = None) -> None:
        await self.async_reconcile()

    @callback
    def _sensor_changed(self, _event: Any) -> None:
        self.hass.async_create_task(self.async_reconcile())

    def watch(self) -> None:
        """Holds the night level: the wall's brightness sensor changing runs the rule."""
        if self._watch is not None:
            self._watch()
            self._watch = None
        if self.wall:
            self._watch = async_track_state_change_event(
                self.hass, [self.wall["brightness"]], self._sensor_changed
            )

    def schedule(self) -> None:
        """The time listener at the night's start; registered again whenever the hours change."""
        self.cancel_schedule()
        hour, minute = clock_time(self.night_from) or (0, 0)
        self._listeners.append(
            async_track_time_change(
                self.hass, self.async_reconcile, hour=hour, minute=minute, second=0
            )
        )
        self.watch()

    def cancel_schedule(self) -> None:
        for remove in self._listeners:
            remove()
        self._listeners = []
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
        return {
            "ok": True,
            "device": device,
            "web_dim_device_id": tablet["device_id"] if tablet and tablet == device else None,
            "auto_dim": self.auto_dim,
            "day_brightness": None,  # Gone (the iPad's own); kept for panels that still read it.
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
        chosen = screen.wall
        if device is not None and device["source"] == "user" and _kiosk_on(hass, device):
            screen.wall = device
        elif screen.wall is None and device is not None and _kiosk_on(hass, device):
            screen.wall = device
        if screen.wall != chosen:
            if not chosen or chosen["slug"] != screen.wall["slug"]:
                screen.sent = None
                screen._settled_at = None
            screen.watch()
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
