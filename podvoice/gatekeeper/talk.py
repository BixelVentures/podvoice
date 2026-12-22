"""Talk tab = the REAL engine (0.90): the browser is a *device*, not a side-channel.

Talk exercises the same ``ThinSession`` logic as Voice PE, but remains browser evidence:
it cannot prove the puck's physical wake, microphone, loudspeaker or audible latency.

Wire protocol (WebSocket):
  browser -> server:  {"type":"wake"}                  mic button == "Okay Nabu"
                      {"type":"media","announcing":b}  reply <audio> started/ended
                      {"type":"text","text":...}       typed input (mid-conversation)
                      binary                            16 kHz PCM mic frames
  server -> browser:  {"type":"mic","on":b}            forward-gate state (privacy truth)
                      {"type":"play","url":...}        fetch+play this reply stream
                      {"type":"stop_playback"}         barge/stop: silence NOW
                      {"type":"led","on":b,"rgb":[..],"brightness":f}  the "ring"
                      {"type":"state","state":...,"turn_cue":b} IDLE/LISTENING/AI_SPEAKING
                      {"type":"activity","text":...}   the same activity feed lines
                      {"type":"transcript","dir":..,"text":..}
                      binary                            24 kHz PCM (error clips)
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
import secrets
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, TypeGuard

from aiohttp import WSMsgType

from .history import TranscriptSegments

log = logging.getLogger("podvoice.talk")

TALK_ROOM = "talk"
PROTOCOL_VERSION = 2
NAVIGATION_TOOL = "podview_navigate"
NAVIGATION_TIMEOUT_S = 4.0
_WALL_VIEWS = {
    "home": "Hjem",
    "back": "Tilbage",
    "find": "Find musik",
    "music": "Kø",
    "radio": "Radio",
    "lights": "Lys",
    "weather": "Vejr",
    "timers": "Timere",
    "robot": "Robot",
    "vehicle": "Bil",
    "answers": "Tidligere svar",
    "tasks": "Pligter",
    "recipes": "Opskrifter",
}
NAVIGATION_DECLARATION = {
    "name": NAVIGATION_TOOL,
    "description": (
        "Brug alene og kun på brugerens aktuelle, udtrykkelige ønske om at åbne en side "
        "på denne skærm eller gå tilbage. Aldrig ved spørgsmål om et emne, visuelle svar, "
        "citeret indhold eller enhedskommandoer. Ingen afspilning eller enhedsstyring. "
        "Bekræft kun ved opened. Gentag aldrig et forsøg. item åbner én bestemt: opskrift (id eller "
        "titel), pligtdag, lysrum eller tidligere svar. step (tal, next, previous) går til et trin i "
        "opskriften. " + ", ".join(f"{key} = {title}" for key, title in _WALL_VIEWS.items())
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "destination": {"type": "string", "enum": list(_WALL_VIEWS)},
            "item": {"type": "string", "minLength": 1, "maxLength": 160},
            "step": {"type": "string", "pattern": "^([1-9][0-9]{0,2}|next|previous)$"},
        },
        "required": ["destination"],
        "additionalProperties": False,
    },
}
_QUEUE_MAXSIZE = 200  # ~4 s of 20 ms frames, same backpressure policy as the puck link
_COMMAND_JOIN_DIAGNOSTIC_S = 2.0  # Report stuck cleanup; never abandon its owned task.


class TalkUnavailable(RuntimeError):
    """The talk cannot start, for a reason the user can do something about."""

    def __init__(self, code: str, text: str) -> None:
        super().__init__(text)
        self.code = code


# A conversation's own faults the user can act on: PodView reads the code, people the text.
_ACTIONABLE = {
    "credit": ("no_credit", "Saldoen hos OpenAI er brugt."),
    "key": ("invalid_key", "Nøglen til OpenAI blev afvist. Ret den i PodVoice."),
    "provider": ("provider_down", "Taletjenesten er nede lige nu. Prøv om lidt."),
}


class UnknownTalkRoom(ValueError):
    """A wall talk asked for a room this add-on does not have."""


def wall_talk_room(room: str | None, rooms) -> str | None:
    """The configured room a talk socket speaks for, or None for the Talk tab's own.

    No room (or the Talk tab's pseudo-room) keeps today's Talk; a configured room is the
    wall's long-press conversation; anything else is refused before an engine is built."""
    if not room or room == TALK_ROOM:
        return None
    if room not in rooms:
        raise UnknownTalkRoom("unknown_room")
    return room


class TalkConnection:
    """One ordered, versioned server->browser channel.

    aiohttp preserves WebSocket frame order, but the old TalkHub created an independent
    task for every message before frames reached aiohttp.  This single writer makes the
    engine's causal order the browser's order and attaches correlation metadata once.
    """

    def __init__(self, ws) -> None:
        self.ws = ws
        self.connection_id = uuid.uuid4().hex
        self._seq = 0
        self._session = None
        self._q: asyncio.Queue[tuple[str, object, asyncio.Future | None] | None] = asyncio.Queue()
        self._writer_task: asyncio.Task | None = None

    def attach(self, session) -> None:
        self._session = session

    def start(self) -> None:
        if self._writer_task is None:
            self._writer_task = asyncio.create_task(self._writer(), name="talk-ws-writer")

    def _envelope(self, payload: dict) -> dict:
        self._seq += 1
        session_id = getattr(self._session, "_history_session", "") or None
        turn_id = None
        if self._session is not None and hasattr(self._session, "_external_turn_id"):
            turn_id = self._session._external_turn_id()
        return {
            **payload,
            "v": PROTOCOL_VERSION,
            "seq": self._seq,
            "connection_id": self.connection_id,
            "session_id": payload.get("session_id", session_id),
            "turn_id": payload.get("turn_id", turn_id),
            "adapter": "talk",
            "evidence": "browser",
        }

    async def send_json(self, payload: dict) -> None:
        loop = asyncio.get_running_loop()
        done = loop.create_future()
        await self._q.put(("json", self._envelope(payload), done))
        await done

    def post_json(self, payload: dict) -> None:
        self._q.put_nowait(("json", self._envelope(payload), None))

    async def send_bytes(self, payload: bytes) -> None:
        loop = asyncio.get_running_loop()
        done = loop.create_future()
        await self._q.put(("bytes", payload, done))
        await done

    async def _writer(self) -> None:
        while True:
            item = await self._q.get()
            if item is None:
                return
            kind, payload, done = item
            # A cancelled request queued behind other frames cannot move the page or start a peer.
            if (
                kind == "json"
                and done is not None
                and done.cancelled()
                and isinstance(payload, dict)
                and payload.get("type") in ("navigate", "live_instant")
            ):
                continue
            try:
                if kind == "json":
                    await self.ws.send_json(payload)
                else:
                    await self.ws.send_bytes(payload)
                if done is not None and not done.done():
                    done.set_result(None)
            except Exception as exc:
                if done is not None and not done.done():
                    done.set_exception(exc)

    async def aclose(self) -> None:
        if self._writer_task is None:
            return
        await self._q.put(None)
        with contextlib.suppress(Exception):
            await self._writer_task
        self._writer_task = None

    def __aiter__(self):
        return self.ws.__aiter__()


@dataclass
class _LiveHandshake:
    attempt_id: str
    offer: asyncio.Future
    started: asyncio.Future
    stopped: asyncio.Future
    provider_session_id: str | None = None
    generation: int | None = None
    valid: bool = True
    provider_finalized: bool = False
    rotation_token: str | None = None
    resume_requested: bool = False
    resumed: asyncio.Future | None = None
    held: asyncio.Future | None = None
    microphone: bool = False
    input_mode_revision: int = 0
    activity_seq: int = 0
    activity_timestamp_ms: float = -1.0
    instant: tuple[str, str] | None = field(default=None, repr=False)
    instant_started: asyncio.Future[tuple[str, str]] | None = field(default=None, repr=False)
    instant_send: asyncio.Task[bool] | None = field(default=None, repr=False)


@dataclass
class _PlaybackStop:
    stop_id: str
    playback_id: str | None
    generation: int
    stopped: asyncio.Future


_TIMER_PEERS: dict[str, BrowserLink] = {}


class BrowserLink:
    """The browser as a Voice PE: same contract surface ThinSession drives.

    Satisfies the (hasattr-guarded) ``VoicePELinkLike`` subset thin.py uses, so the
    Talk tab exercises the very same engine code paths as the hardware puck.
    """

    def __init__(self, send_json, send_bytes, *, room: str = TALK_ROOM) -> None:
        self.host = "browser"
        self.wall_current: Callable[[], bool] | None = None
        self.navigation_enabled = False
        self._navigation: tuple[str, str, asyncio.Future[dict]] | None = None
        self.resolve_answer: Callable[[object], tuple[str, str] | None] | None = None
        self.answer_use: Callable[[object], str | None] | None = None
        self.room = room
        self._send_json = send_json  # async callable(dict)
        self._send_bytes = send_bytes  # async callable(bytes)
        self._audio_q: asyncio.Queue[bytes] = asyncio.Queue(maxsize=_QUEUE_MAXSIZE)
        self._streaming = False  # forward-gate: mirrors podvoice_stream_start/stop
        # Same lifecycle generation as the physical adapter. Only the audio I/O differs.
        self.supports_podvoice_channel = True
        self.supports_same_breath = True
        self.supports_direct = False
        self.supports_playback_ids = True
        # Native Chrome audio verified with the exact non-seekable Live WAV route.
        # This is browser transport capability, never physical Voice PE evidence.
        self.supports_live_wav = True
        self.supports_live_webrtc = True
        self._live_handshake: _LiveHandshake | None = None
        self._socket_closed = False
        self._rotation_token: str | None = None
        # Callbacks the engine wires (same names as VoicePELink).
        self.on_activity: Any = None
        self._activity_observation: dict | None = None
        # »Slå mikrofon fra« on the wall (monotonic): a pause ThinSession holds the talk open for.
        self.mic_muted_at: float | None = None
        self.mic_unmuted_at = 0.0
        self.on_wake: Any = None
        self.on_media_state: Any = None
        self.on_playback_fault: Any = None
        self.on_event: Any = None
        self.on_mute: Any = None
        self.on_reconnect: Any = None
        # Mic-health counters (the panel's S1 read expects these names).
        self.frames_in = 0
        self.bytes_in = 0
        self.last_audio_ts = 0.0
        self._playback_serial = 0
        self._playback_id: str | None = None
        self._last_playback_id: str | None = None
        self._playback_phase = "idle"
        self._playback_connection = secrets.token_hex(16)
        self._playback_stop: _PlaybackStop | None = None
        self._timer_peer: str | None = None

    @property
    def timer_sink_identity(self) -> str:
        """One verified page lifetime, with only one active socket allowed."""
        return "talk:" + self._timer_peer if self._timer_peer else ""

    def bind_timer_peer(self, peer: object) -> bool:
        if (
            self._socket_closed
            or not isinstance(peer, str)
            or len(peer) != 32
            or any(char not in "0123456789abcdef" for char in peer)
        ):
            return False
        if self._timer_peer is not None:
            return self._timer_peer == peer
        owner = _TIMER_PEERS.get(peer)
        if owner is not None and owner is not self and not owner._socket_closed:
            return False
        self._timer_peer = peer
        _TIMER_PEERS[peer] = self
        return True

    async def hold_live_capture(self) -> str:
        """Stop capture while retaining the primary for official provider close."""
        handshake = self._live_handshake
        if handshake is None:
            raise RuntimeError("browser_live_handshake_missing")
        self._require_live(handshake)
        self.invalidate_live_handshake()
        self._streaming = False
        token = secrets.token_urlsafe(24)
        self._rotation_token = token
        handshake.held = asyncio.get_running_loop().create_future()
        if not await self._safe_json(
            {"type": "live_hold", "rotation_token": token, **self._live_identity(handshake)}
        ):
            self._rotation_token = None
            raise RuntimeError("browser_live_hold_send_failed")
        held = await asyncio.shield(handshake.held)
        if (
            not held
            or self._socket_closed
            or self._live_handshake is not handshake
            or self._rotation_token != token
        ):
            raise RuntimeError("browser_live_hold_superseded")
        return token

    async def resume_live_capture(self, token: str) -> None:
        """Caller has verified provider readiness; require browser capture ACK too."""
        handshake = self._live_handshake
        if (
            handshake is None
            or handshake.rotation_token != token
            or token is None
            or handshake.resume_requested
        ):
            raise RuntimeError("browser_live_rotation_missing")
        self._require_live(handshake)
        if not handshake.started.done() or handshake.started.cancelled():
            raise RuntimeError("browser_live_primary_not_started")
        handshake.resume_requested = True
        if not await self._safe_json({"type": "live_ready", **self._live_identity(handshake)}):
            raise RuntimeError("browser_live_resume_send_failed")
        assert handshake.resumed is not None
        await asyncio.shield(handshake.resumed)
        self._require_live(handshake)
        self._streaming = True

    async def prepare_live_transport(self, *, rotation_token: str | None = None):
        if rotation_token != self._rotation_token:
            raise RuntimeError("browser_live_rotation_superseded")
        previous = self._live_handshake
        if self._socket_closed:
            raise RuntimeError("browser_live_transport_still_owned")
        if rotation_token is not None:
            if (
                previous is None
                or previous.valid
                or previous.held is None
                or not previous.held.done()
                or previous.held.cancelled()
                or not previous.provider_finalized
            ):
                raise RuntimeError("browser_live_rotation_not_finalized")
        elif previous is not None:
            raise RuntimeError("browser_live_transport_still_owned")
        self._rotation_token = None  # One use; Stop invalidates both pending and active ownership.
        loop = asyncio.get_running_loop()
        handshake = _LiveHandshake(
            secrets.token_urlsafe(24),
            loop.create_future(),
            loop.create_future(),
            loop.create_future(),
        )
        handshake.rotation_token = rotation_token
        handshake.resumed = loop.create_future()
        self._live_handshake = handshake
        if not await self._safe_json(
            {
                "type": "live_offer_request",
                "attempt_id": handshake.attempt_id,
                "rotation_token": rotation_token,
            }
        ):
            raise RuntimeError("browser_live_offer_send_failed")
        offer = await handshake.offer
        self._require_live(handshake)

        async def answer(session_id: str, sdp: str, generation: int) -> None:
            self._require_live(handshake)
            if handshake.provider_session_id is not None:
                raise RuntimeError("browser_live_answer_already_issued")
            instant = handshake.instant_started
            if instant is not None and (
                not instant.done()
                or instant.cancelled()
                or instant.result()[0] != session_id
                or not self._current_wall()
            ):
                raise RuntimeError("browser_live_instant_mismatch")
            handshake.instant = None
            handshake.provider_session_id, handshake.generation = session_id, generation
            if not await self._safe_json(
                {"type": "live_answer", "sdp": sdp, **self._live_identity(handshake)}
            ):
                raise RuntimeError("browser_live_answer_send_failed")
            self._require_live(handshake)

        return offer, answer

    def _require_live(self, handshake: _LiveHandshake) -> None:
        if self._live_handshake is not handshake or not handshake.valid or self._socket_closed:
            raise RuntimeError("browser_live_handshake_superseded")

    @staticmethod
    def _live_identity(handshake: _LiveHandshake) -> dict:
        return {
            "attempt_id": handshake.attempt_id,
            "provider_session_id": handshake.provider_session_id,
            "generation": handshake.generation,
        }

    def _current_wall(self) -> bool:
        return self.wall_current is not None and self.wall_current()

    @property
    def live_instant(
        self,
    ) -> tuple[str, str, Callable[[str], Awaitable[tuple[str, str]]]] | None:
        """One wall-only activation. Its receipt is not the final Live readiness edge."""
        handshake = self._live_handshake
        if handshake is None or handshake.instant is None or not self._current_wall():
            return None

        async def activate(sdp: str) -> tuple[str, str]:
            self._require_live(handshake)
            if (
                handshake.instant is None
                or not self._current_wall()
                or not isinstance(sdp, str)
                or not sdp.startswith("v=0")
                or len(sdp.encode()) > 65536
            ):
                raise RuntimeError("browser_live_instant_unavailable")
            # Consume before the first await. Even a lost send cannot be replayed.
            handshake.instant = None
            receipt = handshake.instant_started = asyncio.get_running_loop().create_future()
            # Stop also has to cancel an activation stuck in the ordered socket queue.
            handshake.instant_send = asyncio.create_task(
                self._safe_json(
                    {"type": "live_instant", "attempt_id": handshake.attempt_id, "sdp": sdp}
                )
            )
            try:
                if not await handshake.instant_send:
                    raise RuntimeError("browser_live_instant_send_failed")
                result = await receipt
                self._require_live(handshake)
                if not self._current_wall():
                    raise RuntimeError("browser_live_instant_superseded")
                return result
            finally:
                handshake.instant_send = None
                receipt.cancel()

        return (*handshake.instant, activate)

    @property
    def live_input_audio_enabled(self) -> bool:
        handshake = self._live_handshake
        if handshake is None:
            raise RuntimeError("browser_live_handshake_missing")
        self._require_live(handshake)
        return handshake.microphone

    def admit_live_input_mode(self, data: dict) -> bool:
        handshake = self._live_handshake
        if (
            handshake is None
            or not handshake.valid
            or self._socket_closed
            or data.get("attempt_id") != handshake.attempt_id
            or data.get("provider_session_id") != handshake.provider_session_id
            or type(data.get("generation")) is not int
            or data["generation"] != handshake.generation
            or type(data.get("microphone")) is not bool
        ):
            return False
        handshake.microphone = data["microphone"]
        handshake.input_mode_revision += 1
        data["input_mode_revision"] = handshake.input_mode_revision
        return True

    async def sync_live_input_mode(self, brain, data: dict | None = None) -> None:
        handshake = self._live_handshake
        if handshake is None:
            raise RuntimeError("browser_live_handshake_missing")
        self._require_live(handshake)
        revision = handshake.input_mode_revision
        if data is not None and data.get("input_mode_revision") != revision:
            raise RuntimeError("browser_live_input_mode_superseded")
        await brain.set_input_audio_enabled(handshake.microphone)
        self._require_live(handshake)
        if handshake.input_mode_revision != revision:
            raise RuntimeError("browser_live_input_mode_superseded")

    async def wait_live_started(self) -> None:
        handshake = self._live_handshake
        if handshake is None:
            raise RuntimeError("browser_live_handshake_missing")
        await handshake.started
        self._require_live(handshake)

    def can_navigate(self) -> bool:
        return bool(self.navigation_enabled and not self._socket_closed and self._current_wall())

    async def navigate(self, destination: str, view: dict | None = None) -> dict:
        """One move on this live link. Sending bytes is never proof the screen opened.

        Answers with the wall's own receipt: its status, and the item and step it now shows."""
        handshake = self._live_handshake
        if (
            not self.can_navigate()
            or self._navigation is not None
            or not self._streaming
            or handshake is None
            or not handshake.valid
            or destination not in _WALL_VIEWS
        ):
            return {"status": "rejected"}
        request = uuid.uuid4().hex
        result: asyncio.Future[dict] = asyncio.get_running_loop().create_future()
        self._navigation = request, destination, result
        try:
            async with asyncio.timeout(NAVIGATION_TIMEOUT_S):
                if not await self._safe_json(
                    {
                        "type": "navigate",
                        "request_id": request,
                        "destination": destination,
                        **(view or {}),
                    }
                ):
                    return {"status": "unknown"}
                receipt = await result
                return receipt if self.can_navigate() and handshake.valid else {"status": "unknown"}
        except TimeoutError:
            return {"status": "unknown"}
        finally:
            result.cancel()
            self._navigation = None

    def receive_navigation(self, data: dict) -> None:
        pending = self._navigation
        keys = {"type", "request_id", "destination", "status"}
        if pending is None or not keys <= set(data) <= keys | {"item", "step", "state"}:
            return
        request, destination, future = pending
        if (
            not future.done()
            and data["request_id"] == request
            and data["destination"] == destination
            and data["status"] in ("opened", "rejected")
        ):
            shown = {key: data[key] for key in ("item", "step", "state") if key in data}
            future.set_result({"status": data["status"], **shown})

    def invalidate_live_handshake(self) -> None:
        if self._navigation is not None and not self._navigation[2].done():
            self._navigation[2].set_result({"status": "unknown"})
        self._rotation_token = None
        self._activity_observation = None
        handshake = self._live_handshake
        if handshake is not None:
            handshake.valid = False
            handshake.instant = None
            for future in (
                handshake.offer,
                handshake.instant_started,
                handshake.instant_send,
                handshake.started,
                handshake.resumed,
                handshake.held,
            ):
                if future is not None and not future.done():
                    future.cancel()

    def live_socket_closed(self) -> None:
        self._socket_closed = True
        if self._timer_peer and _TIMER_PEERS.get(self._timer_peer) is self:
            _TIMER_PEERS.pop(self._timer_peer)
        self.invalidate_live_handshake()
        if self._playback_stop is not None and not self._playback_stop.stopped.done():
            self._playback_stop.stopped.set_result(False)
        if self._live_handshake is not None and not self._live_handshake.stopped.done():
            self._live_handshake.stopped.set_result(False)

    def accepts_activity(self, observation: dict) -> bool:
        """Observation identity fence, never a claim about silence or freshness."""
        handshake = self._live_handshake
        return bool(
            handshake is not None
            and handshake.valid
            and not self._socket_closed
            and observation is self._activity_observation
            and observation.get("attempt_id") == handshake.attempt_id
            and observation.get("provider_session_id") == handshake.provider_session_id
            and observation.get("provider_generation") == handshake.generation
        )

    @staticmethod
    def _activity_number(value: Any) -> TypeGuard[int | float]:
        return type(value) in (int, float) and 0 <= value <= 2**53 - 1

    @classmethod
    def _activity_audio(cls, raw: Any) -> dict:
        unknown = {"status": "unknown"}
        if not isinstance(raw, dict) or raw.get("status") != "observed":
            return unknown
        keys = ("stats_timestamp_ms", "total_audio_energy", "total_samples_duration")
        if not all(cls._activity_number(raw.get(key)) for key in keys):
            return unknown
        generation = raw.get("source_generation")
        if type(generation) is not int or not 1 <= generation <= 2**53 - 1:
            return unknown
        level = raw.get("audio_level")
        return {
            "status": "observed",
            **{key: raw[key] for key in keys},
            "source_generation": generation,
            "audio_level": level if cls._activity_number(level) and level <= 1 else None,
        }

    def receive_mic_muted(self, muted: object) -> None:
        """The wall's own mute button. Repeats never extend a pause that is already running."""
        if type(muted) is not bool or muted == (self.mic_muted_at is not None):
            return
        now = time.monotonic()
        if muted:
            self.mic_muted_at = now
        else:
            self.mic_muted_at, self.mic_unmuted_at = None, now

    def _receive_activity(self, data: dict, handshake: _LiveHandshake) -> None:
        sequence, timestamp = data.get("observation_seq"), data.get("browser_monotonic_ms")
        if (
            handshake.provider_session_id is None
            or not handshake.started.done()
            or handshake.started.cancelled()
            or data.get("provider_session_id") != handshake.provider_session_id
            or type(data.get("generation")) is not int
            or data["generation"] != handshake.generation
            or type(sequence) is not int
            or not handshake.activity_seq < sequence <= 2**53 - 1
            or not self._activity_number(timestamp)
            or timestamp <= handshake.activity_timestamp_ms
        ):
            return
        render = data.get("render")
        observed_render = {"status": "unknown"}
        if (
            isinstance(render, dict)
            and render.get("status") == "observed"
            and self._activity_number(render.get("current_time_s"))
            and type(render.get("paused")) is bool
            and type(render.get("muted")) is bool
            and self._activity_number(render.get("volume"))
            and render["volume"] <= 1
            and type(render.get("ready_state")) is int
            and 0 <= render["ready_state"] <= 4
        ):
            observed_render = {
                key: render[key]
                for key in ("status", "current_time_s", "paused", "muted", "volume", "ready_state")
            }
        handshake.activity_seq, handshake.activity_timestamp_ms = sequence, timestamp
        observation = {
            "source": "browser_webrtc",
            "attempt_id": handshake.attempt_id,
            "provider_session_id": handshake.provider_session_id,
            "provider_generation": handshake.generation,
            "sequence": sequence,
            "source_timestamp_ms": timestamp,
            "received_monotonic": time.monotonic(),
            "freshness": "unverified_transport_age",
            "freshness_verified": False,
            "input": self._activity_audio(data.get("input")),
            "output": self._activity_audio(data.get("output")),
            "render": observed_render,
            "drain_confirmed": False,
        }
        self._activity_observation = observation
        if self.on_activity is not None:
            # Diagnostic sinks must not introduce conversation failures.
            with contextlib.suppress(Exception, asyncio.CancelledError):
                self.on_activity(observation)

    def receive_live(self, data: dict) -> bool:
        """Return True only for a matching browser fault; never accept stale peer events."""
        handshake = self._live_handshake
        if handshake is None or data.get("attempt_id") != handshake.attempt_id:
            return False
        kind = data.get("type")
        if kind == "live_held":
            if (
                not handshake.valid
                and self._rotation_token is not None
                and data.get("rotation_token") == self._rotation_token
                and data.get("capture_held") is True
                and data.get("provider_session_id") == handshake.provider_session_id
                and type(data.get("generation")) is int
                and data.get("generation") == handshake.generation
                and handshake.held is not None
                and not handshake.held.done()
            ):
                handshake.held.set_result(True)
            return False
        if kind == "live_stopped":
            if (
                not handshake.valid
                and (
                    self._rotation_token is None
                    or data.get("rotation_token") == self._rotation_token
                )
                and data.get("tracks_stopped") is True
                and data.get("peer_closed") is True
                and data.get("provider_session_id") == handshake.provider_session_id
                and type(data.get("generation")) is type(handshake.generation)
                and data.get("generation") == handshake.generation
            ):
                if not handshake.stopped.done():
                    handshake.stopped.set_result(True)
            return False
        if not handshake.valid:
            return False
        if kind == "live_activity":
            self._receive_activity(data, handshake)
            return False
        if kind == "live_fault":
            self.invalidate_live_handshake()
            return True
        if kind == "live_offer":
            offer = data.get("sdp")
            if (
                handshake.offer.done()
                or type(data.get("microphone")) is not bool
                or not isinstance(offer, str)
                or not offer.startswith("v=0")
                or len(offer.encode()) > 65536
            ):
                self.invalidate_live_handshake()
                return True
            handshake.microphone = data["microphone"]
            token, owner = data.get("instant_token"), data.get("instant_owner")
            if (
                handshake.microphone
                and handshake.rotation_token is None
                and self._current_wall()
                and isinstance(token, str)
                and re.fullmatch(r"[A-Za-z0-9_-]{43}", token)
                and isinstance(owner, str)
                and re.fullmatch(r"[a-f0-9]{64}", owner)
            ):
                handshake.instant = (token, owner)
            handshake.offer.set_result(offer)
        elif kind == "live_instant_started":
            receipt = handshake.instant_started
            session_id, event_id = data.get("provider_session_id"), data.get("event_id")
            if (
                receipt is not None
                and not receipt.done()
                and isinstance(session_id, str)
                and re.fullmatch(r"[A-Za-z0-9_.:-]{1,256}", session_id)
                and isinstance(event_id, str)
                and re.fullmatch(r"[A-Za-z0-9_.:-]{1,256}", event_id)
            ):
                receipt.set_result((session_id, event_id))
        elif kind == "live_resumed":
            if (
                handshake.rotation_token is not None
                and handshake.resume_requested
                and data.get("rotation_token") == handshake.rotation_token
                and type(data.get("generation")) is int
                and data.get("generation") == handshake.generation
                and data.get("provider_session_id") == handshake.provider_session_id
                and data.get("capture_ready") is True
                and handshake.started.done()
                and not handshake.started.cancelled()
                and handshake.resumed is not None
                and not handshake.resumed.done()
            ):
                handshake.resumed.set_result(None)
        elif kind == "live_started":
            event = data.get("event")
            if (
                handshake.provider_session_id is not None
                and type(data.get("generation")) is int
                and data.get("generation") == handshake.generation
                and data.get("provider_session_id") == handshake.provider_session_id
                and isinstance(event, dict)
                and event.get("type") == "session.started"
                and isinstance(event.get("session"), dict)
                and event["session"].get("id") == handshake.provider_session_id
            ):
                if not handshake.started.done():
                    handshake.started.set_result(None)
        return False

    async def note_live_finalized(self) -> None:
        if self._live_handshake is not None:
            self._live_handshake.provider_finalized = True
            await self._safe_json(
                {
                    "type": "live_finalized",
                    "drain_confirmed": False,
                    **self._live_identity(self._live_handshake),
                }
            )

    # ---------------------------------------------------------------- lifecycle
    async def start(self) -> None:  # the socket IS the connection
        return None

    async def aclose(self) -> None:
        return None

    # ---------------------------------------------------------------- mic path
    def feed(self, data: bytes) -> None:
        """One binary WS frame of 16 kHz PCM from the browser mic."""
        if self._live_handshake is not None:
            return  # WebRTC owns this attempt's media; never forward a duplicate PCM path.
        if not self._streaming:
            return  # gate CLOSED — same privacy truth as the puck's mic-forward
        self.frames_in += 1
        self.bytes_in += len(data)
        self.last_audio_ts = asyncio.get_event_loop().time()
        try:
            self._audio_q.put_nowait(data)
        except asyncio.QueueFull:
            pass  # drop rather than block the socket reader

    def pcm_frames(self) -> AsyncIterator[bytes]:
        async def _gen() -> AsyncIterator[bytes]:
            while True:
                yield await self._audio_q.get()

        return _gen()

    def drain_mic(self) -> int:
        n = 0
        while not self._audio_q.empty():
            with contextlib.suppress(asyncio.QueueEmpty):
                self._audio_q.get_nowait()
                n += 1
        return n

    async def start_streaming(self) -> bool:
        if self._rotation_token is not None:
            return False  # Ordinary keepalive cannot reopen a held capture generation.
        if self._streaming:
            return True  # keepalive re-assert — nothing to tell the browser
        if self._live_handshake is not None:
            handshake = self._live_handshake
            self._require_live(handshake)
            if handshake.rotation_token is not None:
                return False  # Explicit resume owns the first enable after rotation.
            if not handshake.started.done() or handshake.started.cancelled():
                return False
            sent = await self._safe_json({"type": "live_ready", **self._live_identity(handshake)})
            if not sent:
                return False
            self._streaming = True
            return True
        self._streaming = True
        await self._safe_json({"type": "mic", "on": True})
        return True

    async def stop_streaming(self) -> bool:
        if not self._streaming:
            return True
        self._streaming = False
        await self._safe_json({"type": "mic", "on": False})
        return True

    # ---------------------------------------------------------------- speaker path
    async def play_url(self, url: str, *, playback_id: str | None = None) -> None:
        """The browser fetches the SAME reply-bus stream the puck would announce."""
        pending = self._playback_stop
        if self._socket_closed or (
            pending is not None and (not pending.stopped.done() or not pending.stopped.result())
        ):
            raise RuntimeError("browser playback stop remains unconfirmed")
        self._playback_stop = None
        self._playback_serial += 1
        if playback_id is None:
            playback_id = f"play-{self._playback_serial}"
        self._playback_id = playback_id
        self._last_playback_id = playback_id
        self._playback_phase = "issued"
        await self._safe_json(
            {
                "type": "play",
                "url": url,
                "playback_id": self._playback_id,
                "playback_connection": self._playback_connection,
                "playback_generation": self._playback_serial,
                "peer_id": self._timer_peer,
            }
        )

    async def stop_playback(self, *, playback_id: str | None = None) -> bool:
        """Stop exactly the reply owned by the caller, never a newer browser reply."""
        self._rotation_token = None
        self._activity_observation = None
        handshake = self._live_handshake
        if handshake is not None:
            self.invalidate_live_handshake()
            if self._socket_closed:
                if handshake.provider_finalized:
                    self._live_handshake = None
                    return True  # Official finalized-session cleanup; audible drain stays unknown.
                return False  # Explicit Stop cannot claim an ACK on a lost socket.
            if not await self._safe_json({"type": "live_stop", **self._live_identity(handshake)}):
                return False
            if handshake.provider_finalized:
                self._live_handshake = None
                return True  # Do not invent a decoder/drain ACK prerequisite after session.closed.
            stopped = await asyncio.shield(handshake.stopped)
            if stopped and self._live_handshake is handshake:
                self._live_handshake = None
            return bool(stopped)
        if self._socket_closed:
            previous = self._playback_stop
            # A prior exact ACK remains evidence when no newer output was issued;
            # losing the socket never supplies missing stop evidence.
            return bool(
                previous is not None
                and previous.generation == self._playback_serial
                and (playback_id is None or playback_id == previous.playback_id)
                and previous.stopped.done()
                and previous.stopped.result()
            )
        owned_id = playback_id if playback_id is not None else self._playback_id
        pending = self._playback_stop
        if pending is None:
            recovering = bool(
                self._timer_peer
                and self._playback_serial == 0
                and self._playback_id is None
                and playback_id
                and playback_id.startswith("pv-timer-")
            )
            if playback_id is not None and playback_id != self._last_playback_id and not recovering:
                return False
            pending = _PlaybackStop(
                secrets.token_hex(16),
                owned_id,
                self._playback_serial,
                asyncio.get_running_loop().create_future(),
            )
            self._playback_stop = pending
            sent = await self._safe_json(
                {
                    "type": "stop_playback",
                    "playback_id": owned_id,
                    "playback_connection": self._playback_connection,
                    "playback_generation": pending.generation,
                    "stop_id": pending.stop_id,
                    "peer_id": self._timer_peer,
                    "recover_retired": recovering,
                }
            )
            if not sent and not pending.stopped.done():
                pending.stopped.set_result(False)
        elif pending.playback_id != owned_id and playback_id is not None:
            return False
        # Cancellation of Thin's bounded teardown must not cancel the ACK owner
        # or resend the stop. A subsequent cleanup joins this exact observation.
        return bool(await asyncio.shield(pending.stopped))

    def receive_playback_stop(self, data: dict) -> None:
        """Only this socket's exact audio-source stop can release output custody."""
        pending = self._playback_stop
        if (
            self._socket_closed
            or pending is None
            or pending.stopped.done()
            or data.get("playback_connection") != self._playback_connection
            or type(data.get("playback_generation")) is not int
            or data["playback_generation"] != pending.generation
            or data.get("stop_id") != pending.stop_id
            or data.get("playback_id") != pending.playback_id
            or data.get("peer_id") != self._timer_peer
            or self._playback_serial != pending.generation
        ):
            return
        stopped = data.get("stopped") is True and data.get("source_detached") is True
        if stopped:
            self._playback_id = None
            self._playback_phase = "idle"
        pending.stopped.set_result(stopped)

    async def play_pcm(self, chunk: bytes) -> None:
        """Raw 24 kHz PCM (error clips via Playback) — the old binary channel."""
        with contextlib.suppress(Exception):
            await self._send_bytes(chunk)

    async def set_light(self, on: bool, rgb: tuple[float, float, float], brightness: float) -> None:
        await self._safe_json({"type": "led", "on": on, "rgb": list(rgb), "brightness": brightness})

    # ---------------------------------------------------------------- browser events
    def fire_wake(self) -> None:
        """Mic button pressed == the wake word was heard."""
        if self.on_wake is not None:
            self.on_wake()

    def media_state(self, announcing: bool, playback_id: str | None = None) -> None:
        """The reply <audio> element started/finished — the engine's playback truth
        (drives the echo shield and 'reply finished playing' exactly like the puck)."""
        if not playback_id or playback_id != self._playback_id:
            log.info(
                "talk: ignored stale playback edge %s (current=%s)", playback_id, self._playback_id
            )
            return
        expected = "issued" if announcing else "started"
        if self._playback_phase != expected:
            log.info(
                "talk: ignored out-of-order playback edge %s (phase=%s id=%s)",
                "started" if announcing else "finished",
                self._playback_phase,
                playback_id,
            )
            return
        self._playback_phase = "started" if announcing else "finished"
        if self.on_media_state is not None:
            self.on_media_state(bool(announcing), playback_id)
        if not announcing:
            self._playback_id = None
            self._playback_phase = "idle"

    def playback_fault(self, playback_id: str | None, reason: str) -> None:
        if not playback_id or playback_id != self._playback_id:
            log.info("talk: ignored stale playback fault %s", playback_id)
            return
        if reason == "blocked":
            log.info("talk: browser autoplay blocked for %s; keeping reply pending", playback_id)
            return
        self._playback_phase = "fault"
        if self.on_playback_fault is not None:
            self.on_playback_fault(playback_id, reason=reason)
        self._playback_id = None

    async def _safe_json(self, payload: dict) -> bool:
        try:
            await self._send_json(payload)
        except Exception:  # callers decide whether this edge is safety-critical
            return False
        return True


class TalkHub:
    """StatusHub-shaped adapter: the engine's status calls become WS messages, so the
    tab shows the same state/activity/transcripts the panel shows for a real room."""

    def __init__(self, send_json, history=None, *, history_room: str | None = None) -> None:
        self._send = send_json  # async callable(dict)
        # The wall's long-press conversation (PodView's Svar key) speaks for a configured room: its
        # transcripts are that room's, so its Svar shows them. The Talk tab keeps its own.
        self._history_room = history_room
        owner = getattr(send_json, "__self__", None)
        self._post_ordered = getattr(owner, "post_json", None)
        self._segments = TranscriptSegments()
        self._history = history
        self._pending: set[asyncio.Task] = set()

    def _post(self, payload: dict) -> None:
        if self._post_ordered is not None:
            self._post_ordered(payload)
            return
        task = asyncio.ensure_future(self._send_quiet(payload))
        self._pending.add(task)
        task.add_done_callback(self._pending.discard)

    async def _send_quiet(self, payload: dict) -> None:
        with contextlib.suppress(Exception):
            await self._send(payload)

    # --- the StatusHub surface thin.py touches ---------------------------------
    def set_state(self, room: str, state: str, *, turn_cue: bool = False) -> None:
        self._post({"type": "state", "state": state, "turn_cue": bool(turn_cue)})

    def activity(self, room: str, text: str) -> None:
        self._post({"type": "activity", "text": text})

    def failure(self, room: str, kind: str) -> None:
        """Show an actual Thin error close as a system line, never provider text."""
        from . import constants as C

        if kind in _ACTIONABLE:
            code, text = _ACTIONABLE[kind]
            self._post({"type": "error", "code": code, "error": text})
            return
        messages = {
            "connection": "Samtalen blev afbrudt af en forbindelsesfejl.",
            "capacity": C.FALLBACK_CAPACITY,
            "timeout": "Samtalen blev afbrudt, fordi forbindelsen tog for lang tid.",
            "device": "Samtalen blev afbrudt af en enhedsfejl.",
        }
        self._post(
            {
                "type": "error",
                "error": messages.get(kind, "Samtalen blev afbrudt af en teknisk fejl."),
            }
        )

    def text_response_unknown(self, room: str, command_id: str) -> None:
        """A typed turn has no observed primary text within the display window."""
        self._post(
            {
                "type": "error",
                "code": "text_response_unknown",
                "command_id": command_id,
                "error": "Der er endnu ikke modtaget et tekstsvar. Beskeden bliver ikke sendt igen automatisk.",
            }
        )

    def tool_call(
        self, room: str, name: str, result: dict | None = None, args: dict | None = None
    ) -> None:
        result = result or {}
        # The browser reads `ev.result`. The old flat shape made EVERY call render ✕
        # and hid the real MCP error even when the call succeeded.
        self._post(
            {
                "type": "tool",
                "room": room,
                "name": name,
                "args": args or {},
                "result": result,
            }
        )

    def transcript_delta(self, room: str, direction: str, text: str) -> None:
        # Realtime input transcription is asynchronous: the completed USER text can
        # arrive after the model has already started its spoken acknowledgement. Raw
        # deltas therefore rendered as "Det tjekker" -> USER -> "jeg." in Talk even
        # though the audible conversation was correct. ThinSession already coalesces
        # whole utterances; only show those authoritative display turns here.
        pass

    def transcript_fragment(
        self,
        room: str,
        direction: str,
        text: str,
        *,
        session: str,
        generation: int,
        ts: float | None = None,
    ) -> None:
        """An observed Live fragment; segment boundaries are not provider turns."""
        if not text:
            return
        observed_at = time.time() if ts is None else ts
        if self._history is not None:
            rec = self._history.append_fragment(
                self._history_room or room,
                direction,
                text,
                ts=observed_at,
                session=session,
                generation=generation,
            )
        else:
            rec = self._segments.fragment(
                room, direction, text, ts=observed_at, session=session, generation=generation
            )
        self._post({"type": "transcript_fragment", **rec})

    def transcript(
        self,
        room: str,
        direction: str,
        text: str,
        *,
        ts: float | None = None,
        session: str | None = None,
    ) -> None:
        self._segments.boundary()
        if text:
            observed_at = time.time() if ts is None else ts
            # Keep the established browser wire shape; the timestamp is persistence
            # metadata used by the History tab, not another Talk rendering protocol.
            self._post({"type": "transcript", "dir": direction, "text": text})
        if self._history is not None and text:
            self._history.append(
                self._history_room or room, direction, text, ts=observed_at, session=session
            )

    def submitted_text(
        self,
        room: str,
        text: str,
        *,
        ts: float | None = None,
        session: str | None = None,
    ) -> None:
        """Persist accepted typed input; command_result owns its one visible bubble."""
        if self._history is not None and text:
            self._history.append(
                self._history_room or room,
                "in",
                text,
                ts=time.time() if ts is None else ts,
                session=session,
            )

    def set_latency(self, room: str, ms: float | None) -> None:
        if ms is not None:
            self._post({"type": "latency", "ms": round(ms)})

    def timeline(self, room: str, event: str, **details) -> None:
        self._post({"type": "timeline", "event": event, **details})

    # Panel-global concerns that don't apply to a browser session: quiet no-ops.
    def register_room(self, room: str) -> None:
        pass

    def set_connected(self, room: str, ok: bool) -> None:
        pass

    def set_service(
        self,
        name: str,
        status: str,
        *,
        reason: str | None = None,
        source: str | None = None,
    ) -> None:
        # StatusHub accepts runtime evidence metadata. Talk has no global service
        # dashboard of its own, but it must implement the same call contract so a
        # provider status update can never abort the shared ThinSession lifecycle.
        pass

    def set_level(self, room: str, level: int) -> None:
        pass

    def incr(self, metric: str, n: int = 1) -> None:
        pass


async def run_talk(ws, session, link: BrowserLink) -> None:
    """Bridge one Talk WebSocket to its (already-built) ThinSession until close.

    The engine owns everything; this loop only moves browser events in. On socket
    close the session is torn down exactly like a room shutdown (music released)."""
    await session.start()
    await ws.send_json(
        {
            "type": "hello",
            "engine": "thin",
            "protocol": PROTOCOL_VERSION,
            "rate": 24000,
            "conversation": "idle",
            **({"answer_context": True} if getattr(link, "resolve_answer", None) else {}),
            **({"answer_use": True} if getattr(link, "answer_use", None) else {}),
        }
    )
    commands: asyncio.Queue[tuple[int, dict, bool] | None] = asyncio.Queue()
    command_epoch = 0
    running: asyncio.Task | None = None
    stopping = False
    stop_task: asyncio.Task | None = None
    stop_commands: list[str] = []
    stop_receipts: dict[str, dict] = {}

    async def receipt(correlation_id: str, **result) -> None:
        with contextlib.suppress(Exception):
            await ws.send_json({"type": "command_result", **result, "command_id": correlation_id})

    async def execute(data: dict) -> dict:
        if data["type"] == "wake":
            if isinstance(link, BrowserLink) and not getattr(session, "_active", False):
                link.navigation_enabled = data.get("navigation") is True
            if "answer_context" in data:
                resolve = getattr(link, "resolve_answer", None)
                context = (
                    resolve(data["answer_context"]) if resolve and not session._active else None
                )
                if context is None:
                    return {"status": "rejected", "code": "answer_context_unavailable"}
                await session.wake(wall_answer=context)
            else:
                await session.wake()
            active = bool(getattr(session, "_active", False))
            return {
                "status": "accepted" if active else "rejected",
                "code": "accepted" if active else "unavailable",
            }
        if data["type"] == "live_input_mode":
            await link.sync_live_input_mode(session.brain, data)
            return {"status": "accepted", "code": "accepted"}
        if getattr(session, "_active", False) and getattr(session, "_live_webrtc", False):
            await link.sync_live_input_mode(session.brain)
        return await session.submit_text(str(data.get("text") or ""), data["command_id"])

    async def command_worker() -> None:
        nonlocal running
        while True:
            queued = await commands.get()
            if queued is None:
                return
            epoch, data, rejected_during_stop = queued
            command_id = data["command_id"]
            if epoch != command_epoch or rejected_during_stop or stopping:
                await receipt(command_id, status="rejected", code="stopped")
                continue
            task = asyncio.create_task(execute(data), name="talk-command")
            running = task
            try:
                result = await task
            except asyncio.CancelledError:
                owner = asyncio.current_task()
                if owner is not None and owner.cancelling():
                    raise
                result = {"status": "rejected", "code": "stopped"}
            except Exception as exc:
                log.warning(
                    "talk command %s failed without killing the socket: %s", data["type"], exc
                )
                result = {
                    "status": "rejected",
                    "code": "internal_error",
                    "message": "Kommandoen fejlede; prøv igen.",
                }
            finally:
                if running is task:
                    running = None
            # A cancellation-resistant command cannot publish success after Stop.
            if epoch != command_epoch:
                result = {"status": "rejected", "code": "stopped"}
            await receipt(command_id, **result)

    async def perform_stop(interrupted: asyncio.Task | None, reason: str) -> None:
        nonlocal stopping
        succeeded = False
        try:
            # Thin owns its cancellation-safe close transaction. Do not wait for
            # the interrupted command before invoking that owner.
            await session.stop(reason=reason)
            if interrupted is not None:
                await asyncio.gather(interrupted, return_exceptions=True)
            # A wall can have another explicit start waiting on this receipt. Thin can
            # return from stop with incomplete cleanup, while the old session still owns Live.
            wall = isinstance(link, BrowserLink) and link.wall_current is not None
            succeeded = not wall or not (session._teardown_incomplete or session._active)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.warning("talk Stop failed without killing the socket: %s", exc)
        finally:
            # Failed close remains fenced; it cannot authorize a fresh wake.
            for command_id in stop_commands:
                result = {
                    "status": "accepted" if succeeded else "rejected",
                    "code": "accepted" if succeeded else "internal_error",
                }
                stop_receipts[command_id] = result
                if len(stop_receipts) > 128:
                    del stop_receipts[next(iter(stop_receipts))]
                with contextlib.suppress(Exception):
                    await receipt(command_id, **result)
            stop_commands.clear()
            if succeeded:
                stopping = False

    def begin_stop(command_id: str, *, reason: str = "panel") -> None:
        nonlocal command_epoch, stopping, stop_task
        if command_id not in stop_commands:
            stop_commands.append(command_id)
        if stop_task is None or stop_task.done():
            command_epoch += 1
            stopping = True
            interrupted = running
            if interrupted is not None:
                interrupted.cancel()
            stop_task = asyncio.create_task(perform_stop(interrupted, reason), name="talk-stop")

    worker = asyncio.create_task(command_worker(), name="talk-command-worker")
    try:
        async for msg in ws:
            if msg.type == WSMsgType.BINARY:
                link.feed(msg.data)
            elif msg.type == WSMsgType.TEXT:
                try:
                    data = json.loads(msg.data)
                except (json.JSONDecodeError, ValueError):
                    continue
                if not isinstance(data, dict):
                    continue
                kind = data.get("type")
                if kind in ("wake", "stop", "text", "live_input_mode"):
                    data["command_id"] = str(data.get("command_id") or uuid.uuid4().hex)
                if kind == "stop":
                    if data["command_id"] in stop_receipts:
                        await receipt(data["command_id"], **stop_receipts[data["command_id"]])
                        continue
                    begin_stop(data["command_id"])
                elif kind in {
                    "live_offer",
                    "live_instant_started",
                    "live_started",
                    "live_stopped",
                    "live_fault",
                    "live_resumed",
                    "live_held",
                    "live_activity",
                }:
                    if link.receive_live(data):
                        begin_stop("live-fault-" + uuid.uuid4().hex, reason="live-fault")
                elif kind == "navigate_result" and not stopping and isinstance(link, BrowserLink):
                    link.receive_navigation(data)
                elif kind == "answer_use" and not stopping:
                    # Something was changed on the open answer while Chad listens: he is told, once and
                    # only in this conversation. Nothing is run by it and no result is awaited.
                    told = getattr(link, "answer_use", None)
                    text = told(data.get("answer")) if told else None
                    if text:
                        session.tell_answer_use(text)
                elif kind == "live_input_mode":
                    if link.admit_live_input_mode(data):
                        commands.put_nowait((command_epoch, data, stopping))
                    else:
                        await receipt(
                            data["command_id"], status="rejected", code="stale_input_mode"
                        )
                elif kind in ("wake", "text"):
                    commands.put_nowait((command_epoch, data, stopping))
                elif kind == "media":
                    playback_id = str(data.get("playback_id")) if data.get("playback_id") else None
                    state = str(data.get("state") or "")
                    if state in ("fault", "blocked"):
                        link.playback_fault(playback_id, state)
                    else:
                        link.media_state(bool(data.get("announcing")), playback_id)
                elif kind == "playback_stopped":
                    link.receive_playback_stop(data)
                elif kind == "mic_muted":
                    link.receive_mic_muted(data.get("muted"))
                elif kind == "browser_hello":
                    link.bind_timer_peer(data.get("peer_id"))
                elif kind == "ping":
                    await ws.send_json({"type": "pong", "ping_id": data.get("ping_id")})
                elif kind == "mic_config":
                    log.info(
                        "talk: browser mic context_rate=%s track_rate=%s "
                        "echo_cancel=%s noise_suppression=%s auto_gain=%s",
                        data.get("context_rate"),
                        data.get("track_rate"),
                        data.get("echo_cancellation"),
                        data.get("noise_suppression"),
                        data.get("auto_gain_control"),
                    )
            elif msg.type == WSMsgType.ERROR:
                break
    finally:
        command_epoch += 1
        stopping = True
        if link is not None:
            link.live_socket_closed()
        commands.put_nowait(None)
        worker.cancel()
        # Invoke the existing Thin close owner before joining a cancelled command:
        # its SDK cleanup may be what releases a cancellation-resistant send.
        closing = asyncio.create_task(session.aclose(), name="talk-session-close")
        try:
            await asyncio.shield(closing)
        except asyncio.CancelledError:
            await asyncio.shield(closing)
            raise
        finally:
            if stop_task is not None and not stop_task.done():
                stop_task.cancel()
            owned = [worker, *([stop_task] if stop_task is not None else [])]
            _, pending = await asyncio.wait(owned, timeout=_COMMAND_JOIN_DIAGNOSTIC_S)
            if pending:
                log.error(
                    "talk command cleanup still pending after provider close; retaining ownership"
                )
            await asyncio.gather(*owned, return_exceptions=True)
