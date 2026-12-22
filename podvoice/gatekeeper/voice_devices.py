"""Voice's robot and car keys: exactly the wall's reversible ones, on the integration's own rules.

Pausing, ending, sending home and the dock's actions run on the user's word. Starting a clean,
unlocking the car, its trunk and turning its climate on are not here: they stay on the Home
Assistant functions that ask for a spoken yes.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from datetime import datetime
from typing import Any

from . import constants as C
from .integration_rules import (
    UNAVAILABLE,
    UNKNOWN_OUTCOME,
    IntegrationRules,
    ServiceError,
    VehicleIntent,
    robot_refusal,
    robot_reply,
    vehicle_reply,
)
from .voice_tasks import ZONE

ROBOT, CAR = "podview_robot", "podview_car"
_MOVES = ("pause", "stop", "return")
_DOCK = ("empty", "wash", "dry")

ROBOT_DECLARATION = {
    "name": ROBOT,
    "description": (
        "Robotstøvsugeren. read læser status; pause; stop afslutter rengøringen; return kører hjem; "
        "empty tømmer støvbeholderen, wash vasker og dry tørrer moppen i basen; dock_stop stopper "
        "basens handling. Udfør straks uden at bede om et ja. Kan ikke starte en rengøring."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "op": {"type": "string", "enum": ["read", *_MOVES, *_DOCK, "dock_stop"]},
        },
        "required": ["op"],
        "additionalProperties": False,
    },
}
CAR_DECLARATION = {
    "name": CAR,
    "description": (
        "Bilen. Uden seat læses batteri, rækkevidde, opladning, lås, bagagerum og klima, som bilen "
        "sidst meldte dem. seat og heat sætter sædevarmen uden et ja (klimaet skal være tændt)."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "seat": {"type": "string", "enum": ["driver", "passenger"]},
            "heat": {"type": "string", "enum": ["off", "low", "medium", "high"]},
        },
        "additionalProperties": False,
    },
}
_CLIMATE = ("status", "temperatureC", "targetTemperatureC", "driverSeatHeat", "passengerSeatHeat")
_DOCK_DONE = {
    "empty_start": "Basen tømmer støvbeholderen.",
    "wash_start": "Basen vasker moppen.",
    "dry_start": "Basen tørrer moppen.",
}


def _refused(kind: str, text: str, **extra: Any) -> dict:
    return {"ok": False, "error_kind": kind, "error": text, "retry_allowed": False, **extra}


def _stale() -> dict:
    return _refused("stale", "Samtalen er slut. Intet blev sendt.")


async def run(rules: IntegrationRules, name: str, args: dict, current: Callable[[], bool]) -> dict:
    """A lost answer is unknown once the command may have left, and is never sent again."""
    phase = {"sent": False}
    try:
        async with asyncio.timeout(C.TOOL_TIMEOUT_S):
            return await (_robot if name == ROBOT else _car)(rules, args, current, phase)
    except (ServiceError, TimeoutError, KeyError, TypeError):
        return dict(UNKNOWN_OUTCOME if phase["sent"] else UNAVAILABLE)


async def _robot(
    rules: IntegrationRules, args: dict, current: Callable[[], bool], phase: dict[str, bool]
) -> dict:
    op = args["op"]
    state = await rules.call("robot_panel_state", {})
    rows = [row for row in state.get("robots") or [] if isinstance(row, dict)]
    if len(rows) != 1:
        text = "Der er flere robotter. Styr dem på skærmen." if rows else "Der er ingen robot."
        return _refused("robot_unavailable", text)
    row = rows[0]
    docks = [action for action in row.get("dockActions") or [] if isinstance(action, str)]
    if op == "read":
        shown = {
            item["key"]: item["value"]
            for item in row.get("telemetry") or []
            if item["key"] in ("battery", "clean_percent", "robot_error", "dock_error")
            and not item.get("stale")
        }
        return {
            "ok": True,
            "data": {"name": row["name"], "state": row["state"], **shown, "dock_can": docks},
        }
    if op in _MOVES:
        target = await rules.robot(row["entityId"])
        if target is None:
            return dict(UNAVAILABLE)
        if op not in target.actions or target.features is None:
            return robot_refusal(target, op)
        if not current():
            return _stale()
        phase["sent"] = True
        return robot_reply(target, op, await rules.robot_command(target, op))
    wanted = [action for action in docks if action.endswith("_stop")]
    if op != "dock_stop":
        wanted = [f"{op}_start"] if f"{op}_start" in docks else []
    if len(wanted) != 1:
        return _refused("robot_refused", "Basen kan ikke det lige nu. Intet blev sendt.")
    if not current():
        return _stale()
    phase["sent"] = True
    answer = await rules.call(
        "robot_dock",
        {
            "entity_id": row["entityId"],
            "operation": wanted[0],
            "expected_state": row["state"],
        },
    )
    if answer.get("outcome") == "accepted":
        return {
            "ok": True,
            "summary": _DOCK_DONE.get(wanted[0], "Basens handling er stoppet."),
            "data": {"accepted_by_ha": True, "physical_result_verified": False},
        }
    if answer.get("outcome") == "rejected":
        return _refused("robot_refused", "Basen tog ikke imod det. Intet blev ændret.")
    return dict(UNKNOWN_OUTCOME)


def _clock(at: Any) -> str | None:
    if not isinstance(at, (int, float)):
        return None
    return datetime.fromtimestamp(at, ZONE).strftime("%Y-%m-%d %H:%M")


async def _car(
    rules: IntegrationRules, args: dict, current: Callable[[], bool], phase: dict[str, bool]
) -> dict:
    if ("seat" in args) != ("heat" in args):
        return _refused("bad_args", "Sædevarme kræver både seat og heat. Intet blev sendt.")
    state = await rules.call("vehicle_panel_state", {})
    rows = [row for row in state.get("vehicles") or [] if isinstance(row, dict)]
    if len(rows) != 1:
        text = "Der er flere biler. Styr dem på skærmen." if rows else "Der er ingen bil."
        return _refused("vehicle_unavailable", text)
    row = rows[0]
    if "seat" not in args:
        data = row.get("data")
        if not isinstance(data, dict):
            return _refused("vehicle_unavailable", "Bilen har ikke meldt sin tilstand.")
        shown = {key: data[key] for key in ("batteryPercent", "locked", "trunk") if key in data}
        if "rangeKm" in data:
            shown["rangeKm"] = round(data["rangeKm"])
        climate = {k: v for k, v in (data.get("climate") or {}).items() if k in _CLIMATE}
        charging = dict(data.get("charging") or {})
        if "endsAt" in charging:
            charging["endsAt"] = _clock(charging["endsAt"])
        connection = (row.get("connection") or {}).get("state")
        return {
            "ok": True,
            "data": {
                "name": row["name"],
                **shown,
                **({"charging": charging} if charging else {}),
                **({"climate": climate} if climate else {}),
                "connection": connection,
                "reported": _clock(row.get("observedAt")),
                "current": row.get("status") == "observed",
            },
        }
    intent = VehicleIntent(
        row["deviceId"],
        "driverSeatHeat" if args["seat"] == "driver" else "passengerSeatHeat",
        {"option": args["heat"]},
        row["deviceId"],
    )
    if not current():
        return _stale()
    phase["sent"] = True
    answer = await rules.vehicle_command(intent)
    if answer.get("outcome") == "confirmation_required":
        return _refused("vehicle_refused", "Det skal bekræftes på skærmen. Intet blev sendt.")
    result = vehicle_reply(intent, answer)
    if result["ok"]:
        del result["data"]["entity_id"]  # The car's device id is not the model's.
    return result
