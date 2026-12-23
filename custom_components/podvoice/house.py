"""»Husets plan«: the drawing of the family's own house that PodView's »Huset« shows.

It is a small JSON file the owner chooses in PodVoice → Konfigurer. It says how the home is laid out, so it is kept in
Home Assistant only (HA's Store: it survives a restart and is part of a backup), is never logged, and is handed to a
signed-in panel when the house is opened (podvoice/house_read).

The file: {"schema_version": 1, "storeys": [{"name", "outline", "rooms": [{"name", "outline", "label"?}], "stairs"?,
"openings"?}], "car"?: {"at", "angle", "length"}}, the lowest storey first. An outline is its corners [x, y] in any one
unit; stairs and openings are lists of outlines; a label is where the room's name stands. The car stands by the lowest
storey: its middle, which way its nose points (degrees from the x axis towards the y axis) and how long it is.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant

SCHEMA_VERSION = 1
MAX_BYTES = 64 * 1024
MAX_STOREYS = 4
MAX_ROOMS = 30  # on one storey
MAX_SHAPES = 8  # stairs, or openings, on one storey
MAX_POINTS = 24
MAX_NAME = 40
MAX_COORDINATE = 1_000_000

STORE_KEY = "podvoice.house"
STORE_VERSION = 1
_REGISTERED_KEY = "podvoice_house_registered"

ERRORS = ("house_unreadable", "house_too_large", "house_version", "house_invalid")


class PlanError(ValueError):
    """Why a file was not taken: one of ERRORS, never a word of what is in it."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def _need(ok: bool) -> None:
    if not ok:
        raise PlanError("house_invalid")


def _keys(
    value: Any, required: set[str], optional: frozenset[str] | set[str] = frozenset()
) -> dict:
    _need(isinstance(value, dict) and required <= set(value) <= required | optional)
    return value


def _name(value: Any) -> str:
    _need(isinstance(value, str) and value.isprintable())
    name = value.strip()
    _need(0 < len(name) <= MAX_NAME)
    return name


def _number(value: Any) -> int | float:
    # The size first: a very long whole number is no float at all.
    _need(type(value) in (int, float) and -MAX_COORDINATE <= value <= MAX_COORDINATE)
    _need(math.isfinite(value))
    return value


def _point(value: Any) -> list[int | float]:
    _need(isinstance(value, list) and len(value) == 2)
    return [_number(value[0]), _number(value[1])]


def _outline(value: Any) -> list[list[int | float]]:
    _need(isinstance(value, list) and 3 <= len(value) <= MAX_POINTS)
    points = [_point(item) for item in value]
    after = [*points[1:], points[0]]
    _need(all(a != b for a, b in zip(points, after, strict=True)))
    _need(abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(points, after, strict=True))) > 0)
    return points


def _outlines(value: Any) -> list:
    _need(isinstance(value, list) and len(value) <= MAX_SHAPES)
    return [_outline(item) for item in value]


def _room(value: Any) -> dict:
    _keys(value, {"name", "outline"}, {"label"})
    room = {"name": _name(value["name"]), "outline": _outline(value["outline"])}
    if "label" in value:
        room["label"] = _point(value["label"])
    return room


def _storey(value: Any) -> dict:
    _keys(value, {"name", "outline", "rooms"}, {"stairs", "openings"})
    rooms = value["rooms"]
    _need(isinstance(rooms, list) and 0 < len(rooms) <= MAX_ROOMS)
    return {
        "name": _name(value["name"]),
        "outline": _outline(value["outline"]),
        "rooms": [_room(room) for room in rooms],
        "stairs": _outlines(value.get("stairs", [])),
        "openings": _outlines(value.get("openings", [])),
    }


def _car(value: Any) -> dict:
    _keys(value, {"at", "angle", "length"})
    angle, length = _number(value["angle"]), _number(value["length"])
    _need(-360 <= angle <= 360 and length > 0)
    return {"at": _point(value["at"]), "angle": angle, "length": length}


def read_plan(raw: bytes) -> dict:
    """The plan in a file, checked down to every number; PlanError says why not."""
    if len(raw) > MAX_BYTES:
        raise PlanError("house_too_large")
    try:
        plan = json.loads(raw)
    except (ValueError, RecursionError):
        raise PlanError("house_unreadable") from None
    version = plan.get("schema_version") if isinstance(plan, dict) else None
    if type(version) is not int or version < 1:
        raise PlanError("house_unreadable")
    if version > SCHEMA_VERSION:
        raise PlanError("house_version")
    _keys(plan, {"schema_version", "storeys"}, {"car"})
    storeys = plan["storeys"]
    _need(isinstance(storeys, list) and 0 < len(storeys) <= MAX_STOREYS)
    house = {"schema_version": version, "storeys": [_storey(storey) for storey in storeys]}
    if "car" in plan:
        house["car"] = _car(plan["car"])
    return house


def _read_file(path: Path) -> bytes:
    with path.open("rb") as file:
        return file.read(MAX_BYTES + 1)


async def async_read_upload(hass: HomeAssistant, file_id: str) -> dict:
    """The plan in the file the owner just chose. Home Assistant's own copy of the upload is removed again."""
    from homeassistant.components.file_upload import process_uploaded_file

    def read() -> dict:
        try:
            with process_uploaded_file(hass, file_id) as path:
                raw = _read_file(path)
        except (OSError, ValueError):
            raise PlanError("house_unreadable") from None
        return read_plan(raw)

    return await hass.async_add_executor_job(read)


def _store(hass: HomeAssistant) -> Any:
    from homeassistant.helpers.storage import Store

    return Store(hass, STORE_VERSION, STORE_KEY, private=True, atomic_writes=True)


async def async_load_plan(hass: HomeAssistant) -> dict | None:
    """The plan that is kept, or None. One that no longer reads as a plan counts as none."""
    saved = await _store(hass).async_load()
    if saved is None:
        return None
    try:
        return read_plan(json.dumps(saved).encode())
    except (PlanError, TypeError, ValueError):
        return None


async def async_save_plan(hass: HomeAssistant, plan: dict | None) -> None:
    """Keeps a plan in the place of the last one; None forgets it."""
    if plan is None:
        await _store(hass).async_remove()
    else:
        await _store(hass).async_save(plan)


def register_house(hass: HomeAssistant) -> None:
    """podvoice/house_read, once per HA run: the plan, or null, for any signed-in user (as the panel itself)."""
    import voluptuous as vol
    from homeassistant.components import websocket_api

    if hass.data.get(_REGISTERED_KEY):
        return
    hass.data[_REGISTERED_KEY] = True

    @websocket_api.websocket_command({vol.Required("type"): "podvoice/house_read"})
    @websocket_api.async_response
    async def ws_house_read(hass: HomeAssistant, connection: Any, msg: dict) -> None:
        try:
            plan = await async_load_plan(hass)
        except Exception:
            # Nothing of the file in the log or the answer.
            connection.send_error(msg["id"], "storage_unavailable", "The plan could not be read")
            return
        connection.send_result(msg["id"], {"house": plan})

    websocket_api.async_register_command(hass, ws_house_read)
