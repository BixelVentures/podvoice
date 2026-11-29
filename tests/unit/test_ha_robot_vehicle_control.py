"""The panel's robot and car command rules (custom_components/podvoice/robot_control.py and
vehicle_control.py), each rule ported from the add-on, against inert HA-shaped fakes."""

import asyncio
import importlib
import sys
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
        self.calls, self.fail = [], None

    async def async_call(self, domain, service, data, blocking=False, context=None):
        self.calls.append((domain, service, data))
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
    token = send(car, "unlock")["confirmation"]["token"]
    send(car, "unlock", confirmation=token)
    # Lock is normally direct; an unresolved unlock makes it a confirmed override.
    result = send(car, "lock")
    confirmation = result["confirmation"]
    assert result["outcome"] == "confirmation_required"
    assert confirmation["requiresOverride"] is True
    assert confirmation["priorUnresolved"]["access"] == ["unlocked"]
    assert send(car, "lock", confirmation=confirmation["token"])["reason"] == (
        "acknowledgement_required"
    )
    token = send(car, "lock")["confirmation"]["token"]
    result = send(car, "lock", confirmation=token, acknowledge_prior_unresolved=True)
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


def test_trunk_direction_must_match_observed_state(car):
    assert send(car, "rearTrunkToggle", args={"direction": "close"})["reason"] == (
        "invalid_arguments"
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


def test_trunk_without_coordinator_evidence_is_refused(car):
    [found] = vehicle.discover(car.hass)
    found.vehicle.coordinator.data.pop("vehicle_state_rt")
    assert send(car, "rearTrunkToggle", args={"direction": "open"})["reason"] == (
        "setup_unavailable"
    )


def test_state_change_before_confirmation_fails_preflight_without_a_send(car):
    token = send(car, "unlock")["confirmation"]["token"]
    car.hass.states["lock.model_y_lock"] = state("lock.model_y_lock", "unavailable", {})
    assert send(car, "unlock", confirmation=token)["reason"] == "preflight_failed"
    assert car.hass.services.calls == []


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


def test_wake_presses_tesla_fleets_button_once_and_asks_for_a_fresh_read(car):
    [found] = vehicle.discover(car.hass)
    assert found.entities["wake"] == "button.model_y_wake"
    assert "wake" in vehicle.read(car.hass, found, {"revision": 0})["controls"]
    refreshed = []

    async def refresh():
        refreshed.append(True)

    car.hass.config_entries.async_entries("tesla_fleet")[0].runtime_data.vehicles[
        0
    ].coordinator.async_request_refresh = refresh
    result = send(car, "wake")
    # No confirmation: the user's tap on »Opdater« is the explicit wish; nothing wakes the car by itself.
    assert result["outcome"] == "accepted"
    assert car.hass.services.calls == [("button", "press", {"entity_id": "button.model_y_wake"})]
    assert refreshed == [True]
    risk = run(car.commands.risk.risk(vehicle.device_key("tesla", "car")))
    assert risk["unresolved"] == {"access": [], "climate": []} and risk["pending"] is False


def test_a_wake_that_fails_is_reported_and_leaves_nothing_unresolved(car):
    car.hass.services.fail = errors().HomeAssistantError("Could not wake up vehicle")
    result = send(car, "wake")
    assert result["outcome"] == "unknown" and result["vehicleError"] == "wake_failed"
    risk = run(car.commands.risk.risk(vehicle.device_key("tesla", "car")))
    assert risk["unresolved"] == {"access": [], "climate": []}


def test_wake_takes_no_arguments(car):
    assert send(car, "wake", args={"direction": "open"})["reason"] == "invalid_arguments"
    assert car.hass.services.calls == []


def test_error_codes_are_the_add_ons():
    assert vehicle.vehicle_error_code(401, "") == "access_denied"
    assert vehicle.vehicle_error_code(500, "Too many requests") == "rate_limited"
    assert vehicle.vehicle_error_code(500, "timed out") == "no_response"
    assert vehicle.vehicle_error_code(500, "nope") == "refused"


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
    # The recorder's newest trunk row is the same null-render: no fact, so no trunk value at all.
    assert "trunk" not in known
    row = vehicle.read(hass, found, None, known)
    assert "trunk" not in (row["data"] or {})
    assert "trunk" not in row["fieldObservedAt"]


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
