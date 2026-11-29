"""The robot's dock actions and its own Forstyr ikke, for the PodView panel.

Dock actions (empty the dust bin, wash the mop, dry the mop) are HA's own: the Roborock integration (HA 2026.11)
makes one switch per action on the dock device, only when the dock supports it (``RoborockDockSwitch``), and the
switch is on while the dock does it. Turning it on starts the action, off stops it. Where HA has no such switch the
panel offers nothing: the switch is the only sign that the dock can, so no ``vacuum.send_command`` is guessed.
The rules are the add-on's dock rules (podview_dock_control.py): one action at a time, a start only while the robot
is docked and the dock reports no error, a running action can be stopped. Sent once, never retried; an answer that
does not arrive is "unknown", never "rejected"; the switch turning is the proof.

Forstyr ikke is the robot's switch and its two times (HA's ``dnd_switch``, ``dnd_start_time``, ``dnd_end_time``),
each set from the value the user saw, the window in the order start then end. Nothing is sent that already holds.
"""

from __future__ import annotations

import asyncio
import re

from . import robot_control

# Canvas order (A-Robot »Basen«): Tøm støvbeholder, Vask moppe, Tør moppe.
ROLES = {"empty": "dust_emptying", "wash": "mop_washing", "dry": "mop_drying"}
OPERATIONS = tuple(f"{role}_{verb}" for role in ROLES for verb in ("start", "stop"))
NO_ERROR = frozenset({"ok", "none", "no_error", "0"})
DND = {"enabled": "dnd_switch", "start": "dnd_start_time", "end": "dnd_end_time"}
SEND_SECONDS = 8
_CLOCK = re.compile(r"([01]\d|2[0-3]):[0-5]\d:[0-5]\d\Z")


def _reply(outcome: str, reason: str | None = None, **extra) -> dict:
    return {"outcome": outcome, **({"reason": reason} if reason else {}), **extra}


def _robot(hass, entity_id: str) -> dict | None:
    return next(
        (r for r in robot_control.discover(hass) if r["entity"].entity_id == entity_id), None
    )


async def _send(hass, domain, service, data, context) -> None:
    async with asyncio.timeout(SEND_SECONDS):
        await hass.services.async_call(domain, service, data, blocking=True, context=context)


# ---- Dock actions --------------------------------------------------------------------------------


def dock_switches(hass, robot) -> dict[str, tuple[str, str | None]]:
    """role -> (switch entity, its state now) for the dock actions HA has for this robot."""
    found = {}
    for role, key in ROLES.items():
        entity_id = robot.get("controls", {}).get(key)
        if entity_id:
            state = hass.states.get(entity_id)
            found[role] = (entity_id, state.state if state is not None else None)
    return found


def dock_error(hass, robot) -> str | None:
    """The dock's reported error state; None when HA has no dock error sensor for it."""
    entity_id = robot["fields"].get("dock_error")
    if not entity_id:
        return None
    state = hass.states.get(entity_id)
    return state.state if state is not None else "unavailable"


def dock_operations(state, switches: dict, error) -> list[str]:
    """What the dock may do now: stop what runs, or start one action at rest in the dock without an error."""
    if state not in robot_control.OBSERVABLE:
        return []
    running = [role for role in ROLES if switches.get(role) == "on"]
    if running:
        return [f"{role}_stop" for role in running]
    if state != "docked" or (error is not None and error not in NO_ERROR):
        return []
    return [f"{role}_start" for role in ROLES if switches.get(role) == "off"]


def dock_read(hass, robot) -> dict:
    switches = dock_switches(hass, robot)
    vacuum = hass.states.get(robot["entity"].entity_id)
    states = {role: value for role, (_, value) in switches.items()}
    return {
        "dock": [{"key": role, "entityId": entity_id} for role, (entity_id, _) in switches.items()],
        "dockActions": dock_operations(
            vacuum.state if vacuum is not None else None, states, dock_error(hass, robot)
        ),
    }


async def dock_command(hass, request: dict, context=None) -> dict:
    """podvoice.robot_dock: one dock action from the robot state the user saw, sent once."""
    entity_id, operation = request["entity_id"], request["operation"]
    robot = _robot(hass, entity_id)
    vacuum = hass.states.get(entity_id)
    if robot is None or vacuum is None:
        return _reply("rejected", "state_unavailable")
    if vacuum.state != request["expected_state"]:
        return _reply("rejected", "changed_observation")
    role, verb = operation.split("_")
    switches = dock_switches(hass, robot)
    if role not in switches:
        return _reply("rejected", "unsupported_action")
    states = {name: value for name, (_, value) in switches.items()}
    if operation not in dock_operations(vacuum.state, states, dock_error(hass, robot)):
        return _reply("rejected", "unsupported_action")
    try:
        await _send(
            hass,
            "switch",
            "turn_on" if verb == "start" else "turn_off",
            {"entity_id": switches[role][0]},
            context,
        )
    except Exception:
        return _reply("unknown", "no_answer")
    return _reply("accepted")


# ---- Forstyr ikke --------------------------------------------------------------------------------


def _clock(value) -> str | None:
    """HA's time state (»22:00:00«) as »22:00«, or None."""
    return value[:5] if isinstance(value, str) and _CLOCK.fullmatch(value) else None


def dnd_values(hass, robot) -> dict:
    """key -> (entity, the value HA shows now: True/False for the switch, »HH:MM« for the times, else None)."""
    found = {}
    for key, control in DND.items():
        entity_id = robot.get("controls", {}).get(control)
        if not entity_id:
            continue
        state = hass.states.get(entity_id)
        raw = state.state if state is not None else None
        value = {"on": True, "off": False}.get(raw) if key == "enabled" else _clock(raw)
        found[key] = (entity_id, value)
    return found


def dnd_read(hass, robot) -> dict:
    values = dnd_values(hass, robot)
    if "enabled" not in values:
        return {}
    return {"dnd": {key: values[key][0] if key in values else None for key in DND}}


async def dnd_command(hass, request: dict, context=None) -> dict:
    """podvoice.robot_dnd: Forstyr ikke on/off and its window, each from the value the user saw."""
    robot = _robot(hass, request["entity_id"])
    vacuum = hass.states.get(request["entity_id"])
    if robot is None or vacuum is None or vacuum.state not in robot_control.OBSERVABLE:
        return _reply("rejected", "state_unavailable")
    values = dnd_values(hass, robot)
    wanted = [key for key in DND if key in request]
    if not wanted:
        return _reply("rejected", "unsupported_setting")
    for key in wanted:
        if key not in values or values[key][1] is None:
            return _reply("rejected", "unsupported_setting")
        if values[key][1] != request.get(f"expected_{key}"):
            return _reply("rejected", "changed_observation")
    applied = []
    for key in wanted:
        entity_id, current = values[key]
        if current == request[key]:
            continue
        if key == "enabled":
            call = ("switch", "turn_on" if request[key] else "turn_off", {"entity_id": entity_id})
        else:
            call = ("time", "set_value", {"entity_id": entity_id, "time": f"{request[key]}:00"})
        try:
            await _send(hass, *call, context)
        except Exception:
            return _reply("unknown", "no_answer", applied=applied)
        applied.append(key)
    return _reply("accepted", applied=applied)
