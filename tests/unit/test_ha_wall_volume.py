"""Only an explicit conversation on the authenticated wall iPad temporarily changes its volume."""

from __future__ import annotations

import asyncio
import importlib
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import ModuleType, SimpleNamespace

import pytest


@pytest.fixture
def rig(monkeypatch):
    namespace = "podvoice_volume_under_test"
    package = ModuleType(namespace)
    package.__path__ = [str(Path(__file__).resolve().parents[2] / "custom_components/podvoice")]
    monkeypatch.setitem(sys.modules, namespace, package)
    faults = []
    sends = []
    listeners = {}
    tasks = []
    device = {
        "entry_id": "app",
        "device_id": "tablet",
        "slug": "wall",
        "notify": "mobile_app_wall",
        "kiosk_mode": "binary_sensor.wall_kiosk_mode",
        "source": "user",
    }
    sensor = "sensor.wall_kiosk_volume"
    route = "sensor.wall_audio_output"
    now = datetime.now(UTC)
    states = {
        route: SimpleNamespace(state="Built-in Speaker", attributes={}, last_reported=now),
        sensor: SimpleNamespace(
            state="37.5",
            attributes={"unit_of_measurement": "%"},
            last_reported=now - timedelta(minutes=10),
        ),
    }
    owner = SimpleNamespace(
        disabled_by=None, device_id="tablet", platform="mobile_app", config_entry_id="app"
    )
    entities = {route: owner, sensor: owner, device["kiosk_mode"]: owner}
    wall = SimpleNamespace(wall=device, auto_dim=False)
    connection = SimpleNamespace(user=SimpleNamespace(id="user"), subscriptions={})

    def track(hass, entity, callback):
        listeners[sensor] = callback
        return lambda: listeners.pop(sensor, None)

    async def notify(domain, name, data, *, blocking):
        sends.append((domain, name, data, blocking))

    hass = SimpleNamespace(
        data={"podvoice_wall_screen": wall},
        states=SimpleNamespace(get=states.get),
        services=SimpleNamespace(async_call=notify),
        async_create_task=lambda coro: tasks.append(asyncio.create_task(coro)),
    )
    registry = SimpleNamespace(async_get=lambda hass: SimpleNamespace(async_get=entities.get))
    for module_name, attrs in {
        "homeassistant": {},
        "homeassistant.helpers": {"entity_registry": registry},
        "homeassistant.helpers.event": {"async_track_state_change_event": track},
        "homeassistant.core": {"callback": lambda fn: fn},
        f"{namespace}.wall_screen": {
            "DATA_KEY": "podvoice_wall_screen",
            "_web_ipad_identity": lambda hass, user: device if user == "user" else None,
        },
        f"{namespace}.panel_faults": {
            "record_device_fault": lambda hass, key, *, active=True: faults.append((key, active)),
        },
    }.items():
        module = ModuleType(module_name)
        vars(module).update(attrs)
        monkeypatch.setitem(sys.modules, module_name, module)

    mod = importlib.import_module(f"{namespace}.wall_volume")

    def change(level):
        state = SimpleNamespace(
            state=str(level),
            attributes={"unit_of_measurement": "%"},
            last_reported=datetime.now(UTC),
        )
        states[sensor] = state
        if sensor in listeners:
            listeners[sensor](SimpleNamespace(data={"new_state": state}))

    async def act(action, conn=connection, target="tablet"):
        result = mod.update_volume(hass, conn, 23, action, target)
        await asyncio.gather(*tasks)
        return result

    yield SimpleNamespace(**locals())
    sys.modules.pop(mod.__name__, None)


async def test_talk_start_ping_stop_restores_observed_percent_once(rig):
    assert await rig.act("start")
    assert rig.sends == [
        (
            "notify",
            "mobile_app_wall",
            {"message": "kiosk_set_volume", "data": {"volume": 0.9}},
            True,
        )
    ]
    rig.change(90)
    await rig.act("ping")
    await rig.act("start")
    other = SimpleNamespace(user=rig.connection.user, subscriptions={})
    assert not await rig.act("stop", conn=other)
    assert len(rig.sends) == 1
    assert await rig.act("stop")
    rig.change(37.5)
    await rig.act("stop")
    assert [row[2]["data"]["volume"] for row in rig.sends] == [0.9, 0.375]
    await asyncio.sleep(0)  # HA detaches outside its disconnect loop.
    assert not rig.listeners and not rig.connection.subscriptions


@pytest.mark.parametrize("level", [-1, 101, "nan", "unavailable", 90])
async def test_invalid_or_already_at_target_is_untouched(rig, level):
    rig.change(level)
    await rig.act("start")
    assert not rig.sends and not rig.listeners


async def test_untrusted_or_stale_measurement_never_sends(rig):
    await rig.act("start", target="different")
    await rig.act("start", conn=SimpleNamespace(user=SimpleNamespace(id="foreign")))
    rig.wall.wall = {"device_id": "different", "slug": "wall"}
    await rig.act("start")
    rig.wall.wall = rig.device
    rig.entities[rig.sensor] = SimpleNamespace(
        device_id="other", platform="mobile_app", config_entry_id="app"
    )
    await rig.act("start")
    rig.entities[rig.sensor] = rig.owner
    rig.states[rig.sensor].attributes["restored"] = True
    await rig.act("start")
    rig.change(10)
    rig.states[rig.sensor].last_reported -= timedelta(days=2)
    await rig.act("start")
    assert not rig.sends and not rig.listeners


async def test_override_even_back_to_target_cancels_restore(rig):
    await rig.act("start")
    rig.change(90)
    rig.change(0)
    rig.change(90)
    await rig.act("stop")
    assert len(rig.sends) == 1 and not rig.listeners


async def test_disconnect_before_late_readback_arms_one_restore(rig):
    rig.change(1)
    await rig.act("start")
    rig.connection.subscriptions[23]()
    assert len(rig.sends) == 1
    rig.change(90)
    await asyncio.gather(*rig.tasks)
    assert [row[2]["data"]["volume"] for row in rig.sends] == [0.9, 0.01]
    rig.change(1)
    assert not rig.listeners


async def test_visible_heartbeat_then_expiry_restores_zero(rig):
    rig.change(0)
    rig.mod._EXPIRY = 0.02
    assert await rig.act("start")
    rig.change(90)
    await rig.act("ping")
    await asyncio.sleep(0.06)
    assert [row[2]["data"]["volume"] for row in rig.sends] == [0.9, 0]
    rig.change(0)
    assert not rig.listeners


async def test_no_blind_restore_after_unconfirmed_delivery(rig):
    rig.mod._ACK = 0.01
    await rig.act("start")
    await rig.act("stop")
    await asyncio.sleep(0.03)
    assert ("volume_unconfirmed", True) in rig.faults
    assert len(rig.sends) == 1 and not rig.listeners


async def test_audio_route_is_checked_before_both_sends(rig):
    state = rig.states[rig.route]
    state.state = "Headphones"
    await rig.act("start")
    assert not rig.sends
    state.state = "Built-in Speaker"
    await rig.act("start")
    rig.change(90)
    state.state = "Bluetooth A2DP"
    await rig.act("stop")
    assert len(rig.sends) == 1 and not rig.listeners
    assert ("volume_restore_failed", True) in rig.faults


async def test_stop_before_dispatch_cancels_queued_change(rig):
    update = rig.mod.update_volume
    assert update(rig.hass, rig.connection, 23, "start", "tablet")
    assert update(rig.hass, rig.connection, 24, "stop", "tablet")
    await asyncio.gather(*rig.tasks)
    assert not rig.sends and not rig.listeners


async def test_uncertain_push_is_never_replayed(rig):
    async def lost_response(*args, **kwargs):
        rig.sends.append(args)
        raise TimeoutError

    rig.hass.services.async_call = lost_response
    await rig.act("start")
    await rig.act("ping")
    assert len(rig.sends) == 1
    assert ("volume_unconfirmed", True) in rig.faults
    rig.change(90)
    await rig.act("stop")
    await rig.act("stop")
    assert len(rig.sends) == 2
    assert ("volume_restore_failed", True) in rig.faults
    rig.change(37.5)
    assert ("volume_restore_failed", False) in rig.faults
    assert not rig.listeners


@pytest.mark.parametrize(
    "route", ["Unknown", "unavailable", "Built-in Receiver", "Built-in Speaker, Bluetooth LE", ""]
)
async def test_requires_exclusive_builtin_speaker(rig, route):
    rig.states[rig.route].state = route
    assert not await rig.act("start")
    assert not rig.sends and not rig.listeners


async def test_absent_disabled_or_stale_route_cannot_trigger_volume(rig):
    route = rig.route
    state = rig.states.pop(route)
    assert not await rig.act("start")
    del rig.entities[route]
    assert not await rig.act("start")
    rig.entities[route] = SimpleNamespace(**{**vars(rig.owner), "disabled_by": "integration"})
    assert not await rig.act("start")
    rig.states[route] = state
    assert not await rig.act("start")
    rig.entities[route] = rig.owner
    state.last_reported -= timedelta(days=2)
    assert not await rig.act("start")
    assert not rig.sends and not rig.listeners


async def _timeout_restore(rig):
    assert await rig.act("start")
    rig.change(90)
    assert await rig.act("stop")
    rig.hass.data[rig.mod._LEASE].expire()
    await asyncio.sleep(0)
    assert rig.mod._LEASE not in rig.hass.data
    assert not rig.connection.subscriptions
    assert rig.faults[-1] == ("volume_restore_failed", True)


async def test_late_restore_confirms_each_incident_without_any_new_command(rig):
    for _ in range(2):
        await _timeout_restore(rig)
        rig.change(90)
        rig.change(37.5)
        assert rig.faults[-1] == ("volume_restore_failed", False)
        assert not rig.listeners
    assert [row[2]["data"]["volume"] for row in rig.sends] == [0.9, 0.375] * 2


@pytest.mark.parametrize("reason", ["manual", "route", "time"])
async def test_late_volume_observation_ends_without_false_recovery(rig, reason, monkeypatch):
    if reason == "time":
        monkeypatch.setattr(rig.mod, "_LATE_RESTORE", 0.01)
    await _timeout_restore(rig)
    if reason == "manual":
        rig.change(50)
    elif reason == "route":
        rig.states[rig.route].state = "Headphones"
        rig.change(37.5)
    else:
        await asyncio.sleep(0.03)
    assert not rig.listeners
    rig.change(37.5)
    assert rig.faults[-1] == ("volume_restore_failed", True)
    assert len(rig.sends) == 2


async def test_new_request_retires_late_observer_even_if_the_previous_event_is_queued(rig):
    await _timeout_restore(rig)
    old_event = rig.listeners[rig.sensor]
    rig.states[rig.sensor].state = "37.5"
    assert await rig.act("start")
    old_event(None)
    assert ("volume_restore_failed", False) not in rig.faults
    rig.change(90)
    await rig.act("stop")
    rig.change(37.5)
    assert rig.faults[-1] == ("volume_restore_failed", False)
    assert len(rig.sends) == 4 and not rig.listeners
