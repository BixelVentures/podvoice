"""The wall's long-press conversation: a long press on PodView's Svar key talks to PodVoice's engine, relayed by Home Assistant.

The panel never talks to the add-on itself. ``/api/podvoice/wall_talk?room=<room>`` is an authenticated HA view (the
browser cannot set headers on a WebSocket, so the panel opens it on a path HA signed for it: ``auth/sign_path``). It
upgrades to a WebSocket and relays frames both ways to the add-on's Talk engine on the host network,
``ws://127.0.0.1:8098/api/talk?room=<room>``: the same engine a Voice PE wakes, speaking for that room.

Bounded on purpose: one wall talk at a time (a new one replaces the old: the last press wins), a short connect
deadline, a ceiling on a talk's length, small frames from the panel and only the message types the panel's client
sends (the Live WebRTC handshake among them: the wall's microphone and the model's voice run peer to peer, only the
signalling crosses this relay), closed close codes. A reply the engine announces (``play``) is rewritten to a one-shot path under this view, so
the add-on's reply token never reaches the browser; ``/api/podvoice/wall_talk/reply/<id>`` streams it back. Nothing
logged here carries audio, transcripts or tokens: only the room and how a talk ended.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import re
import secrets
from collections import OrderedDict
from typing import Any

import voluptuous as vol
from aiohttp import ClientError, ClientTimeout, WSMsgType, web
from homeassistant.components import websocket_api
from homeassistant.components.http import KEY_HASS, HomeAssistantView
from homeassistant.components.http.const import KEY_HASS_USER
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession

DOMAIN = "podvoice"
_LOGGER = logging.getLogger(f"{__package__}.wall_talk")
_STATE_KEY = "podvoice_wall_talk"

ADDON = "http://127.0.0.1:8098"
TALK_PATH = "/api/podvoice/wall_talk"
REPLY_PATH = f"{TALK_PATH}/reply"
CONNECT_TIMEOUT_S = 5.0
MAX_TALK_S = 15 * 60
# 20 ms of 24 kHz mono PCM16 is 960 bytes; a frame many times that is not a microphone.
MAX_PANEL_FRAME = 16384
MAX_PANEL_TEXT = 4096
# A Live WebRTC offer carries its whole SDP (gathered ICE candidates); the engine takes up to 64 KiB.
MAX_PANEL_OFFER = 65536
MAX_ADDON_FRAME = 262144
MAX_REPLY_BYTES = 32 * 1024 * 1024
REPLY_READ_TIMEOUT_S = 20.0
KEPT_REPLIES = 8
# What the panel's client sends (podview/src/panel/wall-talk.ts); anything else stays on the wall.
PANEL_TYPES = frozenset(
    {
        "wake",
        "stop",
        "media",
        "ping",
        "playback_stopped",
        "mic_config",
        "mic_muted",
        "navigate_result",
        # What was changed on the answer that is open while Chad listens (podview_receipts.wall_use).
        "answer_use",
        # The Live WebRTC handshake and its reports (the Talk tab's; gatekeeper/talk.py run_talk).
        "live_offer",
        "live_instant_started",
        "live_started",
        "live_stopped",
        "live_fault",
        "live_resumed",
        "live_held",
        "live_activity",
    }
)
ROOM = re.compile(r"[A-Za-z0-9_-]{1,80}")
INSTANT_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
REPLY_ID = re.compile(r"[A-Za-z0-9_-]{16,64}")
ADDON_REPLY = re.compile(
    r"reply/(?:live/[A-Za-z0-9_-]{1,64}\.wav|[A-Za-z0-9_-]{1,64}\.flac)(?:\?t=[A-Za-z0-9_-]{1,128})?"
)
REPLY_TYPES = {"audio/wav", "audio/x-wav", "audio/flac"}

# Closed close codes the panel reads (4000-4999 are the application's own).
CLOSE_NORMAL = 1000
CLOSE_TOO_BIG = 1009
CLOSE_UNKNOWN_ROOM = 4404
CLOSE_TOO_LONG = 4408
CLOSE_REPLACED = 4409
CLOSE_UNAVAILABLE = 4503
# The close reason of CLOSE_UNAVAILABLE while the add-on is on its way up.
STARTING = b"starting"
SUPERVISOR_TIMEOUT_S = 1.0


async def _addon_starting(hass: HomeAssistant) -> bool:
    """The Supervisor runs the add-on, but nothing answers yet: it is starting, not gone."""
    try:
        from homeassistant.components.hassio.handler import get_supervisor_client

        async with asyncio.timeout(SUPERVISOR_TIMEOUT_S):
            addons = await get_supervisor_client(hass).addons.list()
        states = [
            str(getattr(addon.state, "value", addon.state))
            for addon in addons
            if isinstance(addon.slug, str) and addon.slug.rpartition("_")[2] == DOMAIN
        ]
    except Exception:  # No Supervisor (HA Core), or it did not answer: nothing is known.
        return False
    return len(states) == 1 and states[0] in {"started", "startup"}


def _rooms(hass: HomeAssistant) -> set[str]:
    """The rooms this integration knows: its configured PodVoice endpoints."""
    bridge = hass.data.get(DOMAIN)
    devices = getattr(bridge, "devices", None)
    return set(devices) if isinstance(devices, dict) else set()


def _room(request: web.Request) -> str | None:
    """Exactly one well-formed ``room``; nothing else but HA's own signature."""
    query = request.query
    if set(query) - {"room", "authSig"} or len(query.getall("room", [])) != 1:
        return None
    room = query["room"]
    return room if ROOM.fullmatch(room) else None


def _instant_owner(user_id: str) -> str:
    """Bind the ticket to the HA login without sending the user ID to the add-on."""
    return hashlib.sha256(user_id.encode()).hexdigest()


@websocket_api.websocket_command(
    {
        vol.Required("type"): "podvoice/prepare_live",
        vol.Required("room"): vol.All(str, vol.Length(min=1, max=80)),
        vol.Required("sdp"): vol.All(str, vol.Length(min=1, max=MAX_PANEL_OFFER)),
    }
)
@websocket_api.async_response
async def ws_prepare_live(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    """Prepare an optional ticket. An unavailable add-on leaves ordinary Talk usable."""
    user = connection.user
    if not user or not user.is_active or not user.id:
        connection.send_error(msg["id"], "unauthorized", "Active user required")
        return
    room, sdp = msg["room"], msg["sdp"]
    if (
        not ROOM.fullmatch(room)
        or room not in _rooms(hass)
        or not sdp.isascii()
        or not sdp.startswith(("v=0\r\n", "v=0\n"))
        or "\x00" in sdp
    ):
        connection.send_error(msg["id"], "invalid_format", "Invalid Live offer")
        return
    try:
        async with async_get_clientsession(hass).post(
            f"{ADDON}/api/talk/prepare",
            headers={"X-PodVoice-Reader": "live-prepare"},
            json={"room": room, "sdp": sdp, "owner": _instant_owner(user.id)},
            allow_redirects=False,
            timeout=ClientTimeout(total=CONNECT_TIMEOUT_S),
        ) as upstream:
            if upstream.status == 200:
                body = bytearray()
                async for chunk in upstream.content.iter_chunked(MAX_PANEL_TEXT):
                    body.extend(chunk)
                    if len(body) > MAX_PANEL_TEXT:
                        raise ValueError
                result = json.loads(body)
                if isinstance(result, dict):
                    token, ttl = result.get("token"), result.get("ttl_s")
                    if (
                        isinstance(token, str)
                        and INSTANT_TOKEN.fullmatch(token)
                        and type(ttl) in (float, int)
                        and 0 < ttl <= 600
                    ):
                        connection.send_result(msg["id"], {"token": token, "ttl_s": ttl})
                        return
    except (ClientError, TimeoutError, OSError, ValueError, RecursionError):
        pass
    connection.send_error(msg["id"], "unavailable", "Live preparation unavailable")


class _Talk:
    """One wall talk: the panel's socket, the add-on's socket and the replies announced on it."""

    def __init__(self, room: str, panel: web.WebSocketResponse) -> None:
        self.room = room
        self.user_id: str | None = None
        self.panel = panel
        self.addon: Any = None
        self.replies: OrderedDict[str, str] = OrderedDict()
        self.code = CLOSE_NORMAL
        self.done = asyncio.Event()

    def announce(self, url: object) -> str | None:
        """A reply the engine announced, as a one-shot path under this view (None: not a reply of the add-on's)."""
        if not isinstance(url, str) or not ADDON_REPLY.fullmatch(url):
            return None
        reply_id = secrets.token_urlsafe(24)
        self.replies[reply_id] = url
        while len(self.replies) > KEPT_REPLIES:
            self.replies.popitem(last=False)
        return f"{REPLY_PATH}/{reply_id}"

    async def end(self, code: int) -> None:
        if not self.done.is_set():
            self.code = code
            self.done.set()
        with contextlib.suppress(Exception):
            await self.panel.close(code=code)
        if self.addon is not None:
            with contextlib.suppress(Exception):
                await self.addon.close()


class WallTalkState:
    """The one current wall talk (newest wins)."""

    def __init__(self) -> None:
        self.current: _Talk | None = None


def _state(hass: HomeAssistant) -> WallTalkState:
    state = hass.data.get(_STATE_KEY)
    if not isinstance(state, WallTalkState):
        state = hass.data[_STATE_KEY] = WallTalkState()
    return state


async def _panel_to_addon(talk: _Talk) -> int:
    async for message in talk.panel:
        if message.type == WSMsgType.BINARY:
            if len(message.data) > MAX_PANEL_FRAME:
                return CLOSE_TOO_BIG
            await talk.addon.send_bytes(message.data)
        elif message.type == WSMsgType.TEXT:
            if len(message.data) > MAX_PANEL_OFFER:
                return CLOSE_TOO_BIG
            try:
                data = json.loads(message.data)
            except ValueError:
                continue
            if len(message.data) > MAX_PANEL_TEXT and (
                not isinstance(data, dict) or data.get("type") != "live_offer"
            ):
                return CLOSE_TOO_BIG
            if not isinstance(data, dict) or not isinstance(data.get("type"), str):
                continue
            if data["type"] not in PANEL_TYPES:
                continue
            text = message.data
            instant = data["type"] == "live_offer" and "instant_token" in data
            if instant or "instant_owner" in data:
                data.pop("instant_owner", None)
                if instant:
                    token = data["instant_token"]
                    if talk.user_id and isinstance(token, str) and INSTANT_TOKEN.fullmatch(token):
                        data["instant_owner"] = _instant_owner(talk.user_id)
                    else:
                        # Keep the ordinary SDP offer usable even if preparation failed.
                        data.pop("instant_token")
                text = json.dumps(data, separators=(",", ":"))
                if len(text) > (
                    MAX_PANEL_OFFER if data["type"] == "live_offer" else MAX_PANEL_TEXT
                ):
                    return CLOSE_TOO_BIG
            await talk.addon.send_str(text)
        else:
            break
    return CLOSE_NORMAL


async def _addon_to_panel(talk: _Talk) -> int:
    async for message in talk.addon:
        if message.type == WSMsgType.TEXT:
            if len(message.data) > MAX_ADDON_FRAME:
                continue
            text = message.data
            if '"play"' in text or '"hello"' in text:
                with contextlib.suppress(ValueError):
                    data = json.loads(text)
                    if isinstance(data, dict) and data.get("type") == "play":
                        data["url"] = talk.announce(data.get("url"))
                        text = json.dumps(data)
                    elif isinstance(data, dict) and data.get("type") == "hello":
                        # Only this relay can guarantee that navigation acknowledgements pass back.
                        data["wall_navigation"] = True
                        text = json.dumps(data)
            await talk.panel.send_str(text)
        elif message.type == WSMsgType.BINARY:
            if len(message.data) <= MAX_ADDON_FRAME:
                await talk.panel.send_bytes(message.data)
        else:
            break
    # The engine's own refusal (an unknown room) is passed on; any other end is a normal one.
    code = getattr(talk.addon, "close_code", None)
    return code if isinstance(code, int) and 4000 <= code < 5000 else CLOSE_NORMAL


class WallTalkView(HomeAssistantView):
    """GET upgrades to the relayed WebSocket; signed in like every panel call (a signed path)."""

    url = TALK_PATH
    name = "api:podvoice:wall_talk"
    requires_auth = True

    async def get(self, request: web.Request) -> web.WebSocketResponse:
        hass: HomeAssistant = request.app[KEY_HASS]
        room = _room(request)
        panel = web.WebSocketResponse(heartbeat=20, max_msg_size=MAX_PANEL_OFFER)
        await panel.prepare(request)
        if room is None or room not in _rooms(hass):
            await panel.close(code=CLOSE_UNKNOWN_ROOM, message=b"unknown_room")
            return panel
        state = _state(hass)
        talk = _Talk(room, panel)
        talk.user_id = getattr(request.get(KEY_HASS_USER), "id", None)
        previous, state.current = state.current, talk
        if previous is not None:
            await previous.end(CLOSE_REPLACED)
        try:
            async with asyncio.timeout(CONNECT_TIMEOUT_S):
                talk.addon = await async_get_clientsession(hass).ws_connect(
                    f"{ADDON}/api/talk",
                    params={"room": room},
                    heartbeat=20,
                    max_msg_size=MAX_ADDON_FRAME,
                )
        except (ClientError, TimeoutError, OSError):
            _LOGGER.info("PodView wall talk: add-on unavailable (room=%s)", room)
            if not talk.done.is_set() and await _addon_starting(hass):
                with contextlib.suppress(Exception):
                    await panel.close(code=CLOSE_UNAVAILABLE, message=STARTING)
            await talk.end(CLOSE_UNAVAILABLE)
            if state.current is talk:
                state.current = None
            return panel
        if talk.done.is_set():  # replaced while it connected
            await talk.end(talk.code)
            return panel
        _LOGGER.info("PodView wall talk started (room=%s)", room)
        pumps = [
            asyncio.create_task(_panel_to_addon(talk), name="podvoice-wall-talk-in"),
            asyncio.create_task(_addon_to_panel(talk), name="podvoice-wall-talk-out"),
        ]
        replaced = asyncio.create_task(talk.done.wait(), name="podvoice-wall-talk-replaced")
        code = CLOSE_NORMAL
        try:
            done, _ = await asyncio.wait(
                [*pumps, replaced], timeout=MAX_TALK_S, return_when=asyncio.FIRST_COMPLETED
            )
            if not done:
                code = CLOSE_TOO_LONG
            elif replaced in done:
                code = talk.code
            else:
                finished = next(task for task in pumps if task in done)
                code = finished.result() if finished.exception() is None else CLOSE_NORMAL
        finally:
            for task in (*pumps, replaced):
                task.cancel()
            await asyncio.gather(*pumps, replaced, return_exceptions=True)
            await talk.end(code)
            if state.current is talk:
                state.current = None
            _LOGGER.info("PodView wall talk ended (room=%s, code=%s)", room, talk.code)
        return panel


class WallTalkReplyView(HomeAssistantView):
    """GET one reply the current wall talk announced: streamed from the add-on once, never cached."""

    url = f"{REPLY_PATH}/{{reply_id}}"
    name = "api:podvoice:wall_talk_reply"
    requires_auth = True

    async def get(self, request: web.Request, reply_id: str) -> web.StreamResponse:
        hass: HomeAssistant = request.app[KEY_HASS]
        talk = _state(hass).current
        source = (
            talk.replies.pop(reply_id, None)
            if talk is not None and REPLY_ID.fullmatch(reply_id)
            else None
        )
        if talk is None or source is None:
            return web.Response(status=404, headers={"Cache-Control": "no-store"})
        response: web.StreamResponse | None = None
        try:
            async with async_get_clientsession(hass).get(
                f"{ADDON}/{source}",
                allow_redirects=False,
                timeout=ClientTimeout(
                    total=None, sock_connect=CONNECT_TIMEOUT_S, sock_read=REPLY_READ_TIMEOUT_S
                ),
            ) as upstream:
                kind = upstream.content_type
                if upstream.status != 200 or kind not in REPLY_TYPES:
                    return web.Response(status=502, headers={"Cache-Control": "no-store"})
                response = web.StreamResponse(
                    headers={"Content-Type": kind, "Cache-Control": "no-store"}
                )
                response.enable_chunked_encoding()
                await response.prepare(request)
                sent = 0
                async for chunk in upstream.content.iter_any():
                    sent += len(chunk)
                    if sent > MAX_REPLY_BYTES or talk.done.is_set():
                        break
                    await response.write(chunk)
        except (ClientError, TimeoutError, OSError, ConnectionError):
            if response is None:
                return web.Response(status=502, headers={"Cache-Control": "no-store"})
        # A reply cut short ends where it was: the panel hears the end of the stream, never a retry.
        with contextlib.suppress(Exception):
            await response.write_eof()
        return response


def register_wall_talk(hass: HomeAssistant) -> None:
    websocket_api.async_register_command(hass, ws_prepare_live)
    hass.http.register_view(WallTalkView())
    hass.http.register_view(WallTalkReplyView())
