"""The iPhones that can send recipes, and what they do right now, for the walls' Opskrifter.

Two things, both small. The phones: an iPhone's shortcut that has been connected (recipe_setup.py) is kept by its own
name in Home Assistant's storage, so the wall can say who is ready. A phone counts only while the upload code it was
given is still PodVoice's own: a changed code empties the list by itself. The code is never stored, only a
fingerprint of it.

The moments: a phone opened the setup page, one is connected, a recipe has come. They are pushed to the walls that
have Opskrifter open (``podvoice/recipe_phones_subscribe``, any signed-in user) and kept nowhere.
Nothing here is logged: a phone's name is personal.
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Callable
from typing import Any

import voluptuous as vol
from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.storage import Store

from .recipes_bridge import read_uploads

STORE_KEY = "podvoice.recipe_phones"
STORE_VERSION = 1
MAX_PHONES = 10
MAX_NAME = 40
_KEY = "podvoice_recipe_phones"
_REGISTERED_KEY = "podvoice_recipe_phones_registered"


def fingerprint(code: str) -> str:
    return hashlib.sha256(b"podview-recipe-phone:" + code.encode()).hexdigest()


def phone_name(value: object) -> str:
    """The iPhone's own name as the wall may show it (»iPhone« when it says none)."""
    text = re.sub(r"[\x00-\x1f\x7f<>]+", " ", value) if isinstance(value, str) else ""
    return " ".join(text.split())[:MAX_NAME].strip() or "iPhone"


class RecipePhones:
    """The connected phones (newest first) and the walls that follow them."""

    def __init__(self, store: Any) -> None:
        self._store = store
        self._phones: list[dict[str, str]] | None = None
        self._listeners: set[Callable[[dict], None]] = set()

    async def _load(self) -> list[dict[str, str]]:
        if self._phones is None:
            try:
                saved = await self._store.async_load()
            except (OSError, ValueError, HomeAssistantError):
                saved = None  # Who is ready is a courtesy: a recipe on its way never fails for it.
            rows = saved.get("phones") if isinstance(saved, dict) else None
            self._phones = [
                {"name": row["name"], "code": row["code"]}
                for row in (rows if isinstance(rows, list) else [])
                if isinstance(row, dict)
                and isinstance(row.get("name"), str)
                and isinstance(row.get("code"), str)
            ][:MAX_PHONES]
        return self._phones

    async def names(self, code: str | None) -> list[str]:
        """Who is ready with this upload code (every phone while the code cannot be read)."""
        phones = await self._load()
        mark = fingerprint(code) if code else None
        return [phone["name"] for phone in phones if mark is None or phone["code"] == mark]

    async def connect(self, name: str, code: str) -> None:
        mark = fingerprint(code)
        others = [
            phone for phone in await self._load() if phone["name"] != name and phone["code"] == mark
        ]
        self._phones = [{"name": name, "code": mark}, *others][:MAX_PHONES]
        await self._store.async_save({"phones": self._phones})
        self.push({"event": "connected", "phones": await self.names(code)})

    @callback
    def push(self, event: dict) -> None:
        for listener in list(self._listeners):
            listener(event)

    @callback
    def listen(self, listener: Callable[[dict], None]) -> Callable[[], None]:
        self._listeners.add(listener)
        return lambda: self._listeners.discard(listener)


def recipe_phones(hass: HomeAssistant) -> RecipePhones:
    phones = hass.data.get(_KEY)
    if phones is None:
        store = Store(hass, STORE_VERSION, STORE_KEY, private=True)
        phones = hass.data[_KEY] = RecipePhones(store)
    return phones


def receipt_event(status: int, payload: dict) -> dict | None:
    """What the walls hear of the add-on's answer to an iPhone: a recipe has come, by its id in the upload journal.

    None for what brings no recipe (the iPhone itself says why) and for a request without the right code."""
    if status not in {200, 202} or payload.get("status") not in {"received", "importing", "saved"}:
        return None
    receipt = payload.get("id")
    return {"event": "receipt", "id": receipt} if isinstance(receipt, str) else None


@websocket_api.websocket_command({vol.Required("type"): "podvoice/recipe_phones_subscribe"})
@websocket_api.async_response
async def ws_recipe_phones_subscribe(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    """The connected phones, then every moment, while the wall has Opskrifter open."""
    phones = recipe_phones(hass)
    msg_id = msg["id"]

    @callback
    def send(event: dict) -> None:
        connection.send_message(websocket_api.event_message(msg_id, event))

    connection.subscriptions[msg_id] = phones.listen(send)
    connection.send_result(msg_id)
    result = await read_uploads(hass, admin=True)
    code = result["shortcut"]["uploadCode"] if result.get("ok") else None
    send({"event": "phones", "phones": await phones.names(code)})


async def async_setup_services(hass: HomeAssistant, entry: Any) -> list[str]:
    """Register the websocket command once per HA run (it outlives an entry reload); no services."""
    if not hass.data.get(_REGISTERED_KEY):
        hass.data[_REGISTERED_KEY] = True
        websocket_api.async_register_command(hass, ws_recipe_phones_subscribe)
    return []
