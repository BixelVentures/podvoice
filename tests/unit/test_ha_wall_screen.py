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
            self.entities[entity_id] = SimpleNamespace(entity_id=entity_id, device_id=device_id)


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
            "async_entries_for_device": lambda registry, device_id: [
                item for item in REG.entities.values() if item.device_id == device_id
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
        "dev-mads", "app-mads", "Mads iPhone", ["sensor.mads_iphone_kiosk_brightness"], "iPhone 16"
    )
    entries = [
        SimpleNamespace(
            entry_id="entry-app-ipad",
            data={"user_id": "user-fam", "device_id": "app-ipad", "device_name": "Fam iPad"},
        ),
        SimpleNamespace(
            entry_id="entry-app-anna",
            data={"user_id": "user-anna", "device_id": "app-anna", "device_name": "Anna iPhone"},
        ),
        SimpleNamespace(
            entry_id="entry-app-mads",
            data={"user_id": "user-mads", "device_id": "app-mads", "device_name": "Mads iPhone"},
        ),
    ]
    states = States(
        {
            "sensor.anna_iphone_kiosk_brightness": "40",
            "binary_sensor.anna_iphone_kiosk_mode": "on",
            "sensor.fam_ipad_kiosk_brightness": "70",
            "binary_sensor.fam_ipad_kiosk_mode": "on",
            "sensor.mads_iphone_kiosk_brightness": "55",
            "binary_sensor.mads_iphone_kiosk_mode": "off",
        }
    )
    services = Services(
        {"mobile_app_fam_ipad", "mobile_app_anna_iphone", "mobile_app_mads_iphone"}, states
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
    assert wall_screen.wall_for_user(hass, "user-mads")["slug"] == "mads_iphone"
    # A user with no Companion device: the old rule (kiosk mode on first, then by name).
    fallback = wall_screen.wall_for_user(hass, "user-guest")
    assert (fallback["slug"], fallback["source"]) == ("anna_iphone", "rule")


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
        REG.entities[key] = SimpleNamespace(
            entity_id=key,
            device_id="dev-ipad",
            config_entry_id="entry-app-ipad",
            platform="mobile_app",
        )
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
    for user in ("user-guest", "user-anna", "user-mads"):
        assert (
            screen.answer(wall_screen.wall_for_user(hass, user), user)["web_dim_device_id"] is None
        )
    assert not _web_beat(screen, user="user-guest")
    assert not _web_beat(screen, device_id="dev-anna")
    assert _web_beat(screen)
    await screen.async_reconcile()
    assert _levels(hass) == [10]
    assert screen.wall is None and screen.sent is None
    screen.wall = wall_screen.wall_for_user(hass, "user-mads")
    assert not _web_beat(screen)
    assert screen.wall["device_id"] == "dev-mads"


async def test_switching_to_native_kiosk_cancels_the_web_request_and_preserves_native_dimming():
    hass, _clock, _store, screen = await _web_screen()
    assert _web_beat(screen)
    hass.states.values[IPAD_MODE] = "on"
    await screen.async_reconcile()
    assert _levels(hass) == []
    assert not _web_beat(screen)
    assert screen.panel_activity("user-fam", True, 50, 50)
    await screen.async_reconcile()
    assert _levels(hass) == [10]
    assert screen.sent["level"] == 10


@pytest.mark.parametrize(
    "change",
    [
        "missing",
        "unknown",
        "nan",
        "out_of_range",
        "stale",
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
    elif change == "stale":
        hass.states.reported_at -= wall_screen.WEB_READING_AGE
    elif change == "wrong_device":
        REG.entities[IPAD_MODE].device_id = "dev-mads"
    elif change == "wrong_entry":
        REG.entities[IPAD_LEVEL].config_entry_id = "entry-app-anna"
    elif change == "no_notify":
        hass.services.names.clear()
    elif change == "not_ipad":
        REG.devices["dev-ipad"].model = "iPhone 16"
    elif change == "not_off":
        hass.states.values[IPAD_MODE] = "unavailable"
    elif change == "other_ipad":
        REG.devices["dev-mads"].model = "iPad14,3"
        entries[2].data["user_id"] = "user-fam"
    elif change == "other_owner":
        entries[0].data["user_id"] = "user-mads"
    elif change == "notify_collision":
        entries[2].data["device_name"] = "Fam iPad"
    await screen.async_reconcile()
    assert not _levels(hass)
    assert not _web_beat(screen)
    assert screen.answer(screen.wall, "user-fam")["web_dim_device_id"] is None


async def test_web_night_dimming_requires_a_current_settled_rest_report_each_time(monkeypatch):
    hass, clock, _store, screen = await _web_screen()
    await screen.async_sync()
    assert not _web_beat(screen, visible=0)
    assert not _web_beat(screen, uptime=1)
    assert not _web_beat(screen, rest=False)
    assert _web_beat(screen)
    assert not _web_beat(screen, device_id=None)
    await screen.async_reconcile()
    assert _web_beat(screen)
    assert not _web_beat(screen, rest=False)
    await screen.async_reconcile()
    assert _web_beat(screen)
    clock.set(12)
    await screen.async_reconcile()
    assert not _web_beat(screen)
    clock.set(23)
    assert _web_beat(screen)
    await screen.async_update({"auto_dim": False})
    assert not _web_beat(screen)
    await screen.async_update({"auto_dim": True})
    assert _web_beat(screen)
    now = datetime.now(UTC) + wall_screen.LIVE
    hass.states.reported_at = now
    monkeypatch.setattr(wall_screen.dt_util, "utcnow", lambda: now)
    await screen.async_reconcile()
    assert not _levels(hass)
    assert _web_beat(screen)
    await screen.async_reconcile()
    assert _levels(hass) == [10]


@pytest.mark.parametrize("fails", [False, True])
async def test_web_no_blind_retry_without_new_device_evidence(monkeypatch, fails):
    hass, _clock, store, screen = await _web_screen()
    hass.services.follows = False
    hass.services.fail = fails
    assert _web_beat(screen)
    await screen.async_reconcile()
    expected = [] if fails else [10]
    assert _levels(hass) == expected
    hass.services.fail = False
    screen = wall_screen.WallScreen(hass, store, now=_clock)
    await screen.async_load()
    now = datetime.now(UTC) + wall_screen.HOLD_GAP
    monkeypatch.setattr(wall_screen.dt_util, "utcnow", lambda: now)
    assert _web_beat(screen)
    await screen.async_reconcile()
    assert _levels(hass) == expected
    # A new report repeating the old value is not proof the first request succeeded.
    hass.states.reported_at = now
    assert _web_beat(screen)
    await screen.async_reconcile()
    assert _levels(hass) == expected
    hass.states.values[IPAD_LEVEL] = "10"
    assert _web_beat(screen)
    await screen.async_reconcile()
    assert _levels(hass) == expected
    hass.states.values[IPAD_LEVEL] = "55"
    hass.states.reported_at += timedelta(seconds=1)
    now += timedelta(seconds=1)
    await screen.async_reconcile()
    assert _levels(hass) == expected
    assert _web_beat(screen)
    await screen.async_reconcile()
    assert _levels(hass) == [*expected, 10]
    assert store.data["wall"]["device_id"] == "dev-ipad"


async def test_by_day_nothing_is_ever_sent():
    hass, clock, _store, screen = await _screen(12)
    await screen.async_reconcile()
    await screen.async_sync()
    hass.states.values["sensor.fam_ipad_kiosk_brightness"] = "5"
    await screen.async_reconcile()
    clock.set(7, day=27)  # The night ends: nothing is restored, the iPad's own logic takes over.
    await screen.async_reconcile()
    assert hass.services.sent == []
    assert screen.wanted() is None


async def test_at_night_the_night_level_is_set_and_held():
    hass, clock, _store, screen = await _screen(20, 59)
    await screen.async_reconcile()
    assert hass.services.sent == []
    clock.set(21)
    await screen.async_reconcile()
    assert _levels(hass) == [10]
    await screen.async_reconcile()  # Held: the iPad reports 10, nothing more.
    assert _levels(hass) == [10]
    # Something lifts the screen (the iPad's own brightness): within HOLD_GAP nothing, then the night level again.
    hass.states.values["sensor.fam_ipad_kiosk_brightness"] = "60"
    clock.set(21, 1)
    await screen.async_reconcile()
    assert _levels(hass) == [10]
    clock.set(21, 3)
    await screen.async_reconcile()
    assert _levels(hass) == [10, 10]
    clock.set(7, day=27)
    hass.states.values["sensor.fam_ipad_kiosk_brightness"] = "60"
    await screen.async_reconcile()
    assert _levels(hass) == [10, 10]


async def test_an_ipad_that_does_not_follow_is_sent_again_only_once_per_hold_gap():
    hass, clock, _store, screen = await _screen(22)
    hass.services.follows = False
    for minute in range(0, 10):
        clock.set(22, minute)
        await screen.async_reconcile()
    assert _levels(hass) == [10, 10, 10, 10, 10]


async def test_off_never_dims():
    hass, _clock, _store, screen = await _screen(22)
    await screen.async_update({"auto_dim": False})
    await screen.async_reconcile()
    assert hass.services.sent == []


async def test_without_kiosk_nothing_is_sent_and_a_failed_send_is_tried_again():
    hass, clock, _store, screen = await _screen(22)
    hass.states.values["binary_sensor.fam_ipad_kiosk_mode"] = "off"
    await screen.async_reconcile()
    assert hass.services.sent == []
    hass.states.values["binary_sensor.fam_ipad_kiosk_mode"] = "on"
    hass.services.fail = True
    await screen.async_reconcile()
    assert hass.services.sent == [] and screen.sent is None
    hass.services.fail = False
    clock.set(22, 5)
    await screen.async_reconcile()
    assert _levels(hass) == [10]


async def test_a_closed_or_just_loaded_wall_is_sent_nothing():
    """A level sent to a closed app arrives as Apple pushes that land at once; one that reaches the app while it comes
    back from the home screen froze it (6 Dec 2026). Only a live wall whose page has run SETTLED_S is sent a level."""
    hass, _clock, _store, screen = await _screen(22)
    hass.data["podvoice_panel_health"] = Health(age_s=600)
    await screen.async_reconcile()
    hass.data["podvoice_panel_health"] = Health(age_s=None)
    await screen.async_reconcile()
    hass.data["podvoice_panel_health"] = Health(uptime_s=1)
    await screen.async_reconcile()
    assert hass.services.sent == []
    hass.data["podvoice_panel_health"] = Health(uptime_s=wall_screen.SETTLED_S)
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


async def test_a_new_night_level_is_sent_at_once_at_night():
    hass, _clock, _store, screen = await _screen(23)
    await screen.async_reconcile()
    await screen.async_update({"night_brightness": 5})
    assert _levels(hass) == [10, 5]


async def test_the_night_follows_its_own_hours():
    hass, clock, store, screen = await _screen(19)
    await screen.async_update(
        {"night_from": "19:30", "night_until": "06:00", "night_brightness": 15}
    )
    assert TRACKED.live[-1:] == [(19, 30)]
    assert hass.services.sent == []
    clock.set(19, 30)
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
    assert screen.night_brightness == 1 and screen.wanted() is None


async def test_every_integer_level_reaches_companion_including_one_percent():
    hass, _clock, _store, screen = await _screen(22)
    for level in range(101):
        await screen.async_update({"night_brightness": level})
        assert screen._reading() == level
        assert screen.sent["level"] == level
    assert _levels(hass)[:3] == [0, 0.01, 2]


async def test_small_changes_and_reversal_before_the_sensor_reports():
    hass, _clock, _store, screen = await _screen(22)
    hass.services.follows = False
    hass.states.values["sensor.fam_ipad_kiosk_brightness"] = "10"
    await screen.async_reconcile()
    assert _levels(hass) == []
    for value in (8, 9, 50, 10, 10):
        await screen.async_update({"night_brightness": value})
    assert _levels(hass) == [8, 9, 50, 10]


async def test_only_the_settled_walls_ro_holds_and_rechecks_at_night():
    hass, clock, _store, screen = await _screen(22)
    sensor = "sensor.fam_ipad_kiosk_brightness"
    screen.panel_activity("user-anna", True, 500, 500)
    await screen.async_reconcile()
    screen.panel_activity("user-fam", True, 500, 0)  # Just resumed, even though the page is old.
    await screen.async_reconcile()
    assert not _levels(hass)
    screen.panel_activity("user-fam", False, 540, 40)
    await screen.async_update({"night_brightness": 1})
    assert not _levels(hass)
    assert screen.panel_activity("user-fam", True, 560, 60)
    await screen.async_reconcile()
    assert _levels(hass) == [0.01]
    hass.states.values[sensor] = "2"
    clock.set(22, 1)
    await screen.async_reconcile()
    assert _levels(hass) == [0.01]
    clock.set(22, 2)
    assert screen.panel_activity("user-fam", True, 680, 180)
    await screen.async_reconcile()
    assert _levels(hass) == [0.01, 0.01]
    clock.set(22, 5)
    hass.states.values[sensor] = "76"
    screen.panel_activity("user-fam", False, 860, 360)
    screen.panel_activity("user-anna", True, 900, 400)
    await screen.async_reconcile()
    assert _levels(hass) == [0.01, 0.01]
    clock.set(7, day=27)
    screen.panel_activity("user-fam", True, 950, 450)
    await screen.async_reconcile()
    assert _levels(hass) == [0.01, 0.01]


async def test_ro_entry_applies_even_with_an_old_matching_reading_without_repeating():
    hass, clock, _store, screen = await _screen(22)
    hass.states.values["sensor.fam_ipad_kiosk_brightness"] = "10"
    screen.panel_activity("user-fam", False, 120, 120)
    assert screen.panel_activity("user-fam", True, 121, 121)
    await screen.async_reconcile()
    clock.set(22, 3)
    screen.panel_activity("user-fam", True, 301, 301)
    await screen.async_reconcile()
    assert _levels(hass) == [10]
    # Another session's global health must not keep an old Ro alive.
    screen._settled_at = datetime.now(UTC) - wall_screen.LIVE
    hass.states.values["sensor.fam_ipad_kiosk_brightness"] = "75"
    screen.panel_activity("user-anna", True, 400, 400)
    await screen.async_reconcile()
    assert _levels(hass) == [10]


async def test_quick_return_after_a_confirmed_hold_and_no_flood_on_an_unresponsive_ipad():
    hass, _clock, _store, screen = await _screen(22)
    screen.panel_activity("user-fam", True, 60, 60)
    await screen.async_reconcile()
    assert screen._reading() == 10
    screen.panel_activity("user-fam", False, 62, 62)
    hass.states.values["sensor.fam_ipad_kiosk_brightness"] = "85"
    hass.services.follows = False
    for at in (64, 66, 68):
        screen.panel_activity("user-fam", True, at, at)
        await screen.async_reconcile()
        screen.panel_activity("user-fam", False, at + 1, at + 1)
    # First return is a fresh hold. Subsequent switches cannot retry an unconfirmed command.
    assert _levels(hass) == [10, 10]


def _client(screen, *, device="dev-ipad", rest=True, client="wall-a", visible=60):
    return screen.web_dim_activity("user-fam", device, rest, 90, visible, client_id=client)


IPAD_BATTERY = "sensor.fam_ipad_battery_state"


async def _battery_screen():
    hass, clock, _store, screen = await _web_screen()
    clock.set(12)
    REG.entities[IPAD_BATTERY] = SimpleNamespace(
        entity_id=IPAD_BATTERY,
        device_id="dev-ipad",
        config_entry_id="entry-app-ipad",
        platform="mobile_app",
        disabled_by=None,
    )
    hass.states.values[IPAD_BATTERY] = "Not Charging"
    return hass, clock, screen


def _idle(screen, *, rest=False, visible=60, client="wall-a"):
    return screen.web_dim_activity(
        "user-fam", "dev-ipad", rest, 90, visible, client_id=client, idle_home=not rest
    )


async def test_battery_idle_home_then_ro_then_night_keeps_original_until_touch():
    hass, clock, screen = await _battery_screen()
    screen.night_brightness = 1
    assert not _idle(screen, visible=59)
    assert not _idle(screen, client=None)
    assert _idle(screen)
    await screen.async_reconcile()
    assert _levels(hass) == [50]
    hass.states.reported_at = datetime.now(UTC)
    assert _idle(screen, rest=True)
    await screen.async_reconcile()
    assert _levels(hass) == [50, 30]
    hass.states.reported_at = datetime.now(UTC)
    clock.set(21)
    hass.states.values[IPAD_BATTERY] = "Charging"
    assert _idle(screen, rest=True)
    await screen.async_reconcile()
    assert _levels(hass) == [50, 30, 0.01]
    hass.states.reported_at = datetime.now(UTC)
    assert _client(screen, rest=False, device=None)
    await screen.async_reconcile()
    assert _levels(hass) == [50, 30, 0.01, 70]


@pytest.mark.parametrize("release", ["Charging", "Full", "touch", "leave", "override"])
async def test_battery_dim_releases_only_its_own_confirmed_change(release):
    hass, _, screen = await _battery_screen()
    assert _idle(screen, rest=True)
    await screen.async_reconcile()
    hass.states.reported_at = datetime.now(UTC)
    assert _idle(screen, rest=True)
    await screen.async_reconcile()
    if release in ("Charging", "Full"):
        hass.states.values[IPAD_BATTERY] = release
        assert _idle(screen, rest=True)
    else:
        if release == "override":
            hass.states.values[IPAD_LEVEL] = "63"
        assert _client(screen, rest=False, device=None, visible=0 if release == "leave" else 60)
    await screen.async_reconcile()
    assert _levels(hass) == ([30] if release == "override" else [30, 70])


async def test_new_client_cannot_restore_another_clients_day_hold_when_charging():
    hass, clock, screen = await _battery_screen()
    assert _idle(screen)
    await screen.async_reconcile()
    hass.states.reported_at = datetime.now(UTC)
    clock.set(21)
    hass.states.values[IPAD_BATTERY] = "Charging"
    _idle(screen, client="other")
    await screen.async_reconcile()
    assert _levels(hass) == [50]
    assert _idle(screen)
    await screen.async_reconcile()
    assert _levels(hass) == [50, 70]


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


@pytest.mark.parametrize("reason", ["exit", "day", "opt_out", "suspend", "disabled"])
async def test_web_returns_prior_once_only_after_fresh_confirmation(reason):
    hass, clock, _store, screen = await _web_screen()
    screen.wall = None
    hass.states.values[IPAD_LEVEL] = "47"
    assert _client(screen)
    await screen.async_reconcile()
    assert _levels(hass) == [10]
    hass.states.reported_at = datetime.now(UTC)
    assert not _client(screen, client="other", rest=False)
    assert not _web_beat(screen, rest=False)
    await screen.async_reconcile()
    assert _levels(hass) == [10]
    if reason == "day":
        clock.set(7)
    if reason == "disabled":
        await screen.async_update({"auto_dim": False})
    assert _client(
        screen,
        rest=reason not in ("exit", "suspend"),
        visible=0 if reason == "suspend" else 60,
        device=None if reason in ("exit", "opt_out", "suspend") else "dev-ipad",
    )
    hass.services.follows = False
    await screen.async_reconcile()
    assert _levels(hass) == [10, 47]
    hass.states.reported_at = datetime.now(UTC)
    _client(screen, device=None, rest=False)
    await screen.async_reconcile()
    assert _levels(hass) == [10, 47]
    assert screen.wall is None and screen.sent is None


@pytest.mark.parametrize(
    "problem", ["unconfirmed", "stale", "changed", "native", "wrong", "before_send"]
)
async def test_web_never_restores_over_another_change_or_on_uncertain_evidence(problem):
    hass, _clock, _store, screen = await _web_screen()
    assert _client(screen)
    if problem == "before_send":
        _client(screen, device=None, rest=False)
        await screen.async_reconcile()
        assert _levels(hass) == []
        return
    await screen.async_reconcile()
    if problem != "unconfirmed":
        hass.states.reported_at = datetime.now(UTC)
    _client(screen, device=None, rest=False)
    if problem == "changed":
        hass.states.values[IPAD_LEVEL] = "44"
    elif problem == "stale":
        hass.states.reported_at -= wall_screen.LIVE
    elif problem == "native":
        hass.states.values[IPAD_MODE] = "on"
    elif problem == "wrong":
        REG.entities[IPAD_LEVEL].device_id = "dev-anna"
    await screen.async_reconcile()
    assert _levels(hass) == [10]


async def test_web_override_is_respected_until_next_visit(monkeypatch):
    hass, _clock, _store, screen = await _web_screen()
    assert _client(screen)
    await screen.async_reconcile()
    hass.states.reported_at = datetime.now(UTC)
    assert _client(screen)
    await screen.async_reconcile()
    now = datetime.now(UTC) + wall_screen.HOLD_GAP
    monkeypatch.setattr(wall_screen.dt_util, "utcnow", lambda: now)
    hass.states.reported_at = now
    hass.states.values[IPAD_LEVEL] = "66"
    _client(screen)
    await screen.async_reconcile()
    _client(screen, rest=False, device=None)
    await screen.async_reconcile()
    assert _levels(hass) == [10]
    assert _client(screen)
    await screen.async_reconcile()
    assert _levels(hass) == [10, 10]


async def test_web_dimming_never_raises_an_already_darker_screen():
    hass, _clock, _store, screen = await _web_screen()
    hass.states.values[IPAD_LEVEL] = "5"
    _client(screen)
    await screen.async_reconcile()
    assert _levels(hass) == []


async def test_live_bound_ipad_can_dim_and_release_an_unchanged_sensor(monkeypatch):
    hass, _clock, _store, screen = await _web_screen()
    hass.states.reported_at -= timedelta(hours=1)
    assert screen.answer(screen.wall, "user-fam")["web_dim_device_id"] == "dev-ipad"
    assert not _web_beat(screen)
    assert _client(screen)
    await screen.async_reconcile()
    hass.states.reported_at = datetime.now(UTC)
    now = datetime.now(UTC) + timedelta(hours=7)
    monkeypatch.setattr(wall_screen.dt_util, "utcnow", lambda: now)
    assert _client(screen, device=None, rest=False)
    await screen.async_reconcile()
    assert _levels(hass) == [10, 70]


async def test_unanswered_web_dim_needs_a_new_night_and_newer_device_evidence(monkeypatch):
    hass, clock, _store, screen = await _web_screen()
    hass.services.follows = False
    assert _client(screen)
    await screen.async_reconcile()
    now = datetime.now(UTC) + timedelta(hours=4)
    monkeypatch.setattr(wall_screen.dt_util, "utcnow", lambda: now)
    clock.set(2, day=27)
    assert _client(screen)
    await screen.async_reconcile()
    assert _levels(hass) == [10]
    clock.set(21, day=27)
    now += timedelta(hours=19)
    assert _client(screen)
    await screen.async_reconcile()
    assert _levels(hass) == [10]
    hass.states.reported_at = now
    hass.states.values[IPAD_LEVEL] = "61"
    assert _client(screen)
    await screen.async_reconcile()
    assert _levels(hass) == [10, 10]
    now += timedelta(seconds=2)
    hass.states.reported_at = now
    hass.states.values[IPAD_LEVEL] = "10"
    assert _client(screen, device=None, rest=False)
    await screen.async_reconcile()
    assert _levels(hass) == [10, 10, 61]


async def test_web_one_percent_diagnostics_follow_the_sensor_and_never_resend():
    hass, _clock, _store, screen = await _web_screen()
    health = hass.data["podvoice_panel_health"]
    hass.states.values[IPAD_LEVEL] = "60"
    hass.services.follows = False
    await screen.async_update({"night_brightness": 1})
    assert not _client(screen, device=None)
    assert health.dim == "no_request"
    assert not _client(screen, visible=8)
    assert health.dim == "settling"
    for _ in range(2):
        assert _client(screen)
        await screen.async_reconcile()
        assert health.dim == "dim_requested"
    assert _levels(hass) == [0.01]
    hass.states.values[IPAD_LEVEL] = "1"
    hass.states.reported_at = datetime.now(UTC)
    assert _client(screen)
    await screen.async_reconcile()
    assert health.dim == "at_target"
    assert _client(screen, device=None, rest=False)
    await screen.async_reconcile()
    assert health.dim == "restore_requested"
    assert _levels(hass) == [0.01, 60]
