"""Panel services for the robot vacuum and the car, callable by any active HA user.

- podvoice.robot_panel_state: the household's vacuums (HA entity registry), their state,
  admitted transport actions and Roborock telemetry.
- podvoice.robot_command: pause / resume / stop / return, the add-on's transport rules.
- podvoice.vehicle_panel_state: the household's Tesla Fleet cars (HA registries), what each
  last reported with per-field timestamps, and its unresolved command risk.
- podvoice.vehicle_command: the add-on's vehicle risk model (direct lock, confirmation
  token for everything else, durable reservation per send).
- podvoice.robot_cleaning_state / robot_setting / robot_start: rooms (HA's area mapping),
  cleaning settings, recipes and the cleaning journal, with the start rules enforced here
  (robot_cleaning.py).
- podvoice.robot_dock / robot_dnd: the dock's actions (HA's Roborock dock switches) and the robot's
  Forstyr ikke, from the state the user saw, sent once (robot_base.py).
- podvoice.vehicle_refresh: the car's page was opened: read an awake car once, never wake one.
- podvoice.vehicle_history: the car's recent lock, trunk, climate and charging changes from
  HA's recorder.

The supervisor-only snapshot services (robot_snapshot, vehicle_snapshot, ...) stay as they
are: the panel runs as the signed-in HA user, so these services read the same sources
through the same projection helpers instead.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from . import robot_base, robot_cleaning, robot_control, vehicle_control

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

DOMAIN = "podvoice"
_LOGGER = logging.getLogger(__name__)
_RISK_STORE = "podvoice.vehicle_command_risk"
_JOURNAL = "podvoice.robot_journal"
# panel_live.READS_KEY: the reads panel_live.py pushes to subscribed panels.
PANEL_READS_KEY = "podvoice_panel_reads"
PANEL_WATCH_KEY = "podvoice_panel_watch"


async def _actor(hass, call) -> str | None:
    """The signed-in, active HA user behind the call (None for anonymous calls)."""
    user_id = getattr(call.context, "user_id", None)
    if not user_id:
        return None
    user = await hass.auth.async_get_user(user_id)
    return user.id if user is not None and user.is_active else None


async def async_setup_services(hass: HomeAssistant, entry: ConfigEntry) -> list[str]:
    """Register this module's services; return their names so unload removes them."""
    import voluptuous as vol
    from homeassistant.core import SupportsResponse
    from homeassistant.exceptions import Unauthorized
    from homeassistant.helpers.storage import Store

    risk = vehicle_control.RiskStore(Store(hass, 1, _RISK_STORE))
    vehicles = vehicle_control.VehicleCommands(hass, risk)
    journal = robot_cleaning.Journal(Store(hass, 1, _JOURNAL))

    async def robot_read() -> dict:
        return robot_control.panel_state(hass)

    def robot_entities() -> set[str]:
        return {
            entity_id
            for robot in robot_control.discover(hass)
            for entity_id in (
                robot["entity"].entity_id,
                *robot["fields"].values(),
                *robot["controls"].values(),
            )
        }

    async def robot_panel_state(call):
        if await _actor(hass, call) is None:
            raise Unauthorized()
        return await robot_read()

    async def robot_command(call):
        if await _actor(hass, call) is None:
            raise Unauthorized()
        return await robot_control.command(hass, dict(call.data), call.context)

    async def vehicle_panel_state(call):
        if await _actor(hass, call) is None:
            raise Unauthorized()
        return await vehicle_read()

    def vehicle_entities() -> set[str]:
        return {
            entity_id
            for car in vehicle_control.discover(hass)
            for entity_id in car.entities.values()
        }

    # (status entity, its live last_changed) -> the recorded start of its »off« run: asked once per change.
    since_seen: dict[tuple, float | None] = {}

    async def _since(car, live_since) -> float | None:
        key = (car.entities.get("status"), live_since)
        if key not in since_seen:
            if len(since_seen) > 16:
                since_seen.clear()
            since_seen[key] = await vehicle_control.connection_since(hass, car, "off")
        return since_seen[key]

    last_known = vehicle_control.LastKnown()

    async def vehicle_read() -> dict:
        cars = []
        for car in vehicle_control.discover(hass):
            try:
                key = vehicle_control.device_key(car.config_entry_id, car.device_id)
                car_risk = await risk.risk(key, vehicle_control.reported_at(car))
                row = vehicle_control.read(hass, car, car_risk)
                # After an HA restart while the car sleeps its entities stay unknown until it reports again: the
                # recorder's last known values stand in, as stale (»Opdateret hh.mm«), not »Status ukendt«.
                recorded = None
                if vehicle_control.needs_last_known(row):
                    recorded = await last_known.read(hass, car) or None
                # An asleep or offline car is dated by when HA's recorder saw its status turn »off«: the live
                # sensor's own change is newer after an HA restart or a Tesla Fleet reload.
                since = None
                state = (row.get("connection") or {}).get("state")
                if state in ("asleep", "offline"):
                    since = await _since(car, row["connection"].get("since"))
                if recorded or since is not None:
                    row = vehicle_control.read(hass, car, car_risk, recorded, since)
                cars.append(row)
            except (ValueError, TypeError, AttributeError, KeyError, OSError):
                _LOGGER.debug("PodView vehicle read unavailable", exc_info=True)
                cars.append(
                    {
                        "deviceId": car.device_id,
                        "name": car.name,
                        "entities": dict(car.entities),
                        "status": "unavailable",
                    }
                )
        return {"schema": "podvoice.vehicle_panel.v1", "vehicles": cars}

    async def robot_cleaning_state(call):
        if await _actor(hass, call) is None:
            raise Unauthorized()
        return await robot_cleaning.cleaning_state(hass, journal, call.data["entity_id"])

    async def robot_setting(call):
        if await _actor(hass, call) is None:
            raise Unauthorized()
        return await robot_cleaning.setting(hass, dict(call.data), call.context)

    async def robot_start(call):
        if await _actor(hass, call) is None:
            raise Unauthorized()
        return await robot_cleaning.start(hass, journal, dict(call.data), call.context)

    async def robot_dock(call):
        if await _actor(hass, call) is None:
            raise Unauthorized()
        return await robot_base.dock_command(hass, dict(call.data), call.context)

    async def robot_dnd(call):
        if await _actor(hass, call) is None:
            raise Unauthorized()
        return await robot_base.dnd_command(hass, dict(call.data), call.context)

    async def vehicle_history(call):
        if await _actor(hass, call) is None:
            raise Unauthorized()
        car = next(
            (c for c in vehicle_control.discover(hass) if c.device_id == call.data["device_id"]),
            None,
        )
        if car is None:
            return {"status": "unknown", "items": []}
        return await vehicle_control.history(hass, car, call.data["limit"])

    async def vehicle_refresh(call):
        if await _actor(hass, call) is None:
            raise Unauthorized()
        for car in vehicle_control.discover(hass):
            if car.device_id == call.data["device_id"]:
                return {"status": await vehicle_control.refresh(hass, car)}
        return {"status": "unknown"}

    async def vehicle_command(call):
        actor = await _actor(hass, call)
        if actor is None:
            raise Unauthorized()
        result = await vehicles.command(actor, dict(call.data), call.context)
        # The car's unresolved requests changed without an entity changing: push the panel state again now.
        held = hass.data.get(PANEL_WATCH_KEY, {}).get("vehicle")
        if held is not None:
            held.refresh()
        return result

    # The same reads, pushed to subscribed panels (panel_live.py: podvoice/robot_subscribe, vehicle_subscribe).
    reads = hass.data.setdefault(PANEL_READS_KEY, {})
    reads["robot"] = (robot_read, robot_entities)
    reads["vehicle"] = (vehicle_read, vehicle_entities)

    hass.services.async_register(
        DOMAIN,
        "robot_panel_state",
        robot_panel_state,
        schema=vol.Schema({}),
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        "robot_command",
        robot_command,
        schema=vol.Schema(
            {
                vol.Required("entity_id"): vol.Match(r"^vacuum\.[a-z0-9_]{1,120}$"),
                vol.Required("action"): vol.In(tuple(robot_control.SERVICES)),
                vol.Required("expected_state"): vol.In(tuple(robot_control.OBSERVABLE)),
                vol.Required("expected_features"): vol.All(int, vol.Range(min=0, max=2**31)),
            }
        ),
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        "vehicle_panel_state",
        vehicle_panel_state,
        schema=vol.Schema({}),
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        "vehicle_command",
        vehicle_command,
        schema=vol.Schema(
            {
                vol.Required("device_id"): vol.Match(r"^[A-Za-z0-9_-]{1,128}$"),
                vol.Required("action"): vol.In(tuple(vehicle_control.ACTIONS)),
                vol.Optional("args", default={}): vol.Schema(
                    {
                        vol.Optional("temperature"): vol.All(
                            vol.Coerce(float), vol.Range(min=0, max=50)
                        ),
                        vol.Optional("option"): vol.In(("off", "low", "medium", "high")),
                        vol.Optional("direction"): vol.In(("open", "close")),
                    }
                ),
                vol.Optional("confirmation"): vol.Match(r"^[a-f0-9]{32}$"),
                vol.Optional("acknowledge_prior_unresolved", default=False): bool,
            }
        ),
        supports_response=SupportsResponse.ONLY,
    )
    text = vol.All(str, vol.Length(min=1, max=128))
    robot_entity = vol.Match(r"^vacuum\.[a-z0-9_]{1,120}$")
    hass.services.async_register(
        DOMAIN,
        "robot_cleaning_state",
        robot_cleaning_state,
        schema=vol.Schema({vol.Required("entity_id"): robot_entity}),
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        "robot_setting",
        robot_setting,
        schema=vol.Schema(
            {
                vol.Required("entity_id"): robot_entity,
                vol.Required("key"): vol.In((*robot_cleaning.SETTINGS, robot_cleaning.MAP_KEY)),
                vol.Required("setting_entity_id"): vol.Match(
                    r"^(?:select|vacuum)\.[a-z0-9_]{1,120}$"
                ),
                vol.Required("value"): text,
                vol.Optional("expected_current"): vol.Any(None, text),
            }
        ),
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        "robot_start",
        robot_start,
        schema=vol.Schema(
            {
                vol.Required("entity_id"): robot_entity,
                vol.Required("area_ids"): vol.All([text], vol.Length(min=1, max=32), vol.Unique()),
                vol.Optional("repeat", default=1): vol.All(
                    int, vol.Range(min=1, max=robot_cleaning.REPEAT_MAX)
                ),
                vol.Optional("settings", default={}): vol.Schema(
                    {vol.In(tuple(robot_cleaning.SETTINGS)): text}
                ),
                vol.Required("expected_state"): vol.In(tuple(robot_control.OBSERVABLE)),
                vol.Required("revision"): vol.Match(r"^[a-f0-9]{64}$"),
                vol.Optional("recipe_id"): vol.Match(r"^[a-f0-9]{32}$"),
            }
        ),
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        "robot_dock",
        robot_dock,
        schema=vol.Schema(
            {
                vol.Required("entity_id"): robot_entity,
                vol.Required("operation"): vol.In(robot_base.OPERATIONS),
                vol.Required("expected_state"): vol.In(tuple(robot_control.OBSERVABLE)),
            }
        ),
        supports_response=SupportsResponse.ONLY,
    )
    clock = vol.Match(r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    hass.services.async_register(
        DOMAIN,
        "robot_dnd",
        robot_dnd,
        schema=vol.Schema(
            {
                vol.Required("entity_id"): robot_entity,
                vol.Optional("enabled"): bool,
                vol.Optional("expected_enabled"): vol.Any(None, bool),
                vol.Inclusive("start", "window"): clock,
                vol.Inclusive("expected_start", "window"): vol.Any(None, clock),
                vol.Inclusive("end", "window"): clock,
                vol.Inclusive("expected_end", "window"): vol.Any(None, clock),
            }
        ),
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        "vehicle_refresh",
        vehicle_refresh,
        schema=vol.Schema({vol.Required("device_id"): vol.Match(r"^[A-Za-z0-9_-]{1,128}$")}),
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        "vehicle_history",
        vehicle_history,
        schema=vol.Schema(
            {
                vol.Required("device_id"): vol.Match(r"^[A-Za-z0-9_-]{1,128}$"),
                # A page of »Seneste hændelser«: the panel asks for 5 more at a time.
                vol.Optional("limit", default=vehicle_control.HISTORY_ITEMS): vol.All(
                    int, vol.Range(min=1, max=vehicle_control.HISTORY_MAX)
                ),
            }
        ),
        supports_response=SupportsResponse.ONLY,
    )
    return [
        "robot_panel_state",
        "robot_command",
        "vehicle_panel_state",
        "vehicle_command",
        "robot_cleaning_state",
        "robot_setting",
        "robot_start",
        "robot_dock",
        "robot_dnd",
        "vehicle_refresh",
        "vehicle_history",
    ]
