"""The wall writes anonymous fault counts. Only administrators can read the grouped result."""

from __future__ import annotations

import asyncio
import json
import re
import secrets
from collections import deque
from contextlib import suppress
from time import monotonic, time
from typing import Any

import voluptuous as vol
from aiohttp import ClientTimeout
from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.storage import Store

from .panel_fault_data import DEVICE_EVENTS, clean_batch, merge_batch, prune, with_voice

_KEY = "podvoice.panel_faults"
_PER_MINUTE = 12


class _Faults:
    def __init__(self) -> None:
        self.lock = asyncio.Lock()
        self.device_events: dict[str, str] = {}
        # Only in memory, across reconnects. Server-side watchdog reports have their own allowance.
        self.recent: dict[str | None, deque[float]] = {}

    def allow(self, user_id: str | None) -> bool:
        now = monotonic()
        for user, entries in list(self.recent.items()):
            while entries and entries[0] <= now - 60:
                entries.popleft()
            if not entries:
                del self.recent[user]
        bucket = self.recent.setdefault(user_id, deque())
        if len(bucket) >= _PER_MINUTE:
            return False
        bucket.append(now)
        return True


async def _load(hass: HomeAssistant) -> dict:
    data = await Store(hass, 1, _KEY, private=True).async_load()
    if data is None:
        return {}
    if not isinstance(data, dict):
        raise ValueError("Invalid panel fault store")
    return data


async def store_batch(hass: HomeAssistant, msg: dict, *, user_id: str | None = None) -> bool:
    """Only acknowledge a batch confirmed on disk, including after a lost reply."""
    faults: _Faults = hass.data[_KEY]
    if not faults.allow(user_id):
        return False
    now = int(time())
    batch = clean_batch(msg, now)
    if not batch:
        return False
    async with faults.lock:
        try:
            before = await _load(hass)
            after = merge_batch(before, batch, now)
            if after == before:
                return True
            await Store(hass, 1, _KEY, private=True, atomic_writes=True).async_save(after)
            # Store can absorb a disk error. Read through a fresh instance before clearing the client queue.
            return await _load(hass) == after
        except Exception:
            # Never echo or log a submitted payload. The panel retains this batch for retry.
            return False


def record_device_fault(
    hass: HomeAssistant, event: str, *, active: bool = True, bundle: str | None = None
) -> None:
    """Observe an HA-owned wall fault once per incident. Never infer blocked taps from silence."""
    from .panel_ws import panel_health

    faults: _Faults | None = hass.data.get(_KEY)
    if faults is None or type(event) is not str or event not in DEVICE_EVENTS:
        return
    if type(active) is not bool or active == (event in faults.device_events):
        return
    if active:
        if bundle is None:
            bundle = panel_health(hass).expected_bundle
        if not isinstance(bundle, str) or not re.fullmatch(r"[a-f0-9]{12}", bundle):
            return
        faults.device_events[event] = bundle
    else:
        bundle = faults.device_events.pop(event)
    row = {
        "screen": "other",
        "action": event,
        "code": DEVICE_EVENTS[event] if active else "recovered",
        "count": 1,
        "max_ms": 0,
    }
    batch = {"batch": secrets.token_hex(16), "at": int(time()), "bundle": bundle, "rows": [row]}
    hass.async_create_task(store_batch(hass, batch))


# Validate the entire payload in clean_batch, including extra keys. HA's default validation
# errors quote invalid fields in logs and responses, which could echo private input.
@websocket_api.websocket_command({vol.Required("type"): "podvoice/panel_faults", vol.Extra: object})
@websocket_api.async_response
async def ws_panel_faults(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    user = connection.user
    stored = False
    if user and user.is_active:
        payload = {k: v for k, v in msg.items() if k not in ("type", "id")}
        stored = await store_batch(hass, payload, user_id=user.id)
    connection.send_result(msg["id"], {"stored": stored})


async def _read_voice(hass: HomeAssistant) -> dict | None:
    """Never use ingress credentials. A stopped/old add-on cannot hide the panel report."""
    try:
        session = async_get_clientsession(hass)
        async with session.get(
            "http://127.0.0.1:8098/internal/voice-faults",
            timeout=ClientTimeout(total=2),
            headers={"X-PodVoice-Reader": "panel-fault-summary"},
            allow_redirects=False,
        ) as response:
            if response.status != 200 or response.content_type != "application/json":
                return None
            body = bytearray()
            async for chunk in response.content.iter_chunked(65536):
                body.extend(chunk)
                if len(body) > 2 * 1024 * 1024:
                    return None
            return json.loads(body)
    except Exception:
        return None


@websocket_api.require_admin
@websocket_api.websocket_command({vol.Required("type"): "podvoice/panel_fault_summary"})
@websocket_api.async_response
async def ws_panel_fault_summary(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    if not connection.user.is_active:
        connection.send_error(msg["id"], websocket_api.ERR_UNAUTHORIZED, "Active admin required")
        return
    voice = await _read_voice(hass)
    faults: _Faults = hass.data[_KEY]
    async with faults.lock:
        try:
            data = await _load(hass)
            now = int(time())
            result = with_voice(data, now, voice)
        except Exception:
            connection.send_error(msg["id"], "unknown_error", "Could not read panel faults")
            return
        # A quiet wall can go for weeks without writes. Maintenance must not mask a good read.
        if data:
            with suppress(Exception):
                kept = prune(data, now)
                if kept != data:
                    await Store(hass, 1, _KEY, private=True, atomic_writes=True).async_save(kept)
    connection.send_result(msg["id"], result)


def register_panel_faults(hass: HomeAssistant) -> None:
    """Called once with the other panel commands. No disk access during HA startup."""
    hass.data[_KEY] = _Faults()
    websocket_api.async_register_command(hass, ws_panel_faults)
    websocket_api.async_register_command(hass, ws_panel_fault_summary)
