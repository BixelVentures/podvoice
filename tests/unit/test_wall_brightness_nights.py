"""The wall iPad's brightness across whole nights: a fake clock, a fake iPad and a fake panel drive the real
wall_screen.py and panel_ws.py (setup, heartbeats, leave, podvoice.wall, sensor and time listeners) and an oracle
checks the owner's rules all the way.

R1 at night in Ro the iPad is at exactly the night level, and gets back there after every disturbance.
R2 leaving Ro gives back the level from before, once, unless a person chose another; never left dark.
R3 only to a live, settled wall, and only the bound, unambiguous iPad.
R4 no flooding: silence when nothing moves, backing off when the iPad never answers.
R5 by day on battery (web kiosk): 50 % idle Hjem, 30 % Ro, never raised, a person wins, undone on charge or touch.

A broken rule raises ``Broken`` with the last events. The oracle knows what really happened on the iPad; it never reads
the controller's own fields. The facts about the iPad app are from its source (KioskPushCommand, KioskBrightnessSensor,
PeriodicUpdateManager): 0 < level <= 1 is a fraction, a changed level is reported after 0.5 s, every sensor is sent
again when the app opens and then every 15 minutes, and only the foreground app runs a command.
"""

from __future__ import annotations

import asyncio
import heapq
import importlib
import json
import random
import sys
import types
from collections import Counter, deque
from collections.abc import Callable
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[2]
PACKAGE = "podvoice_nights_under_test"
TZ = timezone(timedelta(hours=1))
DAY0 = datetime(2026, 12, 1, tzinfo=TZ)
MINUTE, HOUR, DAY = 60, 3600, 86400

# The owner's bounds. A repeat waits up to 2 minutes and then for a beat (60 s), plus the push itself.
BOUND = 200
# After several lost pushes in a row the next try may be this far off (R4 asks for the back-off).
BACKOFF_MAX = 10 * MINUTE + 30
LIVE, SETTLED = 150, 30
NIGHT_MAX_UNANSWERED = 80
CAP_HOME, CAP_REST = 50, 30
CAP_DARK = 20  # Outside Ro at night while the room's lamps are off, never below Ro's level.
DRIFT = 5
TRACE = 16  # Events shown when a rule breaks.

IPAD, FAM = "fam_ipad", "user-fam"
LEVEL_ID = f"sensor.{IPAD}_kiosk_brightness"
MODE_ID = f"binary_sensor.{IPAD}_kiosk_mode"
BATTERY_ID = f"sensor.{IPAD}_battery_state"


# --- Home Assistant, as far as wall_screen.py and panel_ws.py see it ---------------------------------------------


class Clock:
    """The one clock: seconds since DAY0, moved only by the simulator."""

    t = 0.0

    def utcnow(self) -> datetime:
        return (DAY0 + timedelta(seconds=self.t)).astimezone(UTC)

    def now(self) -> datetime:
        return DAY0 + timedelta(seconds=self.t)


CLOCK = Clock()


def at(text: str, day: int = 0) -> float:
    hour, minute = text.split(":")
    return day * DAY + int(hour) * HOUR + int(minute) * MINUTE


def _later(hass, delay, action):
    seconds = delay.total_seconds() if isinstance(delay, timedelta) else delay
    return hass.listen_time(CLOCK.t + seconds, action)


def _point(hass, action, when):
    return hass.listen_time((when - DAY0).total_seconds(), action)


def _interval(hass, action, interval, **_kwargs):
    every = interval.total_seconds()
    return hass.listen_time(CLOCK.t + every, action, lambda t: t + every)


def _daily(hass, action, hour=None, minute=None, second=0):
    def following(t: float) -> float:
        step = MINUTE if minute is None else HOUR if hour is None else DAY
        offset = (hour or 0) * HOUR + (minute or 0) * MINUTE + (second or 0)
        return ((t - offset) // step + 1) * step + offset

    return hass.listen_time(following(CLOCK.t), action, following)


def _load() -> tuple[Any, Any]:
    def same(func):
        return func

    def anything(*_args, **_kwargs):
        return same

    stubs: dict[str, dict] = {
        f"{PACKAGE}.panel_faults": {"record_device_fault": lambda *args, **kwargs: None},
        "voluptuous": {
            "Required": lambda key, **kwargs: key,
            "Optional": lambda key, **kwargs: key,
            "Invalid": ValueError,
            **{
                name: anything
                for name in ("Schema", "All", "Any", "Range", "Coerce", "Length", "In", "Match")
            },
        },
        "homeassistant": {},
        "homeassistant.config_entries": {"ConfigEntry": object},
        "homeassistant.const": {"STATE_UNAVAILABLE": "unavailable", "STATE_UNKNOWN": "unknown"},
        "homeassistant.components": {},
        "homeassistant.components.websocket_api": {
            "websocket_command": anything,
            "async_response": same,
            "require_admin": same,
            "async_register_command": lambda *args: None,
        },
        "homeassistant.core": {
            "HomeAssistant": object,
            "ServiceCall": object,
            "Event": SimpleNamespace,
            "EventStateChangedData": dict,
            "State": object,
            "CALLBACK_TYPE": Callable,
            "SupportsResponse": SimpleNamespace(ONLY="only", OPTIONAL="optional"),
            "callback": same,
        },
        "homeassistant.exceptions": {
            "HomeAssistantError": RuntimeError,
            "ServiceValidationError": ValueError,
            "Unauthorized": PermissionError,
        },
        "homeassistant.helpers": {},
        "homeassistant.helpers.device_registry": {
            "async_get": lambda hass: hass.registry,
            "async_entries_for_config_entry": lambda registry, entry_id: [
                item for item in registry.devices.values() if item.entry_id == entry_id
            ],
        },
        "homeassistant.helpers.entity_registry": {
            "async_get": lambda hass: hass.registry.entities_view,
            "async_entries_for_device": lambda registry, device_id: [
                item for item in registry.entities.values() if item.device_id == device_id
            ],
        },
        "homeassistant.helpers.event": {
            "async_call_later": _later,
            "async_track_point_in_time": _point,
            "async_track_point_in_utc_time": _point,
            "async_track_time_change": _daily,
            "async_track_time_interval": _interval,
            "async_track_state_change_event": lambda hass, ids, action: hass.listen_state(
                "changed", ids, action
            ),
            "async_track_state_report_event": lambda hass, ids, action: hass.listen_state(
                "reported", ids, action
            ),
        },
        "homeassistant.helpers.storage": {"Store": Store},
        "homeassistant.util": {
            "slugify": lambda text: text.lower().replace(" ", "_").replace("-", "_")
        },
        "homeassistant.util.dt": {
            "now": CLOCK.now,
            "utcnow": CLOCK.utcnow,
            "as_local": lambda value: value.astimezone(TZ),
            "as_utc": lambda value: value.astimezone(UTC),
            "parse_datetime": datetime.fromisoformat,
            "get_default_time_zone": lambda: TZ,
            "UTC": UTC,
        },
    }
    saved = {name: sys.modules.get(name) for name in stubs}
    for name, values in stubs.items():
        stub = types.ModuleType(name)
        stub.__dict__.update(values)
        sys.modules[name] = stub
        parent, _, child = name.rpartition(".")
        if parent in stubs:
            setattr(sys.modules[parent], child, stub)
    package = types.ModuleType(PACKAGE)
    package.__path__ = [str(ROOT / "custom_components/podvoice")]
    sys.modules[PACKAGE] = package
    try:
        return (
            importlib.import_module(f"{PACKAGE}.wall_screen"),
            importlib.import_module(f"{PACKAGE}.panel_ws"),
        )
    finally:
        for name, previous in saved.items():
            if previous is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = previous


class Store:
    """helpers.storage.Store on the simulator's disk: it outlives a restart, and takes only JSON."""

    def __init__(self, hass, _version, key, **_kwargs) -> None:
        self.disk, self.key = hass.disk, key

    async def async_load(self):
        return json.loads(self.disk[self.key]) if self.key in self.disk else None

    async def async_save(self, data):
        self.disk[self.key] = json.dumps(data)

    def async_delay_save(self, data_func, delay=0):
        self.disk[self.key] = json.dumps(data_func())


class Registry:
    """The Green's shape: the family iPad, and two iPhones that also have kiosk sensors."""

    def __init__(self) -> None:
        self.devices: dict[str, SimpleNamespace] = {}
        self.entities: dict[str, SimpleNamespace] = {}
        self.entries: list[SimpleNamespace] = []
        self.entities_view = SimpleNamespace(async_get=self.entities.get, entities=self.entities)
        self.add("ipad", FAM, "Fam iPad", "iPad13,16")
        self.add("anna", "user-anna", "Anna iPhone", "iPhone15,2")
        self.add("jens", "user-jens", "Jens iPhone", "iPhone16,1")

    def async_get(self, device_id):
        return self.devices.get(device_id)

    def add(self, key: str, user: str, name: str, model: str) -> None:
        slug, device_id, entry_id = name.lower().replace(" ", "_"), f"dev-{key}", f"entry-{key}"
        self.devices[device_id] = SimpleNamespace(
            id=device_id, name=name, name_by_user=None, model=model, entry_id=entry_id
        )
        self.entries.append(
            SimpleNamespace(
                entry_id=entry_id,
                data={
                    "user_id": user,
                    "device_id": f"app-{key}",
                    "device_name": name,
                    "webhook_id": f"hook-{key}",
                },
            )
        )
        for entity_id, unique_id in (
            (f"sensor.{slug}_kiosk_brightness", "kioskBrightness"),
            (f"binary_sensor.{slug}_kiosk_mode", "kioskMode"),
            (f"sensor.{slug}_battery_state", "battery_state"),
        ):
            self.entities[entity_id] = SimpleNamespace(
                entity_id=entity_id,
                device_id=device_id,
                config_entry_id=entry_id,
                platform="mobile_app",
                unique_id=f"hook-{key}_{unique_id}",
                disabled_by=None,
            )


class Hass:
    """One run of Home Assistant. A restart makes a new one on the same disk and registry."""

    def __init__(self, sim: Sim) -> None:
        self.sim, self.disk, self.registry = sim, sim.disk, sim.registry
        self.data: dict[str, Any] = {}
        self.up = True
        self.tasks: list = []
        self.handlers: dict[tuple[str, str], Callable] = {}
        self.kept: dict[str, SimpleNamespace] = {}
        self.listeners: list[tuple[str, frozenset, Callable]] = []
        self.states = SimpleNamespace(get=self.kept.get, async_all=self._all)
        self.services = SimpleNamespace(
            has_service=self._has_service,
            async_call=sim.command,
            async_register=lambda domain, name, handler, **kwargs: self.handlers.update(
                {(domain, name): handler}
            ),
        )
        self.config_entries = SimpleNamespace(
            async_entries=lambda domain=None: sim.registry.entries if domain == "mobile_app" else []
        )
        self.auth = SimpleNamespace(async_get_user=self._user)
        self.bus = SimpleNamespace(
            async_listen=lambda *args: lambda: None, async_listen_once=lambda *args: lambda: None
        )
        self.companion = False

    async def _user(self, user_id):
        return SimpleNamespace(id=user_id, is_active=True)

    def _all(self, domain=None):
        return [
            self.kept[key]
            for key in sorted(self.kept)
            if domain is None or key.startswith(domain + ".")
        ]

    def _has_service(self, domain, name):
        return self.companion and domain == "notify" and name in self.sim.notify

    def async_create_task(self, coro, *_args, **_kwargs):
        self.tasks.append(coro)

    async_create_background_task = async_create_task

    def listen_time(self, when: float, action: Callable, following: Callable | None = None):
        live = SimpleNamespace(cancel=None)

        def fire():
            if following is not None:
                live.cancel = self.sim.schedule(following(CLOCK.t), fire)
            return action(CLOCK.now()) if self.up else None

        live.cancel = self.sim.schedule(when, fire)
        return lambda: live.cancel()

    def listen_state(self, kind: str, ids, action: Callable):
        item = (kind, frozenset([ids] if isinstance(ids, str) else ids), action)
        self.listeners.append(item)
        return lambda: self.listeners.remove(item) if item in self.listeners else None

    def set_state(self, entity_id: str, value: str, restored: bool = False) -> None:
        now, old = CLOCK.utcnow(), self.kept.get(entity_id)
        attributes = {"restored": True} if restored else {}
        if old is not None and (old.state, old.attributes) == (value, attributes):
            old.last_reported, kind, new = now, "reported", old  # In place, as Home Assistant does.
        else:
            changed = old.last_changed if old is not None and old.state == value else now
            kind = "changed"
            new = self.kept[entity_id] = SimpleNamespace(
                entity_id=entity_id,
                state=value,
                attributes=attributes,
                last_changed=changed,
                last_updated=now,
                last_reported=now,
            )
        for wanted, ids, action in list(self.listeners):
            if wanted == kind and entity_id in ids:
                data = {"entity_id": entity_id, "old_state": old, "new_state": new}
                result = action(SimpleNamespace(data=data, event_type=f"state_{kind}"))
                if isinstance(result, types.CoroutineType):
                    self.tasks.append(result)


wall_screen, panel_ws = _load()


# --- The simulator -----------------------------------------------------------------------------------------------


class Broken(AssertionError):
    def __init__(self, sim: Sim, rule: str, text: str) -> None:
        self.rule, self.text, self.events = rule, text, len(sim.trace)
        self.trace = "\n    ".join(
            [sim.title, *sim.trace[-TRACE:], f"{sim.clock()}  !! {rule}: {text}"]
        )
        super().__init__(f"{rule}: {text}\n    {self.trace}")


class Sim:
    """The iPad, its panel (health.ts, idle-home.ts), Home Assistant, and what must hold between them."""

    def __init__(
        self,
        mode: str = "web",
        level: int = 70,
        night: tuple[str, str] = ("21:00", "07:00"),
        night_level: int = 10,
        battery: str = "Charging",
        start: float = at("20:00"),
        seed: int = 0,
        settings: bool = True,
        periodic: bool = True,
    ) -> None:
        CLOCK.t = start
        self.mode, self.rng = mode, random.Random(seed)
        self.title = (
            f"{mode} kiosk, seed {seed}: {level} %, night {night[0]}-{night[1]} at {night_level} %"
        )
        self.trace: list[str] = []
        self.queue: list[list] = []
        self.order = 0
        self.disk: dict[str, str] = {}
        self.registry = Registry()
        self.notify = {f"mobile_app_{slug}" for slug in (IPAD, "anna_iphone", "jens_iphone")}
        # The settings the owner chose.
        self.dim, self.night, self.night_level = True, night, night_level
        self.settings = settings
        # The iPad.
        self.level, self.battery, self.foreground = level, battery, True
        self.push, self.delay = "ok", (60, 400)
        self.last_landing = 0.0
        self.waiting: list[int] = []
        self.keep_waiting = True
        self.periodic = periodic
        self._report: Callable | None = None
        self._periodic: Callable | None = None
        # The panel's page.
        self.client = f"{seed + 1:032x}"
        self.page: float | None = None
        self.visible = 0.0
        self.rest = self.idle = self.eligible = self.beaten = False
        self.lit = True  # The lamps in the wall's room.
        self.connected = True
        self.answer: dict | None = None
        self._beat: Callable | None = None
        self._idle: Callable | None = None
        # What Home Assistant has been told by the wall: the last beat, or None after a leave or restart.
        self.told: SimpleNamespace | None = None
        # The oracle. own: levels that may be given back; maybe: older ones Home Assistant may still believe.
        self.own, self.maybe = {level}, set()
        self.past: deque[int] = deque([level], maxlen=40)  # The levels it had by itself lately.
        self.holding = False  # Home Assistant changed the level and has not given it back.
        self.moved = True  # The level now was not set by Home Assistant.
        self.mover, self.known = "person", CLOCK.t
        self.manual = False
        self.ambiguous = False
        self.unreported = False
        self.calm = CLOCK.t
        self.lost: list[float] = []
        self.phase: tuple = ()
        self.needless = 0
        self.unanswered: list[float] = []
        self.stirs = 0
        self.sent: list[tuple[float, int]] = []
        self.failure: Broken | None = None

    # Time.

    def schedule(self, when: float, action: Callable) -> Callable[[], None]:
        self.order += 1
        item = [when, self.order, action]
        heapq.heappush(self.queue, item)

        def cancel():
            item[2] = None

        return cancel

    def after(self, delay: float, action: Callable) -> Callable[[], None]:
        return self.schedule(CLOCK.t + delay, action)

    async def run(self, seconds: float) -> None:
        end = CLOCK.t + seconds
        while self.queue and self.queue[0][0] <= end:
            when, _, action = heapq.heappop(self.queue)
            if action is None:
                continue
            CLOCK.t = max(CLOCK.t, when)
            await self._do(action())
        CLOCK.t = end

    async def until(self, text: str, day: int = 0) -> None:
        when = at(text, day)
        assert when >= CLOCK.t, f"{text} on day {day} has passed"
        await self.run(when - CLOCK.t)

    async def _do(self, result: Any = None) -> None:
        if isinstance(result, types.CoroutineType):
            await result
        tasks = self.hass.tasks
        while tasks:
            await tasks.pop(0)
        if self.failure:
            raise self.failure

    def clock(self) -> str:
        day, rest = divmod(int(CLOCK.t), DAY)
        return f"d{day} {rest // HOUR:02}:{rest % HOUR // 60:02}:{rest % 60:02}"

    def note(self, text: str) -> None:
        self.trace.append(f"{self.clock()}  {text}")

    def event(self, text: str) -> None:
        """Something happened that Home Assistant may need time (or one command) to answer."""
        self.note(text)
        self.stir()

    def stir(self) -> None:
        self.calm, self.needless = CLOCK.t, 0
        self.stirs += 1

    # Home Assistant.

    async def begin(self) -> Sim:
        self.hass = Hass(self)
        self._companion_up()
        await self._setup()
        if self.settings:
            data = {
                "night_from": self.night[0],
                "night_until": self.night[1],
                "night_brightness": self.night_level,
            }
            await self.wall(FAM, data)
        self._connect()
        await self.open_page()
        self._tick()
        return self

    async def _setup(self) -> None:
        entry = SimpleNamespace(entry_id="podvoice", data={}, options={})
        await wall_screen.async_setup_services(self.hass, entry)
        await self._do()

    def _companion_up(self) -> None:
        """mobile_app is set up: it restores each sensor's last state as if it were new."""
        hass = self.hass
        hass.companion = True
        kept = self.disk.setdefault("mobile_app", json.dumps(self._truth()))
        for entity_id, value in json.loads(kept).items():
            hass.set_state(entity_id, value)

    def _truth(self) -> dict[str, str]:
        kiosk = "on" if self.mode == "native" else "off"
        return {
            LEVEL_ID: str(self.level),
            MODE_ID: kiosk,
            BATTERY_ID: self.battery,
            "sensor.anna_iphone_kiosk_brightness": "40",
            "binary_sensor.anna_iphone_kiosk_mode": "on",
            "sensor.jens_iphone_kiosk_brightness": "55",
            "binary_sensor.jens_iphone_kiosk_mode": "off",
        }

    async def restart(self, down: float = 40) -> None:
        self.event("Home Assistant restarts")
        self.hass.up = False
        self.hass.tasks.clear()
        self.told = None
        await self.run(down)
        self.hass = Hass(self)
        for entity_id in self._truth():
            self.hass.set_state(entity_id, "unavailable", restored=True)
        await self._setup()
        self.after(8, self._companion_up)
        await self.run(12)
        if self.page is not None and self.foreground and self.connected:
            self.answer = await self.wall(FAM)
            await self._idle_sync()
        self.event("Home Assistant is back")

    async def reload_entry(self) -> None:
        self.event("The integration is reloaded")
        wall_screen.async_unload(self.hass)
        await self._setup()

    async def wall(self, user: str, data: dict | None = None) -> dict:
        """The service podvoice.wall, as a panel calls it."""
        call = SimpleNamespace(data=data or {}, context=SimpleNamespace(user_id=user))
        answer = await self.hass.handlers["podvoice", "wall"](call)
        await self._do()
        return answer

    async def change(self, user: str = "user-jens", **data) -> None:
        """The owner changes a setting on another device (or at the wall itself, as FAM)."""
        self.night_level = data.get("night_brightness", self.night_level)
        self.night = (data.get("night_from", self.night[0]), data.get("night_until", self.night[1]))
        self.dim = data.get("auto_dim", self.dim)
        self.event(f"Setting {data} from {user}")
        answer = await self.wall(user, data)
        if user == FAM:
            self.answer, self.manual = answer, False  # Someone stands at the wall.
            await self._idle_sync()

    def _websocket(self, handler: Callable, message: dict, user: str = FAM) -> None:
        connection = SimpleNamespace(user=SimpleNamespace(id=user), send_result=lambda *args: None)
        handler(self.hass, connection, {"id": 1, **message})

    # The iPad.

    async def command(self, domain, service, data, blocking=False, **_kwargs) -> None:
        raw = data["data"]["level"]
        level = round((raw / 100 if raw > 1 else raw) * 100)
        kind = "ok" if self.push != "ok" or self.foreground else "background"
        kind = self.push if self.push != "ok" else kind
        self.note(
            f"HA sends {level} % (iPad at {self.level} %{'' if kind == 'ok' else ', ' + kind})"
        )
        try:
            self._phase()
            self._judge(domain, service, data, level)
        except Broken as err:
            self.failure = self.failure or err  # The controller may swallow what a send raises.
        self.sent.append((CLOCK.t, level))
        if kind == "error":
            self._lose()
            raise RuntimeError("push service did not answer")
        if kind == "lost":
            self._lose()
            return
        late = kind == "late"
        wait = self.rng.uniform(*self.delay) if late else self.rng.uniform(0.3, 1)
        # Apple delivers in order: a later command never overtakes.
        self.last_landing = max(CLOCK.t + wait, self.last_landing + 0.01)
        if late:
            self._lose()
        self.schedule(self.last_landing, lambda: self._land(level, late))

    def _lose(self) -> None:
        self.lost.append(CLOCK.t)

    def _land(self, level: int, late: bool = False) -> None:
        if not self.foreground:
            self.waiting.append(level)
            self._lose()
            return
        if late:
            self.event(f"A late {level} % lands")
        if level not in self._reserved():
            self.own.add(
                level
            )  # Judged when it was sent; one that lands over a newer choice is no harm.
        self.unanswered.clear()
        self.stirs = 0
        if level == self.level:
            return
        self.level = level
        self.holding, self.moved = True, False
        if not late and level in self.own | self.maybe and level not in self._reserved():
            self._given_back()
        self._changed()

    def _given_back(self) -> None:
        self.own, self.maybe = {self.level}, set()
        self.holding, self.moved, self.mover = False, True, "ha"

    def _reserved(self) -> set[int]:
        caps = (CAP_HOME, CAP_REST, self.dark_cap())
        return {self.night_level, *(caps if self.mode == "web" else ())}

    def _changed(self) -> None:
        """The sensor reports 0.5 s after the last change, and only from an app on screen."""
        self.known = float("inf")
        if self._report:
            self._report()
        self._report = self.after(0.5 + self.rng.uniform(0.05, 0.5), self.report)

    def report(self) -> None:
        if not self.foreground:
            self.unreported = True
            return
        if not (self.hass.up and self.hass.companion and self.connected):
            self.unreported = True
            return
        self.hass.set_state(LEVEL_ID, str(self.level))
        self.hass.set_state(BATTERY_ID, self.battery)
        self.disk["mobile_app"] = json.dumps(self._truth())
        self.unreported = False
        if self.sent and self.level == self.sent[-1][1]:
            self.lost.clear()  # Home Assistant knows that pushes land again.
        if self.known > CLOCK.t:
            self.known = CLOCK.t
        if not self.holding:
            self.maybe.clear()

    def _connect(self) -> None:
        """The app opens: every sensor is sent, and again every 15 minutes."""
        if self._periodic:
            self._periodic()
        self.report()
        self._periodic = self.after(15 * MINUTE, self._connect) if self.periodic else None

    async def move(self, level: int, who: str = "person") -> None:
        self.event(f"{who} moves the iPad to {level} %")
        if level == self.level:
            return
        told = self.told
        released = (
            self.foreground
            and told is not None
            and self.connected
            and self.hass.up
            and not (told.rest and self.is_night())
            and not (self.rest and self.is_night())
        )
        self.past.append(level)
        in_ro = self.rest and self.is_night()  # Also while the app is closed.
        ours = {self.night_level, *(self._reserved() if self.holding or self._capped() else ())}
        if any(abs(level - low) <= DRIFT for low in ours):
            who = "auto-brightness"  # This close to one of its levels no one can tell who it was.
        if (self.holding or in_ro) and not released:
            # The level from before stays a right answer.
            if who == "person" or not in_ro or not self.holding:
                self.own.add(level)
        else:
            if who == "person" and self.holding and self.mode == "web":
                # Over a cap Home Assistant set in this visit: theirs for the rest of it.
                now = (self.rest, self.idle, self._dark())
                heard = self.told and (self.told.rest, self.told.idle, self.told.dark) == now
                settled = heard and self.told.ran + CLOCK.t - self.told.at > 32
                self.manual = bool(settled) and any(now)
            self.maybe |= self.own
            self.own, self.holding = {level}, False
        self.level, self.moved, self.mover = level, True, who
        self._changed()

    async def power(self, state: str) -> None:
        self.event(f"Battery: {state}")
        self.battery, self.manual = state, False
        if self.hass.up and self.hass.companion and self.connected and self.foreground:
            self.hass.set_state(BATTERY_ID, state)
            await self._do()

    async def home_screen(self, leave: bool = True) -> None:
        """The app goes to the background (leave: whether iOS lets the page say so)."""
        self.event("The app is closed" + ("" if leave else ", unsaid"))
        await self._hide(leave)
        self.foreground = False
        if self._periodic:
            self._periodic()

    async def app_back(self) -> None:
        self.event("The app is open again")
        self.foreground, self.manual = True, False
        self.visible = CLOCK.t
        waiting, self.waiting = self.waiting, []
        if self.keep_waiting:
            for level in waiting:
                self.after(0.4, lambda level=level: self._land(level, True))
        self._periodic = self.after(1, self._connect)
        await self._idle_sync(reset=True)
        await self._beat_now()
        self._beat_plan()

    # The panel (podview/src/panel/health.ts and idle-home.ts).

    async def open_page(self, wait: float = 0) -> None:
        await self.run(wait)
        self.page = self.visible = CLOCK.t
        self.answer = await self.wall(FAM) if self.hass.up and self.connected else None
        self.after(1.5, self._beat_now)
        await self._idle_sync()
        self._beat_plan()

    async def reload(self, new_client: bool = False) -> None:
        """The page reloads; from Ro it opens on Ro again."""
        self.event("The page reloads" + (" as a new web client" if new_client else ""))
        self.manual = False
        await self._hide(True)
        self.page = None
        if new_client:
            self.client = f"{self.rng.getrandbits(128):032x}"
        await self.open_page(3)
        self.stir()

    def _device(self) -> str | None:
        answer = self.answer
        fits = (
            self.mode == "web"
            and answer
            and answer["auto_dim"]
            and not answer["dims_screen"]
            and answer["device"]
            and answer["device"]["source"] == "user"
        )
        return "dev-ipad" if fits and answer["device"]["device_id"] == "dev-ipad" else None

    def _shown(self) -> bool:
        return self.page is not None and self.foreground

    async def _hide(self, leave: bool) -> None:
        if self.beaten and leave and self.connected and self.hass.up:
            self.told = None
            client = {"web_client": self.client} if self.mode == "web" else {}
            self._websocket(panel_ws.ws_panel_leave, {"type": "podvoice/panel_leave", **client})
        self.beaten = self.idle = self.eligible = False
        for timer in (self._beat, self._idle):
            if timer:
                timer()
        await self._do()

    def _beat_plan(self) -> None:
        if self._beat:
            self._beat()

        async def beat():
            await self._beat_now()
            self._beat = self.after(MINUTE, beat)
            if self.connected and self.hass.up:  # Natskærm's settings are read again every minute.
                self.answer = await self.wall(FAM)
                await self._idle_sync()

        self._beat = self.after(MINUTE, beat)

    async def _beat_now(self) -> None:
        if not (self._shown() and self.connected and self.hass.up):
            return
        uptime, visible = int(CLOCK.t - self.page), int(CLOCK.t - self.visible)
        message = {
            "type": "podvoice/panel_heartbeat",
            "bundle": "b",
            "uptime_s": uptime,
            "visible_s": visible,
            "screen": "home",
            "rest": self.rest,
            "ipad_app": True,
        }
        if self.mode == "web":
            message["web_client"] = self.client
            dark = self._dark()
            if self.rest or self.idle or dark:
                # In Ro it asks whatever it last heard about Natskærm.
                message["web_dim_device_id"] = "dev-ipad"
                message["web_idle_home"] = self.idle
                if dark:
                    message["web_dark"] = True
        self.beaten = True
        self.told = SimpleNamespace(
            at=CLOCK.t,
            ran=min(uptime, visible),
            rest=self.rest,
            idle=self.idle,
            dark=self._dark(),
        )
        self._websocket(panel_ws.ws_panel_heartbeat, message)
        await self._do()

    async def _idle_sync(self, force: bool = False, reset: bool = False) -> None:
        eligible = self._shown() and not self.rest and self._device() is not None
        if reset or eligible != self.eligible:
            if self._idle:
                self._idle()
            self.eligible = eligible
            force = force or self.idle
            self.idle = False

            async def idle():
                self.idle = True
                self.event("Hjem is idle")
                await self._beat_now()

            self._idle = self.after(MINUTE, idle) if eligible else None
        if force:
            await self._beat_now()

    async def ro(self, show: bool = True) -> None:
        if show == self.rest:
            return
        self.event("Ro" if show else "A touch: Hjem")
        self.rest, self.manual = show, False
        await self._idle_sync(force=True)

    async def touch(self) -> None:
        """A touch that stays where it is: on Hjem, or a tapped photo (the peek) in Ro."""
        self.event("A tapped photo in Ro" if self.rest else "A touch on Hjem")
        self.manual = False
        await self._idle_sync(reset=True)

    async def lamps(self, lit: bool) -> None:
        """The lamps in the wall's room, as the panel sees them."""
        self.event("The lamps go " + ("on" if lit else "off"))
        self.lit, self.manual = lit, False
        if self._shown() and not self.rest and self.is_night():
            await self._beat_now()

    def dark_cap(self) -> int:
        return max(CAP_DARK, self.night_level)

    def _dark(self) -> bool:
        return self.mode == "web" and not self.lit and not self.rest and self.is_night()

    async def other_browser(self, rest: bool = False) -> None:
        """The same Home Assistant user has PodView open in a browser on a computer."""
        self.event(f"A computer's PodView beats, Ro {rest}")
        message = {"uptime_s": 5000, "visible_s": 5000, "rest": rest, "screen": "home"}
        self._websocket(
            panel_ws.ws_panel_heartbeat,
            {"type": "podvoice/panel_heartbeat", "bundle": "b", **message},
        )
        await self._do()

    async def other_ipad(self, rest: bool = False) -> None:
        """Someone else in the home opens PodView on their own iPad for a moment."""
        self.event(f"Another person's iPad beats, Ro {rest}")
        if "mobile_app_jens_ipad" not in self.notify:
            self.registry.add("jenspad", OTHER, "Jens iPad", "iPad14,1")
            self.notify.add("mobile_app_jens_ipad")
        self.hass.set_state("sensor.jens_ipad_kiosk_brightness", "80")
        self.hass.set_state("binary_sensor.jens_ipad_kiosk_mode", "off")
        message = {"uptime_s": 40, "visible_s": 40, "rest": rest, "screen": "home"}
        message |= {"ipad_app": True, "web_client": "e" * 32}
        self._websocket(
            panel_ws.ws_panel_heartbeat,
            {"type": "podvoice/panel_heartbeat", "bundle": "b", **message},
            OTHER,
        )
        await self._do()

    def network(self, connected: bool) -> None:
        self.event("The wall's network is " + ("back" if connected else "gone"))
        self.connected = connected
        self.manual = False
        if connected:
            self.after(2, self.report)

    def pushes(self, kind: str) -> None:
        self.event(f"Pushes: {kind}")
        self.push = kind

    # The oracle.

    def is_night(self) -> bool:
        first, last = at(self.night[0]), at(self.night[1])
        now = round(CLOCK.t, 6) % DAY  # As a datetime rounds it.
        inside = first <= now < last if first < last else now >= first or now < last
        return self.dim and inside

    def _hold(self) -> bool:
        """The iPad must be at the night level now."""
        return self._shown() and self.rest and self.is_night()

    def _capped(self) -> bool:
        return self._dark() or (
            self.mode == "web"
            and self.dim
            and self._device() is not None
            and (self.rest or self.idle)
            and self.battery == "Not Charging"
        )

    def _judge(self, domain: str, service: str, data: dict, level: int) -> None:
        """One command, against what Home Assistant could know when it sent it."""
        told, now = self.told, CLOCK.t
        if (domain, service) != ("notify", f"mobile_app_{IPAD}"):
            raise Broken(self, "R3 another device", f"{domain}.{service} got {data}")
        if data["message"] != "kiosk_set_brightness":
            raise Broken(self, "R3 another command", str(data))
        if self.ambiguous:
            raise Broken(self, "R3 ambiguous iPad", "two iPads fit, and one was sent a command")
        if told is None:
            raise Broken(
                self, "R3 no live wall", "the page left, or has not beaten since the start"
            )
        if now - told.at >= LIVE:
            raise Broken(self, "R3 stale wall", f"the last beat is {now - told.at:.0f} s old")
        if told.ran + now - told.at < SETTLED:
            raise Broken(self, "R3 not settled", f"on screen {told.ran + now - told.at:.0f} s")
        ro_night = told.rest and self.is_night()
        own = self.own | self.maybe | set(self.past)  # Which of them is judged by the named nights.
        dark = told.dark and self.is_night()
        limit = self.dark_cap() if dark else CAP_REST if told.rest else CAP_HOME
        capped = told.rest or told.idle or dark
        cap = self.mode == "web" and self.dim and capped and level == limit
        if ro_night:
            if level != self.night_level:
                raise Broken(self, "R1 another level in Ro", f"{level} %, not {self.night_level} %")
        elif level not in own and not cap:
            raise Broken(
                self, "R2 a level nobody chose", f"{level} % outside the night's Ro, own {own}"
            )
        elif cap and level not in own:
            seen = self.hass.states.get(BATTERY_ID)
            if not dark and (seen is None or seen.state != "Not Charging"):
                raise Broken(self, "R5 cap without battery", f"{level} %")
            if level > max(own):
                raise Broken(self, "R5 raised", f"{level} % is over its own {own}")
            if self.manual and now - self.known > 1:
                raise Broken(self, "R5 a person's level by day", f"{level} % over {self.level} %")
        elif self.moved and self.mover == "person" and now - self.known > 5 and level != self.level:
            raise Broken(self, "R2 a person's level", f"{level} % over their {self.level} %")
        if self.unreported:
            pass  # The iPad's answer never reached Home Assistant: it cannot know.
        elif (self.moved is False and level == self.level) or (
            level == self.level and now > self.known + 1
        ):
            self.needless += 1
            if self.needless > 1:
                raise Broken(self, "R4 needless", f"{level} % again to an iPad already there")
        elif level == self.level:
            self.needless += 1
        self.unanswered.append(now)
        allowed = 7 + (now - self.unanswered[0]) / (4.8 * MINUTE) + 2 * self.stirs
        if len(self.unanswered) > allowed:
            raise Broken(self, "R4 flood", f"{len(self.unanswered)} commands with no answer")

    def _tick(self) -> None:
        self.check()
        self.after(MINUTE, self._tick)

    def patience(self) -> float:
        span = self.lost[-1] - self.lost[0] if self.lost else 0
        return BOUND + min(BACKOFF_MAX, 2 * span)

    def _phase(self) -> None:
        """The night begins or ends, Ro opens or closes: what the iPad should be at changes."""
        phase = (self.is_night(), self._hold(), self._capped())
        if phase != self.phase:
            if self.phase and self.phase[1] and not phase[1]:
                seen = self.hass.states.get(LEVEL_ID)
                if self.moved:
                    self.own.add(self.level)  # Left where someone put it: theirs from now on.
                elif self.known > CLOCK.t and seen is not None and seen.state.isdigit():
                    self.own |= {int(seen.state)} - self._reserved()  # Our command is not seen yet.
            if self.phase and self.phase[0] != phase[0]:
                self.event("The night begins" if phase[0] else "The night is over")
                self.manual = False
            self.phase = phase
            self.stir()

    def check(self) -> None:
        """What must be true once nothing has happened for a while."""
        self._phase()
        ready = self._shown() and self.connected and self.hass.up and self.hass.companion
        if not ready or self.push != "ok" or self.ambiguous:
            self.calm = CLOCK.t
            return
        since = max(self.calm, self.visible + SETTLED, self.page + SETTLED, self.last_landing)
        if CLOCK.t - since < self.patience():
            return
        if self.unreported and self.lost:
            return  # Home Assistant cannot know: neither the change nor the lost command was reported.
        if self._hold():
            rounded = (
                self.lost and abs(self.level - self.night_level) == 1
            )  # Never sent all night for 1 %.
            if self.level != self.night_level and not rounded:
                raise Broken(
                    self,
                    "R1 not at the night level",
                    f"{self.level} %, not {self.night_level} %, {CLOCK.t - since:.0f} s after the last event",
                )
            return
        if not self.holding or self.moved:
            self.own, self.maybe, self.holding = {self.level}, set(), False
            return
        own = self.own | self.maybe
        if any(abs(self.level - level) <= bool(self.lost) for level in own):
            self._given_back()
            return
        limits = {CAP_HOME, CAP_REST, self.dark_cap()}
        caps = {min(level, cap) for level in own for cap in limits}
        if not (self._capped() and self.level in caps | limits):
            raise Broken(
                self,
                "R2 stuck",
                f"{self.level} %, not {sorted(own)} %, {CLOCK.t - since:.0f} s after the last event",
            )

    def levels(self, since: float = 0) -> list[int]:
        return [level for when, level in self.sent if when >= since]


OTHER = "user-jens-ipad"  # A person with an iPad of their own.
BOTH = pytest.mark.parametrize("mode", ["native", "web"])
SETTLE = BOUND + 40


async def _in_ro(mode: str, **kwargs) -> Sim:
    """Ro at 22:00 on a settled wall, held at the night level."""
    sim = await Sim(mode, **kwargs).begin()
    await sim.until("22:00")
    await sim.ro()
    await sim.run(SETTLE)
    assert sim.level == sim.night_level
    return sim


# --- R1: exactly the night level in Ro ------------------------------------------------------------------------------


@BOTH
@pytest.mark.parametrize("before", [70, 5])
@pytest.mark.parametrize("night_level", [10, 1])
async def test_r1_a_whole_night_in_ro_is_at_the_chosen_level(mode, before, night_level):
    sim = await _in_ro(mode, level=before, night_level=night_level)
    await sim.until("06:59", 1)
    assert sim.level == night_level


@BOTH
@pytest.mark.parametrize("before", [70, 5])
async def test_r1_the_night_begins_while_ro_shows(mode, before):
    sim = await Sim(mode, level=before).begin()
    await sim.run(5 * MINUTE)
    await sim.ro()
    await sim.until("20:59")
    assert sim.level == before and not sim.sent
    await sim.until("21:04")
    assert sim.level == 10


@BOTH
async def test_r1_auto_brightness_all_night(mode):
    sim = await _in_ro(mode)
    for level in (14, 8, 25, 12, 60, 9, 13, 11, 40, 12, 7, 18):
        await sim.move(level, "auto-brightness")
        await sim.run(37 * MINUTE)
        assert sim.level == 10


@BOTH
async def test_r1_a_person_moves_it_again_and_again(mode):
    """»Never give up for the night«: the tenth time counts as much as the first."""
    sim = await _in_ro(mode)
    for turn in range(10):
        await sim.move(35 + turn)
        await sim.run(20 * MINUTE)
        assert sim.level == 10


@BOTH
async def test_r1_a_move_right_after_the_command_landed(mode):
    sim = await Sim(mode).begin()
    await sim.until("22:00")
    await sim.ro()
    await sim.run(5)
    await sim.move(45, "auto-brightness")
    await sim.run(SETTLE)
    assert sim.level == 10


@BOTH
@pytest.mark.parametrize("kind", ["lost", "error"])
@pytest.mark.parametrize("minutes", [2, 7, 120])
async def test_r1_lost_pushes(mode, kind, minutes):
    sim = await Sim(mode).begin()
    sim.pushes(kind)
    await sim.until("21:30")
    await sim.ro()
    await sim.run(minutes * MINUTE)
    sim.pushes("ok")
    await sim.run(sim.patience() + MINUTE)
    assert sim.level == 10


@BOTH
async def test_r1_late_pushes(mode):
    sim = await Sim(mode).begin()
    sim.pushes("late")
    await sim.until("21:30")
    await sim.ro()
    await sim.run(10 * MINUTE)
    sim.pushes("ok")
    await sim.move(66)
    await sim.run(sim.patience() + 8 * MINUTE)
    assert sim.level == 10


@BOTH
async def test_r1_home_assistant_restarts(mode):
    sim = await _in_ro(mode)
    await sim.restart()
    await sim.run(SETTLE)
    await sim.move(50, "auto-brightness")
    await sim.run(SETTLE)
    assert sim.level == 10


@BOTH
async def test_r1_moved_while_home_assistant_was_down(mode):
    """The restored sensor still says 10 %: one command after a restart is the only way to be sure."""
    sim = await _in_ro(mode, periodic=False)
    sim.after(10, lambda: sim.move(60, "auto-brightness"))
    await sim.restart()
    await sim.run(SETTLE)
    assert sim.level == 10


@BOTH
async def test_r1_home_assistant_starts_in_the_night(mode):
    sim = Sim(mode, start=at("23:30"), settings=False)
    sim.rest = True
    await sim.begin()
    await sim.run(SETTLE)
    assert sim.level == 10


@BOTH
async def test_r1_the_panel_reloads_as_a_new_client(mode):
    sim = await _in_ro(mode)
    await sim.reload(new_client=True)
    await sim.run(SETTLE)
    assert sim.level == 10
    await sim.move(48, "auto-brightness")
    await sim.run(SETTLE)
    assert sim.level == 10


@BOTH
async def test_r1_the_level_is_changed_from_a_phone(mode):
    sim = await _in_ro(mode)
    for level in (4, 22, 21, 1, 15):
        await sim.change(night_brightness=level)
        await sim.run(SETTLE)
        assert sim.level == level


@BOTH
async def test_r1_the_hours_are_changed_from_a_phone(mode):
    sim = await Sim(mode, night=("23:00", "07:00")).begin()
    await sim.until("21:30")
    await sim.ro()
    await sim.run(10 * MINUTE)
    assert sim.level == 70
    await sim.change(night_from="21:15")
    await sim.run(SETTLE)
    assert sim.level == 10


@BOTH
async def test_r1_a_tapped_photo_keeps_the_level(mode):
    sim = await _in_ro(mode)
    for _ in range(6):
        await sim.touch()
        await sim.run(90)
    await sim.move(33)
    await sim.touch()
    await sim.run(SETTLE)
    assert sim.level == 10


@BOTH
async def test_r1_the_app_returns_from_the_home_screen_in_the_night(mode):
    sim = await _in_ro(mode)
    await sim.home_screen()
    await sim.run(20 * MINUTE)
    await sim.move(64)
    await sim.run(5 * MINUTE)
    await sim.app_back()
    await sim.run(SETTLED + SETTLE)
    assert sim.level == 10


@BOTH
async def test_r1_a_computer_with_podview_open_does_not_end_the_hold(mode):
    sim = await _in_ro(mode)
    for _ in range(8):
        await sim.run(40)
        await sim.other_browser(rest=False)
    await sim.move(44, "auto-brightness")
    for _ in range(8):
        await sim.run(40)
        await sim.other_browser(rest=False)
    assert sim.level == 10


@BOTH
async def test_r1_ro_opens_again_and_again(mode):
    sim = await _in_ro(mode)
    for pause in (3, 20, 70, 150, 400, 5):
        await sim.ro(False)
        await sim.run(pause)
        await sim.ro()
        await sim.run(max(pause, 5))
    await sim.run(SETTLE)
    assert sim.level == 10


@BOTH
async def test_several_days_in_a_row(mode):
    sim = await Sim(mode, start=at("06:00")).begin()
    for day in range(4):
        await sim.power("Not Charging" if day % 2 else "Charging")
        await sim.until("09:00", day)
        await sim.ro()
        await sim.until("12:00", day)
        await sim.ro(False)
        await sim.until("16:00", day)
        await sim.move(60 + day)
        await sim.run(10 * MINUTE)
        await sim.ro()
        await sim.until("19:00", day)
        await sim.ro(False)
        await sim.until("22:30", day)
        await sim.ro()
        await sim.until("23:59", day)
        assert sim.level == 10, f"night {day}"
        await sim.move(47)
        await sim.until("03:00", day + 1)
        await sim.ro(False)
        await sim.run(4)
        await sim.ro()
        await sim.until("06:50", day + 1)
        assert sim.level == 10, f"morning {day}"
        await sim.power("Charging")
        await sim.ro(False)
        await sim.run(SETTLE)
        assert sim.level in (60 + day, 47)
        await sim.move(60 + day)


# --- R2: the level from before comes back ---------------------------------------------------------------------------


@BOTH
@pytest.mark.parametrize("before", [70, 5])
async def test_r2_leaving_ro_gives_the_level_back_once(mode, before):
    sim = await _in_ro(mode, level=before)
    left = CLOCK.t
    await sim.ro(False)
    await sim.run(40 * MINUTE)
    assert sim.level == before
    assert sim.levels(left) == [before]


@BOTH
async def test_r2_the_night_ends_in_ro(mode):
    sim = await _in_ro(mode)
    await sim.until("07:05", 1)
    assert sim.level == 70
    await sim.until("12:00", 1)
    assert sim.levels(at("07:00", 1)) == [70]


@BOTH
@pytest.mark.parametrize("user", [FAM, "user-jens"])
async def test_r2_natskaerm_is_turned_off(mode, user):
    sim = await _in_ro(mode)
    await sim.change(user, auto_dim=False)
    await sim.run(SETTLE)
    assert sim.level == 70


@BOTH
async def test_r2_the_hours_end_earlier(mode):
    sim = await _in_ro(mode)
    await sim.change(night_until="22:02")
    await sim.run(SETTLE)
    assert sim.level == 70


@BOTH
async def test_r2_a_persons_level_stays(mode):
    """Moved in Ro, and the night level sent after it never landed: leaving Ro, the iPad is theirs."""
    sim = await _in_ro(mode)
    sim.pushes("lost")
    await sim.move(33)
    await sim.run(30)
    sim.pushes("ok")
    left = CLOCK.t
    await sim.ro(False)
    await sim.run(30 * MINUTE)
    # One 33 % may go out: the lost 10 % could still have been on its way.
    assert sim.level == 33 and sim.levels(left) in ([], [33])


@BOTH
async def test_r2_a_level_chosen_on_hjem_stays(mode):
    sim = await _in_ro(mode)
    sim.pushes("lost")
    await sim.ro(False)
    await sim.run(20)
    await sim.move(26)
    await sim.run(20)
    sim.pushes("ok")
    await sim.run(30 * MINUTE)
    assert sim.level == 26


@BOTH
async def test_r2_after_a_drifting_night_the_first_level_comes_back(mode):
    """Auto-brightness drifts a little all night. Its last dark level is not the owner's level."""
    sim = await _in_ro(mode)
    for turn in range(14):
        await sim.move(11 + turn % 4, "auto-brightness")
        await sim.run(35 * MINUTE)
    await sim.until("06:59", 1)
    await sim.until("07:06", 1)
    assert sim.level == 70


@BOTH
@pytest.mark.parametrize("when", ["night", "morning"])
async def test_r2_home_assistant_restarted_meanwhile(mode, when):
    sim = await _in_ro(mode)
    await sim.until("02:00" if when == "night" else "06:59", 1)
    await sim.restart(down=90)
    await sim.until("07:06", 1)
    assert sim.level == 70


@BOTH
@pytest.mark.parametrize("new_client", [False, True])
async def test_r2_the_page_reloaded_meanwhile(mode, new_client):
    sim = await _in_ro(mode)
    await sim.until("04:00", 1)
    await sim.reload(new_client)
    await sim.until("06:40", 1)
    assert sim.level == 10
    await sim.ro(False)
    await sim.run(SETTLE)
    assert sim.level == 70


@BOTH
async def test_r2_the_page_reloads_onto_hjem_as_a_new_client(mode):
    sim = await _in_ro(mode)
    sim.rest = False
    await sim.reload(new_client=True)
    await sim.run(SETTLED + SETTLE)
    assert sim.level == 70


@BOTH
@pytest.mark.parametrize("kind", ["lost", "error"])
async def test_r2_the_restore_is_lost(mode, kind):
    sim = await _in_ro(mode)
    await sim.until("06:30", 1)
    sim.pushes(kind)
    await sim.ro(False)
    await sim.run(90)
    sim.pushes("ok")
    await sim.run(sim.patience() + MINUTE)
    assert sim.level == 70


@BOTH
async def test_r2_quick_visits_never_restore_the_night_level(mode):
    sim = await Sim(mode).begin()
    await sim.until("22:00")
    for pause in (0.2, 0.7, 1.2, 1.9, 4, 0.4, 9):
        await sim.ro()
        await sim.run(pause)
        await sim.ro(False)
        await sim.run(pause)
    await sim.run(SETTLE)
    assert sim.level == 70


@BOTH
async def test_r2_after_a_changed_night_level(mode):
    sim = await _in_ro(mode)
    for level in (30, 20, 6):
        await sim.change(night_brightness=level)
        await sim.run(SETTLE)
    await sim.ro(False)
    await sim.run(SETTLE)
    assert sim.level == 70


@BOTH
@pytest.mark.parametrize("leave", [True, False])
async def test_r2_the_app_was_closed_overnight(mode, leave):
    sim = await _in_ro(mode)
    await sim.home_screen(leave)
    await sim.until("08:30", 1)
    sim.rest = False
    await sim.app_back()
    await sim.run(SETTLED + SETTLE)
    assert sim.level == 70


@BOTH
async def test_r2_a_late_night_level_lands_after_ro(mode):
    sim = await Sim(mode).begin()
    await sim.until("22:00")
    sim.delay = (240, 241)
    sim.pushes("late")
    await sim.ro()
    await sim.run(20)
    sim.pushes("ok")
    await sim.ro(False)
    await sim.run(4 * MINUTE + SETTLE + MINUTE)
    assert sim.level == 70


async def test_r2_a_battery_level_is_never_the_one_given_back():
    sim = await Sim("web", battery="Not Charging").begin()
    await sim.run(5 * MINUTE)
    assert sim.level == CAP_HOME
    await sim.ro()
    await sim.run(5 * MINUTE)
    assert sim.level == CAP_REST
    await sim.until("23:00")
    assert sim.level == 10
    await sim.power("Charging")
    await sim.run(5 * MINUTE)
    assert sim.level == 10
    await sim.until("07:05", 1)
    assert sim.level == 70


async def test_r2_in_the_morning_on_battery_ro_is_capped_not_dark():
    sim = await _in_ro("web", battery="Not Charging")
    await sim.until("07:05", 1)
    assert sim.level in (CAP_REST, 70)
    await sim.ro(False)
    await sim.run(50)
    assert sim.level == 70


async def test_dark_room_one_tap_is_faint_and_the_lamps_give_the_day_level():
    sim = await _in_ro("web")
    await sim.lamps(False)
    await sim.ro(False)
    await sim.run(SETTLE)
    assert sim.level == CAP_DARK
    await sim.lamps(True)
    await sim.run(SETTLE)
    assert sim.level == 70
    await sim.lamps(False)
    await sim.run(SETTLE)
    assert sim.level == CAP_DARK
    await sim.ro()
    await sim.run(SETTLE)
    assert sim.level == 10
    await sim.ro(False)
    await sim.until("07:05", 1)
    assert sim.level == 70


@pytest.mark.parametrize("night_level, own, faint", [(10, 12, 12), (35, 70, 35)])
async def test_dark_room_is_never_raised_and_never_below_ro(night_level, own, faint):
    sim = await _in_ro("web", level=own, night_level=night_level)
    await sim.lamps(False)
    await sim.ro(False)
    await sim.run(SETTLE)
    assert sim.level == faint


async def test_dark_room_a_persons_level_wins_until_the_next_visit():
    sim = await _in_ro("web")
    await sim.lamps(False)
    await sim.ro(False)
    await sim.run(SETTLE)
    await sim.move(60)
    await sim.run(20 * MINUTE)
    assert sim.level == 60


# --- R3: only the live, settled, unambiguous wall -------------------------------------------------------------------


@BOTH
async def test_r3_nothing_to_a_closed_app_when_the_night_begins(mode):
    sim = await Sim(mode).begin()
    await sim.run(5 * MINUTE)
    await sim.ro()
    await sim.until("20:50")
    await sim.home_screen(leave=False)
    await sim.until("23:00")
    assert not sim.sent


@BOTH
@pytest.mark.parametrize("closes", ["app", "page"])
async def test_r3_nothing_after_the_page_said_goodbye(mode, closes):
    """The app is on its way to the background (or the page reloads): a restore now lands late or as a flash."""
    sim = await _in_ro(mode)
    before = len(sim.sent)
    if closes == "app":
        await sim.home_screen()
        await sim.run(30 * MINUTE)
    else:
        await sim.reload()
        await sim.run(20)
    assert len(sim.sent) == before


@BOTH
async def test_r3_nothing_in_the_first_half_minute_back(mode):
    sim = await _in_ro(mode)
    await sim.home_screen()
    await sim.move(70)
    await sim.run(10 * MINUTE)
    before = len(sim.sent)
    await sim.app_back()
    await sim.run(29)
    assert len(sim.sent) == before


@BOTH
async def test_r3_a_restarted_home_assistant_waits_for_the_wall(mode):
    sim = await _in_ro(mode)
    await sim.home_screen(leave=False)
    await sim.restart()
    before = len(sim.sent)
    await sim.run(30 * MINUTE)
    assert len(sim.sent) == before


@BOTH
async def test_r3_a_computer_in_ro_does_not_stand_in_for_the_wall(mode):
    sim = await Sim(mode).begin()
    await sim.run(5 * MINUTE)
    await sim.home_screen()
    await sim.until("21:30")
    for _ in range(20):
        await sim.other_browser(rest=True)
        await sim.run(MINUTE)
    assert not sim.sent


@BOTH
@pytest.mark.parametrize("user", ["user-anna", "user-guest"])
async def test_r3_someone_elses_podview_does_not_become_the_wall(mode, user):
    """Anna's iPhone has kiosk sensors and kiosk mode on. Opening PodView there reads podvoice.wall."""
    sim = await Sim(mode).begin()
    await sim.wall(user)
    await sim.until("22:00")
    await sim.ro()
    await sim.run(SETTLE)
    await sim.wall(user, {"night_brightness": 10})
    await sim.move(52)
    await sim.run(SETTLE)
    assert sim.level == 10


@BOTH
async def test_r3_two_ipads_of_the_same_user_are_ambiguous(mode):
    sim = await _in_ro(mode)
    sim.registry.add("spare", FAM, "Gammel iPad", "iPad7,11")
    sim.notify.add("mobile_app_gammel_ipad")
    kiosk = "on" if mode == "native" else "off"
    sim.hass.set_state("sensor.gammel_ipad_kiosk_brightness", "80")
    sim.hass.set_state("binary_sensor.gammel_ipad_kiosk_mode", kiosk)
    sim.event("A second iPad of the same user")
    sim.ambiguous = True
    before = len(sim.sent)
    await sim.move(61)
    await sim.run(10 * MINUTE)
    await sim.ro(False)
    await sim.run(10 * MINUTE)
    assert len(sim.sent) == before


# --- R4: no flooding ------------------------------------------------------------------------------------------------


@BOTH
async def test_r4_a_quiet_night_is_two_commands(mode):
    sim = await Sim(mode).begin()
    await sim.until("22:00")
    await sim.ro()
    await sim.until("07:30", 1)
    await sim.ro(False)
    await sim.until("12:00", 1)
    night, morning = sim.levels()[:-1], sim.levels()[-1:]
    assert night == [10] and morning == [70]


@BOTH
async def test_r4_an_ipad_already_there_gets_at_most_one(mode):
    sim = await Sim(mode, level=10).begin()
    await sim.until("22:00")
    await sim.ro()
    await sim.until("06:00", 1)
    assert len(sim.sent) <= 1


@BOTH
@pytest.mark.parametrize("kind", ["lost", "error"])
@pytest.mark.parametrize("drift", [False, True])
async def test_r4_an_ipad_that_never_answers(mode, kind, drift):
    """Backing off, also while auto-brightness keeps the sensor reporting; and never giving up entirely."""
    sim = await Sim(mode).begin()
    sim.pushes(kind)
    await sim.until("21:00")
    await sim.ro()
    for turn in range(12 * 10):
        if drift:
            await sim.move(40 + turn % 9, "auto-brightness")
        await sim.run(5 * MINUTE)
    assert 4 <= len(sim.sent) <= NIGHT_MAX_UNANSWERED, len(sim.sent)


@BOTH
async def test_r4_a_lost_restore_does_not_flood_the_day(mode):
    sim = await _in_ro(mode)
    await sim.until("06:55", 1)
    sim.pushes("lost")
    await sim.until("17:00", 1)
    assert len(sim.levels(at("06:55", 1))) <= NIGHT_MAX_UNANSWERED


# --- R5: battery by day (web kiosk) ---------------------------------------------------------------------------------


async def _by_day(level: int = 70, mode: str = "web", battery: str = "Not Charging") -> Sim:
    sim = await Sim(mode, level=level, battery=battery, start=at("10:00")).begin()
    await sim.run(5 * MINUTE)
    return sim


async def test_r5_idle_home_then_ro_then_a_touch():
    sim = await _by_day()
    assert sim.level == CAP_HOME
    await sim.ro()
    await sim.run(MINUTE + 5)
    assert sim.level == CAP_REST
    await sim.ro(False)
    await sim.run(50)
    assert sim.level == 70
    await sim.run(2 * MINUTE)
    assert sim.level == CAP_HOME
    await sim.touch()
    await sim.run(50)
    assert sim.level == 70


async def test_r5_never_raised():
    sim = await _by_day(level=20)
    await sim.ro()
    await sim.run(10 * MINUTE)
    await sim.ro(False)
    await sim.run(10 * MINUTE)
    assert sim.level == 20 and not sim.sent


@pytest.mark.parametrize("state", ["Charging", "Full"])
async def test_r5_charging_undoes_it(state):
    sim = await _by_day()
    await sim.ro()
    await sim.run(3 * MINUTE)
    await sim.power(state)
    await sim.run(SETTLE)
    assert sim.level == 70


async def test_r5_a_person_wins_until_the_next_visit():
    sim = await _by_day()
    await sim.move(82)
    before = len(sim.sent)
    await sim.run(HOUR)
    assert sim.level == 82 and len(sim.sent) == before
    await sim.ro(False)
    await sim.touch()
    await sim.run(50)
    assert sim.level == 82 and len(sim.sent) == before


@pytest.mark.parametrize("mode, battery", [("native", "Not Charging"), ("web", "Charging")])
async def test_r5_nothing_by_day_without_battery_or_web_kiosk(mode, battery):
    sim = await _by_day(mode=mode, battery=battery)
    await sim.ro()
    await sim.run(2 * HOUR)
    await sim.move(35, "auto-brightness")
    await sim.ro(False)
    await sim.until("20:00")
    assert not sim.sent


async def test_r5_a_new_client_undoes_the_cap():
    sim = await _by_day()
    await sim.reload(new_client=True)
    await sim.touch()
    await sim.run(50)
    await sim.touch()
    await sim.run(20)
    await sim.power("Charging")
    await sim.run(SETTLE)
    assert sim.level == 70


# --- What an independent attack found (22 Dec 2026) ------------------------------------------------------------------


@BOTH
@pytest.mark.parametrize("rest", [False, True])
async def test_another_persons_ipad_never_touches_the_walls_light(mode, rest):
    sim = await _in_ro(mode)
    await sim.other_ipad(rest)
    await sim.run(5 * MINUTE)
    assert sim.level == 10
    await sim.until("08:00", 1)
    await sim.ro(False)
    await sim.run(SETTLE)
    assert sim.level == 70


async def test_another_persons_ipad_does_not_keep_the_battery_cap():
    sim = await _by_day()
    assert sim.level == 50
    await sim.other_ipad()
    await sim.touch()
    await sim.run(50)
    assert sim.level == 70


@BOTH
async def test_natskaerm_off_at_the_wall_and_on_again_from_a_phone(mode):
    sim = await Sim(mode).begin()
    await sim.change(FAM, auto_dim=False)
    await sim.until("12:00", 1)
    await sim.change("user-jens", auto_dim=True)
    await sim.until("22:00", 1)
    await sim.ro()
    await sim.run(SETTLE)
    assert sim.level == 10


async def test_a_page_that_never_heard_the_settings_still_gets_the_night_level():
    sim = await _in_ro("web")
    sim.answer = None
    await sim._beat_now()
    await sim.run(20)
    assert sim.level == 10


async def test_a_nudge_from_auto_brightness_by_day_is_not_the_owners_level():
    sim = await _by_day()
    for nudge, rest in ((46, False), (26, True)):
        await sim.ro(rest)
        await sim.run(5 * MINUTE)
        await sim.move(nudge, "auto-brightness")
        await sim.run(5 * MINUTE)
        assert sim.level == nudge  # Never raised for it.
    await sim.power("Charging")
    await sim.run(SETTLE)
    assert sim.level == 70


@BOTH
async def test_a_lamp_in_the_night_does_not_become_the_owners_level(mode):
    sim = await _in_ro(mode)
    for level in (14, 17, 20, 24, 22, 19, 27, 40):
        await sim.move(level, "auto-brightness")
        await sim.run(20)
    await sim.ro(False)
    await sim.run(SETTLE)
    assert sim.level == 70


@BOTH
async def test_a_goodbye_right_after_a_touch_stops_every_command(mode):
    sim = await _in_ro(mode)
    await sim.ro(False)
    await sim.home_screen()
    sent = len(sim.sent)
    await sim.run(20 * MINUTE)
    assert len(sim.sent) == sent
    await sim.app_back()
    await sim.run(SETTLE)
    assert sim.level == 70


@BOTH
async def test_the_night_begins_seconds_after_the_app_closed(mode):
    sim = await Sim(mode).begin()
    await sim.ro()
    await sim.until("20:59")
    await sim.run(55)
    await sim.home_screen()
    await sim.run(20 * MINUTE)
    assert sim.sent == []


@BOTH
@pytest.mark.parametrize("minutes", [5, 20, 45, 120])
async def test_dark_within_ten_minutes_after_pushes_work_again(mode, minutes):
    sim = await Sim(mode).begin()
    await sim.until("21:30")
    sim.pushes("lost")
    await sim.ro()
    await sim.run(minutes * MINUTE)
    sim.pushes("ok")
    await sim.run(min(2 * minutes, 10) * MINUTE)
    assert sim.level == 10


async def test_updated_while_the_web_wall_was_dim():
    """2.1.165 and older kept no wall for a web kiosk, only what it had done."""
    sim = Sim("web", level=10, start=at("23:00"))
    sim.rest, sim.own, sim.mover = True, {70}, "ha"
    attempt = {"device_id": "dev-ipad", "user": FAM, "level": 10, "prior": 70, "confirmed": True}
    sim.disk[wall_screen.STORE_KEY] = json.dumps({"wall": None, "web_attempt": attempt})
    await sim.begin()
    await sim.until("08:00", 1)
    await sim.ro(False)
    await sim.run(SETTLE)
    assert sim.level == 70


@BOTH
async def test_never_dimmed_without_knowing_the_way_back(mode):
    sim = await Sim(mode).begin()
    del sim.hass.kept[LEVEL_ID]
    await sim.until("20:59")
    sim._periodic()
    del sim.hass.kept[LEVEL_ID]
    sim.ambiguous = True
    await sim.ro()
    await sim.run(10 * MINUTE)
    assert sim.sent == []


async def test_reloaded_while_a_command_is_on_its_way():
    sim = await Sim("web").begin()
    await sim.until("22:00")
    old = sim.hass.data[wall_screen.DATA_KEY]
    gate, call = asyncio.Event(), sim.hass.services.async_call

    async def slow(*args, **kwargs):
        await gate.wait()
        await call(*args, **kwargs)

    sim.hass.services.async_call = slow
    old.web_dim_activity(FAM, "dev-ipad", True, 999, 999, sim.client)
    sending = asyncio.ensure_future(old.async_reconcile())
    await asyncio.sleep(0.01)
    wall_screen.async_unload(sim.hass)
    sim.told = SimpleNamespace(at=CLOCK.t, ran=999, rest=True, idle=False, dark=False)
    gate.set()
    await sending
    assert old._alarm is None and old._watch is None
    await old.async_reconcile()
    assert len(sim.sent) == 1


@pytest.mark.parametrize("wall", [{"slug": "fam_ipad"}, {"a": 1}, [], "x"])
async def test_a_damaged_store_does_not_stop_the_wall(wall):
    sim = Sim("web")
    sim.disk[wall_screen.STORE_KEY] = json.dumps(
        {"wall": wall, "lights": {"dev-ipad": {"hold": wall}}}
    )
    await sim.begin()
    await sim.until("22:00")
    await sim.ro()
    await sim.run(SETTLE)
    assert sim.level == 10


# --- A random walk ----------------------------------------------------------------------------------------------------

SEEDS = 120
PAUSES = (2, 5, 12, 25, 45, 70, 130, 250, 400, 900, 1800)


async def _walk(mode: str, seed: int) -> Sim:
    rng = random.Random(seed)
    start = rng.randrange(17, 22)
    length = rng.randrange(2, 5)
    sim = Sim(
        mode,
        level=rng.choice((95, 70, 57, 41, 22, 5)),
        night=(
            f"{start:02}:{rng.randrange(60):02}",
            f"{(start + length) % 24:02}:{rng.randrange(60):02}",
        ),
        night_level=rng.choice((10, 1, 3, 15)),
        battery=rng.choice(("Charging", "Not Charging")),
        start=at(f"{start - 1}:{rng.randrange(60)}"),
        seed=seed,
    )
    sim.periodic = rng.random() < 0.7
    sim.keep_waiting = rng.random() < 0.7

    def level() -> int:
        """Never one of Home Assistant's own levels: no one could tell those apart."""
        return rng.choice(
            [n for n in range(4, 100) if n not in (10, 15, 30, 50, 12, 20, sim.night_level)]
        )

    async def drift():
        for _ in range(rng.randrange(2, 6)):
            await sim.move(level(), "auto-brightness")
            await sim.run(rng.choice((0.2, 1, 7, 40)))

    async def bad_pushes():
        sim.pushes(rng.choice(("lost", "late", "error")))
        await sim.run(rng.choice((20, 100, 300, 1500)))
        if rng.random() < 0.5:
            await sim.ro(not sim.rest)
            await sim.run(rng.choice((20, 100, 300)))
        sim.pushes("ok")

    async def closed():
        await sim.home_screen(leave=rng.random() < 0.7)
        await sim.run(rng.choice(PAUSES))
        if rng.random() < 0.4:
            await sim.move(level())
        await sim.app_back()

    async def offline():
        sim.network(False)
        await sim.run(rng.choice(PAUSES))
        sim.network(True)

    async def natskaerm():
        await sim.ro(False)  # The sheet is on Hjem.
        await sim.run(5)
        await sim.change(FAM, auto_dim=not sim.dim)
        await sim.run(rng.choice(PAUSES))
        if not sim.dim:
            await sim.change(FAM, auto_dim=True)

    async def hours():
        now = int(CLOCK.t % DAY) // MINUTE + rng.randrange(-60, 60)
        first, last = now % 1440, (now + rng.randrange(20, 200)) % 1440
        await sim.change(
            night_from=f"{first // 60:02}:{first % 60:02}",
            night_until=f"{last // 60:02}:{last % 60:02}",
        )

    events: list[tuple[int, Callable]] = [
        (10, lambda: sim.ro(not sim.rest)),
        (6, lambda: sim.ro()),
        (3, sim.touch),
        (4, lambda: sim.move(level())),
        (4, lambda: sim.move(level(), "auto-brightness")),
        (2, drift),
        (4, bad_pushes),
        (2, sim.restart),
        (1, sim.reload_entry),
        (2, lambda: sim.reload(rng.random() < 0.5)),
        (3, closed),
        (2, offline),
        (2, lambda: sim.change(night_brightness=rng.choice((1, 3, 10, 12, 15, 20)))),
        (1, hours),
        (1, natskaerm),
        (3, lambda: sim.lamps(rng.random() < 0.5)),
        (2, lambda: sim.power(rng.choice(("Charging", "Not Charging", "Full")))),
        (1, lambda: sim.other_browser(rng.random() < 0.5)),
        (2, lambda: sim.other_ipad(rng.random() < 0.5)),
    ]
    await sim.begin()
    end = CLOCK.t + (length + 2) * HOUR
    while CLOCK.t < end:
        await sim.run(rng.choice(PAUSES))
        await sim._do(rng.choices([e for _, e in events], [w for w, _ in events])[0]())
    await sim.run(40 * MINUTE)
    return sim


@BOTH
async def test_random_nights_keep_every_rule(mode):
    broken: dict[str, Broken] = {}
    count: Counter[str] = Counter()
    for seed in range(SEEDS):
        try:
            await _walk(mode, seed)
        except Broken as err:
            count[err.rule] += 1
            if err.rule not in broken or err.events < broken[err.rule].events:
                broken[err.rule] = err
    if broken:
        text = "\n\n".join(
            f"{rule}: {count[rule]} of {SEEDS} nights, e.g.\n    {err.trace}"
            for rule, err in sorted(broken.items())
        )
        pytest.fail(text, pytrace=False)
