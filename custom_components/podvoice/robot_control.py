"""The PodView panel's robot vacuum: its binding, a display read and the transport commands.

The transport is ported from the add-on (podvoice/gatekeeper/podview_vacuum_control.py),
rules unchanged: an action is offered only when the vacuum's own HA feature bits and state
admit it (``transport_actions``), and it is sent only if the vacuum's registry identity,
features and state are still the ones the offer was made from. One send, never retried;
an answer that does not arrive is "unknown", never "rejected".

The household's vacuum is HA's: every enabled vacuum entity in the entity registry.
Telemetry is the Roborock sensors on the vacuum's device (and its dock device), read
with the same field projection as robot_observation_snapshot.
"""

from __future__ import annotations

import asyncio
import logging
import time

from . import robot_observation_snapshot as observation
from . import robot_snapshot
from .ha_features import features as _features
from .registries import device_entries

_LOGGER = logging.getLogger(__name__)

# action -> (VacuumEntityFeature bit, vacuum service), exactly the add-on's table.
SERVICES = {
    "resume": (8192, "start"),
    "pause": (4, "pause"),
    "stop": (8, "stop"),
    "return": (16, "return_to_base"),
}
STATES = {
    "resume": {"paused"},
    "pause": {"cleaning"},
    "stop": {"cleaning", "paused", "returning"},
    "return": {"cleaning", "paused", "idle"},
}
OBSERVABLE = {"cleaning", "paused", "returning", "idle", "docked"}
SEND_SECONDS = 8
# The fields the panel shows (the old Robot screen's facts and issues).
SHOWN = (
    "battery",
    "current_room",
    "cleaning_area",
    "cleaning_time",
    "clean_percent",
    "status",
    "vacuum_error",
    "dock_error",
    "last_clean_end",
    "battery_charging",
    "water_shortage",
    "dirty_box_full",
    "clean_box_empty",
    # A-Robot's »Vedligehold« (the robot's own consumable counters) and »Seneste hændelser«.
    "main_brush_time_left",
    "side_brush_time_left",
    "filter_time_left",
    "sensor_time_left",
    "cleaning_brush_time_left",
    "strainer_time_left",
    "last_clean_start",
)
# The robot's own controls the panel sets: the dock's actions (HA 2026.11's Roborock dock switches, made only when
# the dock supports the action) and Forstyr ikke (the robot's switch and its two times).
CONTROLS = {
    "dust_emptying": "switch",
    "mop_washing": "switch",
    "mop_drying": "switch",
    "dnd_switch": "switch",
    "dnd_start_time": "time",
    "dnd_end_time": "time",
}


def transport_actions(state, features) -> list[str]:
    """Readonly capabilities from this same HA state's actual feature bits."""
    features = _features(features)
    if features is None or not 0 <= features <= 2**31:
        return []
    return [
        action
        for action, (feature, _) in SERVICES.items()
        if features & feature and state in STATES[action]
    ]


def _registries(hass):
    from homeassistant.helpers import device_registry, entity_registry

    return device_registry.async_get(hass), entity_registry.async_get(hass)


def _family(devices, device) -> set:
    """The robot's device and its dock: connected via the robot, or (HA 2026.11, no via link) the Roborock dock
    device HA names after the robot's own identifier (``<duid>_dock``)."""
    family = {device.id}
    docks = {
        (domain, f"{value}_dock")
        for domain, value in (getattr(device, "identifiers", None) or ())
        if isinstance(value, str)
    }
    for other in device_entries(devices):
        if other.via_device_id == device.id or docks & set(
            getattr(other, "identifiers", None) or ()
        ):
            family.add(other.id)
    return family


def _match(rows, row, family, key, domain) -> str | None:
    """The one enabled entity of the robot's platform, on its device or dock, with this translation key."""
    matches = [
        item.entity_id
        for item in rows
        if item.device_id in family
        and item.disabled_by is None
        and item.platform == row.platform
        and item.translation_key == key
        and item.entity_id.startswith(domain + ".")
    ]
    return matches[0] if len(matches) == 1 else None


def discover(hass, registries=None) -> list[dict]:
    """Each enabled vacuum entity HA has registered, with its device and dock entities."""
    devices, entities = registries or _registries(hass)
    rows = list(entities.entities.values())
    robots = []
    for row in sorted(rows, key=lambda item: item.entity_id):
        if not row.entity_id.startswith("vacuum.") or row.disabled_by is not None:
            continue
        device = devices.async_get(row.device_id) if row.device_id else None
        family = {row.device_id} if row.device_id else set()
        if device is not None:
            family |= _family(devices, device)
        fields = {}
        for key in SHOWN:
            found = _match(rows, row, family, key, observation.FIELDS[key][0])
            if found:
                fields[key] = found
        controls = {}
        for key, domain in CONTROLS.items():
            found = _match(rows, row, family, key, domain)
            if found:
                controls[key] = found
        robots.append(
            {
                "entity": row,
                "device": device,
                "fields": fields,
                "controls": controls,
            }
        )
    return robots


def _identity(row, device) -> tuple:
    return (
        row.entity_id,
        row.id,
        row.unique_id,
        row.platform,
        row.config_entry_id,
        row.device_id,
        getattr(device, "id", None),
    )


def _job(hass, robot) -> dict | None:
    """The Roborock cache's active job (all rooms / selected rooms, repeat), when it has one."""
    row, device = robot["entity"], robot["device"]
    if row.platform != "roborock" or device is None:
        return None
    request = {
        "entity_id": row.entity_id,
        "config_entry_id": row.config_entry_id,
        "device_id": row.device_id,
        "unique_id": row.unique_id,
        "model": device.model,
    }
    try:
        from homeassistant.helpers import device_registry, entity_registry

        job = robot_snapshot._read(
            hass,
            entity_registry.async_get(hass),
            device_registry.async_get(hass),
            request,
            time.time(),
        )
    except (AttributeError, KeyError, TypeError, ValueError, ImportError):
        return None
    return {key: job[key] for key in ("scope", "segmentIds", "roomIds", "repeat", "observedAt")}


STALE_SECONDS = 300


def _reported_at(state) -> float | None:
    """The vacuum entity's own last report: HA's last_reported, else last_updated."""
    stamps = []
    for name in ("last_reported", "last_updated"):
        try:
            stamps.append(getattr(state, name).timestamp())
        except (AttributeError, TypeError, ValueError, OverflowError):
            continue
    return max(stamps) if stamps else None


def read(hass, robot) -> dict:
    """What HA shows of one robot now; never a device poll."""
    row, device = robot["entity"], robot["device"]
    state = hass.states.get(row.entity_id)
    now = time.time()
    attrs = state.attributes if state is not None else {}
    features = attrs.get("supported_features")
    # The robot reports now while HA has the vacuum available and its own entity was reported within 5 minutes
    # (Roborock writes it on every poll, also unchanged): then a sensor HA has a value for is current even when
    # that value has not changed for hours (a docked, charged robot). A sensor's own age never decides it.
    reported = _reported_at(state)
    alive = (
        state is not None
        and state.state not in {"unavailable", "unknown"}
        and reported is not None
        and now - reported <= STALE_SECONDS
    )
    telemetry = []
    for key, entity_id in robot["fields"].items():
        sensor = hass.states.get(entity_id)
        value = observation.field_value(key, entity_id, sensor.as_dict(), now) if sensor else None
        if value is not None:
            telemetry.append(
                {**{k: value[k] for k in ("key", "value", "unit", "updatedAt")}, "stale": not alive}
            )
    name = (
        attrs.get("friendly_name")
        or (device.name_by_user or device.name if device is not None else None)
        or row.entity_id
    )
    result = {
        "entityId": row.entity_id,
        "name": str(name)[:120],
        "state": state.state if state is not None else "unavailable",
        "observedAt": state.last_updated.timestamp() if state is not None else None,
        "reportedAt": reported,
        "supportedFeatures": _features(features),
        "actions": transport_actions(state.state if state else None, features),
        "telemetry": telemetry,
    }
    from . import robot_base  # robot_base reads robots through this module.

    result.update(robot_base.dock_read(hass, robot))
    result.update(robot_base.dnd_read(hass, robot))
    job = _job(hass, robot)
    if job is not None:
        result["job"] = job
    return result


def panel_state(hass) -> dict:
    return {"schema": "podvoice.robot_panel.v1", "robots": [read(hass, r) for r in discover(hass)]}


def _observe(hass, entity_id: str) -> dict:
    """The add-on's VacuumTransport._observe: identity, features and state, or ValueError."""
    robot = next((r for r in discover(hass) if r["entity"].entity_id == entity_id), None)
    if robot is None:
        raise ValueError("unknown vacuum")
    row = robot["entity"]
    if not isinstance(row.unique_id, str) or not row.unique_id:
        raise ValueError("missing registry identity")
    state = hass.states.get(entity_id)
    features = _features(state.attributes.get("supported_features")) if state is not None else None
    if (
        state is None
        or features is None
        or not 0 <= features <= 2**31
        or state.state not in OBSERVABLE
    ):
        raise ValueError("unavailable state")
    return {
        "identity": _identity(row, robot["device"]),
        "features": features,
        "state": state.state,
    }


async def command(hass, request: dict, context=None) -> dict:
    """podvoice.robot_command: one transport action from the state the user saw.

    The offer is the user's own read: expected_state and expected_features. It is sent
    only if HA still shows exactly that, and the action is still admitted by it.
    """
    result = await _command(hass, request, context)
    detail = result.pop("detail", None)  # for the log only, never in the answer
    if result["outcome"] != "accepted":
        # One line in HA's log for every refusal or unknown answer: the action and why.
        _LOGGER.info(
            "Robot command %s on %s %s: %s%s",
            request.get("action"),
            request.get("entity_id"),
            "refused" if result["outcome"] == "rejected" else "outcome unknown",
            result.get("reason"),
            f" ({detail})" if detail else "",
        )
    return result


async def _command(hass, request: dict, context=None) -> dict:
    entity_id, action = request["entity_id"], request["action"]
    try:
        offered = _observe(hass, entity_id)
    except (ValueError, AttributeError, TypeError) as error:
        return {"outcome": "rejected", "reason": "state_unavailable", "detail": str(error)}
    if (
        offered["state"] != request["expected_state"]
        or offered["features"] != request["expected_features"]
    ):
        return {"outcome": "rejected", "reason": "changed_observation"}
    if action not in transport_actions(offered["state"], offered["features"]):
        return {"outcome": "rejected", "reason": "unsupported_action"}
    sent = False
    try:
        async with asyncio.timeout(SEND_SECONDS):
            # Re-observed at the last boundary; no await between this check and the send.
            if _observe(hass, entity_id) != offered:
                return {"outcome": "rejected", "reason": "changed_observation"}
            sent = True
            await hass.services.async_call(
                "vacuum",
                SERVICES[action][1],
                {"entity_id": entity_id},
                blocking=True,
                context=context,
            )
        return {"outcome": "accepted"}
    except Exception:
        return {"outcome": "unknown" if sent else "rejected", "reason": "no_answer"}
