"""Chad's robot and car keys against the integration's own service handlers."""

from __future__ import annotations

import pytest
from unit.test_voice_rule_parity import (  # noqa: F401  (pytest fixtures)
    TURN,
    _load,
    _Response,
    _row,
    _state,
    ha_modules,
    make,
    sent,
    services_module_names,
    speak,
)

from gatekeeper.execution_policy import ExecutionContext
from gatekeeper.integration_rules import UNKNOWN_OUTCOME
from gatekeeper.voice_panel import guidance

robot_base = _load("robot_base")
vehicle = _load("vehicle_control")


@pytest.fixture
def rig(make, monkeypatch):  # noqa: F811
    def build(**home):
        world = make(shared=True, **home)
        world.router.integration_rules.discover(
            [{"domain": "podvoice", "services": sorted(services_module_names() | {"robot_dock"})}]
        )
        return world

    return build


def dock(rig, monkeypatch, **states):
    """The dock switches HA's Roborock integration makes, on the same robot."""
    for role, value in states.items():
        rig.world.states[f"switch.{role}"] = _state(f"switch.{role}", value)
    monkeypatch.setattr(
        robot_base,
        "dock_switches",
        lambda hass, _robot: {
            role: (f"switch.{role}", hass.states[f"switch.{role}"].state) for role in states
        },
    )


@pytest.mark.parametrize(
    ("op", "state", "service"),
    [
        ("pause", "cleaning", "pause"),
        ("stop", "cleaning", "stop"),
        ("stop", "paused", "stop"),
        ("return", "cleaning", "return_to_base"),
    ],
)
async def test_the_robot_pauses_ends_and_goes_home_on_the_word_alone(rig, op, state, service):
    home = rig(vacuum=state)
    result = await speak(home, "podview_robot", {"op": op})
    assert result["ok"] is True, result
    assert result["data"]["physical_result_verified"] is False
    assert sent(home) == [("vacuum", service, {"entity_id": "vacuum.qrevo"})]


async def test_a_robot_that_cannot_says_why_and_nothing_is_sent(rig):
    home = rig(vacuum="docked")
    result = await speak(home, "podview_robot", {"op": "pause"})
    assert result["ok"] is False and "holde pause" in result["error"], result
    assert "Intet blev sendt" in result["error"] and sent(home) == []


async def test_a_new_clean_still_asks_and_is_not_among_the_robots_keys(rig):
    home = rig(vacuum="docked")
    started = await speak(home, "HassVacuumStart", {"name": "Qrevo"})
    assert started["error_kind"] == "needs_confirmation"
    refused = await speak(home, "podview_robot", {"op": "start"})
    assert refused["error_kind"] == "bad_args" and sent(home) == []


async def test_the_dock_empties_and_stops_what_it_is_doing(rig, monkeypatch):
    home = rig(vacuum="docked")
    dock(home, monkeypatch, empty="off", dry="off")
    read = await speak(home, "podview_robot", {"op": "read"})
    assert read["data"]["state"] == "docked"
    assert read["data"]["dock_can"] == ["empty_start", "dry_start"]
    result = await speak(home, "podview_robot", {"op": "empty"})
    assert result["summary"] == "Basen tømmer støvbeholderen."
    assert sent(home) == [("switch", "turn_on", {"entity_id": "switch.empty"})]
    washing = await speak(home, "podview_robot", {"op": "wash"})
    assert washing["error_kind"] == "robot_refused"
    dock(home, monkeypatch, empty="on", dry="off")
    assert (await speak(home, "podview_robot", {"op": "dock_stop"}))["ok"] is True
    assert sent(home)[1:] == [("switch", "turn_off", {"entity_id": "switch.empty"})]


async def test_a_lost_answer_is_unknown_and_never_sent_again(rig):
    home = rig()
    real, commands = home.world.post, []

    async def post(url, json=None, **kwargs):
        if "_command" in url:
            commands.append(url)
            return _Response({}, status=502)
        return await real(url, json=json, **kwargs)

    home.world.post = post
    assert await speak(home, "podview_robot", {"op": "pause"}) == UNKNOWN_OUTCOME
    heat = {"seat": "driver", "heat": "low"}
    assert await speak(home, "podview_car", heat) == UNKNOWN_OUTCOME
    assert len(commands) == 2


async def test_a_talk_that_ended_sends_nothing(rig):
    home = rig()
    alive = [True, False]
    result = await home.router.dispatch(
        "podview_robot",
        {"op": "pause"},
        execution_context=TURN,
        execution_guard=lambda: alive.pop(0) if len(alive) > 1 else alive[0],
    )
    assert result["ok"] is False and sent(home) == []


def _seats(home, monkeypatch):
    """The car's two heated seats, as Tesla Fleet's select entities."""
    options = {"options": ["off", "low", "medium", "high"]}
    _, registry = home.world.car_registries
    for side in ("left", "right"):
        eid = f"select.seat_{side}"
        row = _row(eid, f"climate_state_seat_heater_{side}", "car", "tesla_fleet", "tesla")
        registry.entities[eid] = row
        home.world.states[eid] = _state(eid, "off", options)


async def test_the_car_tells_what_it_last_reported(rig):
    home = rig()
    home.world.hass.config.components = set()
    _, registry = home.world.car_registries
    for key in ("charge_state_battery_level", "charge_state_battery_range"):
        eid = f"sensor.{key}"
        registry.entities[eid] = _row(eid, key, "car", "tesla_fleet", "tesla")
    [tesla] = home.world.hass.config_entries.async_entries("tesla_fleet")
    report = tesla.runtime_data.vehicles[0].coordinator.data
    report["charge_state_timestamp"] = report["vehicle_state_timestamp"]
    report["charge_state_battery_level"] = 71
    report["charge_state_battery_range"] = 200.5
    result = await speak(home, "podview_car", {})
    assert result["ok"] is True, result
    data = result["data"]
    assert data["name"] == "Model Y" and data["locked"] is True
    assert data["batteryPercent"] == 71 and data["rangeKm"] == 323
    assert data["climate"] == {"status": "heat_cool"}
    assert data["connection"] == "online" and len(data["reported"]) == 16
    assert "car" not in data.values() and sent(home) == []


async def test_seat_heat_is_set_without_a_yes_and_only_with_the_climate_on(rig, monkeypatch):
    home = rig()
    _seats(home, monkeypatch)
    result = await speak(home, "podview_car", {"seat": "passenger", "heat": "high"})
    assert result["ok"] is True, result
    assert sent(home) == [
        ("select", "select_option", {"entity_id": "select.seat_right", "option": "high"})
    ]
    assert "entity_id" not in result["data"]
    cold = rig(climate="off")
    _seats(cold, monkeypatch)
    refused = await speak(cold, "podview_car", {"seat": "driver", "heat": "low"})
    assert "klimaet være tændt" in refused["error"] and sent(cold) == []


@pytest.mark.parametrize("args", [{"seat": "driver"}, {"heat": "low"}, {"action": "unlock"}])
async def test_half_a_wish_or_the_lock_never_reaches_the_car(rig, args):
    home = rig()
    assert (await speak(home, "podview_car", args))["error_kind"] == "bad_args"
    assert sent(home) == []


async def test_unlocking_and_the_climate_still_ask(rig):
    home = rig(climate="off")
    for name, args in (
        ("HassTurnOff", {"name": "Bilen"}),
        ("HassTurnOn", {"name": "Bilens klima"}),
        ("HassTurnOn", {"name": "Bagagerum"}),
    ):
        turn = ExecutionContext("session", f"turn-{name}-{args['name']}")
        asked = await speak(home, name, args, turn=turn)
        assert asked["error_kind"] == "needs_confirmation", (name, args)
    assert sent(home) == []


async def test_an_unlock_waits_for_the_very_next_clear_yes_and_nothing_between(rig):
    """A child's chatter, or another wish to the robot, never becomes the car's yes."""
    home = rig()

    def turn(number):
        context = ExecutionContext(TURN.session_id, f"turn-{number}")
        home.router.begin_execution_turn(context)
        return context

    async def approve(asked, context):
        return await home.router.approve_action(
            asked["approval"]["challenge_id"], confirmation_context=context
        )

    first = turn(1)
    asked = await speak(home, "HassTurnOff", {"name": "Bilen"}, turn=first)
    assert (await approve(asked, first))["ok"] is False  # The wish itself is not its yes.
    asked = await speak(home, "HassTurnOff", {"name": "Bilen"}, turn=turn(2))
    assert (await speak(home, "podview_robot", {"op": "pause"}, turn=turn(3)))["ok"] is True
    late = await approve(asked, turn(4))
    assert late["ok"] is False
    assert sent(home) == [("vacuum", "pause", {"entity_id": "vacuum.qrevo"})]
    asked = await speak(home, "HassTurnOff", {"name": "Bilen"}, turn=turn(5))
    yes = turn(6)
    assert (await approve(asked, yes))["ok"] is True
    assert (await approve(asked, yes))["ok"] is False  # One yes opens the car once.
    assert sent(home)[1:] == [("lock", "unlock", {"entity_id": "lock.model_y_lock"})]


async def test_the_keys_are_offered_only_where_the_integration_has_them(rig, make):  # noqa: F811
    names = {row["name"] for row in rig().router.voice_panel.declarations()}
    assert {"podview_robot", "podview_car"} <= names
    assert "podview_robot" in guidance(names) and "kræver altid et ja" in guidance(names)
    old = {row["name"] for row in make(shared=False).router.voice_panel.declarations()}
    assert not {"podview_robot", "podview_car"} & old
