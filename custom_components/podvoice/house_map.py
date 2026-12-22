"""The home as the robot vacuum has mapped it, for the PodView panel: podvoice.house_map.

HA's Roborock integration already keeps every stored map (each storey is one) with its last known pixels. This reads
that cache and nothing else: no fetch, no command. house_shape.py turns the pixels into rooms, off the event loop.

What the cache holds (HA 2026.12.2: python-roborock 7.26.1, vacuum-map-parser-roborock 0.1.5):
- ``api.home.home_map_content``: map number -> MapContent (devices/traits/v1/home.py), also for maps not in use and,
  after a restart, from disk. ``raw_api_response`` is the uncompressed map (map_content.py) and the only place with
  the pixels; ``map_data.rooms`` is each room's bounding box only (map_data_parser.py ``_parse_image``).
- ``map_data.charger``, ``vacuum_position`` and ``vacuum_room``, in millimetres in the robot's own frame.
- The map last fetched in this run is ``api.map_content``, dated by ``coordinator.last_home_update``. A cached map
  with other bytes may be of any age, so it gives the shape of the home but never where the robot is. (The bytes are
  compared, not the objects: every update parses the whole cache anew before it fetches. And HA dates an update that
  fetched nothing, which only happens without ``maps.current_map_info``: home.py ``refresh``.)
The library calls the raw map its own business, so what is read here is checked against what the library read: a
format that changes makes the map ``unavailable``, never wrong.

A drawing is kept until the home has really changed (house_shape.draw), also over a restart (HA Store): ``revision``
is the same from one cleaning to the next. The plan of a home is private: only a signed-in user gets it (as every
read of the panel), and nothing of it is logged.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import time
from datetime import datetime
from typing import TYPE_CHECKING

from . import house_shape, robot_cleaning, robot_control
from .robot_snapshot import _integer

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant, ServiceCall

DOMAIN = "podvoice"
SCHEMA = "podvoice.house_map.v1"
_STORE = "podvoice.house_map"
_LOGGER = logging.getLogger(__name__)
_MAPS_MAX = 8
_SAME_DOCK_CM = 20


def _unavailable(reason: str) -> dict:
    return {"schema": SCHEMA, "status": "unavailable", "reason": reason, "maps": []}


def _epoch(value) -> float | None:
    return value.timestamp() if isinstance(value, datetime) and value.tzinfo else None


def _age(at: float | None) -> int | None:
    return max(0, round(time.time() - at)) if at is not None else None


def _revision(drawing: dict) -> str:
    return hashlib.sha256(json.dumps(drawing, sort_keys=True).encode()).hexdigest()[:16]


def _drawn(raw: bytes, removed, boxes: dict, kept: dict | None) -> dict:
    """One stored map as {"pixels", "segments", "drawing"}; runs in a worker thread."""
    scan = house_shape.read_scan(raw, removed)
    frame = f"{scan.left},{scan.bottom},{scan.width}:".encode()
    pixels = hashlib.sha256(frame + scan.data).hexdigest()
    if kept and kept["pixels"] == pixels:
        return kept
    found = house_shape.room_boxes(scan)
    if found != boxes:
        raise ValueError("map_format")
    drawing = house_shape.draw(scan, kept["drawing"] if kept else None)
    if not drawing["rooms"]:
        raise ValueError("no_rooms")
    return {"pixels": pixels, "segments": sorted(found), "drawing": drawing}


def _boxes(data) -> dict:
    """The library's own reading of the same pixels: each room's outer pixels (it gives millimetres / 50)."""
    left, bottom = data.image.dimensions.left, data.image.dimensions.top
    return {
        segment: (
            round(room.x0 / 50) - left,
            round(room.y0 / 50) - bottom,
            round(room.x1 / 50) - left,
            round(room.y1 / 50) - bottom,
        )
        for segment, room in (data.rooms or {}).items()
    }


def _loaded(saved) -> dict:
    """The drawings of an earlier run, as far as they can still be read."""
    maps = saved.get("maps") if isinstance(saved, dict) else None
    result = {}
    for key, kept in (maps or {}).items():
        try:
            house_shape.still_fits(kept["drawing"], kept["drawing"])
            result[key] = {
                name: kept[name] for name in ("pixels", "segments", "drawing", "dock", "seenAt")
            }
        except (AttributeError, IndexError, KeyError, TypeError, ValueError):
            continue
    return result


class HouseMap:
    """The drawings, by robot and map number; one reading at a time, shared by every panel."""

    def __init__(self, hass, store) -> None:
        self._hass, self._store = hass, store
        self._kept: dict[str, dict] | None = None
        self._raw: dict[str, bytes] = {}  # The bytes each drawing was last read from.
        self._lock = asyncio.Lock()

    async def read(self) -> dict:
        async with self._lock:
            if self._kept is None:
                self._kept = _loaded(await self._store.async_load())
            before = {key: (kept["pixels"], kept["dock"]) for key, kept in self._kept.items()}
            robots = robot_control.discover(self._hass)
            maps, reasons = [], []
            for robot in robots:
                try:
                    maps += await self._maps(robot["entity"])
                except (AttributeError, KeyError, TypeError, ValueError) as err:
                    known = type(err) is ValueError and str(err) in (
                        "robot_not_ready",
                        "map_not_fetched",
                    )
                    reasons.append(str(err) if known else "unsupported_robot")
            if before != {key: (kept["pixels"], kept["dock"]) for key, kept in self._kept.items()}:
                await self._store.async_save({"maps": self._kept})
        reasons += [row["reason"] for row in maps if row["status"] != "ok"]
        if any(row["status"] == "ok" for row in maps):
            return {"schema": SCHEMA, "status": "ok", "maps": maps}
        return {**_unavailable(reasons[0] if reasons else "no_robot"), "maps": maps}

    async def _maps(self, row) -> list[dict]:
        if row.platform != "roborock":
            raise ValueError("unsupported_robot")
        coordinator = robot_cleaning.coordinator(self._hass, row)
        if coordinator is None:
            raise ValueError("robot_not_ready")
        contents = coordinator.properties_api.home.home_map_content
        if not contents:
            raise ValueError("map_not_fetched")
        rows = []
        for flag, content in sorted(contents.items())[:_MAPS_MAX]:
            rows.append(await self._map(row, coordinator, flag, content))
        return rows

    async def _map(self, row, coordinator, flag: int, content) -> dict:
        """One stored map. What changes while the robot works is read before the first wait."""
        api, data, key = coordinator.properties_api, content.map_data, f"{row.unique_id}:{flag}"
        active = _integer(api.maps.current_map) == flag
        info = (api.home.home_map_info or {}).get(flag)
        head = {
            "vacuumEntityId": row.entity_id,
            "mapId": flag,
            "name": getattr(info, "name", None) or None,
            "active": active,
        }
        seen_at = _epoch(coordinator.last_home_update)
        fetched = active and api.maps.current_map_info is not None and seen_at is not None
        live = fetched and content.raw_api_response == api.map_content.raw_api_response
        cleaning = bool(_integer(api.status.in_cleaning))
        saved = [m.add_time for m in api.maps.map_info or () if m.map_flag == flag]
        state = self._hass.states.get(row.entity_id)
        try:
            kept = await self._drawing(key, content, data, cleaning)
        except (AttributeError, KeyError, TypeError, ValueError) as err:
            known = type(err) is ValueError and str(err) == "no_rooms"
            reason = "no_rooms" if known else "map_format"
            return {**head, "status": "unavailable", "reason": reason}
        except Exception as err:  # Never the drawing itself in the log, only that it failed.
            _LOGGER.warning("PodView could not draw the robot's map (%s)", type(err).__name__)
            return {**head, "status": "unavailable", "reason": "map_format"}
        if live:
            kept["seenAt"] = seen_at
        drawing = kept["drawing"]
        dock = self._place(data, data.charger, drawing["turn"])
        old = kept["dock"]
        if dock and not (
            old and max(abs(dock[axis] - old[axis]) for axis in "xy") <= _SAME_DOCK_CM
        ):
            kept["dock"] = dock
        robot = self._place(data, data.vacuum_position, drawing["turn"]) if live else None
        if robot:
            inside = data.vacuum_room in kept["segments"]
            robot |= {
                "roomId": f"{flag}_{data.vacuum_room}" if inside else None,
                "state": state.state if state is not None else None,
                "observedAt": seen_at,
                "ageSeconds": _age(seen_at),
            }
        return {
            **head,
            "status": "ok",
            "revision": _revision(drawing),
            "observedAt": kept["seenAt"],
            "ageSeconds": _age(kept["seenAt"]),
            "savedAt": next((at for at in saved if type(at) is int and at > 1_000_000_000), None),
            "rooms": self._rooms(row, flag, info, drawing),
            "openings": [
                {"rooms": [f"{flag}_{segment}" for segment in item["rooms"]], "line": item["line"]}
                for item in drawing["openings"]
            ],
            "dock": kept["dock"],
            "robot": robot,
        }

    async def _drawing(self, key: str, content, data, cleaning: bool) -> dict:
        kept, raw = self._kept.get(key), content.raw_api_response
        segments = sorted(data.rooms or {})
        # Unchanged, or only half scanned yet: a job in progress does not redraw the home it cleans.
        if kept and (self._raw.get(key) == raw or (cleaning and kept["segments"] == segments)):
            return kept
        removed = data.additional_parameters.get("removed_map")
        fresh = await self._hass.async_add_executor_job(_drawn, raw, removed, _boxes(data), kept)
        if fresh is not kept:
            kept = {"dock": kept["dock"] if kept else None, "seenAt": None, **fresh}
        self._kept[key], self._raw[key] = kept, raw
        return kept

    @staticmethod
    def _place(data, point, turn: float) -> dict | None:
        """A point on the drawing; one outside the stored picture is not a place in the home."""
        if point is None:
            return None
        size = data.image.dimensions
        if not (
            size.left <= point.x / 50 <= size.left + size.width
            and size.top <= point.y / 50 <= size.top + size.height
        ):
            return None
        x, y = house_shape.place(point.x, point.y, turn)
        return {"x": x, "y": y}

    def _rooms(self, row, flag: int, info, drawing: dict) -> list[dict]:
        areas = {
            segment: area
            for area in robot_cleaning.mapped_areas(self._hass, row)
            for segment in area["segments"]
        }
        own = info.rooms_map if info is not None else {}
        rows = []
        for room in drawing["rooms"]:
            segment, shape = (
                f"{flag}_{room['segment']}",
                {k: room[k] for k in room if k != "segment"},
            )
            area = areas.get(segment)
            name = area["name"] if area else getattr(own.get(room["segment"]), "raw_name", None)
            rows.append(
                {"id": segment, "areaId": area["id"] if area else None, "name": name, **shape}
            )
        return rows


async def async_setup_services(hass: HomeAssistant, entry: ConfigEntry) -> list[str]:
    """Register ``podvoice.house_map``; return its name so unload removes it."""
    import voluptuous as vol
    from homeassistant.core import SupportsResponse
    from homeassistant.exceptions import Unauthorized
    from homeassistant.helpers.storage import Store

    house = HouseMap(hass, Store(hass, 1, _STORE, private=True))

    async def read(call: ServiceCall) -> dict:
        user_id = call.context.user_id
        user = await hass.auth.async_get_user(user_id) if user_id else None
        if user is None or not user.is_active:
            raise Unauthorized(context=call.context)
        return await house.read()

    hass.services.async_register(
        DOMAIN, "house_map", read, schema=vol.Schema({}), supports_response=SupportsResponse.ONLY
    )
    return ["house_map"]
