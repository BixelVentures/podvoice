"""The wall's screen (custom_components/podvoice/wall_screen.py): the signed-in user's own Companion device is the
wall; by day nothing is sent (the iPad's own brightness), and in Natskærm's hours the night level is set and held
(owner, 6 Dec 2026)."""

from __future__ import annotations

import importlib
import sys
import types
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]
PACKAGE = "podvoice_wall_under_test"


class Registries:
    """Device and entity registries as wall_screen.py reads them."""

    def __init__(self) -> None:
        self.devices: dict[str, SimpleNamespace] = {}
        self.by_identifier: dict[tuple, SimpleNamespace] = {}
        self.entities: dict[str, SimpleNamespace] = {}

    def add(self, device_id, app_id, name, entity_ids, model="iPad Air"):
        device = SimpleNamespace(id=device_id, name=name, name_by_user=None, model=model)
        self.devices[device_id] = device
        self.by_identifier[("mobile_app", app_id)] = device
        for entity_id in entity_ids:
            self.sensor(entity_id, device_id, app_id, entity_id)

    def sensor(self, entity_id, device_id, app_id, unique_id):
        """As mobile_app registers it: the app's own name for the sensor after its webhook."""
        self.entities[entity_id] = SimpleNamespace(
            entity_id=entity_id,
            device_id=device_id,
            config_entry_id=f"entry-{app_id}",
            platform="mobile_app",
            unique_id=f"hook-{app_id}_{unique_id}",
            disabled_by=None,
        )


REG = Registries()


class Tracked:
    """The time listeners registered (hour, minute), and which of them are still registered."""

    def __init__(self) -> None:
        self.live: list[tuple[int, int]] = []

    def add(self, kwargs: dict):
        at = (kwargs["hour"], kwargs["minute"])
        self.live.append(at)
        return lambda: self.live.remove(at)


TRACKED = Tracked()


def _load():
    device_registry = SimpleNamespace(
        async_get=lambda device_id: REG.devices.get(device_id),
    )
    entity_registry = SimpleNamespace(async_get=lambda entity_id: REG.entities.get(entity_id))
    stubs = {
        f"{PACKAGE}.panel_faults": {"record_device_fault": lambda *args, **kwargs: None},
        "voluptuous": {
            "Schema": lambda *args, **kwargs: None,
            "Optional": lambda key: key,
            "All": lambda *args: None,
            "Range": lambda **kwargs: None,
            "Match": lambda pattern: None,
        },
        "homeassistant": {},
        "homeassistant.config_entries": {"ConfigEntry": object},
        "homeassistant.core": {
            "HomeAssistant": object,
            "ServiceCall": object,
            "SupportsResponse": SimpleNamespace(ONLY="only"),
            "callback": lambda func: func,
        },
        "homeassistant.exceptions": {
            "ServiceValidationError": ValueError,
            "Unauthorized": PermissionError,
        },
        "homeassistant.helpers": {},
        "homeassistant.helpers.device_registry": {
            "async_get": lambda hass: device_registry,
            # A mobile_app entry owns one device; the fake keys entries as »entry-<app id>«.
            "async_entries_for_config_entry": lambda registry, entry_id: [
                device
                for (domain, app_id), device in REG.by_identifier.items()
                if domain == "mobile_app" and f"entry-{app_id}" == entry_id
            ],
        },
        "homeassistant.helpers.entity_registry": {
            "async_get": lambda hass: entity_registry,
            # Disabled entities are left out, as Home Assistant's own helper does.
            "async_entries_for_device": lambda registry, device_id: [
                item
                for item in REG.entities.values()
                if item.device_id == device_id and not getattr(item, "disabled_by", None)
            ],
        },
        "homeassistant.helpers.event": {
            "async_call_later": lambda *args, **kwargs: lambda: None,
            "async_track_time_change": lambda *args, **kwargs: TRACKED.add(kwargs),
            "async_track_time_interval": lambda *args, **kwargs: lambda: None,
            "async_track_state_change_event": lambda *args, **kwargs: lambda: None,
        },
        "homeassistant.helpers.storage": {"Store": object},
        "homeassistant.util": {
            "slugify": lambda text: text.lower().replace(" ", "_").replace("-", "_")
        },
        "homeassistant.util.dt": {"now": datetime.now, "utcnow": lambda: datetime.now(UTC)},
    }
    saved = {name: sys.modules.get(name) for name in stubs}
    for name, values in stubs.items():
        stub = types.ModuleType(name)
        stub.__dict__.update(values)
        sys.modules[name] = stub
    sys.modules["homeassistant.util"].dt = sys.modules["homeassistant.util.dt"]
    package = types.ModuleType(PACKAGE)
    package.__path__ = [str(ROOT / "custom_components/podvoice")]
    sys.modules[PACKAGE] = package
    try:
        return importlib.import_module(f"{PACKAGE}.wall_screen")
    finally:
        for name, previous in saved.items():
            if previous is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = previous


wall_screen = _load()


class States:
    def __init__(self, values: dict[str, str]) -> None:
        self.values = values
        self.reported_at = datetime.now(UTC)

    def get(self, entity_id):
        value = self.values.get(entity_id)
        if value is None:
            return None
        return SimpleNamespace(
            entity_id=entity_id, state=value, last_reported=self.reported_at, attributes={}
        )

    def async_all(self, domain):
        return [self.get(key) for key in sorted(self.values) if key.startswith(domain + ".")]


class Services:
    """notify as the Companion app takes it: the iPad sets the level and its kiosk brightness sensor reports it, unless
    ``follows`` is off (the app was in the background, or asleep, when the command came)."""

    def __init__(self, names: set[str], states: States | None = None) -> None:
        self.names = names
        self.states = states
        self.sent: list[tuple[str, dict]] = []
        self.fail = False
        self.follows = True

    def has_service(self, domain, service):
        return domain == "notify" and service in self.names

    async def async_call(self, domain, service, data, blocking):
        assert blocking
        if self.fail:
            raise RuntimeError("app did not answer")
        self.sent.append((service, data))
        slug = service.removeprefix("mobile_app_")
        if self.follows and self.states is not None:
            # Companion's KioskPushCommand.level treats numbers through 1 as fractions.
            raw = data["data"]["level"]
            percent = round(raw if raw > 1 else raw * 100)
            self.states.values[f"sensor.{slug}_kiosk_brightness"] = str(percent)


class Store:
    def __init__(self) -> None:
        self.data = None
        self.saves = 0

    async def async_load(self):
        return self.data

    async def async_save(self, data):
        self.saves += 1
        self.data = dict(data)


class Health:
    """The wall panel's heartbeat as panel_ws.PanelHealth keeps it: a shown wall beats every minute."""

    def __init__(self, age_s: float | None = 5, uptime_s: int | None = 600) -> None:
        self.dim = None
        self.age_s = age_s
        self.uptime_s = uptime_s

    def report_dim(self, state):
        self.dim = state

    @property
    def last_heartbeat(self):
        if self.age_s is None:
            return None
        return datetime.now(UTC) - timedelta(seconds=self.age_s)


def green():
    """The Green's shape: the family iPad (kiosk on) and two iPhones that also have kiosk sensors."""
    REG.__init__()
    REG.add("dev-ipad", "app-ipad", "Fam iPad", ["sensor.fam_ipad_kiosk_brightness"])
    REG.add(
        "dev-anna", "app-anna", "Anna iPhone", ["sensor.anna_iphone_kiosk_brightness"], "iPhone 15"
    )
    REG.add(
        "dev-jens", "app-jens", "Jens iPhone", ["sensor.jens_iphone_kiosk_brightness"], "iPhone 16"
    )
    entries = [
        SimpleNamespace(
            entry_id="entry-app-ipad",
            data={
                "user_id": "user-fam",
                "device_id": "app-ipad",
                "device_name": "Fam iPad",
                "webhook_id": "hook-app-ipad",
            },
        ),
        SimpleNamespace(
            entry_id="entry-app-anna",
            data={
                "user_id": "user-anna",
                "device_id": "app-anna",
                "device_name": "Anna iPhone",
                "webhook_id": "hook-app-anna",
            },
        ),
        SimpleNamespace(
            entry_id="entry-app-jens",
            data={
                "user_id": "user-jens",
                "device_id": "app-jens",
                "device_name": "Jens iPhone",
                "webhook_id": "hook-app-jens",
            },
        ),
    ]
    states = States(
        {
            "sensor.anna_iphone_kiosk_brightness": "40",
            "binary_sensor.anna_iphone_kiosk_mode": "on",
            "sensor.fam_ipad_kiosk_brightness": "70",
            "binary_sensor.fam_ipad_kiosk_mode": "on",
            "sensor.jens_iphone_kiosk_brightness": "55",
            "binary_sensor.jens_iphone_kiosk_mode": "off",
        }
    )
    services = Services(
        {"mobile_app_fam_ipad", "mobile_app_anna_iphone", "mobile_app_jens_iphone"}, states
    )
    return SimpleNamespace(
        states=states,
        services=services,
        config_entries=SimpleNamespace(
            async_entries=lambda domain: entries if domain == "mobile_app" else []
        ),
        data={"podvoice_panel_health": Health()},
    )


def test_the_wall_is_the_signed_in_users_own_device():
    hass = green()
    # The family user's iPad, though »anna_iphone« comes first by name and is in kiosk mode too.
    assert wall_screen.wall_for_user(hass, "user-fam")["slug"] == "fam_ipad"
    assert wall_screen.wall_for_user(hass, "user-fam")["source"] == "user"
    assert wall_screen.wall_for_user(hass, "user-fam")["notify"] == "mobile_app_fam_ipad"
    assert wall_screen.wall_for_user(hass, "user-jens")["slug"] == "jens_iphone"
    # A user with no Companion device: the old rule (kiosk mode on first, then by name).
    fallback = wall_screen.wall_for_user(hass, "user-guest")
    assert (fallback["slug"], fallback["source"]) == ("anna_iphone", "rule")


def _own_iphone(hass):
    """The family's login is also on a phone, which comes first by name."""
    phone = "sensor.a_phone_kiosk_brightness"
    REG.add("dev-phone", "app-phone", "A phone", [phone], "iPhone18,1")
    REG.sensor("sensor.a_phone_battery_state", "dev-phone", "app-phone", "battery_state")
    REG.sensor("sensor.a_phone_battery_level", "dev-phone", "app-phone", "battery_level")
    hass.config_entries.async_entries("mobile_app").append(
        SimpleNamespace(
            entry_id="entry-app-phone",
            data={
                "user_id": "user-fam",
                "device_id": "app-phone",
                "device_name": "A phone",
                "webhook_id": "hook-app-phone",
            },
        )
    )
    hass.states.values |= {phone: "40", "sensor.a_phone_battery_state": "Not Charging"}


@pytest.mark.parametrize("phone_kiosk", ["on", "off"])
async def test_one_login_on_a_phone_and_the_wall_ipad_is_the_ipad(phone_kiosk):
    hass, _clock, _store, screen = await _web_screen()
    _own_iphone(hass)
    hass.states.values["binary_sensor.a_phone_kiosk_mode"] = phone_kiosk
    wall = wall_screen.wall_for_user(hass, "user-fam")
    assert (wall["slug"], wall["source"]) == ("fam_ipad", "user")
    answer = screen.answer(wall, "user-fam")
    assert answer["web_dim_device_id"] == "dev-ipad"
    assert [battery["device_id"] for battery in answer["batteries"]] == ["dev-ipad"]


async def test_the_answer_names_the_ipads_battery_sensors_as_the_app_registered_them():
    hass, _clock, _store, screen = await _web_screen()

    def batteries(user="user-fam"):
        return screen.answer(wall_screen.wall_for_user(hass, user), user)["batteries"]

    empty = {"device_id": "dev-ipad", "state": None, "level": None, "reported_at": None}
    assert batteries() == [empty]  # The app has registered none.
    # Registered before the iPad got its present name, and renamed by hand: no id follows the kiosk sensor's.
    state, level = "sensor.ipad_battery_state_2", "sensor.vaeggens_batteri"
    REG.sensor(state, "dev-ipad", "app-ipad", "battery_state")
    REG.sensor(level, "dev-ipad", "app-ipad", "battery_level")
    REG.sensor("sensor.fam_ipad_battery_level", "dev-ipad", "app-ipad", "other_battery_level")
    assert batteries() == [{**empty, "state": state, "level": level}]  # No value yet.
    hass.states.values |= {state: "Not Charging", level: "84"}
    reported = hass.states.reported_at.isoformat()
    assert batteries() == [{**empty, "state": state, "level": level, "reported_at": reported}]
    # Switched off in the app: Home Assistant is told »unavailable«, which is no report of a battery.
    hass.states.values |= {state: "unavailable", level: "unavailable"}
    assert batteries()[0]["reported_at"] is None
    REG.entities[state].disabled_by = REG.entities[level].disabled_by = "integration"
    assert batteries() == [empty]
    assert batteries("user-jens") == batteries("user-guest") == []


class Clock:
    def __init__(self, hour: int, minute: int = 0) -> None:
        self.at = datetime(2026, 11, 26, hour, minute)

    def __call__(self):
        return self.at

    def set(self, hour: int, minute: int = 0, day: int = 26) -> None:
        self.at = datetime(2026, 11, day, hour, minute)


async def _screen(hour: int, minute: int = 0):
    hass, clock, store = green(), Clock(hour, minute), Store()
    screen = wall_screen.WallScreen(hass, store, now=clock)
    await screen.async_load()
    screen.wall = wall_screen.wall_for_user(hass, "user-fam")
    return hass, clock, store, screen


def _levels(hass) -> list[int | float]:
    return [data["data"]["level"] for _service, data in hass.services.sent]


IPAD_LEVEL = "sensor.fam_ipad_kiosk_brightness"
IPAD_MODE = "binary_sensor.fam_ipad_kiosk_mode"


async def _web_screen():
    hass, clock, store, screen = await _screen(22)
    hass.states.values[IPAD_MODE] = "off"
    for key in (IPAD_MODE, IPAD_LEVEL):
        REG.sensor(key, "dev-ipad", "app-ipad", key)
    return hass, clock, store, screen


def _web_beat(screen, device_id="dev-ipad", rest=True, uptime=90, visible=60, user="user-fam"):
    return screen.web_dim_activity(user, device_id, rest, uptime, visible)


async def test_web_dimming_advertises_only_the_registered_ipad_without_reselecting_a_wall():
    hass, _clock, _store, screen = await _web_screen()
    screen.wall = None
    result = screen.answer(wall_screen.wall_for_user(hass, "user-fam"), "user-fam")
    assert result["web_dim_device_id"] == "dev-ipad"
    assert not result["kiosk"] and not result["dims_screen"]
    fallback = {**result["device"], "source": "rule"}
    assert screen.answer(fallback, "user-fam")["web_dim_device_id"] is None
    for user in ("user-guest", "user-anna", "user-jens"):
        assert (
            screen.answer(wall_screen.wall_for_user(hass, user), user)["web_dim_device_id"] is None
        )
    for beat in ({"user": "user-guest"}, {"device_id": "dev-anna"}):
        _web_beat(screen, **beat)
        await screen.async_reconcile()
        assert _levels(hass) == []
    # A native kiosk elsewhere in the house is the wall.
    screen.wall = wall_screen.wall_for_user(hass, "user-anna")
    _web_beat(screen)
    await screen.async_reconcile()
    assert _levels(hass) == []
    screen.wall = None
    await screen.async_reconcile()
    assert _levels(hass) == [10]
    assert screen.wall is None


async def test_switching_to_native_kiosk_keeps_the_one_hold():
    hass, _clock, _store, screen = await _web_screen()
    _web_beat(screen)
    hass.states.values[IPAD_MODE] = "on"
    await screen.async_reconcile()
    assert _levels(hass) == [10]
    screen.panel_activity("user-fam", True, 50, 50)
    await screen.async_reconcile()
    assert _levels(hass) == [10]
    assert screen.lights["dev-ipad"].hold["prior"] == 70


@pytest.mark.parametrize(
    "change",
    [
        "missing",
        "unknown",
        "nan",
        "out_of_range",
        "wrong_device",
        "wrong_entry",
        "no_notify",
        "not_ipad",
        "not_off",
        "other_ipad",
        "other_owner",
        "notify_collision",
    ],
)
async def test_web_dimming_fails_closed_even_when_registration_changes_after_the_beat(change):
    hass, _clock, _store, screen = await _web_screen()
    assert _web_beat(screen)
    entries = hass.config_entries.async_entries("mobile_app")
    if change == "missing":
        del REG.entities[IPAD_LEVEL]
    elif change in ("unknown", "nan", "out_of_range"):
        hass.states.values[IPAD_LEVEL] = "101" if change == "out_of_range" else change
    elif change == "wrong_device":
        REG.entities[IPAD_MODE].device_id = "dev-jens"
    elif change == "wrong_entry":
        REG.entities[IPAD_LEVEL].config_entry_id = "entry-app-anna"
    elif change == "no_notify":
        hass.services.names.clear()
    elif change == "not_ipad":
        REG.devices["dev-ipad"].model = "iPhone 16"
    elif change == "not_off":
        hass.states.values[IPAD_MODE] = "unavailable"
    elif change == "other_ipad":
        REG.devices["dev-jens"].model = "iPad14,3"
        entries[2].data["user_id"] = "user-fam"
    elif change == "other_owner":
        entries[0].data["user_id"] = "user-jens"
    elif change == "notify_collision":
        entries[2].data["device_name"] = "Fam iPad"
    await screen.async_reconcile()
    assert not _levels(hass)
    # Without a reading the panel still asks, so the fault can be told.
    asks = change in ("unknown", "nan", "out_of_range")
    offered = screen.answer(screen.wall, "user-fam")["web_dim_device_id"]
    assert offered == ("dev-ipad" if asks else None)


async def test_web_night_dimming_requires_a_current_settled_rest_report_each_time(monkeypatch):
    hass, clock, _store, screen = await _web_screen()
    await screen.async_sync()
    for beat in ({"visible": 0}, {"uptime": 1}, {"rest": False}, {"device_id": None}):
        _web_beat(screen, **beat)
        await screen.async_reconcile()
        assert _levels(hass) == [], beat
    _web_beat(screen)
    clock.set(12)
    await screen.async_reconcile()
    clock.set(23)
    await screen.async_update({"auto_dim": False})
    assert not _levels(hass)
    now = datetime.now(UTC) + wall_screen.LIVE
    monkeypatch.setattr(wall_screen.dt_util, "utcnow", lambda: now)
    await screen.async_update({"auto_dim": True})  # The report is too old by now.
    assert not _levels(hass)
    _web_beat(screen)
    await screen.async_reconcile()
    assert _levels(hass) == [10]


async def test_by_day_nothing_is_ever_sent():
    hass, clock, _store, screen = await _screen(12)
    for level in ("70", "5"):
        hass.states.values[IPAD_LEVEL] = level
        for day, hour in ((26, 12), (27, 7)):
            clock.set(hour, day=day)
            screen.panel_activity("user-fam", True, 600, 600)
            await screen.async_reconcile()
            await screen.async_sync()
    assert hass.services.sent == []


async def test_off_never_dims():
    hass, _clock, _store, screen = await _screen(22)
    await screen.async_update({"auto_dim": False})
    await screen.async_reconcile()
    assert hass.services.sent == []


async def test_without_kiosk_nothing_is_sent():
    hass, _clock, _store, screen = await _screen(22)
    hass.states.values["binary_sensor.fam_ipad_kiosk_mode"] = "off"
    screen.panel_activity("user-fam", True, 600, 600)
    await screen.async_reconcile()
    assert hass.services.sent == []


async def test_a_closed_or_just_loaded_wall_is_sent_nothing(monkeypatch):
    """A level sent to a closed app arrives as Apple pushes that land at once; one that reaches the app while it comes
    back from the home screen froze it (6 Dec 2026). Only a live wall whose page has run SETTLED_S is sent a level."""
    hass, _clock, _store, screen = await _screen(22)
    await screen.async_reconcile()  # No word from the wall yet.
    screen.panel_activity("user-fam", True, 600, 1)  # An old page that just came back on screen.
    await screen.async_reconcile()
    screen.panel_activity("user-fam", True, 600, 600)
    now = datetime.now(UTC) + wall_screen.LIVE
    monkeypatch.setattr(wall_screen.dt_util, "utcnow", lambda: now)
    await screen.async_reconcile()  # Silent for too long.
    assert hass.services.sent == []
    screen.panel_activity("user-fam", True, wall_screen.SETTLED_S, wall_screen.SETTLED_S)
    await screen.async_reconcile()
    assert _levels(hass) == [10]


async def test_a_call_without_settings_only_reads_and_old_fields_are_ignored():
    hass, _clock, _store, screen = await _screen(22)
    hass.states.values["sensor.fam_ipad_kiosk_brightness"] = "60"
    await screen.async_update({})
    await screen.async_update({"sync": True})
    await screen.async_update({"sync": True, "day_brightness": 40})
    assert hass.services.sent == []
    assert screen.answer(screen.wall)["day_brightness"] is None


async def test_the_night_follows_its_own_hours():
    hass, clock, store, screen = await _screen(19)
    await screen.async_update(
        {"night_from": "19:30", "night_until": "06:00", "night_brightness": 15}
    )
    assert TRACKED.live[-2:] == [(19, 30), (6, 0)]
    assert hass.services.sent == []
    clock.set(19, 30)
    screen.panel_activity("user-fam", True, 600, 600)
    await screen.async_reconcile()
    assert _levels(hass) == [15]
    again = wall_screen.WallScreen(hass, store, now=clock)
    await again.async_load()
    assert (again.night_from, again.night_until, again.night_brightness) == ("19:30", "06:00", 15)


async def test_a_night_must_begin_and_end_at_two_different_times():
    _hass, _clock, _store, screen = await _screen(12)
    try:
        await screen.async_update({"night_from": "07:00"})
    except Exception as err:  # ServiceValidationError (a stub here)
        assert "to forskellige" in str(err)
    else:
        raise AssertionError("same start and end accepted")


def test_is_night_across_midnight_and_within_one_day():
    at = lambda h, m=0: datetime(2026, 11, 26, h, m)  # noqa: E731
    assert wall_screen.is_night(at(21)) and wall_screen.is_night(at(3))
    assert not wall_screen.is_night(at(7)) and not wall_screen.is_night(at(20, 59))
    assert wall_screen.is_night(at(13), "12:00", "14:00")
    assert not wall_screen.is_night(at(14), "12:00", "14:00")


async def test_an_old_store_with_day_fields_loads():
    hass, clock, store = green(), Clock(12), Store()
    store.data = {
        "auto_dim": True,
        "night_from": "21:00",
        "night_until": "07:00",
        "night_brightness": 1,
        "day_brightness": 100,
        "applied": "day",
        "override": None,
        "sent": {"level": 100, "at": "2026-11-26T11:00:00", "tries": 1, "confirmed": False},
    }
    screen = wall_screen.WallScreen(hass, store, now=clock)
    await screen.async_load()
    assert screen.night_brightness == 1 and not screen.lights
    # An iPad that 2.1.164 dimmed before the update is still owed its level.
    store.data["web_attempt"] = {"device_id": "dev-ipad", "prior": 64, "level": 10}
    screen = wall_screen.WallScreen(hass, store, now=clock)
    await screen.async_load()
    hold = screen.lights["dev-ipad"].hold
    assert (hold["prior"], hold["levels"]) == (64, [10])


async def test_every_integer_level_reaches_companion_including_one_percent():
    hass, _clock, _store, screen = await _screen(22)
    for level in range(101):
        assert await screen._send(level, screen.wall)
        assert wall_screen._brightness(hass, screen.wall) == level
    assert _levels(hass)[:3] == [0, 0.01, 2]


def _client(screen, *, device="dev-ipad", rest=True, client="wall-a", visible=60):
    return screen.web_dim_activity("user-fam", device, rest, 90, visible, client_id=client)


IPAD_BATTERY = "sensor.fam_ipad_battery_state"


async def _battery_screen():
    hass, clock, _store, screen = await _web_screen()
    clock.set(12)
    REG.sensor(IPAD_BATTERY, "dev-ipad", "app-ipad", "battery_state")
    hass.states.values[IPAD_BATTERY] = "Not Charging"
    return hass, clock, screen


def _idle(screen, *, rest=False, visible=60, client="wall-a"):
    return screen.web_dim_activity(
        "user-fam", "dev-ipad", rest, 90, visible, client_id=client, idle_home=not rest
    )


@pytest.mark.parametrize(
    "problem", ["off", "different", "stale", "unknown", "charging", "darker", "disabled"]
)
async def test_battery_dim_requires_current_snapshot_before_send(problem):
    hass, _, screen = await _battery_screen()
    assert _idle(screen)
    if problem == "off":
        REG.entities[IPAD_BATTERY].disabled_by = "user"
    elif problem == "different":
        REG.entities[IPAD_BATTERY].device_id = "dev-anna"
    elif problem == "stale":
        hass.states.reported_at -= timedelta(days=2)
    elif problem == "unknown":
        del hass.states.values[IPAD_BATTERY]
    elif problem == "charging":
        hass.states.values[IPAD_BATTERY] = "Charging"
    elif problem == "darker":
        hass.states.values[IPAD_LEVEL] = "22"
    else:
        screen.auto_dim = False
    await screen.async_reconcile()
    assert _levels(hass) == []


async def test_battery_dim_finds_the_battery_sensor_whatever_it_is_called():
    hass, _, screen = await _battery_screen()
    renamed = "sensor.ipad_battery_state_2"
    REG.entities[renamed] = REG.entities.pop(IPAD_BATTERY)
    REG.entities[renamed].entity_id = renamed
    hass.states.values[renamed] = hass.states.values.pop(IPAD_BATTERY)
    assert _idle(screen)
    await screen.async_reconcile()
    assert _levels(hass) == [50]


@pytest.mark.parametrize("problem", ["changed", "wrong", "before_send"])
async def test_web_never_restores_over_another_change_or_on_uncertain_evidence(
    monkeypatch, problem
):
    hass, _clock, _store, screen = await _web_screen()
    _client(screen)
    if problem == "before_send":
        _client(screen, device=None, rest=False)
        await screen.async_reconcile()
        assert _levels(hass) == []
        return
    await screen.async_reconcile()
    await screen.async_reconcile()  # The sensor has confirmed it.
    now = datetime.now(UTC) + timedelta(seconds=20)
    monkeypatch.setattr(wall_screen.dt_util, "utcnow", lambda: now)
    _client(screen, device=None, rest=False)
    if problem == "changed":
        hass.states.values[IPAD_LEVEL] = "44"
    else:
        REG.entities[IPAD_LEVEL].device_id = "dev-anna"
    await screen.async_reconcile()
    assert _levels(hass) == [10]


async def test_web_one_percent_diagnostics_follow_the_sensor(monkeypatch):
    hass, _clock, _store, screen = await _web_screen()
    health = hass.data["podvoice_panel_health"]
    now = datetime.now(UTC)
    monkeypatch.setattr(wall_screen.dt_util, "utcnow", lambda: now)

    async def said(**beat):
        _client(screen, **beat)
        await screen.async_reconcile()
        return health.dim

    hass.states.values[IPAD_LEVEL] = "60"
    hass.services.follows = False
    await screen.async_update({"night_brightness": 1})
    assert await said(device=None) == "no_request"
    assert await said(visible=8) == "settling"
    for _ in range(2):  # Two heartbeats at once are one command.
        assert await said() == "dim_requested"
    assert _levels(hass) == [0.01]
    for _ in range(2):
        now += timedelta(seconds=60)
        assert await said() == "dim_requested"
    now += timedelta(seconds=5)
    assert await said() == "dim_unconfirmed"
    hass.states.values[IPAD_LEVEL] = "1"
    assert await said() == "at_target"
    now += timedelta(seconds=60)
    assert await said(device=None, rest=False) == "restore_requested"
    assert _levels(hass) == [0.01, 0.01, 0.01, 60]


@pytest.mark.parametrize("restore", [False, True])
@pytest.mark.parametrize("confirmed", [False, True])
async def test_third_brightness_command_gets_five_seconds_to_land(monkeypatch, restore, confirmed):
    hass, _, _, screen = await _web_screen()
    health = hass.data["podvoice_panel_health"]
    now = datetime.now(UTC)
    monkeypatch.setattr(wall_screen.dt_util, "utcnow", lambda: now)
    faults = []

    def record(_hass, event, *, active=True):
        if active:
            faults.append(event)

    monkeypatch.setattr(wall_screen, "record_device_fault", record)
    if restore:
        _client(screen)
        await screen.async_reconcile()
        await screen.async_reconcile()
        assert health.dim == "at_target"
        now += timedelta(seconds=10)

    expected = "restore_requested" if restore else "dim_requested"
    hass.services.follows = False
    for attempt in range(3):
        if attempt:
            now += timedelta(seconds=50)
        _client(screen, device=None if restore else "dev-ipad", rest=not restore)
        await screen.async_reconcile()
        assert health.dim == expected
    assert _levels(hass) == ([10, 70, 70, 70] if restore else [10, 10, 10])
    assert screen._soon == 5
    assert not faults
    if confirmed:
        now += timedelta(seconds=1)
        hass.states.values[IPAD_LEVEL] = "70" if restore else "10"
        await screen.async_reconcile()
        assert health.dim == ("restored" if restore else "at_target")
        assert not faults
    else:
        now += timedelta(seconds=4)
        await screen.async_reconcile()
        assert health.dim == expected
        assert screen._soon == 1
        assert not faults
        now += timedelta(seconds=1)
        await screen.async_reconcile()
        assert health.dim == ("dim_restore_failed" if restore else "dim_unconfirmed")
        assert faults == [health.dim]
        assert screen._soon == 105  # The diagnostic did not bring the fourth attempt forward.
    assert _levels(hass) == ([10, 70, 70, 70] if restore else [10, 10, 10])


async def test_notify_failure_is_not_reported_as_a_sent_request():
    hass, _, _, screen = await _web_screen()
    hass.services.fail = True
    _client(screen)
    await screen.async_reconcile()
    assert hass.data["podvoice_panel_health"].dim == "send_failed"
    assert _levels(hass) == []
