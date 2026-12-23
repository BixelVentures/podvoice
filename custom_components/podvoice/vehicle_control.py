"""The PodView panel's car: its Tesla Fleet binding, a display read and explicit commands.

Ported from the add-on (podvoice/gatekeeper/podview_vehicle_control.py and the vehicle
risk rows of podview_continuity.py); the rules are the add-on's, unchanged:

- An action is offered only for a bound Tesla Fleet role whose HA state admits it
  (climate-dependent controls need climate on or unknown; lock/climate/defrost/seat/trunk
  state and capability checks are the add-on's ``VehicleControl._read``).
- Unlock, the rear trunk and turning the climate on need a confirmation step (``CONFIRM``),
  and so does any action whose access or trunk effects meet an earlier unresolved request in
  another direction (``requiresOverride``). Lock always goes at once, even after an unresolved
  unlock: it is the securing direction (the owner's ruling, 2 Dec). So do the reversible,
  low-risk climate controls once the climate is on: off, the temperature, the seats and
  defrost (the owner's rulings, 2026-11-25). A newer climate wish simply supersedes an older
  one, so an earlier unresolved climate request is still recorded and reported but asks for
  no override.
  The integration issues a single-use confirmation token that
  expires after 15 s and is bound to the user, the car, the action, its arguments, the
  risk revision and the registry identity.
- Nothing here wakes the car by itself (the owner's ruling, 29 Nov: the panel reflects what Tesla
  Fleet knows, on its own polling). Only a command the user sends may wake it, as Tesla Fleet's own
  services do.
- The rear trunk whose state is unknown (Tesla Fleet has no ``rt`` from the car: asleep, offline, or after a
  reload, when its cover renders open) is never actuated blind (Tesla Fleet's actuation toggles). The user's
  confirmed »Åbn« (or »Luk«) is the tap that may wake the car: a car that is not online is woken with Tesla
  Fleet's own wake button, its coordinator reads it once, and a trunk the fresh read shows in the other state is
  moved; one already as wished is left as it is (nothing sent), and one still unknown is refused before
  anything reaches the trunk.
- Each send is reserved durably (HA Store) before it leaves, and settled after: an
  accepted or unknown send leaves its effects unresolved; a send that never left leaves
  nothing. A reservation found at startup is settled as unknown.
- An unresolved family is resolved as soon as the car itself reports that family's Tesla block
  (the coordinator's own timestamp, newer than the send was settled: HA's optimistic entity write
  is not a report), or ``RESOLVE_SECONDS`` after the send, whichever comes first. Only a request
  that is still genuinely unconfirmed asks for an override.

The HA ACK is never physical proof. Nothing is retried or resent.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import re
import secrets
import time
from dataclasses import dataclass, field

from . import vehicle_snapshot as snapshot
from .ha_features import features as _features
from .registries import device_entries

_LOGGER = logging.getLogger(__name__)

ROLES = {
    "lock": ("lock", "vehicle_state_locked"),
    "climate": ("climate", "driver_temp"),
    "defrost": ("switch", "climate_state_defrost_mode"),
    "driverSeat": ("select", "climate_state_seat_heater_left"),
    "passengerSeat": ("select", "climate_state_seat_heater_right"),
    "trunk": ("cover", "vehicle_state_rt"),
}
# The panel's read roles: vehicle_snapshot's, plus the gear (Tesla Fleet registers it disabled; optional: without it
# the panel never says »Kører«).
PANEL_ROLES = {
    **snapshot.ROLES,
    "shiftState": ("sensor", "drive_state_shift_state"),
    # Tesla Fleet's wake button: pressed only in the user's confirmed send of an unknown trunk.
    "wake": ("button", "wake"),
}
# Control role -> the read role vehicle_snapshot uses for the same entity.
READ_ROLE = {"lock": "locked"}
ACTIONS = {
    "lock": ("lock", "lock", "lock", "access", "locked"),
    "unlock": ("lock", "lock", "unlock", "access", "unlocked"),
    "climateOn": ("climate", "climate", "turn_on", "climate", "on"),
    "climateOff": ("climate", "climate", "turn_off", "climate", "off"),
    "temperature": ("climate", "climate", "set_temperature", "temperature", "value"),
    "defrostOn": ("defrost", "switch", "turn_on", "defrost", "on"),
    "defrostOff": ("defrost", "switch", "turn_off", "defrost", "off"),
    "driverSeatHeat": ("driverSeat", "select", "select_option", "driverSeat", "value"),
    "passengerSeatHeat": ("passengerSeat", "select", "select_option", "passengerSeat", "value"),
    "rearTrunkToggle": ("trunk", "cover", "toggle", "trunk", "actuate"),
}
CONFIRM = frozenset({"unlock", "rearTrunkToggle", "climateOn"})
# The effect families whose earlier unresolved request in another direction asks for an override.
GUARDED = frozenset({"access", "trunk"})
CLIMATE_DEPENDENT = frozenset(
    {"temperature", "defrostOn", "defrostOff", "driverSeatHeat", "passengerSeatHeat"}
)
VEHICLE_ERRORS = frozenset(
    {"access_denied", "missing_scope", "wake_failed", "no_response", "rate_limited", "refused"}
)
LABELS = {
    "lock": "Lås bilen",
    "unlock": "Lås op",
    "climateOn": "Tænd klima",
    "climateOff": "Sluk klima",
    "temperature": "Indstil temperatur",
    "defrostOn": "Tænd afrimning",
    "defrostOff": "Sluk afrimning",
    "driverSeatHeat": "Indstil førersæde",
    "passengerSeatHeat": "Indstil passagersæde",
}
OFFER_SECONDS = 15
SEND_SECONDS = 50  # Room for HA to wake a sleeping car (the add-on's 45 s plus margin).
MAX_OFFERS = 64
# An unconfirmed send counts as unresolved for at most its send window plus a margin (then any late effect has
# landed or never will): about two minutes.
RESOLVE_SECONDS = SEND_SECONDS + 70
# The Tesla block whose report from the car resolves an effect family.
FAMILY_BLOCK = {"access": "vehicle_state", "trunk": "vehicle_state"}
EFFECTS = {
    "access": {"locked", "unlocked"},
    "climate": {"on", "off"},
    "defrost": {"on", "off"},
    "driverSeat": {"off", "low", "medium", "high"},
    "passengerSeat": {"off", "low", "medium", "high"},
    "temperature": {str(i / 2) for i in range(101)},
    "trunk": {"actuate"},
}
_ID = re.compile(r"[A-Za-z0-9_-]{1,128}\Z")


def label(action: str, args: dict) -> str:
    if action == "rearTrunkToggle":
        return "Åbn bagagerum" if args.get("direction") == "open" else "Luk bagagerum"
    return LABELS[action]


def vehicle_error_code(status: int, message: str) -> str | None:
    """The add-on's closed code for an explicit HA service error; the text is never kept."""
    message = message.lower() if isinstance(message, str) else ""
    if status in (401, 403):
        return "access_denied"
    if message == "command was unsuccessful: low_power_mode_low_soc":
        return "low_power_mode_low_soc"
    if message == "command failed: the vehicle is not 'online'.":
        return "vehicle_offline"
    if "scope" in message:
        return "missing_scope"
    if "wake up" in message:
        return "wake_failed"
    if status == 429 or "rate limit" in message or "too many" in message:
        return "rate_limited"
    if "no response" in message or "timeout" in message or "timed out" in message:
        return "no_response"
    # Only a refusal before any effect (4xx) is the car's »no«; an integration error is an unknown outcome, never
    # said as refused (the owner, 6 Dec: »Udfald ukendt · Bilen afviste kommandoen« on a car that had locked).
    return "refused" if status < 500 else None


def device_key(config_entry_id: str, device_id: str) -> str:
    """The add-on's stable risk key: no VIN stored."""
    if not all(isinstance(v, str) and _ID.fullmatch(v) for v in (config_entry_id, device_id)):
        raise ValueError("invalid vehicle identity")
    return hashlib.sha256(
        json.dumps([config_entry_id, device_id], separators=(",", ":")).encode()
    ).hexdigest()


def effects_valid(effects) -> bool:
    return (
        isinstance(effects, list)
        and 1 <= len(effects) <= 3
        and all(
            isinstance(e, list) and len(e) == 2 and e[0] in EFFECTS and e[1] in EFFECTS[e[0]]
            for e in effects
        )
        and len({tuple(e) for e in effects}) == len(effects)
    )


def opposite(unresolved: dict, effects: list) -> bool:
    """An earlier unresolved access request in another direction, or any earlier trunk actuation.

    Climate effects never count: a newer climate wish supersedes the older one (reversible). Locking never
    counts either: it is the securing direction, and a lock never asks (the owner's ruling, 2 Dec).
    """
    return any(
        family in GUARDED
        and [family, desired] != ["access", "locked"]
        and (
            set(unresolved.get(family, [])) - {desired}
            or (family == "trunk" and unresolved.get(family))
        )
        for family, desired in effects
    )


# ---- Binding: the household's Tesla Fleet cars, from HA's registries ---------------------------


@dataclass(frozen=True)
class Vehicle:
    config_entry_id: str
    device_id: str
    name: str
    # vehicle_snapshot read roles -> entity ids (all present, enabled, translation-key exact).
    entities: dict = field(hash=False, compare=False)
    vehicle: object = field(hash=False, compare=False)

    @property
    def controls(self) -> dict:
        return {
            role: self.entities[READ_ROLE.get(role, role)]
            for role in ROLES
            if READ_ROLE.get(role, role) in self.entities
        }


def _registries(hass):
    from homeassistant.helpers import device_registry, entity_registry

    return device_registry.async_get(hass), entity_registry.async_get(hass)


def _loaded(entry) -> bool:
    return getattr(getattr(entry, "state", None), "value", None) == "loaded"


def discover(hass, registries=None) -> list[Vehicle]:
    """Each enabled Tesla Fleet car device with the roles HA registered for it."""
    devices, entities = registries or _registries(hass)
    found = []
    for entry in hass.config_entries.async_entries("tesla_fleet"):
        runtime = getattr(entry, "runtime_data", None)
        if not _loaded(entry) or runtime is None:
            continue
        rows = [row for row in entities.entities.values() if row.config_entry_id == entry.entry_id]
        for device in device_entries(devices):
            if (
                device.disabled_by is not None
                or entry.entry_id not in snapshot._device_entry_ids(device)
                or not _ID.fullmatch(device.id)
            ):
                continue
            cars = [
                car
                for car in getattr(runtime, "vehicles", [])
                if ("tesla_fleet", getattr(car, "vin", None)) in device.identifiers
            ]
            if len(cars) != 1:
                continue
            roles = {}
            for role, (domain, key) in PANEL_ROLES.items():
                matches = [
                    row.entity_id
                    for row in rows
                    if row.device_id == device.id
                    and row.platform == "tesla_fleet"
                    and row.disabled_by is None
                    and row.translation_key == key
                    and row.entity_id.startswith(domain + ".")
                ]
                if len(matches) == 1:
                    roles[role] = matches[0]
            if roles:
                found.append(
                    Vehicle(
                        entry.entry_id,
                        device.id,
                        (device.name_by_user or device.name or "Bil")[:120],
                        roles,
                        cars[0],
                    )
                )
    return sorted(found, key=lambda car: (car.name, car.device_id))


# ---- Display read --------------------------------------------------------------------------------


# The car's sensors HA reports as plain states (Tesla Fleet's enum values) -> the read's field and value.
_SENSOR_FIELDS = (
    (
        "charging",
        "charging.status",
        {
            "starting": "starting",
            "charging": "charging",
            "stopped": "stopped",
            "no_power": "stopped",
            "complete": "complete",
            "disconnected": "disconnected",
        },
    ),
    ("shiftState", "shiftState", {"p": "p", "d": "d", "r": "r", "n": "n"}),
)
_NOT_REPORTED = frozenset({"unknown", "unavailable", ""})


def _changed(state, now: float) -> float | None:
    try:
        stamp = state.last_changed.timestamp()
    except (AttributeError, TypeError, ValueError, OverflowError):
        return None
    return stamp if snapshot._number(stamp, 1, now) else None


def _sensor_fields(states, entities, coordinator_fields, now: float) -> dict:
    """The battery, the charge cable and the gear as HA's sensors show them now, for a field the coordinator
    has no value for (after a restart or reload while the car is away its sensors restore their last value)."""
    fields = {}
    eid = entities.get("batteryPercent")
    state = states.get(eid) if eid else None
    stamp = _changed(state, now) if state is not None else None
    try:
        value = float(state.state)
    except (AttributeError, TypeError, ValueError):
        value = math.nan
    if (
        stamp is not None
        and "batteryPercent" not in coordinator_fields
        and snapshot._number(value, 0, 100)
    ):
        fields["batteryPercent"] = {"value": value, "observedAt": stamp}
    for role, path, values in _SENSOR_FIELDS:
        eid = entities.get(role)
        state = states.get(eid) if eid else None
        stamp = _changed(state, now) if state is not None else None
        value = values.get(getattr(state, "state", None))
        if stamp is not None and value is not None and path not in coordinator_fields:
            fields[path] = {"value": value, "observedAt": stamp}
    return fields


def _live_reports(states, entities, path: str) -> bool:
    """HA's entity for the field shows a value now (not unknown/unavailable): then HA's live state is the truth,
    and a recorded value never stands in for it (Tesla Fleet's rear cover shows a missing rt as »open«, which the
    read does not take as a fact: such a trunk is unknown, not the recorder's last row)."""
    role = LAST_KNOWN_ROLES.get(path)
    eid = entities.get(role) if role else None
    state = states.get(eid) if eid else None
    value = getattr(state, "state", None)
    if path == "trunk" and value == "open":
        # Only asked for a trunk the read has no fact for: HA's »open« is then the cover's render of a missing rt.
        return False
    if path == "climate.targetTemperatureC":
        target = getattr(state, "attributes", {}).get("temperature") if state is not None else None
        return value not in _NOT_REPORTED and snapshot._number(target, 0, 50)
    return state is not None and value not in _NOT_REPORTED


def _ha_fields(states, entities, coordinator_fields) -> dict:
    """HA-side observations: lock/trunk/climate changes, the battery/charge/gear sensors, defrost and the cabin."""
    fields = snapshot._ha_discrete_fields(states, entities, coordinator_fields)
    now = time.time()
    fields.update(_sensor_fields(states, entities, coordinator_fields, now))
    eid = entities.get("defrost")
    state = states.get(eid) if eid else None
    try:
        stamp = state.last_reported.timestamp()
        if state.state in {"on", "off"} and snapshot._number(stamp, now - snapshot.TTL, now):
            fields["climate.defrost"] = {"value": state.state == "on", "observedAt": stamp}
    except (AttributeError, TypeError, ValueError, OverflowError):
        pass
    eid = entities.get("temperatureC")
    state = states.get(eid) if eid else None
    try:
        stamp = state.last_reported.timestamp()
        unit = state.attributes.get("unit_of_measurement")
        value = float(state.state) if isinstance(state.state, str) else math.nan
        if unit == "°F":
            value = (value - 32) * 5 / 9
        if unit in {"°C", "°F"} and snapshot._number(value, -50, 70):
            if snapshot._number(stamp, 1, now):
                fields["climate.temperatureC"] = {"value": value, "observedAt": stamp}
    except (AttributeError, TypeError, ValueError, OverflowError):
        pass
    return fields


# The open car (unlocked, the trunk open) is the panel's alarm, its amber dot. A recorded row stands
# in only for a field the car has not reported since HA started (else the coordinator or the live
# entity would have it), and Tesla Fleet writes rows of its own at an HA start or reload while the car is
# away (Green, 3 Dec 08.22: trunk and frunk »open« for a closed car, the lock unknown). An alarm is
# said only from what the car reports to this HA, never from the recorder: such a field stays
# unknown (»Ikke meldt«). A recorded locked or closed value still stands in, stale (the owner,
# 30 Nov: a closed trunk is not »no value«).
RECORDED_ALARMS = {"locked": False, "trunk": "open"}


def _recorded_alarm(path: str, row) -> bool:
    if path not in RECORDED_ALARMS or not isinstance(row, dict):
        return False
    alarm, value = RECORDED_ALARMS[path], row.get("value")
    return type(value) is type(alarm) and value == alarm


def read(
    hass, car: Vehicle, risk: dict | None, recorded: dict | None = None, since: float | None = None
) -> dict:
    """What the car last reported, each field with its own timestamp; no cloud read, no wake.

    `recorded` is HA's recorder's last known value per field (last_known): it fills only a field the car has no
    value for and HA's entity does not report now (after an HA restart while the car sleeps, its entities are
    unknown until it reports again), with the time it was recorded, so the row reads as stale (the canvas's
    »sidstkendt«), never as current. `since` is when HA's recorder saw the car's status turn to what it is now
    (status_since): an asleep or offline car is dated by it, and none of its values is stamped later than that,
    since the car reported nothing after it (HA's own restored or re-rendered states are newer, not the car's)."""
    coordinator = getattr(car.vehicle, "coordinator", None)
    data, stamps = snapshot._project_coordinator(coordinator, car.entities)
    fields = snapshot._flatten_vehicle(data, stamps)
    states = hass.states
    snapshot._merge_fields(fields, _ha_fields(states, car.entities, fields))
    for path, row in (recorded or {}).items():
        if path in fields or _live_reports(states, car.entities, path):
            continue
        if not _recorded_alarm(path, row):
            fields[path] = row
    connection = snapshot._connection(hass, coordinator, car.entities) if coordinator else None
    if connection is not None and connection["state"] != "online":
        dated = [at for at in (connection["since"], since) if snapshot._number(at, 1, time.time())]
        connection["since"] = min(dated) if dated else None
        if connection["since"] is not None:
            for path, row in fields.items():
                if row["observedAt"] > connection["since"]:
                    fields[path] = {**row, "observedAt": connection["since"]}
    eta = snapshot._charging_eta(coordinator, car.entities, fields, [], time.time())
    if eta is not None:
        fields["charging.endsAt"] = eta
    result = {
        "deviceId": car.device_id,
        "name": car.name,
        "entities": dict(car.entities),
        "controls": sorted(action for action, row in ACTIONS.items() if row[0] in car.controls),
        "status": "unavailable",
        "observedAt": None,
        "fieldObservedAt": {path: row["observedAt"] for path, row in fields.items()},
        # The car's own report time per Tesla block (the coordinator's timestamps). HA's entity changes are not in
        # it: Tesla Fleet writes a command's wished state optimistically, so only a newer report proves the effect.
        "reportedAt": {
            block: stamp
            for block, stamp in stamps.items()
            if snapshot._number(stamp, 1, time.time() + 60)
        },
        "data": None,
        "risk": risk,
    }
    status = states.get(car.entities.get("status", ""))
    if getattr(status, "state", None) == "unavailable":
        # HA's own link to the car is down (Tesla Fleet's status sensor unavailable): no command can reach it.
        # Unknown after an HA restart is not this: the car has not reported since, and a tap may still wake it.
        connection = {"state": "unavailable", "since": None}
    if connection is not None:
        result["connection"] = connection
    assembled, block_stamps = snapshot._assemble_vehicle(fields)
    if assembled and block_stamps:
        observed = min(block_stamps.values())
        result.update(
            data=assembled,
            observedAt=observed,
            status="observed" if time.time() - observed <= snapshot.TTL else "stale",
        )
    model = model_name(hass, car)
    if model is not None:
        result["modelName"] = model
    climate = states.get(car.controls.get("climate", ""))
    if climate is not None and isinstance(climate.attributes, dict):
        attrs = climate.attributes
        lo, hi = attrs.get("min_temp"), attrs.get("max_temp")
        if all(snapshot._number(v, 0, 50) for v in (lo, hi)) and lo <= hi:
            result["temperatureRange"] = {"min": lo, "max": hi, "step": 0.5}
    return result


def model_name(hass, car: Vehicle) -> str | None:
    """Only the exact HA device's model (podview_vehicle.device_model_name), never its name."""
    devices, _ = _registries(hass)
    device = devices.async_get(car.device_id)
    model = getattr(device, "model", None)
    if (
        not isinstance(model, str)
        or not 1 <= len(model) <= 80
        or model != model.strip()
        or model.casefold() in {"unknown", "unavailable"}
        or any(ord(char) < 32 or ord(char) == 127 for char in model)
    ):
        return None
    return model


# The car's own HA entities whose recorded changes are its recent events (»Seneste hændelser«).
HISTORY_ROLES = {
    "locked": {"locked", "unlocked"},
    "trunk": {"open", "closed"},
    "climate": {"off", "heat_cool"},
    "charging": {"starting", "charging", "stopped", "complete", "disconnected"},
}
HISTORY_SECONDS = 24 * 3600
HISTORY_ITEMS = 20
# The most a page of »Seneste hændelser« may ask for (the panel reads 5 more at a time).
HISTORY_MAX = 50


# Tesla Fleet writes the car's entities anew at an HA start and at its entry's (re)load. While the car is away its
# coordinator then has no vehicle data, so the lock/trunk/climate rows of that moment are no observation (the rear
# cover renders a null rt as »open«, 29 Nov 10.48 and 11.26). Such a row counts as unknown, never as an event.
RELOAD_SECONDS = 60
# The car's rows of one (re)load are written within milliseconds of each other, in no fixed order.
SAME_MOMENT_SECONDS = 2
RELOAD_ROLES = ("locked", "trunk", "climate")


def _row_at(row) -> float | None:
    try:
        return row.last_changed.timestamp()
    except (AttributeError, TypeError, ValueError, OverflowError):
        return None


def load_moments(changes: dict, entities: dict, starts=()) -> list[float]:
    """When HA started (the recorder's runs) or the car's entities were made anew (a row unknown/unavailable)."""
    moments = [at for at in starts if isinstance(at, int | float)]
    for role, eid in entities.items():
        rows = changes.get(eid) if role in HISTORY_ROLES or role == "status" else None
        for row in rows if isinstance(rows, list) else []:
            at = _row_at(row)
            if at is not None and getattr(row, "state", None) in ("unknown", "unavailable"):
                moments.append(at)
    return sorted(moments)


def _status_at(rows, at: float):
    status = None
    for row in rows if isinstance(rows, list) else []:
        stamp = _row_at(row)
        if stamp is not None and stamp <= at + SAME_MOMENT_SECONDS:
            status = getattr(row, "state", None)
    return status


def reload_artefact(at: float, status_rows, moments: list[float]) -> bool:
    """A row written within a minute of a (re)load while HA's status sensor did not say online."""
    if _status_at(status_rows, at) == "on":
        return False
    return any(-SAME_MOMENT_SECONDS <= at - moment <= RELOAD_SECONDS for moment in moments)


def history_events(changes: dict, entities: dict, now: float, starts=()) -> list[dict]:
    """Recorded state changes -> one event per real change, newest first; nothing guessed.

    `starts`: when HA started (the recorder's runs). A lock/trunk/climate row from a (re)load while the car was
    away (reload_artefact) is no value: it is skipped like unknown, so neither it nor the next row is an event."""
    roles = {eid: role for role, eid in entities.items() if role in HISTORY_ROLES}
    status_rows = changes.get(entities.get("status", ""))
    moments = load_moments(changes, entities, starts)
    events = []
    for eid, rows in changes.items():
        role = roles.get(eid)
        if role is None or not isinstance(rows, list):
            continue
        previous = None
        for row in rows:
            value = getattr(row, "state", None)
            at = _row_at(row)
            if at is None:
                continue
            if value not in HISTORY_ROLES[role] or (
                role in RELOAD_ROLES and reload_artefact(at, status_rows, moments)
            ):
                previous = None
                continue
            if value != previous and previous is not None and now - HISTORY_SECONDS <= at <= now:
                events.append({"at": at, "field": role, "value": value})
            previous = value
    events.sort(key=lambda event: event["at"], reverse=True)
    return events[:HISTORY_MAX]


def recorder_starts(hass, start) -> list[float]:
    """When HA (its recorder) started since `start`; [] when the recorder cannot say. Runs in the executor."""
    from datetime import UTC

    from homeassistant.components.recorder.db_schema import RecorderRuns
    from homeassistant.helpers.recorder import session_scope

    try:
        with session_scope(hass=hass, read_only=True) as session:
            rows = session.query(RecorderRuns.start).filter(RecorderRuns.start >= start).all()
        return [
            (row.start if row.start.tzinfo else row.start.replace(tzinfo=UTC)).timestamp()
            for row in rows
        ]
    except Exception:  # Without the runs only the car's own rows date a (re)load.
        return []


def history_page(events: list[dict], limit: int) -> dict:
    """The newest `limit` events and whether there are more (the panel's »Vis flere«)."""
    return {"status": "observed", "items": events[:limit], "more": len(events) > limit}


async def history(hass, car: Vehicle, limit: int = HISTORY_ITEMS) -> dict:
    """The car's recent events from HA's recorder; unavailable without it, never a car read."""
    if "recorder" not in hass.config.components:
        return {"status": "unavailable", "items": []}
    from datetime import UTC, datetime, timedelta

    from homeassistant.components.recorder import get_instance
    from homeassistant.components.recorder import history as recorded

    ids = [eid for role, eid in car.entities.items() if role in HISTORY_ROLES]
    if not ids:
        return {"status": "observed", "items": [], "more": False}
    # HA's status sensor says whether the car reported at a (re)load (reload_artefact).
    if car.entities.get("status"):
        ids.append(car.entities["status"])
    now = time.time()
    start = datetime.now(UTC) - timedelta(seconds=HISTORY_SECONDS)
    try:
        changes = await get_instance(hass).async_add_executor_job(
            lambda: recorded.get_significant_states(
                hass,
                start,
                entity_ids=ids,
                include_start_time_state=True,
                significant_changes_only=False,
                no_attributes=True,
            )
        )
    except Exception:  # The recorder's own failure is an unavailable history, never a guess.
        return {"status": "unavailable", "items": []}
    starts = await get_instance(hass).async_add_executor_job(recorder_starts, hass, start)
    return history_page(history_events(changes, car.entities, now, starts), limit)


# ---- Last known values: HA's recorder over the last week ---------------------------------------

# The fields the car's own HA entities carry as plain states (the target temperature as the climate's attribute),
# and how a recorded state reads.
LAST_KNOWN_ROLES = {
    "batteryPercent": "batteryPercent",
    "locked": "locked",
    "climate.status": "climate",
    "climate.targetTemperatureC": "climate",
    "climate.defrost": "defrost",
    "climate.driverSeatHeat": "driverSeat",
    "climate.passengerSeatHeat": "passengerSeat",
    "trunk": "trunk",
    "charging.status": "charging",
}
LAST_KNOWN_SECONDS = 7 * 24 * 3600
# The fields a row must have before the recorder is asked (the widget's and the hero's own lines).
LAST_KNOWN_NEEDED = ("batteryPercent", "locked", "climate.status")


def _recorded_value(path: str, row):
    state = getattr(row, "state", None)
    if path == "batteryPercent":
        try:
            return float(state)
        except (TypeError, ValueError):
            return None
    if path == "locked":
        return {"locked": True, "unlocked": False}.get(state)
    if path == "climate.defrost":
        return {"on": True, "off": False}.get(state)
    if path == "climate.targetTemperatureC":
        attributes = getattr(row, "attributes", None)
        target = attributes.get("temperature") if isinstance(attributes, dict) else None
        return target if state not in _NOT_REPORTED and snapshot._number(target, 0, 50) else None
    return state


def last_known_fields(changes: dict, entities: dict, now: float) -> dict:
    """Recorded states -> each field's last valid value and when it was recorded; unknown/unavailable skipped.

    Tesla Fleet's rear cover records a missing rt as »open« at every HA start or Tesla Fleet reload while the car is
    away (Green, 30 Nov 21.15: trunk and frunk »open«, the lock unknown, in the same instant). Such a row is no fact
    (reload_artefact) and is skipped like unknown, so the trunk's last known value is the one before it."""
    status_rows = changes.get(entities.get("status", ""))
    moments = load_moments(changes, entities)
    fields = {}
    for path, role in LAST_KNOWN_ROLES.items():
        rows = changes.get(entities.get(role, ""))
        if not isinstance(rows, list):
            continue
        for row in reversed(rows):
            value = _recorded_value(path, row)
            try:
                at = getattr(row, "last_updated", None) or row.last_changed
                stamp = at.timestamp()
            except (AttributeError, TypeError, ValueError, OverflowError):
                continue
            if path == "trunk" and value == "open" and reload_artefact(stamp, status_rows, moments):
                continue
            if (
                value is not None
                and snapshot._valid_history_field(path, value)
                and snapshot._number(stamp, now - LAST_KNOWN_SECONDS, now)
            ):
                fields[path] = {"value": value, "observedAt": stamp}
                break
    return fields


def status_since(rows, value: str) -> float | None:
    """When HA's status sensor last turned to `value` (»on« online, »off« asleep/offline) and stayed there:
    the start of its newest run in the recorder. unknown/unavailable (an HA restart or Tesla Fleet reload) do
    not end a run, so the car's offline age survives them."""
    since = None
    for row in rows if isinstance(rows, list) else []:
        state = getattr(row, "state", None)
        if state not in ("on", "off"):
            continue
        if state != value:
            since = None
            continue
        if since is None:
            try:
                since = row.last_changed.timestamp()
            except (AttributeError, TypeError, ValueError, OverflowError):
                continue
    return since


def needs_last_known(row: dict) -> bool:
    data = row.get("data") or {}
    flat = {
        "batteryPercent": data.get("batteryPercent"),
        "locked": data.get("locked"),
        "climate.status": (data.get("climate") or {}).get("status"),
    }
    return any(flat[path] is None for path in LAST_KNOWN_NEEDED)


async def last_known(hass, car: Vehicle) -> dict:
    """The car's last known values from HA's recorder (history over the last 7 days); {} without it."""
    if "recorder" not in hass.config.components:
        return {}
    ids = sorted({car.entities[role] for role in LAST_KNOWN_ROLES.values() if role in car.entities})
    if not ids:
        return {}
    # HA's status sensor says whether a recorded »open« trunk was the car's or a (re)load's (reload_artefact).
    if car.entities.get("status"):
        ids.append(car.entities["status"])
    from datetime import UTC, datetime, timedelta

    from homeassistant.components.recorder import get_instance
    from homeassistant.components.recorder import history as recorded

    now = time.time()
    start = datetime.now(UTC) - timedelta(seconds=LAST_KNOWN_SECONDS)
    try:
        changes = await get_instance(hass).async_add_executor_job(
            lambda: recorded.get_significant_states(
                hass,
                start,
                entity_ids=ids,
                include_start_time_state=True,
                significant_changes_only=False,
                # The climate's target temperature is its attribute.
                no_attributes=False,
            )
        )
    except Exception:  # The recorder's own failure leaves the fields unknown, never a guess.
        return {}
    return last_known_fields(changes, car.entities, now)


class LastKnown:
    """last_known, looked up again only when the car has reported something new, or after an hour."""

    def __init__(self, look_up=last_known, clock=time.monotonic) -> None:
        self._look_up, self._clock = look_up, clock
        self._held: dict[str, tuple[list, float, dict]] = {}

    async def read(self, hass, car: Vehicle) -> dict:
        rows = [hass.states.get(entity_id) for entity_id in sorted(car.entities.values())]
        reported = [row and (row.entity_id, row.last_updated) for row in rows]
        held = self._held.get(car.device_id)
        if held is not None and held[0] == reported and self._clock() < held[1]:
            return held[2]
        found = await self._look_up(hass, car)
        # Nothing found may be a recorder that is still starting: asked again a little sooner.
        self._held[car.device_id] = (reported, self._clock() + (3600 if found else 300), found)
        return found


async def connection_since(hass, car: Vehicle, value: str) -> float | None:
    """status_since over HA's recorder (the last week); None without it or without the status sensor."""
    eid = car.entities.get("status")
    if "recorder" not in hass.config.components or not eid:
        return None
    from datetime import UTC, datetime, timedelta

    from homeassistant.components.recorder import get_instance
    from homeassistant.components.recorder import history as recorded

    start = datetime.now(UTC) - timedelta(seconds=LAST_KNOWN_SECONDS)
    try:
        changes = await get_instance(hass).async_add_executor_job(
            lambda: recorded.get_significant_states(
                hass,
                start,
                entity_ids=[eid],
                include_start_time_state=True,
                significant_changes_only=False,
                no_attributes=True,
            )
        )
    except (
        Exception
    ):  # The recorder's own failure leaves the age to the live sensor, never a guess.
        return None
    return status_since(changes.get(eid), value)


# ---- The add-on's admission read (VehicleControl._read) -------------------------------------------


@dataclass(frozen=True)
class Operation:
    action: str
    entity_id: str
    domain: str
    service: str
    capability: tuple = ()


def _identity(registry, car: Vehicle) -> tuple:
    identity = []
    for role, eid in sorted(car.controls.items()):
        row = registry.async_get(eid)
        if (
            row is None
            or row.platform != "tesla_fleet"
            or row.config_entry_id != car.config_entry_id
            or row.device_id != car.device_id
            or row.disabled_by is not None
            or row.translation_key != ROLES[role][1]
        ):
            raise ValueError("vehicle role differs")
        identity.append((role, eid, row.id))
    return tuple(identity)


def _trunk_evidence(hass, car: Vehicle, eid: str):
    """The coordinator's own rear-trunk value, or a newer HA change (the trunk_control read)."""
    entities = {"trunk": eid}
    fields = snapshot._flatten_vehicle(
        *snapshot._project_coordinator(car.vehicle.coordinator, entities)
    )
    raw = fields.get("trunk")
    if raw is None:
        return None
    ha = snapshot._ha_discrete_fields(hass.states, entities, fields).get("trunk")
    observed = ha if ha and ha["observedAt"] > raw["observedAt"] else raw
    return observed["value"]


def admit(hass, car: Vehicle, action: str, registry=None) -> tuple[tuple, Operation]:
    """Raise ValueError unless HA's current state admits this action now."""
    if action not in ACTIONS or ACTIONS[action][0] not in car.controls:
        raise ValueError("vehicle action unavailable")
    registry = registry or _registries(hass)[1]
    identity = _identity(registry, car)
    role, domain, service, _, _ = ACTIONS[action]
    eid = car.controls[role]
    row = hass.states.get(eid)
    if row is None or not isinstance(row.attributes, dict):
        raise ValueError("vehicle state unavailable")
    attrs, state = row.attributes, row.state
    if state in (None, "unavailable"):
        raise ValueError("vehicle state unavailable")
    if action in CLIMATE_DEPENDENT:
        climate_id = car.controls.get("climate")
        climate = hass.states.get(climate_id) if climate_id else None
        # Unknown (HA has not heard from the sleeping car) is not "off".
        if climate is None or climate.state not in {"heat_cool", "unknown"}:
            raise ValueError("climate must be on")
    capability: tuple = ()
    if role == "lock" and state not in {"locked", "unlocked", "unknown"}:
        raise ValueError("vehicle state unknown")
    if role == "climate":
        modes, features = attrs.get("hvac_modes"), _features(attrs.get("supported_features"))
        required = 1 if action == "temperature" else (256 if action == "climateOn" else 128)
        if (
            state not in {"off", "heat_cool", "unknown"}
            or not isinstance(modes, list)
            or not {"off", "heat_cool"} <= set(modes)
            or features is None
            or not features & required
        ):
            raise ValueError("native climate capability unavailable")
        if action == "temperature":
            if hass.config.units.temperature_unit != "°C":
                raise ValueError("HA temperature unit unavailable or not Celsius")
            lo, hi = attrs.get("min_temp"), attrs.get("max_temp")
            if (
                type(lo) not in (int, float)
                or type(hi) not in (int, float)
                or not math.isfinite(lo)
                or not math.isfinite(hi)
                or not 0 <= lo <= hi <= 50
            ):
                raise ValueError("temperature range unavailable")
            capability = (lo, hi)
    elif role in {"driverSeat", "passengerSeat"}:
        options = attrs.get("options")
        if (
            not isinstance(options, list)
            or not options
            or any(x not in {"off", "low", "medium", "high"} for x in options)
        ):
            raise ValueError("seat options unavailable")
        capability = tuple(options)
    elif role == "defrost" and state not in {"on", "off", "unknown"}:
        raise ValueError("defrost unavailable")
    elif role == "trunk":
        # One rule (owner 2 Dec: »Åbn bagagerum« refused at once): the car's own reading decides, on the confirmed
        # send (_move_trunk). HA's cover render is never the truth: after a restart it says »open« for a closed
        # trunk until the car reports again, and refusing on that disagreement sent nothing at all.
        features = _features(attrs.get("supported_features"))
        if features is None:
            raise ValueError("trunk capability unavailable")
        directions = tuple(d for d, bit in (("open", 1), ("close", 2)) if features & bit)
        if not directions:
            raise ValueError("trunk capability unavailable")
        capability, service = ("trunk", *directions), "after_car_read"
    if _identity(registry, car) != identity:
        raise ValueError("vehicle registry changed")
    return identity, Operation(action, eid, domain, service, capability)


def proposal(op: Operation, action: str, args: dict, unresolved: dict, revision: int) -> dict:
    """The add-on's VehicleControl.proposal: exact data, effects and the confirmation rule."""
    if not isinstance(args, dict):
        raise ValueError("invalid vehicle arguments")
    family, desired = ACTIONS[action][3:]
    data: dict[str, object] = {}
    if action == "temperature":
        value = args.get("temperature")
        if (
            set(args) != {"temperature"}
            or not isinstance(value, (int, float))
            or isinstance(value, bool)
            or not math.isfinite(value)
            or value * 2 != round(value * 2)
            or not op.capability[0] <= value <= op.capability[1]
        ):
            raise ValueError("invalid target temperature")
        data = {"temperature": value}
        desired = str(float(value))
    elif action in {"driverSeatHeat", "passengerSeatHeat"}:
        option = args.get("option")
        if set(args) != {"option"} or not isinstance(option, str) or option not in op.capability:
            raise ValueError("invalid seat option")
        data = {"option": option}
        desired = option
    elif action == "rearTrunkToggle":
        if set(args) != {"direction"} or args["direction"] not in op.capability[1:]:
            raise ValueError("trunk direction unavailable")
    elif args:
        raise ValueError("unexpected arguments")
    effects = [[family, desired]]
    if action in {"driverSeatHeat", "passengerSeatHeat"} and desired != "off":
        effects.append(["climate", "on"])
    if action == "defrostOn":
        effects.append(["climate", "on"])
    elif action == "defrostOff":
        effects.extend([["climate", "on"], ["climate", "off"]])
    override = bool(opposite(unresolved, effects))
    return {
        "action": action,
        "entityId": op.entity_id,
        "domain": op.domain,
        "service": op.service,
        "data": data,
        "effects": effects,
        "requiresConfirmation": action in CONFIRM or override,
        "nativeWakePossible": True,
        "priorUnresolved": {k: list(v) for k, v in unresolved.items()},
        "riskRevision": revision,
        "requiresOverride": override,
    }


# ---- Durable risk rows (the add-on's vehicleRisk) --------------------------------------------------


def reported_at(car: Vehicle) -> dict:
    """The car's own last report per Tesla block (the coordinator's timestamps, never HA's entity writes)."""
    try:
        _, stamps = snapshot._project_coordinator(car.vehicle.coordinator, car.entities)
    except (AttributeError, TypeError, ValueError):
        return {}  # No report: earlier sends resolve only by their window.
    return {block: at for block, at in stamps.items() if snapshot._number(at, 1, time.time() + 60)}


REFRESH_AFTER_S = 60.0
REFRESH_TIMEOUT_S = 15.0


async def refresh(hass, car: Vehicle) -> str:
    """Someone looks at the car on the wall: read an awake car once, now (owner, 23 Dec 2026).

    Tesla Fleet reads only every ten minutes, so a cable just put in still said »ikke tilsluttet«. Its own refresh
    asks Tesla whether the car is awake first and reads it only then: an asleep or offline car is never woken, and
    is not asked for at all here. A report under a minute old, or Tesla asking us to wait, is left alone."""
    coordinator = getattr(car.vehicle, "coordinator", None)
    data = getattr(coordinator, "data", None)
    read = getattr(coordinator, "async_refresh", None)
    if type(data) is not dict or data.get("state") != "online" or read is None:
        return "asleep"
    if time.time() - reported_at(car).get("charge_state", 0) <= REFRESH_AFTER_S:
        return "current"
    if getattr(coordinator, "_rate_limit_logged", False):
        return "limited"
    pending = hass.data.setdefault(_REFRESH_KEY, {})
    last = pending.get(car.device_id, 0)
    if time.monotonic() - last <= REFRESH_AFTER_S and last:
        return "current"
    pending[car.device_id] = time.monotonic()
    try:
        async with asyncio.timeout(REFRESH_TIMEOUT_S):
            await read()
    except TimeoutError:
        return "failed"
    return "read" if getattr(coordinator, "last_update_success", True) else "failed"


def _resolved(row: dict, reported: dict | None, now: float) -> dict:
    """The row's unresolved effects without those the car has since reported, or whose window has passed.

    A family without a send time is from before this rule: long past its window."""
    since = row.get("since") or {}
    unresolved = {}
    for family, values in row["unresolved"].items():
        sent = since.get(family)
        report = (reported or {}).get(FAMILY_BLOCK.get(family, "climate_state"))
        current = (
            isinstance(sent, (int, float))
            and now <= sent + RESOLVE_SECONDS
            and not (isinstance(report, (int, float)) and report > sent)
        )
        unresolved[family] = list(values) if current else []
    return unresolved


class RiskStore:
    """Per car: revision, unresolved effects and at most one pending send."""

    def __init__(self, store, clock=time.time) -> None:
        self._store = store
        self._clock = clock
        self._rows: dict | None = None
        self.lock = asyncio.Lock()

    @staticmethod
    def _empty() -> dict:
        return {
            "revision": 0,
            "unresolved": {"access": [], "climate": []},
            "since": {},
            "pending": None,
        }

    async def _load(self) -> dict:
        if self._rows is None:
            loaded = await self._store.async_load()
            rows = loaded if isinstance(loaded, dict) else {}
            changed = False
            for row in rows.values():
                # A reservation left by an earlier run may have sent: its effects stay unresolved.
                pending = row.get("pending")
                if pending is not None:
                    row["unresolved"] = _resolved(row, None, self._clock())
                    row["since"] = dict(row.get("since") or {})
                    for family, desired in pending["effects"]:
                        row["unresolved"][family] = sorted(
                            set(row["unresolved"].get(family, [])) | {desired}
                        )
                        row["since"][family] = self._clock()
                    row["pending"] = None
                    row["revision"] += 1
                    changed = True
            self._rows = rows
            if changed:
                await self._store.async_save(rows)
        return self._rows

    async def risk(self, key: str, reported: dict | None = None) -> dict:
        """`reported`: the car's own last report per Tesla block (reported_at); it resolves earlier sends."""
        rows = await self._load()
        row = rows.get(key) or self._empty()
        return {
            "revision": row["revision"],
            "unresolved": _resolved(row, reported, self._clock()),
            "pending": row["pending"] is not None,
        }

    async def reserve(
        self,
        key,
        *,
        expected_revision,
        effects,
        actor_hash,
        proposal_hash,
        acknowledge,
        reported=None,
    ) -> dict:
        if not effects_valid(effects) or type(acknowledge) is not bool:
            raise ValueError("invalid vehicle reservation")
        rows = await self._load()
        row = rows.get(key)
        if row is None:
            if len(rows) >= 16 or expected_revision != 0:
                raise ValueError("vehicle risk capacity or revision")
            row = self._empty()
        if row["revision"] != expected_revision or row["pending"] is not None:
            raise ValueError("stale or active vehicle reservation")
        # A report or the window may have resolved the earlier request since the offer: the acknowledgement
        # is then simply not needed. Only a still unresolved one that was not acknowledged refuses.
        if not acknowledge and opposite(_resolved(row, reported, self._clock()), effects):
            raise ValueError("vehicle risk acknowledgement differs")
        pending = {
            "nonceHash": secrets.token_hex(32),
            "effects": [list(e) for e in effects],
            "actorHash": actor_hash,
            "proposalHash": proposal_hash,
        }
        updated = {**row, "pending": pending, "revision": row["revision"] + 1}
        await self._store.async_save({**rows, key: updated})  # Durable before any send.
        rows[key] = updated
        return {"deviceKey": key, "revision": updated["revision"], **pending}

    async def settle(self, reservation: dict, outcome: str, reported: dict | None = None) -> None:
        """An ACK frees the car for the next send but cannot erase a possible late effect."""
        if outcome not in ("accepted", "unknown", "no_effect"):
            raise ValueError("invalid vehicle settlement")
        rows = await self._load()
        key = reservation["deviceKey"]
        row = rows.get(key)
        expected = {k: v for k, v in reservation.items() if k not in {"deviceKey", "revision"}}
        if row is None or row["revision"] != reservation["revision"] or row["pending"] != expected:
            raise ValueError("stale vehicle settlement")
        now = self._clock()
        unresolved = _resolved(row, reported, now)
        since = {k: v for k, v in (row.get("since") or {}).items() if unresolved.get(k)}
        if outcome != "no_effect":
            for family, desired in expected["effects"]:
                unresolved[family] = sorted(set(unresolved.get(family, [])) | {desired})
                since[family] = now
        updated = {
            "revision": row["revision"] + 1,
            "unresolved": unresolved,
            "since": since,
            "pending": None,
        }
        rows[key] = updated
        await self._store.async_save(rows)


# ---- Offers and the command -------------------------------------------------------------------------


@dataclass
class Offer:
    token: str
    actor: str
    device_id: str
    action: str
    args: dict
    identity: tuple
    operation: Operation
    proposal: dict
    expires_at: float


class VehicleCommands:
    """podvoice.vehicle_command: prepare, confirm, send once."""

    def __init__(self, hass, risk: RiskStore, clock=time.time) -> None:
        self.hass, self.risk, self.clock = hass, risk, clock
        self._offers: dict[str, Offer] = {}

    def car(self, device_id: str) -> Vehicle | None:
        return next((car for car in discover(self.hass) if car.device_id == device_id), None)

    def _store_offer(self, offer: Offer) -> None:
        now = self.clock()
        for token in [t for t, o in self._offers.items() if o.expires_at < now]:
            del self._offers[token]
        if len(self._offers) >= MAX_OFFERS:
            raise ValueError("too many open confirmations")
        self._offers[offer.token] = offer

    @staticmethod
    def _refused(action: str, reason: str, error: Exception | None = None) -> dict:
        """A refusal, with one INFO line in HA's log (the action and why; never a token)."""
        _LOGGER.info(
            "Vehicle command %s refused: %s%s", action, reason, f" ({error})" if error else ""
        )
        return {
            "outcome": "rejected",
            "retryAllowed": False,
            "physicalResultVerified": False,
            "reason": reason,
        }

    async def command(self, actor: str, request: dict, context=None) -> dict:
        action, args = request["action"], request.get("args") or {}
        token = request.get("confirmation")
        car = self.car(request["device_id"])
        if car is None:
            return self._refused(action, "vehicle_unavailable")
        key = device_key(car.config_entry_id, car.device_id)
        if token:
            # Consumed before any await: a token is never usable twice.
            offer = self._offers.pop(token, None)
            if (
                offer is None
                or offer.actor != actor
                or offer.device_id != car.device_id
                or offer.action != action
                or offer.args != args
            ):
                return self._refused(action, "confirmation_unknown")
            if self.clock() > offer.expires_at:
                return self._refused(action, "confirmation_expired")
            acknowledge = request.get("acknowledge_prior_unresolved", False)
            if acknowledge is not offer.proposal["requiresOverride"]:
                return self._refused(action, "acknowledgement_required")
            return await self._execute(car, key, actor, offer, acknowledge, context)
        risk = await self.risk.risk(key, reported_at(car))
        if risk["pending"]:
            return self._refused(action, "command_pending")
        try:
            identity, op = admit(self.hass, car, action)
        except (ValueError, TypeError, KeyError, AttributeError) as error:
            return self._refused(action, "setup_unavailable", error)
        try:
            proposed = proposal(op, action, args, risk["unresolved"], risk["revision"])
        except (ValueError, TypeError, IndexError) as error:
            return self._refused(action, "invalid_arguments", error)
        offer = Offer(
            secrets.token_hex(16),
            actor,
            car.device_id,
            action,
            args,
            identity,
            op,
            proposed,
            self.clock() + OFFER_SECONDS,
        )
        if not proposed["requiresConfirmation"]:
            return await self._execute(car, key, actor, offer, False, context)
        try:
            self._store_offer(offer)
        except ValueError:
            return self._refused(action, "too_many_confirmations")
        return {
            "outcome": "confirmation_required",
            "confirmation": {
                "token": offer.token,
                "expiresAt": offer.expires_at,
                "action": action,
                "label": label(action, args),
                "args": args,
                "effects": proposed["effects"],
                "requiresConfirmation": True,
                "nativeWakePossible": True,
                "priorUnresolved": proposed["priorUnresolved"],
                "riskRevision": proposed["riskRevision"],
                "requiresOverride": proposed["requiresOverride"],
            },
        }

    async def _preflight(self, car, key, actor, offer, acknowledge):
        """The last check before the send: same state, same identity, durable reservation."""
        if self.clock() > offer.expires_at:
            return None
        identity, op = admit(self.hass, car, offer.action)
        if identity != offer.identity or op != offer.operation or self.clock() > offer.expires_at:
            return None
        if offer.action == "temperature" and self.hass.config.units.temperature_unit != "°C":
            return None
        # Fleet skips its normal wake when the last poll still says online. Only on the
        # user's actual door send, check a stale report once before committing. Never
        # wake from a read, change the requested direction or replay a failed command.
        if offer.action in {"lock", "unlock"}:
            coord = getattr(car.vehicle, "coordinator", None)
            data = getattr(coord, "data", None)
            refresh = getattr(coord, "async_refresh", None)
            if (
                isinstance(data, dict)
                and data.get("state") == "online"
                and time.time() - reported_at(car).get("vehicle_state", 0) > 60
                and refresh
            ):
                try:
                    async with asyncio.timeout(5):
                        await refresh()
                except Exception:
                    return None
                if getattr(coord, "last_update_success", True) is False:
                    return None
                if self.clock() > offer.expires_at or admit(self.hass, car, offer.action) != (
                    identity,
                    op,
                ):
                    return None
        return await self.risk.reserve(
            key,
            expected_revision=offer.proposal["riskRevision"],
            effects=offer.proposal["effects"],
            actor_hash=hashlib.sha256(actor.encode()).hexdigest(),
            proposal_hash=hashlib.sha256(
                json.dumps(
                    {**offer.proposal, "args": offer.args, "token": offer.token},
                    sort_keys=True,
                    allow_nan=False,
                ).encode()
            ).hexdigest(),
            acknowledge=acknowledge,
            reported=reported_at(car),
        )

    async def _execute(self, car, key, actor, offer, acknowledge, context=None) -> dict:
        from homeassistant.exceptions import (
            HomeAssistantError,
            ServiceValidationError,
            Unauthorized,
        )

        result = {"outcome": "rejected", "retryAllowed": False, "physicalResultVerified": False}
        if self.risk.lock.locked():
            return self._refused(offer.action, "command_pending")
        vehicle_error = detail = None
        async with self.risk.lock:
            try:
                reservation = await self._preflight(car, key, actor, offer, acknowledge)
            except (ValueError, TypeError, KeyError, AttributeError, OSError) as error:
                reservation, detail = None, error
            if reservation is None:
                return self._refused(offer.action, "preflight_failed", detail)
            op = offer.operation
            # From here the send may reach the car: anything but an explicit refusal is unknown.
            settlement, outcome = "unknown", "unknown"
            sent = True
            try:
                async with asyncio.timeout(SEND_SECONDS):
                    if op.capability[:1] == ("trunk",):
                        sent = await _move_trunk(
                            self.hass, car, op, offer.args["direction"], context
                        )
                    else:
                        await self.hass.services.async_call(
                            op.domain,
                            op.service,
                            {"entity_id": op.entity_id, **offer.proposal["data"]},
                            blocking=True,
                            context=context,
                        )
                        sent = True
                # A trunk the fresh read showed as wished already: nothing reached it, nothing stays unresolved.
                settlement, outcome = ("accepted" if sent else "no_effect"), "accepted"
            except TrunkUnknownError as error:
                vehicle_error, settlement, outcome = error.code, "no_effect", "rejected"
            except Unauthorized as error:
                vehicle_error, settlement, outcome = "access_denied", "no_effect", "rejected"
                detail = error
            except ServiceValidationError as error:
                # Refused before any effect (the add-on's HTTP 4xx).
                vehicle_error = vehicle_error_code(400, str(error))
                settlement, outcome, detail = "no_effect", "rejected", error
            except HomeAssistantError as error:
                # The integration answered with an error: its effect stays unknown (HTTP 5xx).
                vehicle_error = vehicle_error_code(500, str(error))
                settlement, outcome, detail = "unknown", "unknown", error
            except Exception as error:
                settlement, outcome, detail = "unknown", "unknown", error
            finally:
                try:
                    await self.risk.settle(reservation, settlement, reported_at(car))
                except Exception:
                    # Never apparent success when completion persistence failed.
                    outcome = "unknown"
        if outcome != "accepted":
            # Warning: the reason must survive in the log (an unknown outcome is checked afterwards).
            _LOGGER.warning(
                "Vehicle command %s %s: %s%s",
                offer.action,
                "refused" if outcome == "rejected" else "outcome unknown",
                vehicle_error or "no error code",
                f" ({type(detail).__name__})" if detail else "",
            )
        return {
            **result,
            "outcome": outcome,
            **({"vehicleError": vehicle_error} if vehicle_error else {}),
            # The trunk the fresh read showed as wished already: the panel says so (»… var allerede åbent«).
            **({"alreadyAsWished": True} if outcome == "accepted" and not sent else {}),
        }


_REFRESH_KEY = "podvoice_vehicle_refresh"


class TrunkUnknownError(Exception):
    """The car could not be woken, or the fresh read still does not say whether the trunk is open: nothing was
    sent to the trunk."""

    def __init__(self, code: str = "trunk_unknown") -> None:
        self.code = code
        super().__init__(code)


async def _move_trunk(hass, car: Vehicle, op: Operation, direction: str, context) -> bool:
    """The user's confirmed »Åbn«/»Luk«. The car's own reading decides: a car that has no reading of the trunk is
    woken (only this tap may wake it) and read once. A trunk already as wished gets nothing; otherwise Tesla's one
    rear-trunk command is sent. Tesla Fleet acts on open_cover only while its entity renders the trunk closed, and
    on close_cover only while it does not, so the service is chosen from that render, never from the wish: after a
    restart the entity can render a closed trunk »open«. True when sent, False when already as wished."""
    evidence = _trunk_evidence(hass, car, op.entity_id)
    if evidence not in {"open", "closed"}:
        coordinator = getattr(car.vehicle, "coordinator", None)
        data = getattr(coordinator, "data", None)
        wake = car.entities.get("wake")
        if wake and (type(data) is not dict or data.get("state") != "online"):
            from homeassistant.exceptions import HomeAssistantError, Unauthorized

            try:
                await hass.services.async_call(
                    "button", "press", {"entity_id": wake}, blocking=True, context=context
                )
            except Unauthorized:
                raise
            except HomeAssistantError:
                raise TrunkUnknownError("wake_failed") from None
        refresh = getattr(coordinator, "async_refresh", None)
        if refresh is not None:
            await refresh()
        evidence = _trunk_evidence(hass, car, op.entity_id)
    if evidence not in {"open", "closed"}:
        raise TrunkUnknownError
    if evidence == ("open" if direction == "open" else "closed"):
        return False
    row = hass.states.get(op.entity_id)
    service = "open_cover" if row is not None and row.state == "closed" else "close_cover"
    await hass.services.async_call(
        "cover", service, {"entity_id": op.entity_id}, blocking=True, context=context
    )
    return True
