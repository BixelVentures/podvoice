"""Panel service: the PodVoice add-on's recipe catalog (Opskrifter), read through this integration.

``podvoice.recipes_snapshot`` reads the add-on's published catalog (``GET /view/api/recipes``) on its PodView port,
as ``podvoice.answers_snapshot`` reads the saved answers (addon_bridge.py): loopback on the host network, no token or
ingress identity sent, nothing stored or logged but a closed error code. Only an active, signed-in Home Assistant
user (the panel) may read it. The panel validates every recipe itself and keeps the cooking session (the active
recipe and its ticked steps) in the wall's own browser, as the old wall page did.

``podvoice.recipe_uploads`` reads the add-on's upload journal and the iPhone shortcut's facts
(``GET /view/api/recipe-uploads``): the latest uploads with their status (Uploadhistorik), the shortcut's version and
whether an iPhone posted with an older one, and the address the shortcut posts to (this Home Assistant's own URL,
external first). The upload code goes to Home Assistant administrators only, as the old wall showed it; it is never
logged.

``podvoice.recipe_delete`` deletes one recipe from the add-on's catalog (``POST /view/api/recipes/delete``, Opskrift's
»Slet opskrift« after the panel's confirmation), named by its source link as the catalog shows it. Only an active,
signed-in Home Assistant user may delete; it is sent once and never retried, and nothing but a closed code is logged.
"""

from __future__ import annotations

import json
import logging
from typing import Any

import voluptuous as vol
from aiohttp import ClientError, ClientTimeout
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers.aiohttp_client import async_get_clientsession

DOMAIN = "podvoice"
_LOGGER = logging.getLogger(__name__)

ADDON_RECIPES = "http://127.0.0.1:8098/view/api/recipes"
ADDON_UPLOADS = "http://127.0.0.1:8098/view/api/recipe-uploads"
ADDON_DELETE = "http://127.0.0.1:8098/view/api/recipes/delete"
SUBMISSIONS_PATH = "/api/podvoice/recipe-submissions"
MAX_UPLOADS = 20
# 20 rows of a link, a title and a message each, plus the shortcut facts.
MAX_UPLOAD_BYTES = 256 * 1024
UPLOAD_FIELDS = {"id", "url", "title", "status", "message", "receivedAt", "updatedAt"}
TIMEOUT_S = 6
# The bundled catalog is 15 KiB; a household's uploads stay far below this.
MAX_BYTES = 2 * 1024 * 1024
MAX_RECIPES = 500
# The add-on's own refusals that mean something to the panel; anything else is a plain refusal.
ADDON_ERRORS = {"recipes_unavailable"}
# A delete's own outcomes the panel can say something about.
DELETE_ERRORS = {"recipes_unavailable", "recipe_not_found"}

RECIPES_SCHEMA = vol.Schema({}, extra=vol.PREVENT_EXTRA)
DELETE_SCHEMA = vol.Schema(
    {vol.Required("url"): vol.All(str, vol.Length(min=1, max=2048))}, extra=vol.PREVENT_EXTRA
)


def _failure(error: str) -> dict[str, Any]:
    return {"ok": False, "error": error}


async def read_recipes(hass: HomeAssistant) -> dict[str, Any]:
    """One read of the add-on's recipe catalog; never raises, never retries."""
    session = async_get_clientsession(hass)
    try:
        async with session.get(
            ADDON_RECIPES,
            allow_redirects=False,
            timeout=ClientTimeout(total=TIMEOUT_S),
        ) as response:
            if response.content_type != "application/json":
                return _failure("addon_unavailable")
            body = bytearray()
            async for chunk in response.content.iter_chunked(65536):
                body.extend(chunk)
                if len(body) > MAX_BYTES:
                    return _failure("unreadable")
            payload = json.loads(body)
            status = response.status
    except (ClientError, TimeoutError, ValueError):
        return _failure("addon_unavailable")
    if status != 200:
        error = payload.get("error") if isinstance(payload, dict) else None
        if error in ADDON_ERRORS:
            return _failure(error)
        return _failure("addon_unavailable" if status >= 500 else "addon_refused")
    if not isinstance(payload, dict) or set(payload) != {"recipes"}:
        return _failure("unreadable")
    recipes = payload["recipes"]
    if (
        not isinstance(recipes, list)
        or len(recipes) > MAX_RECIPES
        or not all(isinstance(recipe, dict) for recipe in recipes)
    ):
        return _failure("unreadable")
    return {"ok": True, "recipes": recipes}


async def delete_recipe(hass: HomeAssistant, url: str) -> dict[str, Any]:
    """One delete of a recipe in the add-on's catalog; never raises, never retries."""
    session = async_get_clientsession(hass)
    try:
        async with session.post(
            ADDON_DELETE,
            json={"url": url},
            headers={"X-PodView-Request": "1"},
            allow_redirects=False,
            timeout=ClientTimeout(total=TIMEOUT_S),
        ) as response:
            if response.content_type != "application/json":
                return _failure("addon_unavailable")
            payload = json.loads(await response.content.read(4096))
            status = response.status
    except (ClientError, TimeoutError, ValueError):
        return _failure("addon_unavailable")
    if status == 200 and payload == {"ok": True}:
        return {"ok": True}
    error = payload.get("error") if isinstance(payload, dict) else None
    if error in DELETE_ERRORS:
        return _failure(error)
    return _failure("addon_unavailable" if status >= 500 else "addon_refused")


def _upload_row(value: object) -> dict[str, Any] | None:
    if not isinstance(value, dict) or not isinstance(value.get("id"), str):
        return None
    row = {key: value[key] for key in UPLOAD_FIELDS if key in value}
    for key in ("url", "title", "status", "message"):
        if key in row and not isinstance(row[key], str):
            row.pop(key)
    for key in ("receivedAt", "updatedAt"):
        if key in row and (isinstance(row[key], bool) or not isinstance(row[key], (int, float))):
            row.pop(key)
    return row


def _address(hass: HomeAssistant) -> str | None:
    """Where the iPhone shortcut posts: this Home Assistant's URL (external first), or None (the panel's own)."""
    from homeassistant.helpers.network import NoURLAvailableError, get_url

    try:
        base = get_url(hass, prefer_external=True, allow_cloud=True)
    except NoURLAvailableError:
        return None
    return base.rstrip("/") + SUBMISSIONS_PATH


async def read_uploads(hass: HomeAssistant, *, admin: bool) -> dict[str, Any]:
    """One read of the add-on's upload journal and shortcut facts; never raises, never retries."""
    session = async_get_clientsession(hass)
    try:
        async with session.get(
            ADDON_UPLOADS,
            allow_redirects=False,
            timeout=ClientTimeout(total=TIMEOUT_S),
        ) as response:
            if response.status != 200 or response.content_type != "application/json":
                return _failure("addon_unavailable" if response.status >= 500 else "addon_refused")
            body = bytearray()
            async for chunk in response.content.iter_chunked(65536):
                body.extend(chunk)
                if len(body) > MAX_UPLOAD_BYTES:
                    return _failure("unreadable")
            payload = json.loads(body)
    except (ClientError, TimeoutError, ValueError):
        return _failure("addon_unavailable")
    shortcut = payload.get("shortcut") if isinstance(payload, dict) else None
    if not isinstance(shortcut, dict) or "uploads" not in payload:
        return _failure("unreadable")
    raw = payload["uploads"]
    uploads = (
        None
        if not isinstance(raw, list)
        else [row for row in map(_upload_row, raw[:MAX_UPLOADS]) if row is not None]
    )
    code = shortcut.get("uploadCode")
    outdated = shortcut.get("outdated")
    return {
        "ok": True,
        # None: the journal could not be read (the panel says so); [] is no uploads yet.
        "uploads": uploads,
        "shortcut": {
            "version": shortcut.get("version") if type(shortcut.get("version")) is int else None,
            "outdated": isinstance(outdated, dict),
            "address": _address(hass),
            "uploadCodeSet": isinstance(code, str) and len(code) >= 32,
            "uploadCode": code if admin and isinstance(code, str) and len(code) >= 32 else None,
        },
    }


async def async_setup_services(hass: HomeAssistant, entry: ConfigEntry) -> list[str]:
    """Register this module's services; return their names so unload removes them."""

    async def recipes_snapshot(call: ServiceCall) -> ServiceResponse:
        user_id = call.context.user_id
        user = await hass.auth.async_get_user(user_id) if user_id else None
        if user is None or not user.is_active:
            raise Unauthorized(context=call.context)
        result = await read_recipes(hass)
        if not result["ok"]:
            # The code only; never a recipe or any credential.
            _LOGGER.debug("PodVoice recipes read failed: %s", result["error"])
        return result

    async def recipe_uploads(call: ServiceCall) -> ServiceResponse:
        user_id = call.context.user_id
        user = await hass.auth.async_get_user(user_id) if user_id else None
        if user is None or not user.is_active:
            raise Unauthorized(context=call.context)
        result = await read_uploads(hass, admin=bool(user.is_admin))
        if not result["ok"]:
            # The code only; never an upload, a link or the upload code.
            _LOGGER.debug("PodVoice recipe uploads read failed: %s", result["error"])
        return result

    hass.services.async_register(
        DOMAIN,
        "recipes_snapshot",
        recipes_snapshot,
        schema=RECIPES_SCHEMA,
        supports_response=SupportsResponse.ONLY,
    )

    async def recipe_delete(call: ServiceCall) -> ServiceResponse:
        user_id = call.context.user_id
        user = await hass.auth.async_get_user(user_id) if user_id else None
        if user is None or not user.is_active:
            raise Unauthorized(context=call.context)
        result = await delete_recipe(hass, call.data["url"])
        if not result["ok"]:
            # The code only; never the recipe or its link.
            _LOGGER.debug("PodVoice recipe delete failed: %s", result["error"])
        return result

    hass.services.async_register(
        DOMAIN,
        "recipe_uploads",
        recipe_uploads,
        schema=RECIPES_SCHEMA,
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN,
        "recipe_delete",
        recipe_delete,
        schema=DELETE_SCHEMA,
        supports_response=SupportsResponse.ONLY,
    )
    return ["recipes_snapshot", "recipe_uploads", "recipe_delete"]
