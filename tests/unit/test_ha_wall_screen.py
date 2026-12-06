"""The wall's screen (custom_components/podvoice/wall_screen.py): the signed-in user's own Companion device is the
wall, and Natskærm dims it when the night begins (21:00 by default) and restores the day level when it ends (07:00),
exactly once each; the hours and the night level are settings the schedule follows."""

from __future__ import annotations

import importlib
import sys
import types
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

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

    def get(self, entity_id):
        value = self.values.get(entity_id)
        return SimpleNamespace(entity_id=entity_id, state=value) if value is not None else None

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
            self.states.values[f"sensor.{slug}_kiosk_brightness"] = str(data["data"]["level"])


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
        self.age_s = age_s
        self.uptime_s = uptime_s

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


async def test_auto_dim_dims_at_21_and_restores_at_7_exactly_once():
    hass, clock, store, screen = await _screen(20)
    await screen.async_reconcile()
    assert hass.services.sent == []
    clock.set(21)
    await screen.async_reconcile()
    await screen.async_reconcile()  # The 5-minute check and the time listener: still one send.
    level = {"message": "kiosk_set_brightness", "data": {"level": screen.night_brightness}}
    assert hass.services.sent == [("mobile_app_fam_ipad", level)]
    # The day level was the wall's own (70 %) before it was dimmed.
    assert screen.day_brightness == 70 and store.data["applied"] == "night"
    clock.set(3, day=27)
    await screen.async_reconcile()
    assert len(hass.services.sent) == 1
    clock.set(7, day=27)
    await screen.async_reconcile()
    await screen.async_reconcile()
    assert hass.services.sent[1:] == [
        ("mobile_app_fam_ipad", {"message": "kiosk_set_brightness", "data": {"level": 70}})
    ]
    assert screen.applied == "day"


async def test_the_day_level_is_the_last_one_set_with_the_slider():
    hass, clock, _, screen = await _screen(21)
    screen.day_brightness = 45
    await screen.async_reconcile()
    clock.set(7, day=27)
    await screen.async_reconcile()
    assert hass.services.sent[-1][1]["data"]["level"] == 45


async def test_a_level_set_while_dimmed_is_for_the_night_only():
    hass, clock, _, screen = await _screen(20)
    screen.remember_day_level(55)
    clock.set(21)
    await screen.async_reconcile()
    screen.remember_day_level(40)  # Someone brightens the dimmed wall at 23:00.
    assert screen.day_brightness == 55
    clock.set(7, day=27)
    await screen.async_reconcile()
    assert hass.services.sent[-1][1]["data"]["level"] == 55
    screen.remember_day_level(60)
    assert screen.day_brightness == 60


async def test_off_never_dims_and_turning_it_off_at_night_restores():
    hass, _clock, _, screen = await _screen(22)
    screen.auto_dim = False
    await screen.async_reconcile()
    assert hass.services.sent == []
    screen.auto_dim = True
    await screen.async_reconcile()
    screen.auto_dim = False
    await screen.async_reconcile()
    assert [data["data"]["level"] for _, data in hass.services.sent] == [10, 70]


async def test_without_kiosk_nothing_is_sent_and_a_failed_send_is_tried_again():
    hass, clock, _, screen = await _screen(21)
    hass.states.values["binary_sensor.fam_ipad_kiosk_mode"] = "off"
    await screen.async_reconcile()
    assert hass.services.sent == [] and screen.sent is None
    hass.states.values["binary_sensor.fam_ipad_kiosk_mode"] = "on"
    hass.services.fail = True
    await screen.async_reconcile()
    assert screen.sent is None
    hass.services.fail = False
    clock.set(21, 5)
    await screen.async_reconcile()
    assert len(hass.services.sent) == 1 and screen.applied == "night"


async def test_settings_survive_a_restart():
    hass, clock, store, screen = await _screen(21)
    await screen.async_reconcile()
    again = wall_screen.WallScreen(hass, store, now=clock)
    await again.async_load()
    assert (again.applied, again.day_brightness, again.wall["slug"]) == ("night", 70, "fam_ipad")
    await again.async_reconcile()
    assert len(hass.services.sent) == 1


async def test_the_night_follows_its_own_hours_and_level():
    hass, clock, store, screen = await _screen(20)
    TRACKED.live.clear()
    screen.schedule()
    assert sorted(TRACKED.live) == [(7, 0), (21, 0)]
    await screen.async_update(
        {"night_from": "22:30", "night_until": "06:15", "night_brightness": 5}
    )
    # The listeners follow the new hours (the old ones are gone), and the settings are kept.
    assert sorted(TRACKED.live) == [(6, 15), (22, 30)]
    assert (
        store.data["night_from"],
        store.data["night_until"],
        store.data["night_brightness"],
    ) == (
        "22:30",
        "06:15",
        5,
    )
    clock.set(22)
    await screen.async_reconcile()
    assert hass.services.sent == []
    clock.set(22, 30)
    await screen.async_reconcile()
    assert hass.services.sent[-1][1]["data"]["level"] == 5
    # A new night level during the night is sent at once; the day level stays the wall's own.
    await screen.async_update({"night_brightness": 15})
    assert hass.services.sent[-1][1]["data"]["level"] == 15 and len(hass.services.sent) == 2
    clock.set(6, 15, day=27)
    await screen.async_reconcile()
    assert hass.services.sent[-1][1]["data"]["level"] == 70 and screen.applied == "day"
    answer = screen.answer(screen.wall)
    assert (answer["night_from"], answer["night_until"], answer["night_brightness"]) == (
        "22:30",
        "06:15",
        15,
    )
    again = wall_screen.WallScreen(hass, store, now=clock)
    await again.async_load()
    assert (again.night_from, again.night_until, again.night_brightness) == ("22:30", "06:15", 15)


async def test_a_night_must_begin_and_end_at_two_different_times():
    _, _, store, screen = await _screen(12)
    try:
        await screen.async_update({"night_from": "07:00"})
    except ValueError:
        pass
    else:
        raise AssertionError("the same hour twice was taken")
    assert (screen.night_from, screen.night_until) == ("21:00", "07:00") and store.saves == 0


def test_is_night_across_midnight_and_within_one_day():
    at = lambda hour, minute=0: datetime(2026, 11, 26, hour, minute)  # noqa: E731
    assert wall_screen.is_night(at(21)) and wall_screen.is_night(at(6, 59))
    assert not wall_screen.is_night(at(7)) and not wall_screen.is_night(at(20, 59))
    assert wall_screen.is_night(at(13), "12:30", "14:00") and not wall_screen.is_night(
        at(14), "12:30", "14:00"
    )
    assert not wall_screen.is_night(at(13), "12:00", "12:00")


async def test_a_stored_bad_night_is_ignored():
    hass, clock, store = green(), Clock(12), Store()
    store.data = {"night_from": "25:00", "night_until": "07:00", "night_brightness": 300}
    screen = wall_screen.WallScreen(hass, store, now=clock)
    await screen.async_load()
    assert (screen.night_from, screen.night_until, screen.night_brightness) == (
        "21:00",
        "07:00",
        10,
    )


def _levels(hass) -> list[int]:
    return [data["data"]["level"] for _, data in hass.services.sent]


async def test_a_level_the_ipad_does_not_follow_is_sent_again_a_bounded_number_of_times():
    hass, clock, _, screen = await _screen(20, 59)
    hass.services.follows = (
        False  # The Companion app is in the background at 21:00: the command is lost.
    )
    clock.set(21)
    await screen.async_reconcile()
    clock.set(21, 1)
    await screen.async_reconcile()  # Within FOLLOW: not yet.
    assert _levels(hass) == [10]
    for minute in (3, 6, 9, 12, 15, 30, 45):
        clock.set(21, minute)
        await screen.async_reconcile()
    # Sent again RESENDS times, FOLLOW apart, and then never again: no loop.
    assert _levels(hass) == [10] * (1 + wall_screen.RESENDS)
    # A level the iPad follows is confirmed and not sent again.
    hass.services.follows = True
    hass.states.values["sensor.fam_ipad_kiosk_brightness"] = "10"
    clock.set(23)
    await screen.async_reconcile()
    assert len(hass.services.sent) == 1 + wall_screen.RESENDS and screen.sent["confirmed"]


async def test_the_panel_never_triggers_a_send_only_the_rule_and_a_restart_do():
    """6 Dec 2026: a kiosk_set_brightness that reached the Companion app while it came back from the home screen froze
    the app until it was force-quit. A call that changes no setting (the panel reading, an older panel's »sync« on load
    or on coming back) sends nothing; Home Assistant's start-up sync still does."""
    hass, clock, store, screen = await _screen(22)
    await screen.async_reconcile()
    assert _levels(hass) == [10] and screen.sent["confirmed"] is False
    clock.set(23)
    await screen.async_update({"sync": True})
    await screen.async_update({})
    assert _levels(hass) == [10]
    # Home Assistant restarts at 02:00: the stored state, then the start-up sync sends the night level again.
    clock.set(2, day=27)
    again = wall_screen.WallScreen(hass, store, now=clock)
    await again.async_load()
    await again.async_reconcile()
    assert _levels(hass) == [10]
    await again.async_sync()
    assert _levels(hass) == [10, 10]
    # By day a sync sends the day level (the wall's own 70 %).
    clock.set(12, day=27)
    await again.async_reconcile()
    await again.async_sync()
    assert _levels(hass) == [10, 10, 70]


async def test_a_page_that_just_loaded_is_left_alone_until_it_has_settled():
    """The app back from the home screen reloads the page: its first heartbeat (uptime 1 s) is not yet a wall the
    schedule may send to; from SETTLED_S on it is."""
    hass, clock, _store, screen = await _screen(20)
    hass.data["podvoice_panel_health"] = Health(uptime_s=1)
    clock.set(21)
    await screen.async_reconcile()
    assert hass.services.sent == []
    hass.data["podvoice_panel_health"] = Health(uptime_s=wall_screen.SETTLED_S)
    await screen.async_reconcile()
    assert _levels(hass) == [screen.night_brightness]


async def test_an_older_store_without_a_sent_level_sends_the_night_level():
    hass, clock, store = green(), Clock(23), Store()
    store.data = {
        "applied": "night",
        "day_brightness": 60,
        "wall": wall_screen.wall_for_user(green(), "user-fam"),
    }
    screen = wall_screen.WallScreen(hass, store, now=clock)
    await screen.async_load()
    await screen.async_reconcile()
    # The old phase cache said »night« and nothing was ever sent again; now the level itself is the rule.
    assert _levels(hass) == [10]


async def test_the_morning_is_restored_when_kiosk_mode_comes_back_later():
    hass, clock, _, screen = await _screen(21)
    await screen.async_reconcile()
    clock.set(7, day=27)
    hass.states.values["binary_sensor.fam_ipad_kiosk_mode"] = "off"
    await screen.async_reconcile()
    assert _levels(hass) == [10]
    hass.states.values["binary_sensor.fam_ipad_kiosk_mode"] = "on"
    clock.set(7, 5, day=27)
    await screen.async_reconcile()
    assert _levels(hass) == [10, 70]


async def test_the_sliders_night_level_is_kept_until_the_morning_and_not_resent():
    hass, clock, _, screen = await _screen(21)
    await screen.async_reconcile()
    clock.set(23)
    # The panel sent 40 itself (the slider) and saves it: the night's own level, recorded as sent.
    hass.states.values["sensor.fam_ipad_kiosk_brightness"] = "40"
    await screen.async_update({"day_brightness": 40})
    clock.set(23, 30)
    await screen.async_reconcile()
    assert _levels(hass) == [10] and screen.wanted() == 40 and screen.day_brightness == 70
    # The panel reloading keeps the slider's level for the night and sends nothing.
    await screen.async_update({"sync": True})
    assert _levels(hass) == [10] and screen.wanted() == 40
    # A new night level replaces it at once.
    await screen.async_update({"night_brightness": 5})
    assert _levels(hass) == [10, 5]
    clock.set(7, day=27)
    await screen.async_reconcile()
    assert _levels(hass) == [10, 5, 70] and screen.override is None


async def test_a_wall_that_is_closed_or_in_the_background_is_sent_nothing_until_the_panel_is_shown():
    """6 Dec 2026: levels sent while the app was not open arrived as Apple pushes and all landed at once when the
    iPad was opened. Only a live, settled wall (a recent heartbeat from a page that has run SETTLED_S) is sent a
    level."""
    hass, clock, _store, screen = await _screen(20)
    hass.data["podvoice_panel_health"] = Health(age_s=600)  # Last shown ten minutes ago.
    clock.set(21)
    await screen.async_reconcile()  # The night begins: nothing is pushed to a closed app.
    await screen.async_sync()  # Home Assistant's start-up sync: nothing either.
    assert hass.services.sent == []
    hass.data["podvoice_panel_health"] = Health(
        age_s=None
    )  # No heartbeat since Home Assistant started.
    await screen.async_reconcile()
    assert hass.services.sent == []
    # The panel is shown again: its sync sends nothing; once it has settled, the rule's check sends the night level.
    await screen.async_update({"sync": True})
    assert hass.services.sent == []
    hass.data["podvoice_panel_health"] = Health()
    await screen.async_reconcile()
    assert _levels(hass) == [screen.night_brightness]
    # From then on its heartbeat keeps it live, and the rule sends again as before.
    clock.set(7, day=27)
    await screen.async_reconcile()
    assert _levels(hass) == [screen.night_brightness, 70]
