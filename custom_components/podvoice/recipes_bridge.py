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

``podvoice.recipe_add`` sends one link from the wall's »Tilføj opskrift« (Opskrifter → +) to the add-on
(``POST /view/api/recipes/add``): the iPhone shortcut's own import, dedupe and upload journal, without the upload code.
Any active, signed-in Home Assistant user may add; ``retry`` (the panel's »Prøv igen«) clears a rejection the page's
own answer caused before the one new import. It answers the receipt (``id``, ``status`` and, when there is one, its
``reason``, ``title`` and ``existing`` link) or a closed error; the link itself is never logged.
"""

from __future__ import annotations

import json
import logging
import re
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
ADDON_ADD = "http://127.0.0.1:8098/view/api/recipes/add"
SUBMISSIONS_PATH = "/api/podvoice/recipe-submissions"
MAX_UPLOADS = 20
# 20 rows of a link, a title and a message each, plus the shortcut facts.
MAX_UPLOAD_BYTES = 256 * 1024
UPLOAD_FIELDS = {
    "id",
    "url",
    "title",
    "status",
    "message",
    "reason",
    "existing",
    "receivedAt",
    "updatedAt",
}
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
ADD_SCHEMA = vol.Schema(
    {
        vol.Required("url"): vol.All(str, vol.Length(min=1, max=2048)),
        vol.Optional("retry", default=False): bool,
    },
    extra=vol.PREVENT_EXTRA,
)
# The bridge waits this long for the add-on's receipt (the add-on answers within 6 s; the import goes on after).
ADD_TIMEOUT_S = 10
# The add-on's refusals of a link that mean something to the panel; any other is a plain refusal.
ADD_ERRORS = {
    "invalid_recipe_submission",
    "recipe_rejected",
    "recipes_unavailable",
    "recipe_request_timeout",
}
RECEIPT_STATUSES = {"received", "importing", "saved", "duplicate", "rejected", "failed"}


_SHORTCUT_LINK = re.compile(r"https://www\.icloud\.com/shortcuts/[0-9A-Za-z-]{8,64}")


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


async def add_recipe(hass: HomeAssistant, url: str, *, retry: bool = False) -> dict[str, Any]:
    """One link to the add-on's import; never raises, never retries."""
    session = async_get_clientsession(hass)
    try:
        async with session.post(
            ADDON_ADD,
            json={"url": url, "retry": retry},
            headers={"X-PodView-Request": "1"},
            allow_redirects=False,
            timeout=ClientTimeout(total=ADD_TIMEOUT_S),
        ) as response:
            if response.content_type != "application/json":
                return _failure("addon_unavailable")
            payload = json.loads(await response.content.read(4096))
            status = response.status
    except TimeoutError:
        # Sent, and no answer in time: the add-on may have it (the panel says so; a new send is safe).
        return _failure("recipe_request_timeout")
    except (ClientError, ValueError):
        return _failure("addon_unavailable")
    if not isinstance(payload, dict):
        return _failure("addon_unavailable" if status >= 500 else "addon_refused")
    if status in {200, 202} and isinstance(payload.get("id"), str):
        receipt = payload.get("status")
        if receipt not in RECEIPT_STATUSES:
            return _failure("addon_refused")
        result: dict[str, Any] = {"ok": True, "id": payload["id"], "status": receipt}
        for key in ("reason", "title", "existing"):
            if isinstance(payload.get(key), str):
                result[key] = payload[key]
        return result
    error = payload.get("error")
    if error in ADD_ERRORS:
        return _failure(error)
    if error == "recipe_payload_too_large":
        return _failure("invalid_recipe_submission")
    return _failure("addon_unavailable" if status >= 500 else "addon_refused")


def _upload_row(value: object) -> dict[str, Any] | None:
    if not isinstance(value, dict) or not isinstance(value.get("id"), str):
        return None
    row = {key: value[key] for key in UPLOAD_FIELDS if key in value}
    for key in ("url", "title", "status", "message", "reason", "existing"):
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


def _external(hass: HomeAssistant) -> bool:
    """Whether this Home Assistant has an address away from home (its external URL or Home Assistant Cloud)."""
    from homeassistant.helpers.network import NoURLAvailableError, get_url

    try:
        get_url(hass, allow_internal=False)
    except NoURLAvailableError:
        return False
    return True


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
    link = shortcut.get("link")
    return {
        "ok": True,
        # None: the journal could not be read (the panel says so); [] is no uploads yet.
        "uploads": uploads,
        "shortcut": {
            "version": shortcut.get("version") if type(shortcut.get("version")) is int else None,
            "outdated": isinstance(outdated, dict),
            # Apple's page for the shared shortcut (no secret); None: not shared yet, so nothing to set up.
            "link": link if isinstance(link, str) and _SHORTCUT_LINK.fullmatch(link) else None,
            "address": _address(hass),
            "external": _external(hass),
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

    async def recipe_add(call: ServiceCall) -> ServiceResponse:
        user_id = call.context.user_id
        user = await hass.auth.async_get_user(user_id) if user_id else None
        if user is None or not user.is_active:
            raise Unauthorized(context=call.context)
        result = await add_recipe(hass, call.data["url"], retry=bool(call.data.get("retry", False)))
        if not result["ok"]:
            # The code only; never the link.
            _LOGGER.debug("PodVoice recipe add failed: %s", result["error"])
        return result

    hass.services.async_register(
        DOMAIN,
        "recipe_add",
        recipe_add,
        schema=ADD_SCHEMA,
        supports_response=SupportsResponse.ONLY,
    )
    return ["recipes_snapshot", "recipe_uploads", "recipe_delete", "recipe_add"]
