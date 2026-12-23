"""The panel's robot and car command rules (custom_components/podvoice/robot_control.py and
vehicle_control.py), each rule ported from the add-on, against inert HA-shaped fakes."""

import asyncio
import enum
import importlib
import logging
import sys
import time
import types
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace as NS

import pytest

PACKAGE = Path(__file__).parents[2] / "custom_components/podvoice"


def _load(name):
    """Import a module of the integration package without its HA-bound __init__."""
    if "pv_cc" not in sys.modules:
        package = types.ModuleType("pv_cc")
        package.__path__ = [str(PACKAGE)]
        sys.modules["pv_cc"] = package
    return importlib.import_module(f"pv_cc.{name}")


class HomeAssistantError(Exception):
    pass


class ServiceValidationError(HomeAssistantError):
    pass


class Unauthorized(HomeAssistantError):
    pass


@pytest.fixture(autouse=True)
def ha_exceptions(monkeypatch):
    try:
        import homeassistant.exceptions as real  # noqa: F401
    except ImportError:
        fake = types.ModuleType("homeassistant.exceptions")
        fake.HomeAssistantError = HomeAssistantError
        fake.ServiceValidationError = ServiceValidationError
        fake.Unauthorized = Unauthorized
        monkeypatch.setitem(sys.modules, "homeassistant", types.ModuleType("homeassistant"))
        monkeypatch.setitem(sys.modules, "homeassistant.exceptions", fake)


def errors():
    return sys.modules["homeassistant.exceptions"]


vehicle = _load("vehicle_control")
robot = _load("robot_control")


def now():
    return datetime.now(UTC)


class State(NS):
    def as_dict(self):
        return {
            "entity_id": self.entity_id,
            "state": self.state,
            "attributes": dict(self.attributes),
            "last_updated": self.last_updated.isoformat(),
            "last_reported": self.last_reported.isoformat(),
        }


def state(entity_id, value, attributes=None, age=5):
    at = now() - timedelta(seconds=age)
    return State(
        entity_id=entity_id,
        state=value,
        attributes=attributes or {},
        last_changed=at,
        last_updated=at,
        last_reported=at,
    )


class States(dict):
    def get(self, entity_id, default=None):
        return super().get(entity_id, default)


class Registry:
    def __init__(self, rows):
        self.entities = {row.entity_id: row for row in rows}

    def async_get(self, entity_id):
        return self.entities.get(entity_id)


class DeviceView:
    """HA 2026.11's `DeviceRegistry.devices`: iterating yields the entries; any mapping use is deprecated (HA logs
    "uses `device_registry.devices` as a mapping"), so here it fails the test."""

    def __init__(self, rows):
        self._rows = rows

    def __iter__(self):
        return iter(self._rows)

    def __len__(self):
        return len(self._rows)

    def __getitem__(self, key):
        raise AssertionError("device_registry.devices used as a mapping")

    def __contains__(self, key):
        raise AssertionError("device_registry.devices used as a mapping")

    def __getattr__(self, name):
        raise AssertionError(f"device_registry.devices.{name} (deprecated mapping use)")


class Devices:
    def __init__(self, rows):
        self._by_id = {row.id: row for row in rows}
        self.devices = DeviceView(list(rows))

    def async_get(self, device_id):
        return self._by_id.get(device_id)


class Store:
    def __init__(self, data=None):
        self.data, self.saves = data, []

    async def async_load(self):
        return self.data

    async def async_save(self, data):
        import copy

        self.data = copy.deepcopy(data)
        self.saves.append(self.data)


class Services:
    def __init__(self):
        self.calls, self.fail, self.effects = [], None, {}

    async def async_call(self, domain, service, data, blocking=False, context=None):
        self.calls.append((domain, service, data))
        effect = self.effects.get((domain, service))
        if effect is not None:
            effect()
        if self.fail is not None:
            raise self.fail


def entry_row(eid, key, device="car", platform="tesla_fleet", disabled=None):
    return NS(
        entity_id=eid,
        id="id-" + eid,
        unique_id="u-" + eid,
        platform=platform,
        config_entry_id="tesla",
        device_id=device,
        disabled_by=disabled,
        translation_key=key,
    )


# ---- Vehicle -------------------------------------------------------------------------------------


def vehicle_hass(climate="heat_cool", lock="locked", trunk="closed", unit="°C"):
    stamp = (now() - timedelta(seconds=30)).timestamp() * 1000
    coordinator = NS(
        data={
            "state": "online",
            "vehicle_state_timestamp": stamp,
            "vehicle_state_locked": lock == "locked",
            "vehicle_state_rt": 0 if trunk == "closed" else 1,
            "charge_state_timestamp": stamp,
            "charge_state_battery_level": 71,
            "charge_state_battery_range": 200,
            "charge_state_charging_state": "Disconnected",
        }
    )
    car = NS(vin="VIN1", coordinator=coordinator)
    entry = NS(
        entry_id="tesla",
        domain="tesla_fleet",
        state=NS(value="loaded"),
        runtime_data=NS(vehicles=[car]),
    )
    rows = [
        entry_row("lock.model_y_lock", "vehicle_state_locked"),
        entry_row("climate.model_y_climate", "driver_temp"),
        entry_row("switch.model_y_defrost", "climate_state_defrost_mode"),
        entry_row("select.model_y_seat_left", "climate_state_seat_heater_left"),
        entry_row("select.model_y_seat_right", "climate_state_seat_heater_right"),
        entry_row("cover.model_y_trunk", "vehicle_state_rt"),
        entry_row("button.model_y_wake", "wake"),
        entry_row("sensor.model_y_battery", "charge_state_battery_level"),
        entry_row("sensor.other_battery", "charge_state_battery_range", disabled="user"),
        entry_row("sensor.foreign", "charge_state_battery_range", platform="other"),
    ]
    device = NS(
        id="car",
        config_entry_id="tesla",
        disabled_by=None,
        identifiers={("tesla_fleet", "VIN1")},
        name="Model Y",
        name_by_user=None,
    )
    states = States(
        {
            "lock.model_y_lock": state("lock.model_y_lock", lock),
            "climate.model_y_climate": state(
                "climate.model_y_climate",
                climate,
                {
                    "hvac_modes": ["off", "heat_cool"],
                    "supported_features": 1 | 128 | 256,
                    "min_temp": 15,
                    "max_temp": 28,
                },
            ),
            "switch.model_y_defrost": state("switch.model_y_defrost", "off"),
            "select.model_y_seat_left": state(
                "select.model_y_seat_left", "off", {"options": ["off", "low", "medium", "high"]}
            ),
            "select.model_y_seat_right": state(
                "select.model_y_seat_right", "off", {"options": ["off", "low", "medium", "high"]}
            ),
            "cover.model_y_trunk": state("cover.model_y_trunk", trunk, {"supported_features": 3}),
            "button.model_y_wake": state("button.model_y_wake", "unknown"),
        }
    )
    hass = NS(
        states=states,
        services=Services(),
        config=NS(units=NS(temperature_unit=unit)),
        config_entries=NS(async_entries=lambda domain: [entry] if domain == "tesla_fleet" else []),
    )
    return hass, (Devices([device]), Registry(rows))


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


@pytest.fixture
def car(monkeypatch):
    hass, registries = vehicle_hass()
    monkeypatch.setattr(vehicle, "_registries", lambda _hass: registries)
    clock = Clock()
    store = Store()
    commands = vehicle.VehicleCommands(hass, vehicle.RiskStore(store), clock=clock)
    return NS(hass=hass, commands=commands, clock=clock, store=store, registries=registries)


def run(coro):
    return asyncio.run(coro)


def send(car, action, actor="user-1", **extra):
    return run(car.commands.command(actor, {"device_id": "car", "action": action, **extra}))


def test_discovery_reads_roles_from_the_registry(car):
    [found] = vehicle.discover(car.hass)
    assert found.device_id == "car" and found.name == "Model Y"
    assert found.entities["locked"] == "lock.model_y_lock"
    assert found.entities["batteryPercent"] == "sensor.model_y_battery"
    assert "rangeKm" not in found.entities  # disabled and foreign-platform rows are not roles
    assert found.controls["lock"] == "lock.model_y_lock"


def test_display_read_projects_coordinator_fields_with_timestamps(car):
    [found] = vehicle.discover(car.hass)
    result = vehicle.read(car.hass, found, {"revision": 0})
    assert result["status"] == "observed"
    assert result["data"]["locked"] is True and result["data"]["batteryPercent"] == 71
    assert result["connection"]["state"] == "online"
    assert result["temperatureRange"] == {"min": 15, "max": 28, "step": 0.5}
    assert "lock" in result["controls"] and "unlock" in result["controls"]


def test_the_cars_own_report_times_are_kept_apart_from_has_optimistic_state(car):
    """✓ »Bekræftet af bilen« needs the car's own report: Tesla Fleet writes the wished state optimistically."""
    [found] = vehicle.discover(car.hass)
    stamp = (
        car.hass.config_entries.async_entries("tesla_fleet")[0]
        .runtime_data.vehicles[0]
        .coordinator.data["vehicle_state_timestamp"]
    )
    car.hass.states["lock.model_y_lock"] = state("lock.model_y_lock", "unlocked", age=0)
    result = vehicle.read(car.hass, found, {"revision": 0})
    assert result["reportedAt"]["vehicle_state"] == stamp / 1000
    assert result["reportedAt"]["charge_state"] == stamp / 1000
    assert (
        result["fieldObservedAt"]["locked"] > stamp / 1000
    )  # HA's change is newer, but no report of the car


def test_lock_is_sent_directly_and_its_effect_stays_unresolved(car):
    result = send(car, "lock")
    assert result["outcome"] == "accepted"
    assert car.hass.services.calls == [("lock", "lock", {"entity_id": "lock.model_y_lock"})]
    risk = run(car.commands.risk.risk(vehicle.device_key("tesla", "car")))
    assert risk == {
        "revision": 2,
        "unresolved": {"access": ["locked"], "climate": []},
        "pending": False,
    }
    # Reserved durably before the send, settled after it.
    assert car.store.saves[0][vehicle.device_key("tesla", "car")]["pending"] is not None


@pytest.mark.parametrize(
    ("action", "args", "home"),
    [
        ("unlock", {}, {}),
        ("rearTrunkToggle", {"direction": "open"}, {}),
        ("climateOn", {}, {"climate": "off"}),
    ],
)
def test_unlock_the_trunk_and_climate_on_need_a_confirmation_token(car, action, args, home):
    assert vehicle.CONFIRM == {"unlock", "rearTrunkToggle", "climateOn"}
    if home:
        attrs = car.hass.states["climate.model_y_climate"].attributes
        car.hass.states["climate.model_y_climate"] = state("climate.model_y_climate", "off", attrs)
    result = send(car, action, args=args)
    assert result["outcome"] == "confirmation_required"
    assert result["confirmation"]["nativeWakePossible"] is True
    assert car.hass.services.calls == []


CLIMATE = [
    ("climateOff", {}, ("climate", "turn_off", {"entity_id": "climate.model_y_climate"})),
    (
        "temperature",
        {"temperature": 21.5},
        (
            "climate",
            "set_temperature",
            {"entity_id": "climate.model_y_climate", "temperature": 21.5},
        ),
    ),
    (
        "driverSeatHeat",
        {"option": "low"},
        ("select", "select_option", {"entity_id": "select.model_y_seat_left", "option": "low"}),
    ),
    (
        "passengerSeatHeat",
        {"option": "high"},
        ("select", "select_option", {"entity_id": "select.model_y_seat_right", "option": "high"}),
    ),
    ("defrostOn", {}, ("switch", "turn_on", {"entity_id": "switch.model_y_defrost"})),
    ("defrostOff", {}, ("switch", "turn_off", {"entity_id": "switch.model_y_defrost"})),
]


@pytest.mark.parametrize(("action", "args", "call"), CLIMATE)
def test_reversible_climate_controls_are_sent_directly(car, action, args, call):
    result = send(car, action, args=args)
    assert result["outcome"] == "accepted"
    assert car.hass.services.calls == [call]


def test_a_newer_climate_wish_supersedes_an_unresolved_one_without_an_override(car):
    # Each accepted send leaves its effect unresolved (no physical proof), yet the next
    # temperature step or the opposite switch is no override: climate is reversible, the newest wish wins.
    for value in (21.0, 21.5, 20.5):
        assert send(car, "temperature", args={"temperature": value})["outcome"] == "accepted"
    assert send(car, "climateOff")["outcome"] == "accepted"
    # Climate on is confirmed (the owner's rule), but the unresolved »off« asks for no override.
    confirmation = send(car, "climateOn")["confirmation"]
    assert confirmation["requiresOverride"] is False
    assert send(car, "climateOn", confirmation=confirmation["token"])["outcome"] == "accepted"
    risk = run(car.commands.risk.risk(vehicle.device_key("tesla", "car")))
    assert risk["unresolved"]["climate"] == ["off", "on"]
    assert risk["unresolved"]["temperature"] == ["20.5", "21.0", "21.5"]
    assert len(car.hass.services.calls) == 5
    # The access guard is untouched: an unresolved lock still makes unlock an override.
    send(car, "lock")
    assert send(car, "unlock")["confirmation"]["requiresOverride"] is True


def test_confirmation_token_sends_once(car):
    token = send(car, "unlock")["confirmation"]["token"]
    assert send(car, "unlock", confirmation=token)["outcome"] == "accepted"
    assert car.hass.services.calls == [("lock", "unlock", {"entity_id": "lock.model_y_lock"})]
    again = send(car, "unlock", confirmation=token)
    assert again == {**again, "outcome": "rejected", "reason": "confirmation_unknown"}
    assert len(car.hass.services.calls) == 1


def test_confirmation_token_expires_after_15_seconds(car):
    token = send(car, "unlock")["confirmation"]["token"]
    car.clock.now += 15.5
    assert send(car, "unlock", confirmation=token)["reason"] == "confirmation_expired"
    assert car.hass.services.calls == []


def test_confirmation_token_is_bound_to_user_action_and_arguments(car):
    token = send(car, "unlock")["confirmation"]["token"]
    assert send(car, "unlock", actor="user-2", confirmation=token)["reason"] == (
        "confirmation_unknown"
    )
    token = send(car, "rearTrunkToggle", args={"direction": "open"})["confirmation"]["token"]
    assert send(car, "rearTrunkToggle", confirmation=token, args={"direction": "close"})[
        "reason"
    ] == ("confirmation_unknown")
    token = send(car, "unlock")["confirmation"]["token"]
    assert send(car, "climateOff", confirmation=token)["reason"] == "confirmation_unknown"
    assert car.hass.services.calls == []


def test_earlier_opposite_request_requires_an_acknowledged_override(car):
    send(car, "lock")
    # Unlock always asks; the lock the car has not reported yet makes it an override as well.
    result = send(car, "unlock")
    confirmation = result["confirmation"]
    assert result["outcome"] == "confirmation_required"
    assert confirmation["requiresOverride"] is True
    assert confirmation["priorUnresolved"]["access"] == ["locked"]
    assert send(car, "unlock", confirmation=confirmation["token"])["reason"] == (
        "acknowledgement_required"
    )
    token = send(car, "unlock")["confirmation"]["token"]
    result = send(car, "unlock", confirmation=token, acknowledge_prior_unresolved=True)
    assert result["outcome"] == "accepted"


def test_a_lock_never_asks_even_right_after_an_unresolved_unlock(car):
    """The owner's ruling (2 Dec): Tesla »insanely easy«; locking is the securing direction."""
    token = send(car, "unlock")["confirmation"]["token"]
    assert send(car, "unlock", confirmation=token)["outcome"] == "accepted"
    result = send(car, "lock")
    assert result["outcome"] == "accepted"
    assert car.hass.services.calls[-1] == ("lock", "lock", {"entity_id": "lock.model_y_lock"})


class RiskClock:
    """The risk rows' clock: real time (the car's report stamps are real), shifted by the test."""

    def __init__(self):
        self.offset = -10.0

    def __call__(self):
        return time.time() + self.offset


@pytest.fixture
def resolving(car):
    clock = RiskClock()
    car.commands.risk = vehicle.RiskStore(Store(), clock=clock)
    car.risk_clock = clock
    return car


def car_reports(car):
    """The car itself reports its vehicle_state now (Tesla Fleet's next poll)."""
    data = (
        car.hass.config_entries.async_entries("tesla_fleet")[0]
        .runtime_data.vehicles[0]
        .coordinator.data
    )
    data["vehicle_state_timestamp"] = time.time() * 1000


def risk_of(car):
    [found] = vehicle.discover(car.hass)
    return run(
        car.commands.risk.risk(vehicle.device_key("tesla", "car"), vehicle.reported_at(found))
    )


def test_green_2_dec_after_unlock_then_lock_and_the_cars_report_the_next_lock_and_unlock_ask_nothing_extra(
    resolving,
):
    car = resolving
    token = send(car, "unlock")["confirmation"]["token"]
    assert send(car, "unlock", confirmation=token)["outcome"] == "accepted"
    assert send(car, "lock")["outcome"] == "accepted"
    assert risk_of(car)["unresolved"]["access"] == ["locked", "unlocked"]
    car_reports(car)
    assert risk_of(car)["unresolved"]["access"] == []
    calls = len(car.hass.services.calls)
    assert send(car, "lock")["outcome"] == "accepted"  # No dialog, sent at once.
    assert len(car.hass.services.calls) == calls + 1
    car_reports(car)
    # Unlock asks its own confirmation, never an override for requests the car has reported.
    assert send(car, "unlock")["confirmation"]["requiresOverride"] is False


def test_a_trunk_command_after_the_cars_report_is_no_override(resolving):
    car = resolving
    token = send(car, "rearTrunkToggle", args={"direction": "open"})["confirmation"]["token"]
    assert send(car, "rearTrunkToggle", args={"direction": "open"}, confirmation=token)[
        "outcome"
    ] == ("accepted")
    # Not yet reported: the next trunk command is genuinely an override.
    assert send(car, "rearTrunkToggle", args={"direction": "close"})["confirmation"][
        "requiresOverride"
    ]
    car_reports(car)
    assert not send(car, "rearTrunkToggle", args={"direction": "close"})["confirmation"][
        "requiresOverride"
    ]


def test_an_unconfirmed_request_resolves_after_its_window(resolving):
    car = resolving
    send(car, "lock")
    assert send(car, "unlock")["confirmation"]["requiresOverride"] is True
    car.risk_clock.offset += vehicle.RESOLVE_SECONDS - 5
    assert send(car, "unlock")["confirmation"]["requiresOverride"] is True
    car.risk_clock.offset += 10
    assert send(car, "unlock")["confirmation"]["requiresOverride"] is False
    assert risk_of(car)["unresolved"]["access"] == []


def test_green_rows_from_before_the_rule_never_ask_again():
    """Green 2 Dec: access ["locked", "unlocked"] and a trunk actuation stayed unresolved forever."""
    key = vehicle.device_key("tesla", "car")
    store = Store(
        {
            key: {
                "revision": 31,
                "unresolved": {
                    "access": ["locked", "unlocked"],
                    "climate": ["on"],
                    "trunk": ["actuate"],
                },
                "pending": None,
            }
        }
    )
    risk = run(vehicle.RiskStore(store).risk(key))
    assert risk["unresolved"] == {"access": [], "climate": [], "trunk": []}


def test_a_late_acknowledgement_is_accepted_when_the_car_reported_in_between(resolving):
    car = resolving
    send(car, "lock")
    confirmation = send(car, "unlock")["confirmation"]
    assert confirmation["requiresOverride"] is True
    car_reports(car)
    result = send(
        car, "unlock", confirmation=confirmation["token"], acknowledge_prior_unresolved=True
    )
    assert result["outcome"] == "accepted"


def test_climate_dependent_controls_need_climate_on(car, monkeypatch):
    car.hass.states["climate.model_y_climate"] = state(
        "climate.model_y_climate",
        "off",
        car.hass.states["climate.model_y_climate"].attributes,
    )
    for action, args in (("temperature", {"temperature": 21.0}), ("defrostOn", {})):
        assert send(car, action, args=args)["reason"] == "setup_unavailable"


def test_unknown_climate_still_admits_dependents(car):
    car.hass.states["climate.model_y_climate"] = state(
        "climate.model_y_climate", "unknown", car.hass.states["climate.model_y_climate"].attributes
    )
    assert send(car, "defrostOn")["outcome"] == "accepted"


@pytest.mark.parametrize("value", [14.5, 28.5, 21.3])
def test_temperature_outside_range_or_step_is_refused(car, value):
    assert send(car, "temperature", args={"temperature": value})["reason"] == "invalid_arguments"


def test_temperature_needs_celsius(car):
    car.hass.config.units.temperature_unit = "°F"
    assert send(car, "temperature", args={"temperature": 21.0})["reason"] == "setup_unavailable"


def test_seat_heat_also_risks_climate_on(car):
    assert send(car, "driverSeatHeat", args={"option": "high"})["outcome"] == "accepted"
    risk = run(car.commands.risk.risk(vehicle.device_key("tesla", "car")))
    assert risk["unresolved"]["driverSeat"] == ["high"] and risk["unresolved"]["climate"] == ["on"]
    assert send(car, "driverSeatHeat", args={"option": "max"})["reason"] == "invalid_arguments"


def test_closing_a_trunk_the_car_reports_closed_sends_nothing_and_opening_sends_one_command(car):
    # The fixture car reports the trunk closed: »Luk« is already as wished, nothing reaches the car.
    token = send(car, "rearTrunkToggle", args={"direction": "close"})["confirmation"]["token"]
    closed = send(car, "rearTrunkToggle", args={"direction": "close"}, confirmation=token)
    assert (
        closed["outcome"] == "accepted"
        and closed.get("alreadyAsWished")
        and car.hass.services.calls == []
    )
    result = send(car, "rearTrunkToggle", args={"direction": "open"})
    assert result["confirmation"]["label"] == "Åbn bagagerum"
    token = result["confirmation"]["token"]
    assert send(car, "rearTrunkToggle", args={"direction": "open"}, confirmation=token)[
        "outcome"
    ] == ("accepted")
    assert car.hass.services.calls == [
        ("cover", "open_cover", {"entity_id": "cover.model_y_trunk"})
    ]
    # Any earlier trunk actuation is unresolved: the next one is an override.
    assert send(car, "rearTrunkToggle", args={"direction": "open"})["confirmation"][
        "requiresOverride"
    ]


def test_green_2_dec_ha_renders_open_but_the_car_reports_closed_and_aabn_opens_it(car):
    """Green, 2 Dec 12.48: after a restart HA's cover still rendered the closed trunk »open« while the car (online)
    reported it closed. The integration refused at once on the disagreement (»Bagagerummet åbnede ikke«) and nothing
    reached the car. The car's reading decides; Tesla Fleet acts on close_cover while it renders open, so that is
    the one command that opens the closed trunk."""
    # HA's render is ten minutes older than the car's reading (rt 0, closed), as on Green (11.38 vs 11.48).
    car.hass.states["cover.model_y_trunk"] = state(
        "cover.model_y_trunk", "open", {"supported_features": 3}, age=600
    )
    [found] = vehicle.discover(car.hass)
    found.vehicle.coordinator.data.update(
        vehicle_state_rt=0, vehicle_state_timestamp=(now().timestamp() - 5) * 1000
    )
    token = send(car, "rearTrunkToggle", args={"direction": "open"})["confirmation"]["token"]
    result = send(car, "rearTrunkToggle", args={"direction": "open"}, confirmation=token)
    assert result["outcome"] == "accepted" and not result.get("alreadyAsWished"), result
    assert car.hass.services.calls == [
        ("cover", "close_cover", {"entity_id": "cover.model_y_trunk"})
    ]


def unknown_trunk(car, after=None, asleep=False):
    """Tesla Fleet without rt (after a reload): the cover renders open. `after` is the rt a fresh read brings."""
    [found] = vehicle.discover(car.hass)
    coordinator = found.vehicle.coordinator
    coordinator.data.pop("vehicle_state_rt")
    if asleep:
        coordinator.data["state"] = "asleep"
    car.hass.states["cover.model_y_trunk"] = state(
        "cover.model_y_trunk", "open", {"supported_features": 3}
    )
    refreshed = []

    async def refresh():
        refreshed.append(True)
        if after is not None:
            # Tesla Fleet's coordinator listeners write the cover's new state within the refresh.
            coordinator.data["vehicle_state_rt"] = after
            coordinator.data["state"] = "online"
            car.hass.states["cover.model_y_trunk"] = state(
                "cover.model_y_trunk", "closed" if after == 0 else "open", {"supported_features": 3}
            )

    coordinator.async_refresh = refresh
    return refreshed


def open_unknown(car):
    result = send(car, "rearTrunkToggle", args={"direction": "open"})
    assert result["confirmation"]["label"] == "Åbn bagagerum"
    token = result["confirmation"]["token"]
    return send(car, "rearTrunkToggle", args={"direction": "open"}, confirmation=token)


def test_an_unknown_trunk_is_never_a_blind_toggle(car):
    unknown_trunk(car, after=0)
    # Closing an unknown trunk the fresh read shows closed: nothing is sent (Tesla Fleet's close would toggle).
    result = send(car, "rearTrunkToggle", args={"direction": "close"})
    token = result["confirmation"]["token"]
    closed = send(car, "rearTrunkToggle", args={"direction": "close"}, confirmation=token)
    assert (closed["outcome"], closed["alreadyAsWished"]) == ("accepted", True)
    assert car.hass.services.calls == []
    # One fresh read shows it closed, then one open.
    opened = open_unknown(car)
    assert opened["outcome"] == "accepted" and "alreadyAsWished" not in opened
    assert car.hass.services.calls == [
        ("cover", "open_cover", {"entity_id": "cover.model_y_trunk"})
    ]


WAKE = ("button", "press", {"entity_id": "button.model_y_wake"})


def test_an_unknown_trunk_on_a_sleeping_car_is_woken_only_by_the_confirmed_tap(car):
    # The owner's rule: only a user's tap may wake the car. The first tap only asks (no wake); the confirmed tap
    # presses Tesla Fleet's own wake button. A car that still reports no rt after it is refused before the trunk.
    refreshed = unknown_trunk(car, after=None, asleep=True)
    assert send(car, "rearTrunkToggle", args={"direction": "open"})["outcome"] == (
        "confirmation_required"
    )
    assert car.hass.services.calls == []
    result = open_unknown(car)
    assert (result["outcome"], result["vehicleError"]) == ("rejected", "trunk_unknown")
    assert car.hass.services.calls == [WAKE]
    assert refreshed == [True]


def test_an_unknown_trunk_whose_wake_fails_is_refused_with_nothing_unresolved(car):
    unknown_trunk(car, after=0, asleep=True)
    car.hass.services.fail = errors().HomeAssistantError("Could not wake up vehicle")
    result = open_unknown(car)
    assert (result["outcome"], result["vehicleError"]) == ("rejected", "wake_failed")
    assert car.hass.services.calls == [WAKE]
    risk = run(car.commands.risk.risk(vehicle.device_key("tesla", "car")))
    assert not risk["unresolved"].get("trunk")


def test_an_unknown_trunk_the_car_reports_open_is_closed_only_after_the_fresh_read(car):
    # The panel's last known »Åbent« offers »Luk«: never a blind close (a toggle), only after the car says open.
    unknown_trunk(car, after=1, asleep=True)
    result = send(car, "rearTrunkToggle", args={"direction": "close"})
    assert result["confirmation"]["label"] == "Luk bagagerum"
    token = result["confirmation"]["token"]
    closed = send(car, "rearTrunkToggle", args={"direction": "close"}, confirmation=token)
    assert closed["outcome"] == "accepted"
    assert car.hass.services.calls == [
        WAKE,
        ("cover", "close_cover", {"entity_id": "cover.model_y_trunk"}),
    ]


def test_an_unknown_trunk_the_car_reports_open_is_left_as_it_is(car):
    unknown_trunk(car, after=1)
    result = open_unknown(car)
    # The panel says »Bagagerummet var allerede åbent«: the answer says nothing was moved.
    assert (result["outcome"], result["alreadyAsWished"]) == ("accepted", True)
    assert car.hass.services.calls == []
    risk = run(car.commands.risk.risk(vehicle.device_key("tesla", "car")))
    assert risk["pending"] is False and not risk["unresolved"].get("trunk")


def test_a_trunk_still_unknown_after_the_read_is_refused_before_anything_reaches_it(car):
    unknown_trunk(car, after=None)
    result = open_unknown(car)
    assert (result["outcome"], result["vehicleError"]) == ("rejected", "trunk_unknown")
    assert car.hass.services.calls == []


def test_state_change_before_confirmation_fails_preflight_without_a_send(car):
    token = send(car, "unlock")["confirmation"]["token"]
    car.hass.states["lock.model_y_lock"] = state("lock.model_y_lock", "unavailable", {})
    assert send(car, "unlock", confirmation=token)["reason"] == "preflight_failed"
    assert car.hass.services.calls == []


@pytest.mark.parametrize("action", ["lock", "unlock"])
def test_stale_online_is_refreshed_before_single_user_door_command(car, action):
    [found] = vehicle.discover(car.hass)
    coord = found.vehicle.coordinator
    coord.data["vehicle_state_timestamp"] = (time.time() - 520) * 1000
    steps = []

    async def refresh():
        assert not car.hass.services.calls
        steps.append("refresh")
        coord.data["state"] = "asleep"

    coord.async_refresh = refresh
    args = {}
    if action == "unlock":
        args["confirmation"] = send(car, action)["confirmation"]["token"]
        assert not steps
    assert send(car, action, **args)["outcome"] == "accepted"
    assert steps == ["refresh"]
    assert car.hass.services.calls == [("lock", action, {"entity_id": "lock.model_y_lock"})]


@pytest.mark.parametrize(
    ("action", "args"),
    [
        ("unlock", {}),
        ("rearTrunkToggle", {"direction": "open"}),
        ("rearTrunkToggle", {"direction": "close"}),
    ],
)
@pytest.mark.parametrize("reports", ["online", "asleep"])
def test_a_finger_going_down_on_a_held_key_never_contacts_the_car(car, action, args, reports):
    # The panel asks for the token when the finger goes down (PodView, 23 Dec), and most fingers let go again.
    [found] = vehicle.discover(car.hass)
    coord = found.vehicle.coordinator
    coord.data["vehicle_state_timestamp"] = (time.time() - 520) * 1000
    coord.data["state"] = reports

    async def refresh():
        raise AssertionError("the car was read")

    coord.async_refresh = refresh
    for _ in range(5):
        result = send(car, action, args=args)
        assert result["outcome"] == "confirmation_required"
        assert result["confirmation"]["requiresOverride"] is False
    assert car.hass.services.calls == []
    assert car.store.saves == []


@pytest.mark.parametrize("case", ["fresh", "asleep", "failed", "timeout"])
def test_only_refresh_stale_online_and_fail_closed_when_refresh_fails(car, case):
    [found] = vehicle.discover(car.hass)
    coord = found.vehicle.coordinator
    coord.data["vehicle_state_timestamp"] = (time.time() - (10 if case == "fresh" else 520)) * 1000
    if case == "asleep":
        coord.data["state"] = "asleep"
    calls = []

    async def refresh():
        calls.append(True)
        if case == "timeout":
            raise TimeoutError
        coord.last_update_success = False

    coord.async_refresh = refresh
    result = send(car, "lock")
    if case in {"failed", "timeout"}:
        assert calls == [True] and result["reason"] == "preflight_failed"
        assert not car.hass.services.calls
    else:
        assert not calls and len(car.hass.services.calls) == 1


def test_refresh_does_not_bypass_door_admission(car):
    [found] = vehicle.discover(car.hass)
    coord = found.vehicle.coordinator
    coord.data["vehicle_state_timestamp"] = (time.time() - 520) * 1000

    async def refresh():
        car.hass.states["lock.model_y_lock"] = state("lock.model_y_lock", "unavailable", {})

    coord.async_refresh = refresh
    token = send(car, "unlock")["confirmation"]["token"]
    assert send(car, "unlock", confirmation=token)["reason"] == "preflight_failed"
    assert not car.hass.services.calls


def test_tesla_offline_unknown_never_replays_or_logs_private_error(car, caplog):
    error = "Command failed: The vehicle is not 'online'."
    car.hass.services.fail = errors().HomeAssistantError(error)
    answer = send(car, "lock")
    assert answer["outcome"] == "unknown" and answer["vehicleError"] == "vehicle_offline"
    assert answer["retryAllowed"] is False
    assert len(car.hass.services.calls) == 1
    assert error not in caplog.text and "vehicle_offline" in caplog.text
    assert vehicle.vehicle_error_code(500, "private " + error) is None


def test_explicit_refusal_leaves_nothing_unresolved(car):
    car.hass.services.fail = errors().ServiceValidationError("Missing vehicle commands scope.")
    result = send(car, "lock")
    assert result["outcome"] == "rejected" and result["vehicleError"] == "missing_scope"
    risk = run(car.commands.risk.risk(vehicle.device_key("tesla", "car")))
    assert risk["unresolved"]["access"] == []


def test_integration_error_is_unknown_and_stays_unresolved(car):
    car.hass.services.fail = errors().HomeAssistantError("Could not wake up vehicle")
    result = send(car, "lock")
    assert result["outcome"] == "unknown" and result["vehicleError"] == "wake_failed"
    risk = run(car.commands.risk.risk(vehicle.device_key("tesla", "car")))
    assert risk["unresolved"]["access"] == ["locked"]


def test_low_power_mode_preserves_unknown_climate_start_without_retry(car):
    error = "Command was unsuccessful: low_power_mode_low_soc"
    assert vehicle.vehicle_error_code(500, error + "_other") is None
    assert vehicle.vehicle_error_code(500, "Command was unsuccessful: low_soc") is None
    assert vehicle.vehicle_error_code(500, "private " + error) is None
    attrs = car.hass.states["climate.model_y_climate"].attributes
    car.hass.states["climate.model_y_climate"] = state("climate.model_y_climate", "off", attrs)
    offer = send(car, "climateOn")["confirmation"]
    car.hass.services.fail = errors().HomeAssistantError(error)
    answer = send(car, "climateOn", confirmation=offer["token"])
    assert answer["outcome"] == "unknown"
    assert answer["vehicleError"] == "low_power_mode_low_soc"
    assert error not in str(answer)
    assert len(car.hass.services.calls) == 1
    risk = run(car.commands.risk.risk(vehicle.device_key("tesla", "car")))
    assert risk["unresolved"]["climate"] == ["on"]


def test_pending_reservation_from_an_earlier_run_is_unresolved_at_startup():
    key = vehicle.device_key("tesla", "car")
    pending = {
        "nonceHash": "n",
        "effects": [["access", "unlocked"]],
        "actorHash": "a",
        "proposalHash": "p",
    }
    store = Store(
        {key: {"revision": 4, "unresolved": {"access": [], "climate": []}, "pending": pending}}
    )
    risk = run(vehicle.RiskStore(store).risk(key))
    assert risk == {
        "revision": 5,
        "unresolved": {"access": ["unlocked"], "climate": []},
        "pending": False,
    }


def test_a_send_in_flight_refuses_the_next_command(car):
    async def scenario():
        gate = asyncio.Event()

        async def slow(*args, **kwargs):
            car.hass.services.calls.append(args)
            await gate.wait()

        car.hass.services.async_call = slow
        first = asyncio.ensure_future(
            car.commands.command("u", {"device_id": "car", "action": "lock"})
        )
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        second = await car.commands.command("u", {"device_id": "car", "action": "lock"})
        gate.set()
        return await first, second

    first, second = run(scenario())
    assert first["outcome"] == "accepted"
    assert second["outcome"] == "rejected" and second["reason"] == "command_pending"


def test_nothing_in_podview_can_wake_the_car(car):
    # The owner's ruling (29 Nov): the panel reflects Tesla Fleet's own polling; no »Opdater«, no wake action.
    # Tesla Fleet's wake button is known only for the user's confirmed send of an unknown trunk.
    [found] = vehicle.discover(car.hass)
    assert "wake" not in vehicle.ACTIONS
    assert found.entities["wake"] == "button.model_y_wake" and "wake" not in found.controls
    assert "wake" not in vehicle.read(car.hass, found, {"revision": 0})["controls"]
    assert send(car, "wake")["outcome"] == "rejected"
    assert car.hass.services.calls == []


def test_error_codes_are_the_add_ons():
    assert vehicle.vehicle_error_code(401, "") == "access_denied"
    assert vehicle.vehicle_error_code(500, "Too many requests") == "rate_limited"
    assert vehicle.vehicle_error_code(500, "timed out") == "no_response"
    assert vehicle.vehicle_error_code(500, "nope") is None
    assert vehicle.vehicle_error_code(400, "nope") == "refused"


# ---- Robot ---------------------------------------------------------------------------------------


def robot_hass(value="cleaning", features=4 | 8 | 16 | 8192):
    rows = [
        NS(
            entity_id="vacuum.qrevo",
            id="r1",
            unique_id="duid",
            platform="roborock",
            config_entry_id="rr",
            device_id="robot",
            disabled_by=None,
            translation_key=None,
        ),
        NS(
            entity_id="sensor.qrevo_battery",
            id="r2",
            unique_id="b",
            platform="roborock",
            config_entry_id="rr",
            device_id="robot",
            disabled_by=None,
            translation_key="battery",
        ),
        NS(
            entity_id="sensor.qrevo_dock_error",
            id="r3",
            unique_id="d",
            platform="roborock",
            config_entry_id="rr",
            device_id="dock",
            disabled_by=None,
            translation_key="dock_error",
        ),
        NS(
            entity_id="sensor.qrevo_filter_time_left",
            id="r4",
            unique_id="f",
            platform="roborock",
            config_entry_id="rr",
            device_id="robot",
            disabled_by=None,
            translation_key="filter_time_left",
        ),
    ]
    devices = Devices(
        [
            NS(id="robot", via_device_id=None, name="Qrevo", name_by_user=None, model="m"),
            NS(id="dock", via_device_id="robot", name="Dock", name_by_user=None, model="d"),
        ]
    )
    states = States(
        {
            "vacuum.qrevo": state(
                "vacuum.qrevo", value, {"supported_features": features, "friendly_name": "Qrevo"}
            ),
            "sensor.qrevo_battery": state(
                "sensor.qrevo_battery", "87", {"unit_of_measurement": "%"}
            ),
            "sensor.qrevo_dock_error": state("sensor.qrevo_dock_error", "ok"),
            "sensor.qrevo_filter_time_left": state(
                "sensor.qrevo_filter_time_left", "43200", {"unit_of_measurement": "s"}
            ),
        }
    )
    hass = NS(states=states, services=Services())
    return hass, (devices, Registry(rows))


@pytest.fixture
def vac(monkeypatch):
    hass, registries = robot_hass()
    monkeypatch.setattr(robot, "_registries", lambda _hass: registries)
    monkeypatch.setattr(robot, "_job", lambda _hass, _robot: None)
    return hass


def robot_send(hass, action, expected_state="cleaning", features=4 | 8 | 16 | 8192):
    return run(
        robot.command(
            hass,
            {
                "entity_id": "vacuum.qrevo",
                "action": action,
                "expected_state": expected_state,
                "expected_features": features,
            },
        )
    )


def test_transport_actions_follow_state_and_feature_bits():
    every = 4 | 8 | 16 | 8192
    assert robot.transport_actions("cleaning", every) == ["pause", "stop", "return"]
    assert robot.transport_actions("paused", every) == ["resume", "stop", "return"]
    assert robot.transport_actions("returning", every) == ["stop"]
    assert robot.transport_actions("idle", every) == ["return"]
    assert robot.transport_actions("docked", every) == []
    assert robot.transport_actions("cleaning", 8) == ["stop"]
    assert robot.transport_actions("cleaning", True) == []


def test_robot_panel_state_reads_device_and_dock_fields(vac):
    [row] = robot.panel_state(vac)["robots"]
    assert row["entityId"] == "vacuum.qrevo" and row["name"] == "Qrevo"
    assert row["actions"] == ["pause", "stop", "return"]
    battery = next(item for item in row["telemetry"] if item["key"] == "battery")
    assert battery["value"] == 87 and battery["unit"] == "%"
    assert any(item["key"] == "dock_error" for item in row["telemetry"])
    # The consumable counters for »Vedligehold«: the robot's own value and unit, never an invented interval.
    care = next(item for item in row["telemetry"] if item["key"] == "filter_time_left")
    assert care["value"] == 43200 and care["unit"] == "s"


def test_a_docked_robot_whose_sensors_did_not_change_is_still_current(vac):
    """Freshness is the vacuum entity's availability and its own last report, not a sensor's last change."""
    vac.states["vacuum.qrevo"] = state(
        "vacuum.qrevo", "docked", vac.states["vacuum.qrevo"].attributes, age=20
    )
    vac.states["sensor.qrevo_battery"] = state(
        "sensor.qrevo_battery", "100", {"unit_of_measurement": "%"}, age=7200
    )
    [row] = robot.panel_state(vac)["robots"]
    battery = next(item for item in row["telemetry"] if item["key"] == "battery")
    assert battery["stale"] is False
    assert abs(row["reportedAt"] - vac.states["vacuum.qrevo"].last_reported.timestamp()) < 1
    # The vacuum itself unavailable: nothing is current.
    vac.states["vacuum.qrevo"] = state("vacuum.qrevo", "unavailable", {}, age=20)
    [row] = robot.panel_state(vac)["robots"]
    battery = next(item for item in row["telemetry"] if item["key"] == "battery")
    assert battery["stale"] is True


def test_robot_command_sends_the_admitted_action(vac):
    assert robot_send(vac, "pause") == {"outcome": "accepted"}
    assert vac.services.calls == [("vacuum", "pause", {"entity_id": "vacuum.qrevo"})]


def test_robot_command_refuses_a_changed_observation(vac):
    assert robot_send(vac, "pause", expected_state="paused")["reason"] == "changed_observation"
    assert robot_send(vac, "pause", features=4)["reason"] == "changed_observation"
    assert vac.services.calls == []


def test_robot_command_refuses_an_action_the_state_does_not_admit(vac):
    assert robot_send(vac, "resume")["reason"] == "unsupported_action"
    assert vac.services.calls == []


def test_robot_command_unavailable_state_is_rejected(vac):
    vac.states["vacuum.qrevo"] = state("vacuum.qrevo", "error", {"supported_features": 28})
    assert robot_send(vac, "stop")["outcome"] == "rejected"


def test_robot_command_without_an_answer_is_unknown(vac):
    vac.services.fail = RuntimeError("socket closed")
    assert robot_send(vac, "stop")["outcome"] == "unknown"
    assert len(vac.services.calls) == 1


# ---- Dock actions and Forstyr ikke (robot_base.py) ------------------------------------------------

base = _load("robot_base")


def control_row(eid, key, device, unique):
    return NS(
        entity_id=eid,
        id="id-" + eid,
        unique_id=unique,
        platform="roborock",
        config_entry_id="rr",
        device_id=device,
        disabled_by=None,
        translation_key=key,
    )


def green_hass(value="docked", dock_error="ok", washing="off"):
    """HA 2026.11 as Green has it: the dock is its own device, not linked via the robot but named after the
    robot's identifier (``<duid>_dock``); the dock switches sit on it, Forstyr ikke on the robot."""
    hass, (_, registry) = robot_hass(value)
    rows = list(registry.entities.values())
    for row in rows:
        if row.device_id == "dock":
            row.device_id = "qrevo-dock"
    rows += [
        control_row(
            "switch.qrevo_dock_dust_emptying", "dust_emptying", "qrevo-dock", "dust_emptying_duid"
        ),
        control_row(
            "switch.qrevo_dock_mop_washing", "mop_washing", "qrevo-dock", "mop_washing_duid"
        ),
        control_row("switch.qrevo_dock_mop_drying", "mop_drying", "qrevo-dock", "mop_drying_duid"),
        control_row("switch.qrevo_forstyr_ikke", "dnd_switch", "robot", "dnd_switch_duid"),
        control_row("time.qrevo_dnd_begin", "dnd_start_time", "robot", "dnd_start_time_duid"),
        control_row("time.qrevo_dnd_end", "dnd_end_time", "robot", "dnd_end_time_duid"),
        # Another robot's dock switch is never this robot's.
        control_row("switch.s8_dock_dust_emptying", "dust_emptying", "s8-dock", "dust_emptying_s8"),
    ]
    devices = Devices(
        [
            NS(
                id="robot",
                via_device_id=None,
                name="Qrevo",
                name_by_user=None,
                model="m",
                identifiers={("roborock", "DUID")},
            ),
            NS(
                id="qrevo-dock",
                via_device_id=None,
                name="Qrevo Dock",
                name_by_user=None,
                model="d",
                identifiers={("roborock", "DUID_dock")},
            ),
            NS(
                id="s8-dock",
                via_device_id=None,
                name="S8 Dock",
                name_by_user=None,
                model="d",
                identifiers={("roborock", "S8_dock")},
            ),
        ]
    )
    hass.states["sensor.qrevo_dock_error"] = state("sensor.qrevo_dock_error", dock_error)
    for eid, value in (
        ("switch.qrevo_dock_dust_emptying", "off"),
        ("switch.qrevo_dock_mop_washing", washing),
        ("switch.qrevo_dock_mop_drying", "off"),
        ("switch.qrevo_forstyr_ikke", "on"),
        ("time.qrevo_dnd_begin", "22:00:00"),
        ("time.qrevo_dnd_end", "08:00:00"),
    ):
        hass.states[eid] = state(eid, value)
    return hass, (devices, Registry(rows))


@pytest.fixture
def green(monkeypatch):
    def make(**kwargs):
        hass, registries = green_hass(**kwargs)
        monkeypatch.setattr(robot, "_registries", lambda _hass: registries)
        monkeypatch.setattr(robot, "_job", lambda _hass, _robot: None)
        return hass

    return make


def dock_send(hass, operation, expected_state="docked"):
    request = {
        "entity_id": "vacuum.qrevo",
        "operation": operation,
        "expected_state": expected_state,
    }
    return run(base.dock_command(hass, request))


def test_the_dock_without_a_via_link_is_found_by_the_robots_identifier(green):
    hass = green()
    [row] = robot.panel_state(hass)["robots"]
    # The dock's own sensors now reach the screen (dock error), and its three actions in the canvas order.
    assert any(item["key"] == "dock_error" for item in row["telemetry"])
    assert [item["key"] for item in row["dock"]] == ["empty", "wash", "dry"]
    assert row["dock"][0]["entityId"] == "switch.qrevo_dock_dust_emptying"
    assert row["dockActions"] == ["empty_start", "wash_start", "dry_start"]
    assert row["dnd"] == {
        "enabled": "switch.qrevo_forstyr_ikke",
        "start": "time.qrevo_dnd_begin",
        "end": "time.qrevo_dnd_end",
    }


def test_dock_operations_follow_the_add_on_rules():
    off = {"empty": "off", "wash": "off", "dry": "off"}
    assert base.dock_operations("docked", off, "ok") == ["empty_start", "wash_start", "dry_start"]
    assert base.dock_operations("docked", off, None) == ["empty_start", "wash_start", "dry_start"]
    # Away from the dock, or a dock that reports an error (or cannot be read): no start.
    assert base.dock_operations("cleaning", off, "ok") == []
    assert base.dock_operations("idle", off, "ok") == []
    assert base.dock_operations("docked", off, "duct_blockage") == []
    assert base.dock_operations("docked", off, "unavailable") == []
    # One action at a time: while one runs, only its stop.
    assert base.dock_operations("docked", {**off, "wash": "on"}, "ok") == ["wash_stop"]
    assert base.dock_operations("docked", {**off, "dry": "on"}, "duct_blockage") == ["dry_stop"]
    # Only the actions HA has a switch for; an unavailable switch is not offered.
    assert base.dock_operations("docked", {"empty": "off"}, "ok") == ["empty_start"]
    assert base.dock_operations("docked", {"empty": "unavailable", "wash": "off"}, "ok") == [
        "wash_start"
    ]
    assert base.dock_operations("unavailable", off, "ok") == []


def test_robot_without_dock_switches_offers_no_dock_actions(vac):
    [row] = robot.panel_state(vac)["robots"]
    assert row["dock"] == [] and row["dockActions"] == []
    assert "dnd" not in row
    assert (
        dock_send(vac, "empty_start", expected_state="cleaning")["reason"] == "unsupported_action"
    )
    assert vac.services.calls == []


def test_dock_start_turns_on_haS_switch_once(green):
    hass = green()
    assert dock_send(hass, "wash_start") == {"outcome": "accepted"}
    assert hass.services.calls == [
        ("switch", "turn_on", {"entity_id": "switch.qrevo_dock_mop_washing"})
    ]


def test_dock_stop_turns_the_running_switch_off(green):
    hass = green(washing="on")
    assert dock_send(hass, "empty_start")["reason"] == "unsupported_action"
    assert dock_send(hass, "wash_stop") == {"outcome": "accepted"}
    assert hass.services.calls == [
        ("switch", "turn_off", {"entity_id": "switch.qrevo_dock_mop_washing"})
    ]


def test_dock_refuses_a_changed_robot_a_dock_error_and_an_unclear_answer(green):
    hass = green()
    assert dock_send(hass, "empty_start", expected_state="idle")["reason"] == "changed_observation"
    hass = green(dock_error="duct_blockage")
    assert dock_send(hass, "empty_start")["reason"] == "unsupported_action"
    assert hass.services.calls == []
    hass = green()
    hass.services.fail = RuntimeError("socket closed")
    assert dock_send(hass, "dry_start") == {"outcome": "unknown", "reason": "no_answer"}
    assert len(hass.services.calls) == 1


def dnd_send(hass, **data):
    return run(base.dnd_command(hass, {"entity_id": "vacuum.qrevo", **data}))


def test_dnd_switch_is_set_from_the_value_the_user_saw(green):
    hass = green()
    assert dnd_send(hass, enabled=False, expected_enabled=True) == {
        "outcome": "accepted",
        "applied": ["enabled"],
    }
    assert hass.services.calls == [
        ("switch", "turn_off", {"entity_id": "switch.qrevo_forstyr_ikke"})
    ]
    # The user saw it off, HA shows it on: nothing is sent.
    assert dnd_send(hass, enabled=True, expected_enabled=False)["reason"] == "changed_observation"
    assert len(hass.services.calls) == 1


def test_dnd_window_sends_only_the_changed_times_in_order(green):
    hass = green()
    answer = dnd_send(
        hass, start="22:30", expected_start="22:00", end="08:00", expected_end="08:00"
    )
    assert answer == {"outcome": "accepted", "applied": ["start"]}
    assert hass.services.calls == [
        ("time", "set_value", {"entity_id": "time.qrevo_dnd_begin", "time": "22:30:00"})
    ]
    hass = green()
    hass.services.fail = RuntimeError("socket closed")
    answer = dnd_send(
        hass, start="21:00", expected_start="22:00", end="07:00", expected_end="08:00"
    )
    assert answer == {"outcome": "unknown", "reason": "no_answer", "applied": []}
    assert len(hass.services.calls) == 1


def test_dnd_is_refused_without_the_entity_or_a_readable_value(green, vac):
    assert dnd_send(vac, enabled=True, expected_enabled=False)["reason"] == "unsupported_setting"
    hass = green()
    hass.states["time.qrevo_dnd_end"] = state("time.qrevo_dnd_end", "unknown")
    answer = dnd_send(hass, start="21:00", expected_start="22:00", end="07:00", expected_end=None)
    assert answer["reason"] == "unsupported_setting"
    assert hass.services.calls == []


# ---- Last known values after an HA restart while the car sleeps -------------------------------------


def recorded_row(value, seconds_ago):
    at = now() - timedelta(seconds=seconds_ago)
    return NS(state=value, last_changed=at, last_updated=at)


def asleep_after_restart(monkeypatch):
    """The coordinator has nothing yet and the car's entities are unknown (HA restarted, the car sleeps)."""
    hass, registries = vehicle_hass(climate="unknown", lock="unknown", trunk="unknown")
    monkeypatch.setattr(vehicle, "_registries", lambda _hass: registries)
    [found] = vehicle.discover(hass)
    found.vehicle.coordinator.data = {}
    for eid in ("switch.model_y_defrost", "select.model_y_seat_left", "select.model_y_seat_right"):
        hass.states[eid] = state(eid, "unknown")
    return hass, found


def test_unknown_entities_read_their_last_known_values_as_stale(monkeypatch):
    hass, found = asleep_after_restart(monkeypatch)
    bare = vehicle.read(hass, found, None)
    assert bare["status"] == "unavailable" and vehicle.needs_last_known(bare)
    # Battery 39 -> unknown -> 37 -> unknown: the last valid value is 37, with its own time.
    changes = {
        "sensor.model_y_battery": [
            recorded_row("39", 7200),
            recorded_row("unknown", 6000),
            recorded_row("37", 3600),
            recorded_row("unavailable", 60),
        ],
        "lock.model_y_lock": [recorded_row("locked", 5000), recorded_row("unknown", 60)],
        "climate.model_y_climate": [recorded_row("off", 5000), recorded_row("unknown", 60)],
    }
    known = vehicle.last_known_fields(changes, found.entities, now().timestamp())
    assert known["batteryPercent"]["value"] == 37.0
    assert known["locked"]["value"] is True and known["climate.status"]["value"] == "off"
    row = vehicle.read(hass, found, None, known)
    assert row["status"] == "stale"
    assert row["data"]["batteryPercent"] == 37.0 and row["data"]["locked"] is True
    assert row["data"]["climate"]["status"] == "off"
    assert row["fieldObservedAt"]["batteryPercent"] == known["batteryPercent"]["observedAt"]
    assert not vehicle.needs_last_known(row)


def test_no_known_value_at_all_stays_unavailable(monkeypatch):
    hass, found = asleep_after_restart(monkeypatch)
    changes = {
        "sensor.model_y_battery": [recorded_row("unknown", 600)],
        # Older than the week the recorder is asked for.
        "lock.model_y_lock": [recorded_row("locked", 8 * 24 * 3600)],
    }
    known = vehicle.last_known_fields(changes, found.entities, now().timestamp())
    assert known == {}
    assert vehicle.read(hass, found, None, known)["status"] == "unavailable"


def test_a_current_value_is_never_replaced_by_a_recorded_one(car):
    [found] = vehicle.discover(car.hass)
    old = {"batteryPercent": {"value": 12.0, "observedAt": (now() - timedelta(days=2)).timestamp()}}
    row = vehicle.read(car.hass, found, None, old)
    assert row["status"] == "observed" and row["data"]["batteryPercent"] == 71


# ---- What HA factually knows: an offline car after Tesla Fleet reloaded (Green, 29 Nov) -------------------------


def offline_after_reload(monkeypatch):
    """The car went offline 11 h ago; then Tesla Fleet's entry reloaded (an entity was enabled): its coordinator
    holds only the top-level state, the rear cover renders the missing rt as open, the sensors restored their last
    values, the lock is unknown and the status sensor came back »off« just now."""
    hass, registries = vehicle_hass(climate="heat_cool", lock="unknown", trunk="open")
    extra = {
        "binary_sensor.model_y_status": "state",
        "sensor.model_y_charging": "charge_state_charging_state",
        "sensor.model_y_shift": "drive_state_shift_state",
    }
    for eid, key in extra.items():
        registries[1].entities[eid] = entry_row(eid, key)
    monkeypatch.setattr(vehicle, "_registries", lambda _hass: registries)
    [found] = vehicle.discover(hass)
    found.vehicle.coordinator.data = {"state": "offline"}
    hass.states["cover.model_y_trunk"] = state(
        "cover.model_y_trunk", "open", {"supported_features": 3}, age=60
    )
    hass.states["climate.model_y_climate"] = state(
        "climate.model_y_climate", "heat_cool", age=754 * 60
    )
    hass.states["sensor.model_y_battery"] = state(
        "sensor.model_y_battery", "72", {"unit_of_measurement": "%"}, 60
    )
    hass.states["sensor.model_y_charging"] = state(
        "sensor.model_y_charging", "disconnected", age=60
    )
    hass.states["sensor.model_y_shift"] = state("sensor.model_y_shift", "unknown", age=60)
    hass.states["binary_sensor.model_y_status"] = state(
        "binary_sensor.model_y_status", "off", age=60
    )
    changes = {
        "cover.model_y_trunk": [
            recorded_row("closed", 17 * 3600),
            recorded_row("unavailable", 61),
            recorded_row("open", 60),
        ],
        "sensor.model_y_battery": [
            recorded_row("72", 12 * 3600),
            recorded_row("unavailable", 61),
            recorded_row("72", 60),
        ],
        "sensor.model_y_charging": [
            recorded_row("disconnected", 12 * 3600),
            recorded_row("disconnected", 60),
        ],
        "lock.model_y_lock": [
            recorded_row("locked", 954 * 60),
            recorded_row("unavailable", 61),
            recorded_row("unknown", 60),
        ],
        "climate.model_y_climate": [recorded_row("heat_cool", 754 * 60)],
        "binary_sensor.model_y_status": [
            recorded_row("on", 12 * 3600),
            recorded_row("off", 11 * 3600),
            recorded_row("unavailable", 61),
            recorded_row("off", 60),
        ],
    }
    return hass, found, changes


def test_an_offline_car_never_reads_the_covers_null_render_as_an_open_trunk(monkeypatch):
    hass, found, changes = offline_after_reload(monkeypatch)
    known = vehicle.last_known_fields(changes, found.entities, now().timestamp())
    # The recorder's newest trunk row is the reload's null-render: no fact. The trunk's last known value is the
    # one before it (closed 17 h ago, with that time), never »open« and never no value (owner, 30 Nov).
    assert known["trunk"]["value"] == "closed"
    row = vehicle.read(hass, found, None, known)
    assert row["data"]["trunk"] == "closed"
    assert row["fieldObservedAt"]["trunk"] == pytest.approx(
        (now() - timedelta(hours=17)).timestamp(), abs=2
    )


def test_a_trunk_ha_reports_now_is_never_replaced_by_a_recorded_one(monkeypatch):
    hass, found, _ = offline_after_reload(monkeypatch)
    hass.states["cover.model_y_trunk"] = state("cover.model_y_trunk", "closed", age=17 * 3600)
    known = {"trunk": {"value": "open", "observedAt": (now() - timedelta(seconds=60)).timestamp()}}
    row = vehicle.read(hass, found, None, known)
    assert row["data"]["trunk"] == "closed"


def test_the_offline_age_comes_from_the_recorded_status_run(monkeypatch):
    hass, found, changes = offline_after_reload(monkeypatch)
    went_offline = (now() - timedelta(hours=11)).timestamp()
    since = vehicle.status_since(changes["binary_sensor.model_y_status"], "off")
    assert since == pytest.approx(went_offline, abs=2)
    # Without the recorder the live sensor still dates it (it came back »off« at the reload).
    bare = vehicle.read(hass, found, None)
    assert bare["connection"]["state"] == "offline" and bare["connection"]["since"] is not None
    row = vehicle.read(
        hass,
        found,
        None,
        vehicle.last_known_fields(changes, found.entities, now().timestamp()),
        since=since,
    )
    assert row["connection"] == {"state": "offline", "since": pytest.approx(went_offline, abs=2)}


def test_no_value_of_an_offline_car_is_stamped_after_it_went_offline(monkeypatch):
    hass, found, changes = offline_after_reload(monkeypatch)
    since = vehicle.status_since(changes["binary_sensor.model_y_status"], "off")
    known = vehicle.last_known_fields(changes, found.entities, now().timestamp())
    row = vehicle.read(hass, found, None, known, since=since)
    assert (
        row["data"]["batteryPercent"] == 72 and row["data"]["charging"]["status"] == "disconnected"
    )
    assert row["data"]["locked"] is True and row["data"]["climate"]["status"] == "heat_cool"
    assert row["status"] == "stale"
    assert all(at <= since + 1e-6 for at in row["fieldObservedAt"].values()), row["fieldObservedAt"]
    # The climate keeps its own, older observation.
    assert row["fieldObservedAt"]["climate.status"] < since


def test_the_shift_state_is_an_optional_role(monkeypatch):
    hass, found, _ = offline_after_reload(monkeypatch)
    assert found.entities["shiftState"] == "sensor.model_y_shift"
    found.vehicle.coordinator.data = {"state": "online"}
    hass.states["binary_sensor.model_y_status"] = state(
        "binary_sensor.model_y_status", "on", age=30
    )
    hass.states["sensor.model_y_shift"] = state("sensor.model_y_shift", "d", age=20)
    row = vehicle.read(hass, found, None)
    assert row["data"]["shiftState"] == "d"
    # Without the role everything else still reads.
    del found.entities["shiftState"]
    assert "shiftState" not in vehicle.read(hass, found, None)["data"]


# ---- Green, 30 Nov 22.15: HA restarted while the car slept ------------------------------------------------------


def recorded(value, at, attributes=None):
    stamp = datetime.fromtimestamp(at, UTC)
    return NS(state=value, attributes=attributes or {}, last_changed=stamp, last_updated=stamp)


def green_after_restart(monkeypatch):
    """Green's live states after the 21.15 UTC restart: Tesla says »offline«, the coordinator has no vehicle data,
    the lock, climate, defrost, seats, gear and status are unknown, the battery sensor restored 28 and the rear
    cover renders the missing rt as »open« (the frunk too). The recorder holds the evening before it."""
    hass, registries = vehicle_hass(climate="unknown", lock="unknown", trunk="open")
    for eid, key in {
        "binary_sensor.model_y_status": "state",
        "sensor.model_y_charging": "charge_state_charging_state",
    }.items():
        registries[1].entities[eid] = entry_row(eid, key)
    monkeypatch.setattr(vehicle, "_registries", lambda _hass: registries)
    [found] = vehicle.discover(hass)
    found.vehicle.coordinator.data = {"state": "offline"}
    restart = now().timestamp() - 600
    climate = hass.states["climate.model_y_climate"]
    hass.states["climate.model_y_climate"] = state(
        "climate.model_y_climate",
        "unknown",
        {**climate.attributes, "temperature": None, "current_temperature": None},
        age=600,
    )
    for eid in (
        "lock.model_y_lock",
        "switch.model_y_defrost",
        "select.model_y_seat_left",
        "select.model_y_seat_right",
        "binary_sensor.model_y_status",
    ):
        old = hass.states.get(eid)
        hass.states[eid] = state(eid, "unknown", old.attributes if old else None, age=600)
    hass.states["cover.model_y_trunk"] = state(
        "cover.model_y_trunk", "open", {"supported_features": 3}, age=600
    )
    hass.states["sensor.model_y_battery"] = state(
        "sensor.model_y_battery", "28", {"unit_of_measurement": "%"}, age=600
    )
    hass.states["sensor.model_y_charging"] = state(
        "sensor.model_y_charging", "disconnected", age=600
    )
    hour = 3600
    changes = {
        "cover.model_y_trunk": [
            recorded(
                "open", restart - 5 * hour
            ),  # 16.35 a reload while away (the lock unknown with it)
            recorded("closed", restart - 4.33 * hour),  # 16.55 the car reported
            recorded("open", restart),  # 21.15 the restart's null-render
        ],
        "lock.model_y_lock": [
            recorded("unknown", restart - 5 * hour),
            recorded("unlocked", restart - 4.33 * hour),
            recorded("locked", restart - 4.17 * hour),
            recorded("unknown", restart),
        ],
        "climate.model_y_climate": [
            recorded("heat_cool", restart - 4.17 * hour, {"temperature": 20.5}),
            recorded("off", restart - 4 * hour, {"temperature": 20.5}),
            recorded("unknown", restart, {"temperature": None}),
        ],
        "sensor.model_y_battery": [recorded("28", restart - 3.83 * hour), recorded("28", restart)],
        "switch.model_y_defrost": [
            recorded("off", restart - 4 * hour),
            recorded("unknown", restart),
        ],
        "select.model_y_seat_left": [
            recorded("low", restart - 4 * hour),
            recorded("unknown", restart),
        ],
        "binary_sensor.model_y_status": [
            recorded("on", restart - 4.33 * hour),
            recorded("off", restart - 3.83 * hour),
            recorded("unknown", restart),
        ],
    }
    return hass, found, changes, restart


def test_after_a_restart_the_trunk_is_its_last_known_value_never_the_covers_render(monkeypatch):
    hass, found, changes, restart = green_after_restart(monkeypatch)
    bare = vehicle.read(hass, found, None)
    assert vehicle.needs_last_known(bare)
    known = vehicle.last_known_fields(changes, found.entities, now().timestamp())
    assert known["trunk"] == {
        "value": "closed",
        "observedAt": pytest.approx(restart - 4.33 * 3600, abs=1),
    }
    since = vehicle.status_since(changes["binary_sensor.model_y_status"], "off")
    row = vehicle.read(hass, found, None, known, since)
    assert row["data"]["trunk"] == "closed"
    assert row["data"]["locked"] is True and row["data"]["batteryPercent"] == 28
    assert row["connection"] == {"state": "offline", "since": pytest.approx(since, abs=1)}


def test_after_a_restart_the_offered_aabn_wakes_the_car_and_opens_its_trunk(monkeypatch):
    """Green, 2 Dec: after a restart while the car slept the panel shows the trunk's last known »Lukket« and offers
    »Åbn«, but Tesla Fleet's coordinator has no rt. The confirmed »Åbn« was refused as trunk_unknown (a refresh of a
    sleeping car brings no rt, and nothing woke it), so nothing reached Tesla Fleet and HA logged nothing. The
    user's confirmed tap now wakes the car with Tesla Fleet's own wake button, reads it once and opens the trunk."""
    hass, found, _changes, _restart = green_after_restart(monkeypatch)
    coordinator = found.vehicle.coordinator
    stamp = now().timestamp() * 1000

    def wake():
        coordinator.data["state"] = "online"  # Tesla Fleet's wake_up_vehicle

    async def refresh():
        if coordinator.data.get("state") == "online":
            coordinator.data.update(vehicle_state_timestamp=stamp, vehicle_state_rt=0)
            hass.states["cover.model_y_trunk"] = state(
                "cover.model_y_trunk", "closed", {"supported_features": 3}
            )

    coordinator.async_refresh = refresh
    hass.services.effects[("button", "press")] = wake
    commands = vehicle.VehicleCommands(hass, vehicle.RiskStore(Store()), clock=Clock())
    ask = run(
        commands.command(
            "user-1",
            {"device_id": "car", "action": "rearTrunkToggle", "args": {"direction": "open"}},
        )
    )
    assert ask["outcome"] == "confirmation_required" and hass.services.calls == []
    result = run(
        commands.command(
            "user-1",
            {
                "device_id": "car",
                "action": "rearTrunkToggle",
                "args": {"direction": "open"},
                "confirmation": ask["confirmation"]["token"],
            },
        )
    )
    assert result["outcome"] == "accepted"
    assert hass.services.calls == [
        WAKE,
        ("cover", "open_cover", {"entity_id": "cover.model_y_trunk"}),
    ]


def test_after_a_restart_the_climate_keeps_its_last_known_target_and_settings(monkeypatch):
    hass, found, changes, _ = green_after_restart(monkeypatch)
    known = vehicle.last_known_fields(changes, found.entities, now().timestamp())
    row = vehicle.read(hass, found, None, known)
    climate = row["data"]["climate"]
    assert climate["status"] == "off" and climate["targetTemperatureC"] == 20.5
    assert climate["defrost"] is False and climate["driverSeatHeat"] == "low"
    assert "passengerSeatHeat" not in climate  # never recorded: unknown, not guessed


def test_after_a_restart_every_control_is_admitted_and_a_tap_may_wake_the_car(monkeypatch):
    hass, found, _, _ = green_after_restart(monkeypatch)
    for action in ("lock", "unlock", "climateOn", "climateOff", "temperature", "defrostOn"):
        vehicle.admit(hass, found, action)
    vehicle.admit(hass, found, "driverSeatHeat")
    _, op = vehicle.admit(hass, found, "rearTrunkToggle")
    # The trunk is decided by the car's own reading on the confirmed send, never by HA's render.
    assert op.capability == ("trunk", "open", "close") and op.service == "after_car_read"


def test_only_an_unavailable_status_sensor_marks_the_car_unreachable(monkeypatch):
    hass, found, changes, _ = green_after_restart(monkeypatch)
    known = vehicle.last_known_fields(changes, found.entities, now().timestamp())
    assert vehicle.read(hass, found, None, known)["connection"]["state"] == "offline"
    hass.states["binary_sensor.model_y_status"] = state(
        "binary_sensor.model_y_status", "unavailable"
    )
    row = vehicle.read(hass, found, None, known)
    assert row["connection"] == {"state": "unavailable", "since": None}
    assert row["data"]["locked"] is True  # the last known values stay shown


# ---- Green, 2 Dec 2.1.105: every confirmed control refused at once as setup_unavailable ---------------------------


class CoverEntityFeature(enum.IntFlag):
    """HA's own flag type: Tesla Fleet's entities write it, not a bare int, into the live state's attributes."""

    OPEN = 1
    CLOSE = 2


class ClimateEntityFeature(enum.IntFlag):
    TARGET_TEMPERATURE = 1
    PRESET_MODE = 16
    TURN_OFF = 128
    TURN_ON = 256


def green_asleep_live_flags(monkeypatch):
    """Green's states after the 16.17 UTC restart with the car asleep (Tesla Fleet »offline«, no vehicle data), as
    HA holds them in memory: the cover's and the climate's supported_features are HA's IntFlags (JSON shows 3 and
    401). The add-on read the same states as JSON ints, so the rule ported from it never met a flag in a test."""
    hass, registries = vehicle_hass(climate="off", lock="locked", trunk="closed")
    monkeypatch.setattr(vehicle, "_registries", lambda _hass: registries)
    [found] = vehicle.discover(hass)
    found.vehicle.coordinator.data = {"state": "offline"}
    hass.states["cover.model_y_trunk"] = state(
        "cover.model_y_trunk",
        "closed",
        {
            "is_closed": True,
            "device_class": "door",
            "supported_features": CoverEntityFeature.OPEN | CoverEntityFeature.CLOSE,
        },
    )
    hass.states["climate.model_y_climate"] = state(
        "climate.model_y_climate",
        "off",
        {
            "hvac_modes": ["heat_cool", "off"],
            "min_temp": 15,
            "max_temp": 28,
            "preset_modes": ["off", "keep", "dog", "camp"],
            "temperature": 21,
            "supported_features": ClimateEntityFeature(401),
        },
    )
    return hass, found


@pytest.mark.parametrize(
    ("action", "args"),
    [
        ("rearTrunkToggle", {"direction": "open"}),
        ("rearTrunkToggle", {"direction": "close"}),
        ("unlock", {}),
        ("climateOn", {}),
    ],
)
def test_ha_feature_flags_admit_the_offer_the_car_asleep(monkeypatch, action, args):
    """Green, 2 Dec: »Åbn bagagerum« failed at once with setup_unavailable. admit required
    ``type(supported_features) is int``, which HA's CoverEntityFeature/ClimateEntityFeature never is."""
    hass, _found = green_asleep_live_flags(monkeypatch)
    commands = vehicle.VehicleCommands(hass, vehicle.RiskStore(Store()), clock=Clock())
    ask = run(commands.command("user-1", {"device_id": "car", "action": action, "args": args}))
    assert ask["outcome"] == "confirmation_required", ask
    assert hass.services.calls == []  # an offer sends nothing


def test_ha_feature_flags_admit_every_control(monkeypatch):
    hass, found = green_asleep_live_flags(monkeypatch)
    for action in ("lock", "unlock", "climateOn", "climateOff"):
        vehicle.admit(hass, found, action)
    _, op = vehicle.admit(hass, found, "rearTrunkToggle")
    assert op.capability == ("trunk", "open", "close") and op.service == "after_car_read"


def test_a_refusal_logs_the_action_and_why(monkeypatch, caplog):
    hass, _found = green_asleep_live_flags(monkeypatch)
    hass.states["cover.model_y_trunk"] = state(
        "cover.model_y_trunk", "closed", {"supported_features": "3"}
    )
    commands = vehicle.VehicleCommands(hass, vehicle.RiskStore(Store()), clock=Clock())
    with caplog.at_level(logging.INFO, logger=vehicle.__name__):
        result = run(
            commands.command(
                "user-1",
                {"device_id": "car", "action": "rearTrunkToggle", "args": {"direction": "open"}},
            )
        )
    assert result["reason"] == "setup_unavailable"
    [line] = [r.getMessage() for r in caplog.records if r.name == vehicle.__name__]
    assert line == (
        "Vehicle command rearTrunkToggle refused: setup_unavailable (trunk capability unavailable)"
    )


class VacuumEntityFeature(enum.IntFlag):
    """HA's own flag type: the vacuum entity writes it, not a bare int, into the live state's attributes."""

    PAUSE = 4
    STOP = 8
    RETURN_HOME = 16
    START = 8192


def test_ha_vacuum_flags_offer_and_send_the_robots_transport(monkeypatch):
    """The same blind spot as the car's: ``type(features) is int`` never holds for HA's VacuumEntityFeature, so
    the panel offered no transport action and every robot_command was refused as state_unavailable."""
    flags = VacuumEntityFeature(4 | 8 | 16 | 8192)
    hass, registries = robot_hass(features=flags)
    monkeypatch.setattr(robot, "_registries", lambda _hass: registries)
    monkeypatch.setattr(robot, "_job", lambda _hass, _robot: None)
    [row] = robot.panel_state(hass)["robots"]
    assert row["actions"] == ["pause", "stop", "return"]
    assert row["supportedFeatures"] == 8220 and type(row["supportedFeatures"]) is int
    # The panel sends back the number it read.
    assert robot_send(hass, "pause", features=row["supportedFeatures"]) == {"outcome": "accepted"}
    assert hass.services.calls == [("vacuum", "pause", {"entity_id": "vacuum.qrevo"})]


def test_a_robot_refusal_logs_the_action_and_why(vac, caplog):
    vac.states["vacuum.qrevo"] = state("vacuum.qrevo", "error", {"supported_features": 28})
    with caplog.at_level(logging.INFO, logger=robot.__name__):
        result = robot_send(vac, "stop")
    assert result == {"outcome": "rejected", "reason": "state_unavailable"}
    [line] = [r.getMessage() for r in caplog.records if r.name == robot.__name__]
    assert line == (
        "Robot command stop on vacuum.qrevo refused: state_unavailable (unavailable state)"
    )


# ---- The open car is said only from the car's own report since HA started (Green, 3 Dec 08.22) ---------------


def test_a_recorded_unlocked_or_open_trunk_is_never_said_as_the_open_car(monkeypatch):
    """HA restarted while the car slept: lock unknown, the covers render »open«, the climate unknown. The
    recorder's »unlocked« and »open« stand in for nothing: the fields stay unknown, so no amber dot."""
    hass, found = asleep_after_restart(monkeypatch)
    hass.states["cover.model_y_trunk"] = state(
        "cover.model_y_trunk", "open", {"supported_features": 3}, age=60
    )
    known = {
        "batteryPercent": {"value": 64.0, "observedAt": (now() - timedelta(hours=3)).timestamp()},
        "locked": {"value": False, "observedAt": (now() - timedelta(hours=3)).timestamp()},
        "trunk": {"value": "open", "observedAt": (now() - timedelta(seconds=60)).timestamp()},
        "climate.status": {
            "value": "heat_cool",
            "observedAt": (now() - timedelta(hours=3)).timestamp(),
        },
    }
    row = vehicle.read(hass, found, None, known)
    assert "locked" not in row["data"] and "trunk" not in row["data"]
    assert "locked" not in row["fieldObservedAt"] and "trunk" not in row["fieldObservedAt"]
    # The climate last on stays its last known value (»Sidst tændt«), the battery too.
    assert row["data"]["climate"]["status"] == "heat_cool" and row["data"]["batteryPercent"] == 64.0


def test_a_recorded_locked_and_closed_still_stand_in(monkeypatch):
    hass, found = asleep_after_restart(monkeypatch)
    at = (now() - timedelta(hours=3)).timestamp()
    known = {
        "locked": {"value": True, "observedAt": at},
        "trunk": {"value": "closed", "observedAt": at},
    }
    row = vehicle.read(hass, found, None, known)
    assert row["data"]["locked"] is True and row["data"]["trunk"] == "closed"


def test_an_unlocked_car_the_coordinator_reports_is_still_the_open_car(car):
    [found] = vehicle.discover(car.hass)
    car.hass.states["lock.model_y_lock"] = state("lock.model_y_lock", "unlocked", age=5)
    row = vehicle.read(car.hass, found, None, {"locked": {"value": True, "observedAt": 1.0}})
    assert row["data"]["locked"] is False


def test_a_sleeping_cars_week_of_history_is_read_once_until_it_reports_again(monkeypatch):
    """fart-7: the same week was read every minute for as long as the car slept."""
    hass, found, changes, _ = green_after_restart(monkeypatch)
    clock, looked = [0.0], []

    async def look_up(_hass, car):
        looked.append(clock[0])
        return vehicle.last_known_fields(changes, car.entities, now().timestamp())

    held = vehicle.LastKnown(look_up, lambda: clock[0])
    first = run(held.read(hass, found))
    assert first["batteryPercent"]["value"] == 28
    for clock[0] in range(60, 3600, 60):
        assert run(held.read(hass, found)) == first
    assert looked == [0.0]
    clock[0] = 3600
    run(held.read(hass, found))
    assert looked == [0.0, 3600]
    # The car reports: looked up at once.
    hass.states["sensor.model_y_battery"] = state("sensor.model_y_battery", "31", age=0)
    run(held.read(hass, found))
    assert len(looked) == 3


def test_a_recorder_that_is_not_ready_is_asked_again_soon(monkeypatch):
    hass, found, *_ = green_after_restart(monkeypatch)
    clock, answers = [0.0], [{}, {"locked": {"value": True, "observedAt": 1.0}}]

    async def look_up(_hass, _car):
        return answers.pop(0)

    held = vehicle.LastKnown(look_up, lambda: clock[0])
    assert run(held.read(hass, found)) == {}
    clock[0] = 300
    assert "locked" in run(held.read(hass, found))


def looked_at(car, *, age, state="online", limited=False):
    """The car someone looks at, its charge last reported `age` s ago; the read brings the cable that was put in."""
    [found] = vehicle.discover(car.hass)
    found.entities["charging"] = "sensor.model_y_charging"
    car.found, coordinator, reads = found, found.vehicle.coordinator, []
    old = (now().timestamp() - age) * 1000
    coordinator.data.update(state=state, charge_state_timestamp=old)
    coordinator._rate_limit_logged = limited

    async def async_refresh():
        reads.append(1)
        coordinator.last_update_success = True
        coordinator.data.update(
            charge_state_timestamp=now().timestamp() * 1000, charge_state_charging_state="Charging"
        )

    coordinator.async_refresh = async_refresh
    car.hass.data = {}
    return reads


def test_a_cable_just_put_in_is_seen_when_someone_looks_at_the_car(car):
    """The owner, 23 Dec: the wall said »ikke tilsluttet« up to ten minutes into a charge."""
    reads = looked_at(car, age=480)
    assert vehicle.read(car.hass, car.found, None)["data"]["charging"]["status"] == "disconnected"
    assert run(vehicle.refresh(car.hass, car.found)) == "read"
    assert vehicle.read(car.hass, car.found, None)["data"]["charging"]["status"] == "charging"
    assert run(vehicle.refresh(car.hass, car.found)) == "current"
    assert len(reads) == 1


@pytest.mark.parametrize("state", ["asleep", "offline"])
def test_looking_at_a_sleeping_car_never_wakes_or_reads_it(car, state):
    reads = looked_at(car, age=7200, state=state)
    assert run(vehicle.refresh(car.hass, car.found)) == "asleep"
    assert (reads, car.hass.services.calls) == ([], [])


def test_looking_at_the_car_waits_when_tesla_asks_us_to(car):
    reads = looked_at(car, age=7200, limited=True)
    assert run(vehicle.refresh(car.hass, car.found)) == "limited"
    assert reads == []


def test_two_screens_looking_at_a_car_that_does_not_answer_ask_once_a_minute(car):
    reads = looked_at(car, age=480)

    async def broken():
        reads.append(1)
        car.found.vehicle.coordinator.last_update_success = False

    car.found.vehicle.coordinator.async_refresh = broken
    assert run(vehicle.refresh(car.hass, car.found)) == "failed"
    assert run(vehicle.refresh(car.hass, car.found)) == "current"
    assert len(reads) == 1
