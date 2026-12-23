"""HA-owned timers for explicitly configured PodVoice I/O endpoints.

No ESPHome connection is made here. A PodVoice endpoint device is registered by
this integration, not an invented ID for an unconfigured ESPHome device. Physical
endpoints use their verified MAC identity; Talk uses a separate virtual endpoint.
"""

from __future__ import annotations

import logging
import re

import voluptuous as vol
from homeassistant.config_entries import SOURCE_IMPORT, ConfigEntry
from homeassistant.const import __version__ as HA_VERSION
from homeassistant.core import HomeAssistant, ServiceCall, SupportsResponse
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.storage import Store

from . import (
    addon_bridge,
    answers_live,
    find_music,
    integration_watchdog,
    music_bridge,
    panel_live,
    photos,
    radio_live,
    recipe_phones,
    recipe_setup,
    recipes_bridge,
    robot_vehicle_control,
    tasks,
    wall_screen,
    weather_advice,
    weather_place,
)
from .native_timers import ADJUST, core_timers
from .panel import async_register_podview_panel, async_unload_podview_panel, panel_endpoints
from .recipe_upload import register_recipe_upload
from .robot_observation_snapshot import RobotObservationSnapshot
from .robot_snapshot import make_robot_snapshot_handler, make_robot_water_snapshot_handler
from .robot_snapshot import service_schema as robot_snapshot_schema
from .timer_bridge import TimerBridge
from .vehicle_snapshot import VehicleSnapshot

DOMAIN = "podvoice"
_LOGGER = logging.getLogger(__name__)


def duration(value: object) -> int:
    """Reject booleans, strings and fractions rather than silently coercing time."""
    if type(value) is not int or not 1 <= value <= 86400:
        raise vol.Invalid("seconds must be an integer from 1 to 86400")
    return value


def endpoint_identity(value: dict) -> dict:
    """Do not turn an arbitrary name into a claim of a physical device."""
    if value["kind"] == "voice_pe" and not re.fullmatch(
        r"(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}", value["identity"]
    ):
        raise vol.Invalid("Voice PE identity must be its verified MAC address")
    return value


ENDPOINT_SCHEMA = vol.All(
    vol.Schema(
        {
            vol.Required("endpoint"): vol.All(cv.string, vol.Length(min=1, max=80)),
            vol.Required("name"): vol.All(cv.string, vol.Length(min=1, max=120)),
            vol.Required("kind"): vol.In(("voice_pe", "talk")),
            vol.Required("identity"): vol.All(cv.string, vol.Length(min=1, max=120)),
        }
    ),
    endpoint_identity,
)
CONFIG_SCHEMA = vol.Schema(
    {
        DOMAIN: vol.Schema({vol.Required("endpoints"): vol.All(cv.ensure_list, [ENDPOINT_SCHEMA])}),
    },
    extra=vol.ALLOW_EXTRA,
)
READ_SCHEMA = vol.Schema({vol.Required("endpoint"): cv.string})
COMMAND_SCHEMA = vol.Schema(
    {
        vol.Required("endpoint"): cv.string,
        vol.Required("epoch"): cv.string,
        vol.Required("request_id"): cv.string,
        vol.Required("action"): vol.In(
            ("start", "cancel", "acknowledge_finished", "claim_alert", "report_alert")
        ),
        vol.Optional("seconds"): duration,
        vol.Optional("name", default=""): cv.string,
        vol.Optional("timer_id", default=""): cv.string,
        vol.Optional("language", default="da"): cv.string,
        vol.Optional("alert_id", default=""): cv.string,
        vol.Optional("phase", default=""): cv.string,
        vol.Optional("sink_id", default=""): cv.string,
    }
)


def timer_delta(value: object) -> int:
    if type(value) is not int or not 1 <= abs(value) <= 86400:
        raise vol.Invalid("delta_seconds must be a nonzero integer within 24 hours")
    return value


def timer_lookup(value: object) -> bool:
    if type(value) is not bool:
        raise vol.Invalid("lookup_only must be a boolean")
    return value


COMMAND_V2_SCHEMA = COMMAND_SCHEMA.extend(
    {
        vol.Required("action"): vol.In(
            ("start", "cancel", "acknowledge_finished", "claim_alert", "report_alert", "adjust")
        ),
        vol.Optional("delta_seconds"): vol.Any(None, timer_delta),
        vol.Optional("expected_revision", default=""): vol.Any(
            "", vol.Match(r"^(?:0|[1-9][0-9]{0,23})$")
        ),
        vol.Optional("lookup_only", default=False): timer_lookup,
    }
)
_PANEL_SERVICES_KEY = "podvoice_panel_services"
TIMER_STORE_KEY = "podvoice.timers"
TIMER_STORE_VERSION = 1
TIMER_SAVE_DELAY_S = 0.5


async def async_setup(hass: HomeAssistant, config: dict) -> bool:
    """Import explicit endpoint configuration into a genuine HA config entry."""
    if hass.http is not None:
        register_recipe_upload(hass)
    if DOMAIN not in config:
        return True
    hass.async_create_task(
        hass.config_entries.flow.async_init(
            DOMAIN,
            context={"source": SOURCE_IMPORT},
            data=config[DOMAIN],
        ),
        "PodVoice endpoint import",
    )
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Never drop an active timer's sole expiry handler during integration reload."""
    bridge = hass.data.get(DOMAIN)
    if bridge is None:
        return True
    if any(
        state.get("timers") or state.get("finished")
        for state in (bridge.snapshot(endpoint) for endpoint in bridge.devices)
    ):
        return False
    if not await async_unload_podview_panel(hass, entry):
        return False
    hass.services.async_remove(DOMAIN, "timer_status")
    hass.services.async_remove(DOMAIN, "timer_command")
    hass.services.async_remove(DOMAIN, "timer_command_v2")
    hass.services.async_remove(DOMAIN, "robot_snapshot")
    hass.services.async_remove(DOMAIN, "robot_water_snapshot")
    hass.services.async_remove(DOMAIN, "robot_observation_snapshot")
    history_owner = hass.data.get("podvoice_robot_history_owner")
    if isinstance(history_owner, dict):
        history_owner["owner"] = None
    hass.services.async_remove(DOMAIN, "vehicle_snapshot")
    for service in hass.data.pop(_PANEL_SERVICES_KEY, []):
        hass.services.async_remove(DOMAIN, service)
    photos.async_unload(hass)
    wall_screen.async_unload(hass)
    integration_watchdog.async_unload(hass)
    bridge.close()
    hass.data.pop(DOMAIN)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Register native timers and normal authenticated HA response services."""
    if DOMAIN in hass.data:
        raise HomeAssistantError("PodVoice timer bridge already registered")
    endpoints = entry.data["endpoints"]
    keys = [item["endpoint"] for item in endpoints]
    identities = [(item["kind"], item["identity"].lower()) for item in endpoints]
    if len(set(keys)) != len(keys) or len(set(identities)) != len(identities):
        raise HomeAssistantError("PodVoice endpoint identities must be unique")
    # Core's timer manager is not a public API and has changed between Core versions (native_timers.py).
    # One this integration does not know costs the timers only: everything else, PodView included, sets up.
    manager = core_timers(hass)
    if manager is None:
        _LOGGER.error(
            "Home Assistant %s has no timer manager PodVoice knows: timers are unavailable",
            HA_VERSION,
        )
    registry = dr.async_get(hass)
    devices = {}
    for item in endpoints:
        kind, identity = item["kind"], item["identity"].lower()
        # Separate integration identifier: don't merge into/overwrite an existing
        # ESPHome device or let its stock timer handler own the PodVoice speaker.
        device = registry.async_get_or_create(
            config_entry_id=entry.entry_id,
            identifiers={(DOMAIN, f"{kind}:{identity}")},
            name=item["name"],
            manufacturer="PodVoice",
            model="Voice PE endpoint" if kind == "voice_pe" else "Talk endpoint",
        )
        devices[item["endpoint"]] = device.id
    # The timers outlive an HA restart (timer_bridge.py): the bridge's state is written to HA's Store after every
    # change, from the data as it is at that moment (never re-read at shutdown, when Core's timers are gone).
    store = Store(hass, TIMER_STORE_VERSION, TIMER_STORE_KEY)
    saved = await store.async_load()

    def save(data: dict) -> None:
        store.async_delay_save(lambda: data, TIMER_SAVE_DELAY_S)

    bridge = TimerBridge(
        manager,
        devices,
        {
            item["endpoint"]: {"kind": item["kind"], "identity": item["identity"].lower()}
            for item in endpoints
        },
        saved=saved if isinstance(saved, dict) else None,
        save=save,
    )
    hass.data[DOMAIN] = bridge

    async def read(call: ServiceCall) -> dict:
        return bridge.snapshot(call.data["endpoint"])

    async def command(call: ServiceCall) -> dict:
        return bridge.command(**call.data)

    hass.services.async_register(
        DOMAIN,
        "timer_status",
        read,
        schema=READ_SCHEMA,
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        "timer_command",
        command,
        schema=COMMAND_SCHEMA,
        supports_response=SupportsResponse.ONLY,
    )
    if all(callable(getattr(manager, method, None)) for method in ADJUST):
        hass.services.async_register(
            DOMAIN,
            "timer_command_v2",
            command,
            schema=COMMAND_V2_SCHEMA,
            supports_response=SupportsResponse.ONLY,
        )
    robot_reader = make_robot_snapshot_handler(hass, er.async_get, dr.async_get)
    water_reader = make_robot_water_snapshot_handler(hass, er.async_get, dr.async_get)
    observation_reader = RobotObservationSnapshot(hass)
    vehicle_reader = VehicleSnapshot(hass, entry)

    async def robot_snapshot(call: ServiceCall) -> dict:
        try:
            return await robot_reader(call)
        except ValueError:
            raise HomeAssistantError("Robot snapshot unavailable") from None

    async def robot_water_snapshot(call: ServiceCall) -> dict:
        try:
            return await water_reader(call)
        except ValueError:
            raise HomeAssistantError("Robot water snapshot unavailable") from None

    async def robot_observation_snapshot(call: ServiceCall) -> dict:
        try:
            return await observation_reader.async_read(call)
        except ValueError:
            raise HomeAssistantError("Robot observation unavailable") from None

    async def vehicle_snapshot(call: ServiceCall) -> dict:
        try:
            return await vehicle_reader.async_read(call)
        except ValueError:
            raise HomeAssistantError("Vehicle snapshot unavailable") from None

    hass.services.async_register(
        DOMAIN,
        "robot_snapshot",
        robot_snapshot,
        schema=robot_snapshot_schema(),
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        "robot_water_snapshot",
        robot_water_snapshot,
        schema=robot_snapshot_schema(),
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        "robot_observation_snapshot",
        robot_observation_snapshot,
        schema=vol.Schema({vol.Required("binding"): dict}, extra=vol.PREVENT_EXTRA),
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        "vehicle_snapshot",
        vehicle_snapshot,
        schema=vol.Schema(
            {
                vol.Required("config_entry_id"): vol.All(str, vol.Length(min=1, max=128)),
                vol.Required("device_id"): vol.All(str, vol.Length(min=1, max=128)),
                vol.Required("entities"): dict,
                vol.Optional("trunk_control"): bool,
                vol.Optional("include_charge_eta"): bool,
            },
            extra=vol.PREVENT_EXTRA,
        ),
        supports_response=SupportsResponse.ONLY,
    )
    # The panel's own services (robot/vehicle commands, radio, the PodVoice add-on bridge).
    panel_services: list[str] = []
    for module in (
        robot_vehicle_control,
        music_bridge,
        addon_bridge,
        find_music,
        answers_live,
        radio_live,
        recipes_bridge,
        recipe_phones,
        recipe_setup,
        tasks,
        panel_live,
        weather_place,
        weather_advice,
        photos,
        wall_screen,
        integration_watchdog,
    ):
        try:
            panel_services.extend(await module.async_setup_services(hass, entry))
        except Exception:
            # One feature that cannot start (say, after a Core update) costs that feature only: the others
            # and the PodView panel still set up, and the log names the one that failed.
            _LOGGER.exception("PodVoice could not set up %s", module.__name__.rpartition(".")[2])
    hass.data[_PANEL_SERVICES_KEY] = panel_services
    # Last, and never fatal: a missing bundle must not take the timer services down.
    await async_register_podview_panel(hass, panel_endpoints(endpoints, devices), entry)
    return True
