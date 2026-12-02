"""Live link to the custom Voice PE firmware over the ESPHome native API.

The binding physical contract lives in ``docs/INVARIANTER.md`` and
``docs/ARKITEKTUR.md``.

This is the only module that speaks ``aioesphomeapi``. It owns the device
connection (with reconnect), pulls raw 16 kHz PCM up into a bounded queue,
surfaces wake/button events to the state machine, and pushes assistant dialogue
audio back down to the speaker. All ducking/state logic lives elsewhere; this
module just moves bytes and events.

``aioesphomeapi`` is imported lazily inside methods so this module (and the unit
suite) imports cleanly on a box without the package installed.
"""

from __future__ import annotations

import asyncio
import contextlib
import ipaddress
import json
import logging
import math
import pathlib
import secrets
import socket
import struct
import time
from collections.abc import AsyncIterator, Callable, Coroutine
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any, ClassVar, TypeGuard

from . import constants as C
from .reconnect_backoff import BASE_DELAY_S, ReconnectBackoff, paced_reconnect_logic
from .wake_reference import WakeReferenceAssembler
from .wake_words import WAKE_WORDS

log = logging.getLogger(__name__)

# Max PCM frames while Realtime connects. 600 * 20 ms = ~12 s: the provider has an
# 8 s hard connect ceiling, but the queue also needs margin for scheduling and the
# session.updated hand-off. The provider uses the same 12 s bound, so neither stage
# preserves the beginning only to discard the ending. ~384 KiB/room remains bounded.
_QUEUE_MAXSIZE = 600
EXPECTED_FIRMWARE_BUILD = "podvoice_build_113113_timeroutput1"
LIVE_FIRMWARE_BUILD = "podvoice_build_113115_livetimeroutput1"
_WAKE_WORD_ACK_TIMEOUT_S = 3.0

# --- Firmware contract ----------------------------------------------------------
# Everything the add-on ASSUMES the flashed firmware provides, verified on EVERY
# (re)connect. A mismatch is logged loudly and pushed to the panel instead of
# degrading silently — the 0.82 lesson: the add-on called podvoice_va_abort, the
# flashed firmware didn't have it, and the no-op hid the repeated-wake bug for weeks.
REQUIRED_SERVICES: dict[str, str] = {
    "podvoice_stream_start": "mic-forward: the assistant is DEAF without it",
    "podvoice_stream_stop": "mic-forward close: the mic can never gate off",
    "podvoice_rearm_wake_word": "conversation close: the next wake can never fire",
    "podvoice_reply_play": "atomic token and URL admission for the pending reply",
    "podvoice_reply_cancel": "clear a reply arm before another announcement can inherit it",
    "podvoice_stop_context": "acknowledged conversation and turn bound Stop eligibility",
}
OPTIONAL_SERVICES: dict[str, str] = {
    "podvoice_timer_output": "firmware-owned idle timer output admission",
    "podvoice_timer_output_cancel": "retire only the original idle timer request",
    "podvoice_live_context": "Alpha playback admission with the local Stop keyword disabled",
    "podvoice_va_abort": "stock-run abort (covered by the RUN_END fallback)",
    "podvoice_stop_word_enable": "on-device 'stop' word during replies (classic engine)",
    "podvoice_stop_word_disable": "on-device 'stop' word disarm (classic engine)",
    "podvoice_direct_prepare": "switch direct replies from legacy UDP to native API audio",
}


class _VoicePEAdmissionError(Exception):
    """A connected socket failed the local firmware/settings admission boundary."""


_SOURCE_PCM_HEADER = struct.Struct("<4sIIQQQQQIQI")


@dataclass(frozen=True)
class CallbackSourceProvenance:
    """Valid metadata may describe loss; not completeness, ADC time or visible F."""

    nonce: int
    capture_epoch: int
    send_sequence: int
    sample_start: int
    sample_end: int
    overwrite_loss_samples: int
    native_send_loss_samples: int
    fence_token: int
    fence_sample: int
    fence_epoch: int


@dataclass(frozen=True)
class NativeMicFrame:
    """Exact PCM/host order; optional explicit callback-source ledger, never ADC proof."""

    pcm: bytes
    received_monotonic: float
    sequence: int
    audio_generation: int
    connection_generation: int
    dropped_frames_at_enqueue: int
    callback_source: CallbackSourceProvenance | None = None
    source_problem: str | None = None


class VoicePELink:
    """aioesphomeapi client for one Voice PE. Satisfies ``VoicePELinkLike``."""

    def __init__(
        self,
        host: str,
        noise_psk: str,
        *,
        room: str,
        port: int = C.ESPHOME_API_PORT,
    ) -> None:
        self.host = host
        self.room = room
        self._port = port
        self._noise_psk = noise_psk
        if host.replace(".", "").isdigit():
            # A raw IP is a time bomb: one DHCP renewal after a reboot/reflash and the
            # reconnect loop knocks on a dead address forever (field bug: device moved
            # .25 -> .20 and every wake died silently). The .local name re-resolves.
            log.warning(
                "voicepe %s: host is a raw IP — use the device's .local name "
                "(e.g. podvoice-pe-XXXXXX.local) so a DHCP change can't strand the link",
                host,
            )
        self._client: Any = None  # APIClient, built lazily in start()
        self._reconnect: Any = None  # ReconnectLogic
        # Retain the retired owner until BOTH native stop and disconnect succeeded.
        # A transient cleanup failure must not orphan a still-running reconnect loop.
        self._retiring: tuple[Any, Any] | None = None
        self._connection_generation = 0
        self._current_target = host
        self._recovery_task: asyncio.Task[None] | None = None
        self._rotation_lock = asyncio.Lock()
        self._lifecycle_lock = asyncio.Lock()
        self._closed = False
        self._started = False
        self._link_up = False
        # The ONE retry schedule for this device, shared by every connection
        # generation: ReconnectLogic's waits and our address rotation both use it.
        self._backoff = ReconnectBackoff(host, base_s=self._BACKOFF_BASE_S)
        self._recovery_token = 0
        self._unsub_va: Callable[[], None] | None = None
        self._unsub_states: Callable[[], None] | None = None
        self._audio_q: asyncio.Queue[NativeMicFrame] = asyncio.Queue(maxsize=_QUEUE_MAXSIZE)
        # A matching recovered rearm ACK advances the epoch and drains callback-queued
        # audio before waking Thin, so the previous tail cannot enter the next wake.
        self._audio_epoch = 0
        self._mic_callback_sequence = 0
        self.supports_callback_source_provenance = False
        self.supports_closing_led_tx = False
        self._closing_status_key = None
        self._source_pcm_nonce: int | None = None
        self._source_pcm_connection = -1
        self._source_pcm_previous: CallbackSourceProvenance | None = None
        self._native_closing_owner: tuple | None = None
        self._native_closing_waiter: asyncio.Future | None = None
        self._native_closing_admitted = False
        # Live audio-in health (read by the Voice PE tab's S1 check).
        self.frames_in = 0
        self.bytes_in = 0
        self.last_audio_ts = 0.0
        self.audio_queue_high_water = 0
        self.audio_queue_dropped_frames = 0
        self.audio_queue_dropped_bytes = 0
        self.first_audio_after_wake_ts = 0.0
        # Wake/button events -> state machine. Signature: on_event(room, state).
        self.on_event: Callable[[str, object], Any] | None = None
        self.on_activity: Callable[[dict], None] | None = None
        self.supports_wake_reference = False
        self._wake_reference_key: int | None = None
        self._wake_reference = WakeReferenceAssembler()
        self._wake_reference_session = ""
        self._wake_reference_owner = ""
        self._wake_reference_request: object | None = None
        self._wake_reference_expiry: asyncio.TimerHandle | None = None
        self._wake_reference_observer: Callable[[Any], None] | None = None
        self.supports_activity_observer = False
        self._activity_status_key: int | None = None
        self._activity_latest: dict | None = None
        self._activity_owner: tuple | None = None
        self._activity_sequence = -1
        self._activity_source_ms: int | None = None
        # Called at the end of every (re)connect so the orchestrator can re-assert the
        # device stream + LED for the CURRENT state (subscriptions/flags don't survive a
        # reconnect, and the device must never be left streaming or stuck dark).
        self.on_reconnect: Callable[[], Any] | None = None
        # Legacy-only wake fallback from a stock VA run. podvoice_channel_v1 firmware
        # wakes exclusively through the local podvoice_event and must never call this.
        self.on_wake: Callable[[], Any] | None = None
        # Media-player announcement state (True while ANNOUNCING) — the ground truth for
        # "the reply finished PLAYING" (replaces the byte-estimate when available).
        self.on_media_state: Callable[..., Any] | None = None
        # Hardware mute switch state -> red ring + session close in the orchestrator.
        self.on_mute: Callable[[bool], Any] | None = None
        self._pending: set[asyncio.Task[Any]] = set()
        # Resolved once per connect from the device's published entities/services.
        self._user_services: dict[str, Any] = {}  # name -> UserService (start/stop forward)
        self._light_key: int | None = None  # the LED-ring light entity key (None = no LED)
        self._light_effects: tuple[str, ...] = ()
        self._media_key: int | None = None  # the media_player key (AI-reply announce path)
        self._mute_key: int | None = None  # the mute switch/sensor key (None = not published)
        self._event_key: int | None = None  # PodVoice lifecycle event entity
        self._rearm_ack_key: int | None = None  # correlated reset ACK text sensor
        self._capture_status_key: int | None = None
        self.supports_live_capture_hold = False
        self._capture_counter = int(time.time())
        self._capture_token: int | None = None
        self._capture_connection = -1
        self._capture_phase: str | None = None
        self._capture_waiter: asyncio.Future[None] | None = None
        self._capture_lock = asyncio.Lock()
        self._reply_status_key: int | None = None
        self.supports_playback_ids = True
        self.supports_local_stop = False
        self.supports_timer_output = False
        self._timer_status_key: int | None = None
        self._timer_idle_nonce: tuple[int, int, str] | None = None
        self._timer_consumed_idle_nonce: str | None = None
        self._timer_rearm_idle_nonce: tuple[int, int, int, str] | None = None
        self._timer_pending: tuple[tuple[int, int, str], str, asyncio.Future] | None = None
        self._timer_cancel_pending: tuple[int, int, str, str, asyncio.Future] | None = None
        self.supports_stop_context = False
        self.supports_live_semantic_stop = False
        self.supports_live_wav = False
        self._stop_context_key: int | None = None
        self._stop_session: str | None = None
        self._stop_generation = 0
        self._stop_armed = False
        self._stop_playback_allowed = False
        self._stop_cancelled = False
        self._stop_changed = asyncio.Event()
        self._stop_control_lock = asyncio.Lock()
        self._stop_expected: tuple[str, int, str] | None = None
        self._closing_disable_sent: tuple[int, int, str, int] | None = None
        self._closing_disable_proof: tuple[int, int, str, int] | None = None
        self._closing_disable_revision = 0
        self._stop_outcome: str | None = None
        self._stop_orphan: tuple[str, int] | None = None
        self._retired_stop_session: str | None = None
        self._rearmed_stop_session: tuple[int, int, str] | None = None
        self._stop_idle_confirmed = False
        self._stop_reset_generation = 0
        self._stop_live_revision = 0
        self._reply_token: str | None = None
        self._reply_stop_context: tuple[str | None, int] | None = None
        self._reply_id: str | None = None
        self._orphan_reply_token: str | None = None
        self._reply_phase = "idle"
        self._reply_stop_seen = False
        self._reply_stopped = asyncio.Event()
        self._reply_stop_lock = asyncio.Lock()
        # Retired direct-path capability, retained only to diagnose old firmware.
        # setting. The device advertises event_types on its podvoice_event entity; the
        # Fixed firmware adds the capability marker "direct_speaker_v3". It also emits
        # "reply_played" from VA's RESPONSE_FINISHED. V2 fixed the shared speaker graph
        # but could still crash before the first wake because API-audio mode was not
        # primed. Requiring V3 plus its prepare action keeps both broken generations on
        # announce. This kills the class of
        # "a stale saved setting points at a capability the firmware does not have"
        # (0.70 shipped speaker_path=direct against announce-only firmware -> silence).
        self.supports_direct = False
        # Firmware capability marker: capture and provider connect start at the LOCAL
        # wake edge, before the stock cue + 300 ms delay. Without this generation the
        # user still has to pause after "Okay Nabu", so the panel must not call it ready.
        self.supports_button_capture = False
        self.supports_same_breath = False
        self.supports_wake_audio_boundary = False
        # Clean firmware contract: one local event opens PodVoice and no stock HA
        # Assist run is started. The VA component is only the native-API audio endpoint.
        self.supports_podvoice_channel = False
        self.supports_deterministic_rearm = False
        self.supports_physical_rearm_ack = False
        self.supports_continuous_rearm = False
        self.supports_rearm_audio_progress = False
        self.supports_correlated_reset_rearm = False
        self.firmware_build: str | None = None
        self.firmware_builds: list[str] = []
        self.supports_playback_events = False
        self.wake_readiness = "unknown"
        self._rearm_lock = asyncio.Lock()
        self._rearm_waiter: asyncio.Event | None = None
        self._rearm_outcome: str | None = None
        # A random process/connection epoch prevents a retained text-sensor state from
        # an earlier add-on process from matching the first waiter after restart. Calls
        # then advance monotonically inside that epoch.
        self._rearm_token = secrets.randbits(30)
        self._rearm_expected_token: int | None = None
        self._last_rearm_token: int | None = None
        # same_breath firmware emits its explicit event at the local wake edge and the
        # stock VA reports the same physical wake again through handle_start ~300 ms
        # later.  Remember the first edge so the latter remains an ACK/fallback rather
        # than opening/re-waking the conversation twice.
        self._last_local_wake_at = 0.0
        # VoiceAssistant starts in legacy UDP mode after every puck reboot. A native-API
        # subscription alone does not change it; only a VA start whose client answers
        # with port=0 does. Sending direct TTS while still in UDP mode dereferences an
        # unopened socket in ESPHome and reboots the puck. V3 firmware exposes an
        # explicit prepare action for tests/replies that happen before a real wake.
        self._api_audio_ready = False
        self._direct_prepare_waiter: asyncio.Event | None = None
        self._announcing = False  # last observed media_player ANNOUNCING state
        # Firmware-contract report, rebuilt on every (re)connect (see _verify_contract).
        self.contract: dict[str, Any] = {}
        self.device_identity: str | None = None
        self.on_contract: Callable[[dict[str, Any]], Any] | None = None
        self._warned_missing: set[str] = set()  # once-per-connect missing-service warnings
        # TRUE link state -> panel. Fires True after a real (re)connect completes and
        # False on disconnect — the panel dot must never claim "connected" just because
        # the reconnect loop was STARTED (a DHCP'd-away device looked green for days).
        self.on_link: Callable[[bool], Any] | None = None
        # Mic tuning to re-assert on every connect (set by the session builder).
        self.mic_channel: int | None = None
        self.mic_gain: int | None = None
        self.wake_word: str | None = None  # re-asserted on every connect
        self._wake_word_ack_key: int | None = None
        self._wake_word_token: str | None = None
        self._wake_word_waiter: asyncio.Event | None = None
        self.confirmed_wake_word: str | None = None
        self._state_subscription_token: object | None = None
        self._wake_admitted = False

    async def start(self) -> None:
        """Build the client and start the reconnect loop (owns the connection)."""
        # VERIFY: APIClient(address, port, password, *, noise_psk=...) signature.
        # Password is "" because the device uses Noise PSK encryption (§4.6).
        # mDNS can stop resolving (container DNS hiccup, IPv6 flap) — the field log
        # showed "Name has no usable address" and the puck went OFFLINE for minutes
        # even though it was on the network. Remember the last address that WORKED and
        # hand aioesphomeapi both: the name (survives DHCP) and the cached IP (survives
        # a dead mDNS). Whichever answers first wins.
        # ONE address, always a plain string. (0.98 passed a LIST here: the client
        # accepted it, stringified it, and then tried to resolve "['host']" as a
        # hostname — which broke the link entirely, including for raw IPs. Accepting
        # a value is not the same as it WORKING; this is that lesson, again.)
        # Prefer the cached numeric address when the configured host is a name that
        # this container cannot resolve (HA's add-on network often has no mDNS).
        target = self.host
        cached = self._load_cached_ip()
        if cached and not self._host_resolves():
            target = cached
            log.warning(
                "voicepe %s: name does not resolve here — using cached address %s",
                self.host,
                cached,
            )
        async with self._lifecycle_lock:
            if self._started:
                return
            await self._finish_retiring_generation()
            self._closed = False
            try:
                await self._start_connection_generation(target)
            except BaseException:
                # Initial allocation has the same ownership boundary as rotation.
                # Preserve it even on cancellation, before the caller can retry start.
                self._connection_generation += 1
                self._retiring = (self._reconnect, self._client)
                self._reconnect = self._client = None
                self._unsubscribe_native_api()
                self._closed = True
                self._set_link(False)
                raise
            self._started = True

    async def _start_connection_generation(self, target: str) -> None:
        """Start exactly one native-API generation for a resolved candidate."""
        from aioesphomeapi import APIClient, ReconnectLogic

        self._connection_generation += 1
        generation = self._connection_generation
        expected_name = self.host.removesuffix(".local") if self.host.endswith(".local") else None
        client = APIClient(
            target,
            self._port,
            "",
            noise_psk=self._noise_psk,
            expected_name=expected_name,
        )

        async def on_connect() -> None:
            if generation != self._connection_generation or client is not self._client:
                await client.disconnect(force=True)
                return
            try:
                async with self._rotation_lock:
                    if generation != self._connection_generation or client is not self._client:
                        return
                    await self._on_connect(generation=generation, client=client)
            except Exception as error:
                log.warning("voicepe %s connection admission failed: %s", self.host, error)
                # A rejected admission is a failed attempt: the reconnect after this
                # forced disconnect waits the backoff instead of looping at once.
                self._backoff.record_failure()
                self._set_link(False)
                with contextlib.suppress(Exception):
                    await asyncio.wait_for(client.disconnect(force=True), timeout=5.0)
                self._queue_address_recovery(
                    generation, _VoicePEAdmissionError(type(error).__name__)
                )

        async def on_disconnect(expected_disconnect: bool) -> None:
            if generation != self._connection_generation or client is not self._client:
                return
            await self._on_disconnect(expected_disconnect)

        async def on_connect_error(error: Exception) -> None:
            if generation != self._connection_generation or client is not self._client:
                return
            self._queue_address_recovery(generation, error)

        # ReconnectLogic matches mDNS announcements against "<name>._esphomelib._tcp"
        # and "<name>.local", so it needs the bare device name (as HA passes it).
        # Passing "x.local" made both keys "x.local.local." and the instant
        # reconnect-on-announce never fired.
        reconnect = paced_reconnect_logic(ReconnectLogic)(
            client=client,
            on_connect=on_connect,
            on_disconnect=on_disconnect,
            on_connect_error=on_connect_error,
            name=expected_name or self.host,
        )
        reconnect.pv_backoff = self._backoff
        self._current_target = target
        self._client = client
        self._reconnect = reconnect
        await reconnect.start()

    _RECOVERABLE_CONNECTION_ERRORS: ClassVar[set[str]] = {
        "BadNameAPIError",
        "ConnectionNotEstablishedAPIError",
        "ReadFailedAPIError",
        "ResolveAPIError",
        "ResolveTimeoutAPIError",
        "SocketAPIError",
        "SocketClosedAPIError",
        "TimeoutAPIError",
        "_VoicePEAdmissionError",
    }
    _BACKOFF_BASE_S: ClassVar[float] = BASE_DELAY_S
    # Errors that say the device at this address is not ours (or not admitted), so
    # discovery is worth it even when the target is the .local name itself.
    _IDENTITY_ERRORS: ClassVar[frozenset[str]] = frozenset(
        {"BadNameAPIError", "InvalidEncryptionKeyAPIError", "_VoicePEAdmissionError"}
    )

    def _queue_address_recovery(self, generation: int, error: Exception) -> None:
        """Queue address discovery without blocking ReconnectLogic's internal lock."""
        error_kind = type(error).__name__
        if error_kind == "InvalidEncryptionKeyAPIError":
            received_name = str(getattr(error, "received_name", "") or "")
            if not received_name or received_name == self.host.removesuffix(".local"):
                return
        elif error_kind not in self._RECOVERABLE_CONNECTION_ERRORS:
            return
        if self._closed or generation != self._connection_generation:
            return
        if error_kind not in self._IDENTITY_ERRORS and not self._target_is_numeric():
            # ReconnectLogic already re-resolves the .local name on every attempt;
            # a second mDNS query from us on each failure only doubled the traffic
            # (and the log) while the device was simply unplugged.
            return
        if self._recovery_task is not None and not self._recovery_task.done():
            return
        token = self._recovery_token
        task = asyncio.create_task(self._recover_address(generation, error_kind, token))
        self._recovery_task = task
        task.add_done_callback(self._address_recovery_done)

    def _address_recovery_done(self, task: asyncio.Task[None]) -> None:
        if self._recovery_task is task:
            self._recovery_task = None
        if not task.cancelled() and (error := task.exception()) is not None:
            log.warning("voicepe %s address recovery failed: %s", self.host, error)

    def _target_is_numeric(self) -> bool:
        try:
            ipaddress.ip_address(self._current_target)
        except ValueError:
            return False
        return True

    async def _recover_address(self, generation: int, error_kind: str, token: int) -> None:
        """Discover the exact .local identity and rotate a stale numeric generation.

        Runs at most once per failed ReconnectLogic attempt, which the shared backoff
        already paces, so it has no timer of its own.
        """
        if not self.host.endswith(".local"):
            return
        if error_kind in ("BadNameAPIError", "InvalidEncryptionKeyAPIError"):
            self._forget_cached_ip()
        if token != self._recovery_token or generation != self._connection_generation:
            return
        try:
            from aioesphomeapi.host_resolver import async_resolve_host

            kwargs: dict[str, Any] = {"timeout": 5.0}
            manager = getattr(self._client, "zeroconf_manager", None)
            if getattr(manager, "has_instance", False) is True:
                # Reuse the listener's live mDNS cache; never let the resolver create
                # (and then close) the instance the reconnect listener is using.
                kwargs["zeroconf_manager"] = manager
            infos = await async_resolve_host([self.host], self._port, **kwargs)
        except Exception as error:
            log.debug("voicepe %s address discovery unavailable: %s", self.host, error)
            return
        candidates = self._numeric_addresses(infos)
        allow_same = error_kind == "_VoicePEAdmissionError"
        target = next(
            (address for address in candidates if allow_same or address != self._current_target),
            None,
        )
        if target is None:
            return

        async with self._rotation_lock:
            if (
                self._closed
                or generation != self._connection_generation
                or token != self._recovery_token
            ):
                return
            await self._on_disconnect(expected_disconnect=False)
            self._connection_generation += 1  # stale callbacks become inert before awaits
            self._retiring = (self._reconnect, self._client)
            self._reconnect = self._client = None
            self._unsubscribe_native_api()
            while not self._closed:
                try:
                    await self._finish_retiring_generation()
                    log.warning(
                        "voicepe %s: rotating stale address %s -> %s",
                        self.host,
                        self._current_target,
                        target,
                    )
                    if target != self._current_target:
                        # A new address answered discovery just now: try it at once.
                        self._backoff.allow_immediate_once()
                    await self._start_connection_generation(target)
                    return
                except Exception as error:
                    if self._retiring is None:
                        # Even a partially started replacement still has one owner.
                        self._connection_generation += 1
                        self._retiring = (self._reconnect, self._client)
                        self._reconnect = self._client = None
                        self._unsubscribe_native_api()
                    log.warning("voicepe %s recovery incomplete; retrying: %s", self.host, error)
                    await asyncio.sleep(self._backoff.record_failure())

    async def _finish_retiring_generation(self) -> None:
        if self._retiring is not None:
            await self._stop_connection_generation(*self._retiring)
            self._retiring = None

    @staticmethod
    async def _stop_connection_generation(reconnect: Any, client: Any) -> None:
        last_error: Exception | None = None
        for attempt in range(3):
            stop_ok = reconnect is None
            disconnect_ok = client is None
            try:
                if reconnect is not None:
                    await asyncio.wait_for(reconnect.stop(), timeout=5.0)
                    stop_ok = True
            except Exception as error:
                last_error = error
            try:
                if client is not None:
                    await asyncio.wait_for(client.disconnect(force=True), timeout=5.0)
                    disconnect_ok = True
            except Exception as error:
                last_error = error
            if stop_ok and disconnect_ok:
                return
            if attempt < 2:
                await asyncio.sleep((0.1, 0.5)[attempt])
        if last_error is not None:
            raise last_error

    @staticmethod
    def _numeric_addresses(infos: list[Any]) -> list[str]:
        addresses: list[str] = []
        for info in infos:
            sockaddr = getattr(info, "sockaddr", None)
            if sockaddr is None and isinstance(info, tuple) and len(info) >= 5:
                sockaddr = info[4]
            candidate = getattr(sockaddr, "address", None)
            if candidate is None and isinstance(sockaddr, tuple) and sockaddr:
                candidate = sockaddr[0]
            try:
                address = str(ipaddress.ip_address(str(candidate)))
            except ValueError:
                continue
            parsed = ipaddress.ip_address(address)
            if parsed.is_unspecified or parsed.is_multicast or parsed.is_loopback:
                continue
            if address not in addresses:
                addresses.append(address)
        return addresses

    _IP_CACHE = pathlib.Path("/data/podvoice-device-ip.json")

    def _host_resolves(self) -> bool:
        try:
            socket.getaddrinfo(self.host, self._port, proto=socket.IPPROTO_TCP)
            return True
        except Exception:
            return False

    def _load_cached_ip(self) -> str:
        try:
            data = json.loads(self._IP_CACHE.read_text())
            candidate = str(data.get(self.host) or "")
            return candidate if self._safe_numeric_address(candidate) else ""
        except Exception:
            return ""

    def _safe_numeric_address(self, candidate: str) -> bool:
        try:
            parsed = ipaddress.ip_address(candidate)
        except ValueError:
            return False
        return not (
            parsed.is_unspecified
            or parsed.is_multicast
            or (parsed.is_loopback and candidate != self.host)
        )

    def _remember_ip(self) -> None:
        """Cache only the authenticated native API peer after full admission."""
        candidate = getattr(self._client, "connected_address", "")
        try:
            ip = str(ipaddress.ip_address(str(candidate)))
        except ValueError:
            return
        if not self._safe_numeric_address(ip):
            return
        with contextlib.suppress(Exception):
            data = {}
            if self._IP_CACHE.exists():
                data = json.loads(self._IP_CACHE.read_text())
            if data.get(self.host) != ip:
                data[self.host] = ip
                self._IP_CACHE.parent.mkdir(parents=True, exist_ok=True)
                temporary = self._IP_CACHE.with_suffix(self._IP_CACHE.suffix + ".tmp")
                temporary.write_text(json.dumps(data))
                temporary.replace(self._IP_CACHE)
                log.info("voicepe %s: remembered address %s (mDNS fallback)", self.host, ip)

    def _forget_cached_ip(self) -> None:
        with contextlib.suppress(Exception):
            data = json.loads(self._IP_CACHE.read_text()) if self._IP_CACHE.exists() else {}
            if self.host in data:
                data.pop(self.host)
                temporary = self._IP_CACHE.with_suffix(self._IP_CACHE.suffix + ".tmp")
                temporary.write_text(json.dumps(data))
                temporary.replace(self._IP_CACHE)

    def _generation_is_current(self, generation: int | None, client: Any) -> bool:
        return generation is None or (
            not self._closed
            and generation == self._connection_generation
            and client is self._client
        )

    async def _on_connect(self, *, generation: int | None = None, client: Any = None) -> None:
        """Re-subscribe on every (re)connect — subscriptions don't survive a reconnect."""
        client = self._client if client is None else client
        if not self._generation_is_current(generation, client):
            return
        self._wake_admitted = False
        subscription_token = object()
        self._state_subscription_token = subscription_token
        rearm_before_admission = self._last_rearm_token
        pending_wake: object | None = None

        def admission_current() -> bool:
            return (
                self._generation_is_current(generation, client)
                and self._state_subscription_token is subscription_token
            )

        # VERIFY: device_info() coroutine name/shape.
        info = await client.device_info()
        if not admission_current():
            return
        self.device_identity = str(getattr(info, "mac_address", "")).lower() or None
        # Resolve the wake-gate services + LED-ring light + mute key from the device
        # catalog FIRST — subscribe_states fires an immediate full state dump, so the
        # entity keys must already be cached or that first dump can't be routed (the
        # LED/mute key would still be None). Resolve before subscribing.
        await self._resolve_entities()
        if not admission_current():
            return
        self._verify_contract(info)
        if not self.contract.get("ok", False):
            raise RuntimeError("Voice PE firmware contract is not admitted")

        # VERIFY: subscribe_voice_assistant signature. Passing a non-None
        # handle_audio auto-sets VOICE_ASSISTANT_SUBSCRIBE_API_AUDIO (no flags arg).
        async def handle_start(*args: Any, **kwargs: Any) -> int | None:
            if not admission_current():
                return 0
            return await self._handle_start(*args, **kwargs)

        async def handle_stop(*args: Any, **kwargs: Any) -> None:
            if admission_current():
                await self._handle_stop(*args, **kwargs)

        def handle_audio(data: bytes, data2: bytes | None = None) -> Coroutine[Any, Any, None]:
            # aioesphomeapi schedules the returned coroutine later. Queue the exact
            # bytes here, while host callback order and the current epoch are known.
            if admission_current():
                self._enqueue_audio(data, data2, audio_epoch=self._audio_epoch)

            async def deliver() -> None:
                return None

            return deliver()

        def handle_state(state: object) -> None:
            nonlocal pending_wake
            if (
                not self._generation_is_current(generation, client)
                or self._state_subscription_token is not subscription_token
            ):
                return
            event = getattr(state, "event_type", None) or getattr(state, "event", None)
            if event in ("wake_okay_nabu", "wake", "single_press") and not self._wake_admitted:
                # Firmware can ACK rearm and detect the next wake in one receive
                # batch, before the awaiting admission coroutine resumes. Preserve
                # only that post-boundary wake; a pre-rearm latch is deliberately
                # discarded by the reconnect rearm. Never cut its same-breath audio.
                if (
                    self.confirmed_wake_word == self.wake_word
                    and self._last_rearm_token is not None
                    and self._last_rearm_token != rearm_before_admission
                    and pending_wake is None
                ):
                    pending_wake = state
                return
            self._on_state(state)

        self._unsub_va = client.subscribe_voice_assistant(
            handle_start=handle_start,
            handle_stop=handle_stop,
            handle_audio=handle_audio,
        )
        # VERIFY: subscribe_states(callback) -> unsubscribe callable.
        self._unsub_states = client.subscribe_states(handle_state)
        await self.apply_mic_tuning()  # survives puck reboots and add-on restarts
        if not admission_current():
            return
        await self.apply_wake_word()  # ditto: the SETTING is the truth, not RAM
        if not admission_current():
            return
        # Reassert/rearm only after identity, firmware and settings have all passed.
        if self.on_reconnect is not None:
            result = self.on_reconnect()
            if asyncio.iscoroutine(result):
                await result
        if not admission_current():
            return
        self._remember_ip()
        self._backoff.reset()
        self._recovery_token += 1
        recovery = self._recovery_task
        if recovery is not None and recovery is not asyncio.current_task():
            recovery.cancel()
        self._wake_admitted = True
        self._set_link(True)
        if pending_wake is not None and admission_current():
            self._on_state(pending_wake)

    async def _resolve_entities(self) -> None:
        """Cache the podvoice_stream_* user services + the LED-ring light key.

        Best-effort: if the device doesn't publish them (older/renamed firmware),
        start/stop and the LED degrade to no-ops rather than crashing the link.
        """
        self._retire_native_closing()
        self._user_services = {}
        self.supports_closing_led_tx = False
        self._closing_status_key = None
        self.supports_callback_source_provenance = False
        self._source_pcm_nonce = None
        self._source_pcm_previous = None
        self._light_key = None
        self._light_effects = ()
        self._media_key = None
        self._mute_key = None
        self._event_key = None
        self._rearm_ack_key = None
        self._capture_status_key = None
        self._activity_status_key = None
        self._wake_reference_key = None
        self.supports_wake_reference = False
        self._clear_wake_reference()
        self.supports_activity_observer = False
        self._activity_latest = None
        self.supports_live_capture_hold = False
        self._invalidate_live_capture()
        self._reply_status_key = None
        self.supports_local_stop = False
        self.supports_stop_context = False
        self.supports_live_semantic_stop = False
        self.supports_live_wav = False
        self._stop_context_key = None
        self._timer_status_key = None
        self.supports_timer_output = False
        self._reset_stop_context()
        self._wake_word_ack_key = None
        self.confirmed_wake_word = None
        self.supports_direct = False
        self.supports_button_capture = False
        self.supports_same_breath = False
        self.supports_wake_audio_boundary = False
        self.supports_podvoice_channel = False
        self.supports_deterministic_rearm = False
        self.supports_physical_rearm_ack = False
        self.supports_continuous_rearm = False
        self.supports_rearm_audio_progress = False
        self.supports_correlated_reset_rearm = False
        self.firmware_build = None
        self.firmware_builds = []
        self.supports_playback_events = False
        self._announcing = False
        self._warned_missing = set()  # a reflash may have added the service — warn fresh
        try:
            # VERIFY: list_entities_services() -> (entities, services) on aioesphomeapi.
            entities, services = await self._client.list_entities_services()
            for s in services or []:
                name = getattr(s, "name", None)
                if name:
                    self._user_services[name] = s
            # Prefer the canonical ring ids; fall back to the first light entity.
            lights = [e for e in (entities or []) if type(e).__name__ == "LightInfo"]
            preferred = ("led_ring", "voice_assistant_leds", "leds_internal")
            chosen = next((e for e in lights if getattr(e, "object_id", "") in preferred), None)
            chosen = chosen or (lights[0] if lights else None)
            self._light_key = getattr(chosen, "key", None) if chosen else None
            self._light_effects = tuple(getattr(chosen, "effects", ()) or ())
            # The media_player we announce the AI reply through (speaker-out path).
            players = [e for e in (entities or []) if type(e).__name__ == "MediaPlayerInfo"]
            mp = next(
                (e for e in players if getattr(e, "object_id", "") == "external_media_player"), None
            )
            mp = mp or (players[0] if players else None)
            self._media_key = getattr(mp, "key", None) if mp else None
            # The mute switch (upstream publishes a switch/binary_sensor whose object_id
            # contains "mute") — observed so the ring can show red + close the session.
            mutes = [
                e
                for e in (entities or [])
                if type(e).__name__ in ("SwitchInfo", "BinarySensorInfo")
                and "mute" in getattr(e, "object_id", "")
            ]
            self._mute_key = getattr(mutes[0], "key", None) if mutes else None
            text_sensors = [e for e in (entities or []) if type(e).__name__ == "TextSensorInfo"]
            rearm_ack = next(
                (e for e in text_sensors if getattr(e, "object_id", "") == "podvoice_rearm_ack"),
                None,
            )
            self._rearm_ack_key = getattr(rearm_ack, "key", None) if rearm_ack else None
            capture_status = next(
                (
                    e
                    for e in text_sensors
                    if getattr(e, "object_id", "") == "podvoice_capture_status"
                ),
                None,
            )
            self._capture_status_key = getattr(capture_status, "key", None)
            reply_status = next(
                (e for e in text_sensors if getattr(e, "object_id", "") == "podvoice_reply_status"),
                None,
            )
            self._reply_status_key = getattr(reply_status, "key", None)
            stop_context = next(
                (e for e in text_sensors if getattr(e, "object_id", "") == "podvoice_stop_context"),
                None,
            )
            self._stop_context_key = getattr(stop_context, "key", None)
            timer_status = next(
                (
                    e
                    for e in text_sensors
                    if getattr(e, "object_id", "") == "podvoice_timer_context"
                ),
                None,
            )
            self._timer_status_key = getattr(timer_status, "key", None)
            activity = next(
                (
                    e
                    for e in text_sensors
                    if getattr(e, "object_id", "") == "podvoice_activity_status"
                ),
                None,
            )
            self._activity_status_key = getattr(activity, "key", None)
            closing_status = next(
                (
                    e
                    for e in text_sensors
                    if getattr(e, "object_id", "") == "podvoice_closing_status"
                ),
                None,
            )
            self._closing_status_key = getattr(closing_status, "key", None)
            reference = next(
                (
                    e
                    for e in text_sensors
                    if getattr(e, "object_id", "") == "podvoice_wake_reference"
                ),
                None,
            )
            self._wake_reference_key = getattr(reference, "key", None)
            wake_ack = next(
                (
                    e
                    for e in text_sensors
                    if getattr(e, "object_id", "") == "podvoice_wake_word_ack"
                ),
                None,
            )
            self._wake_word_ack_key = getattr(wake_ack, "key", None)
            # Does this firmware have the 2b direct path? Ask the DEVICE, not a setting.
            events = [e for e in (entities or []) if type(e).__name__ == "EventInfo"]
            podvoice_event = next(
                (e for e in events if getattr(e, "object_id", "") == "podvoice_event"), None
            )
            self._event_key = getattr(podvoice_event, "key", None)
            advertised: set[str] = set()
            for e in events:
                advertised.update(getattr(e, "event_types", None) or [])
            self.supports_callback_source_provenance = (
                "callback_source_pcm_v1" in advertised
                and "podvoice_source_provenance" in self._user_services
                and "podvoice_callback_fence" in self._user_services
            )
            self.supports_closing_led_tx = (
                "closing_led_tx_v1" in advertised
                and self._closing_status_key is not None
                and "podvoice_live_closing" in self._user_services
                and "podvoice_live_closing_cancel" in self._user_services
                and self.supports_callback_source_provenance
            )
            self.supports_live_capture_hold = (
                "live_capture_hold_v1" in advertised
                and self._capture_status_key is not None
                and "podvoice_capture_hold" in self._user_services
                and "podvoice_capture_resume" in self._user_services
            )
            self.supports_button_capture = "physical_button_capture_v1" in advertised
            self.supports_same_breath = "same_breath_v1" in advertised
            self.supports_wake_audio_boundary = "wake_audio_boundary_v1" in advertised
            self.supports_podvoice_channel = "podvoice_channel_v1" in advertised
            self.supports_deterministic_rearm = "deterministic_rearm_v1" in advertised
            self.supports_physical_rearm_ack = "physical_rearm_ack_v1" in advertised
            self.supports_continuous_rearm = "continuous_rearm_v1" in advertised
            self.supports_rearm_audio_progress = "physical_rearm_audio_progress_v1" in advertised
            self.supports_correlated_reset_rearm = "correlated_reset_rearm_v2" in advertised
            self.firmware_builds = sorted(
                value for value in advertised if value.startswith("podvoice_build_")
            )
            self.firmware_build = (
                self.firmware_builds[0] if len(self.firmware_builds) == 1 else None
            )
            self.supports_playback_events = "podvoice_playback_events_v1" in advertised
            self.supports_local_stop = "correlated_local_stop_v1" in advertised
            self.supports_stop_context = "correlated_stop_context_v2" in advertised
            self.supports_live_semantic_stop = (
                "live_semantic_stop_v1" in (getattr(podvoice_event, "event_types", None) or [])
                and self.supports_stop_context
                and self._stop_context_key is not None
                and "podvoice_live_context" in self._user_services
            )
            self.supports_timer_output = (
                "idle_timer_output_v1" in (getattr(podvoice_event, "event_types", None) or [])
                and self.supports_stop_context
                and self._timer_status_key is not None
                and "podvoice_timer_output" in self._user_services
                and "podvoice_timer_output_cancel" in self._user_services
            )
            self.supports_activity_observer = (
                "podvoice_activity_observer_v1" in advertised
                and self._activity_status_key is not None
            )
            self.supports_wake_reference = (
                "wake_reference_v1" in advertised
                and self._wake_reference_key is not None
                and "podvoice_wake_snapshot" in self._user_services
            )
            self.supports_live_wav = "podvoice_live_wav_v1" in (
                getattr(podvoice_event, "event_types", None) or []
            )
            self.supports_direct = (
                "direct_speaker_v3" in advertised
                and "podvoice_direct_prepare" in self._user_services
            )
            log.info(
                "voicepe %s: direct PCM path %s (firmware advertises: %s)",
                self.host,
                "AVAILABLE" if self.supports_direct else "not available — using announce",
                ", ".join(sorted(advertised)) or "no event types",
            )
        except Exception as e:  # never let discovery break the connection
            log.info("voicepe %s entity discovery unavailable: %s", self.host, e)

    def _verify_contract(self, info: Any = None) -> dict[str, Any]:
        """Compare what the connected firmware ACTUALLY publishes against what the
        add-on assumes (services + the reply media_player). One loud, plain-language
        report per (re)connect — a mismatch must never again be a silent no-op."""
        missing_required = sorted(n for n in REQUIRED_SERVICES if n not in self._user_services)
        missing_optional = sorted(n for n in OPTIONAL_SERVICES if n not in self._user_services)
        missing_entities = []
        if self._media_key is None:
            missing_entities.append("media_player")  # the reply path — required
        if self._light_key is None:
            missing_entities.append("light")  # LED feedback — degraded UX only
        if self._mute_key is None:
            missing_entities.append("mute")  # hardware-mute detection — degraded only
        if self._rearm_ack_key is None:
            missing_entities.append("rearm_ack")
        if self._reply_status_key is None:
            missing_entities.append("reply_status")
        if self._stop_context_key is None:
            missing_entities.append("stop_context")
        missing_capabilities = []
        if not self.supports_podvoice_channel:
            missing_capabilities.append("podvoice_channel_v1")
        if not self.supports_same_breath:
            missing_capabilities.append("same_breath_v1")
        if not self.supports_wake_audio_boundary:
            missing_capabilities.append("wake_audio_boundary_v1")
        if not self.supports_deterministic_rearm:
            missing_capabilities.append("deterministic_rearm_v1")
        if not self.supports_physical_rearm_ack:
            missing_capabilities.append("physical_rearm_ack_v1")
        if not self.supports_continuous_rearm:
            missing_capabilities.append("continuous_rearm_v1")
        if not self.supports_rearm_audio_progress:
            missing_capabilities.append("physical_rearm_audio_progress_v1")
        if not self.supports_correlated_reset_rearm:
            missing_capabilities.append("correlated_reset_rearm_v2")
        if self.firmware_build == LIVE_FIRMWARE_BUILD:
            if not self.supports_live_wav:
                missing_capabilities.append("podvoice_live_wav_v1")
        elif self.firmware_build != EXPECTED_FIRMWARE_BUILD:
            missing_capabilities.append(EXPECTED_FIRMWARE_BUILD)
        if not self.supports_playback_events:
            missing_capabilities.append("podvoice_playback_events_v1")
        if not self.supports_local_stop:
            missing_capabilities.append("correlated_local_stop_v1")
        if not self.supports_stop_context:
            missing_capabilities.append("correlated_stop_context_v2")
        ok = (
            not missing_required
            and self._media_key is not None
            and self._rearm_ack_key is not None
            and self._reply_status_key is not None
            and self._stop_context_key is not None
            and not missing_capabilities
        )
        self.contract = {
            "ok": ok,
            "esphome_version": getattr(info, "esphome_version", None),
            "services": sorted(self._user_services),
            "missing_required": missing_required,
            "missing_optional": missing_optional,
            "missing_entities": missing_entities,
            "missing_capabilities": missing_capabilities,
            "firmware_build": self.firmware_build,
            "supports_live_wav": self.supports_live_wav,
            "firmware_builds": self.firmware_builds,
            "wake_word_supported": self._wake_word_ack_key is not None
            and "podvoice_set_wake_word" in self._user_services,
            "wake_word_confirmed": None,
        }
        if ok:
            log.info(
                "voicepe %s: firmware contract OK (esphome %s; services: %s%s)",
                self.host,
                self.contract["esphome_version"] or "?",
                ", ".join(self.contract["services"]) or "none",
                ("; degraded: " + ", ".join(missing_optional + missing_entities))
                if (missing_optional or missing_entities)
                else "",
            )
        else:
            for n in missing_required:
                log.warning(
                    "voicepe %s: FIRMWARE MISMATCH — service %s is missing (%s)",
                    self.host,
                    n,
                    REQUIRED_SERVICES[n],
                )
            if self._media_key is None:
                log.warning(
                    "voicepe %s: FIRMWARE MISMATCH — no media_player entity: "
                    "replies CANNOT play. Reflash esphome/podvoice.yaml.",
                    self.host,
                )
            for capability in missing_capabilities:
                log.warning(
                    "voicepe %s: FIRMWARE MISMATCH — capability %s is missing; "
                    "natural wake+question requires a firmware flash",
                    self.host,
                    capability,
                )
        if self.on_contract is not None:
            self._run_cb(self.on_contract, dict(self.contract))
        return self.contract

    async def apply_mic_tuning(self) -> None:
        """Push the configured mic channel + gain to the device.

        The firmware's compiled-in values are only a starting point; a live tweak
        lives in RAM and dies with the next power cut, silently taking transcription
        quality with it. Re-asserting on every connect makes the SETTING the truth."""
        if self.mic_channel is None and self.mic_gain is None:
            return
        if self.mic_channel is not None:
            if not await self._call_service(
                "podvoice_set_mic_channel", {"channel": int(self.mic_channel)}
            ):
                raise RuntimeError("Voice PE mic channel could not be applied")
        if self.mic_gain is not None:
            if not await self._call_service("podvoice_set_mic_gain", {"gain": int(self.mic_gain)}):
                raise RuntimeError("Voice PE mic gain could not be applied")
        log.info(
            "voicepe %s: mic tuning applied (channel=%s gain=%s)",
            self.host,
            self.mic_channel,
            self.mic_gain,
        )

    async def apply_wake_word(self) -> None:
        """Push the configured wake word to the device — on every connect, for the same
        reason as the mic tuning: a runtime change lives in RAM and dies with the next
        reboot, and nobody notices until 'Okay Nabu' quietly answers again."""
        if not self.wake_word:
            return
        self.confirmed_wake_word = None
        if self.wake_word not in WAKE_WORDS or self._wake_word_ack_key is None:
            raise RuntimeError("Opdatér Voice PE-firmware")
        # A random per-command nonce rejects retained state, including after process
        # restart. Native callbacks additionally enforce connection generation.
        token = secrets.token_hex(16)
        waiter = asyncio.Event()
        self._wake_word_token = token
        self._wake_word_waiter = waiter
        self._publish_wake_word()
        try:
            if not await self._call_service(
                "podvoice_set_wake_word", {"name": self.wake_word, "token": token}
            ):
                raise RuntimeError("Voice PE wake word could not be sent")
            await asyncio.wait_for(waiter.wait(), timeout=_WAKE_WORD_ACK_TIMEOUT_S)
            if self.confirmed_wake_word != self.wake_word:
                raise RuntimeError("Kan ikke bekræfte vækkeord")
        finally:
            if self._wake_word_token == token:
                self._wake_word_token = None
                self._wake_word_waiter = None
        log.info("voicepe %s: firmware confirmed wake word (%s)", self.host, self.wake_word)

    def _publish_wake_word(self) -> None:
        self.contract["wake_word_confirmed"] = self.confirmed_wake_word
        if self.on_contract is not None:
            self._run_cb(self.on_contract, dict(self.contract))

    async def _call_service(self, name: str, args: dict | None = None) -> bool:
        """Invoke a podvoice_* user-defined service. Best-effort (swallow on
        disconnect) and idempotent — the device just flips a bool. A service the
        firmware doesn't publish is SKIPPED with a loud once-per-connect warning
        (never silently: that's how the va_abort no-op hid the repeated-wake bug)."""
        svc = self._user_services.get(name)
        if svc is None:
            if name not in self._warned_missing:
                self._warned_missing.add(name)
                log.warning(
                    "voicepe %s: service %s not on this firmware — call SKIPPED (%s)",
                    self.host,
                    name,
                    {**REQUIRED_SERVICES, **OPTIONAL_SERVICES}.get(name, "unknown service"),
                )
            return False
        if self._client is None:
            return False
        try:
            # execute_service is a coroutine on aioesphomeapi — MUST be awaited, or the
            # device service (stream start/stop, va_abort) is never actually invoked.
            await self._client.execute_service(svc, args or {})
            return True
        except Exception as e:  # disconnect / busy — device safety timer covers stop
            log.debug("voicepe %s service %s failed: %s", self.host, name, e)
            return False

    async def start_streaming(self) -> bool:
        """Open the device mic-forward (wake) AND keepalive the dead-man timer."""
        return await self._call_service("podvoice_stream_start")

    async def stop_streaming(self) -> bool:
        """Close the device mic-forward (session end / grace expiry)."""
        self._invalidate_live_capture()
        self._retire_native_closing()
        self._source_pcm_nonce = None
        self._source_pcm_previous = None
        return await self._call_service("podvoice_stream_stop")

    def _invalidate_live_capture(self) -> None:
        self._capture_token = None
        self._capture_phase = None
        self._capture_connection = -1
        if self._capture_waiter is not None and not self._capture_waiter.done():
            self._capture_waiter.cancel()
        self._capture_waiter = None

    async def hold_live_capture(self) -> int:
        """Hold device forwarding until an exact native ACK cuts host audio ownership."""
        if not self.supports_live_capture_hold:
            raise RuntimeError("firmware mangler live_capture_hold_v1")
        async with self._capture_lock:
            if self._capture_token is not None:
                raise RuntimeError("capture transition already owned")
            self._capture_counter = max(self._capture_counter, int(time.time())) + 1
            if self._capture_counter > 0x7FFFFFFF:
                raise RuntimeError("capture token space exhausted")
            token = self._capture_counter
            self._capture_token = token
            self._capture_connection = self._connection_generation
            self._capture_phase = "held"
            waiter = asyncio.get_running_loop().create_future()
            self._capture_waiter = waiter
            try:
                async with asyncio.timeout(3.0):
                    if not await self._call_service("podvoice_capture_hold", {"token": token}):
                        raise RuntimeError("capture hold was not sent")
                    await waiter
                if (
                    self._capture_token != token
                    or self._capture_connection != self._connection_generation
                ):
                    raise RuntimeError("capture connection changed")
                return token
            except BaseException:
                self._invalidate_live_capture()
                raise
            finally:
                if self._capture_waiter is waiter:
                    self._capture_waiter = None

    async def resume_live_capture(self, token: int) -> None:
        """Resume the same held device only after the new provider is ready."""
        async with self._capture_lock:
            if (
                token != self._capture_token
                or self._capture_connection != self._connection_generation
                or self._capture_phase != "held"
            ):
                raise RuntimeError("stale capture resume")
            self._capture_phase = "resumed"
            waiter = asyncio.get_running_loop().create_future()
            self._capture_waiter = waiter
            try:
                async with asyncio.timeout(3.0):
                    if not await self._call_service("podvoice_capture_resume", {"token": token}):
                        raise RuntimeError("capture resume was not sent")
                    await waiter
                if (
                    self._capture_token != token
                    or self._capture_connection != self._connection_generation
                ):
                    raise RuntimeError("capture connection changed")
            finally:
                self._invalidate_live_capture()

    async def rearm_wake_word(self) -> str:
        """Open the next wake gate and return the firmware-owned readiness level.

        ``recovered`` means the detector was explicitly restarted and the latch is
        operational, but continuity cannot be called proven until a real wake arrives.
        It is therefore a usable amber state, not a connection failure.
        """
        self._forget_closing_disable()
        if not self.supports_physical_rearm_ack:
            raise RuntimeError("firmware mangler physical_rearm_ack_v1")
        if not self.supports_continuous_rearm:
            raise RuntimeError("firmware mangler continuous_rearm_v1")
        if not self.supports_rearm_audio_progress:
            raise RuntimeError("firmware mangler physical_rearm_audio_progress_v1")
        if not self.supports_correlated_reset_rearm:
            raise RuntimeError("firmware mangler correlated_reset_rearm_v2")
        async with self._rearm_lock:
            waiter = asyncio.Event()
            token = self._rearm_token
            self._rearm_token = (self._rearm_token + 1) & 0x3FFFFFFF
            self._rearm_waiter = waiter
            self._rearm_outcome = None
            self._rearm_expected_token = token
            try:
                previous_context = (
                    (self._stop_session, self._stop_generation)
                    if self._stop_session is not None
                    else self._stop_orphan
                )
                if previous_context is not None:
                    self._retired_stop_session = previous_context[0]
                self._reset_stop_context()
                self._stop_orphan = previous_context  # failed rearm can still disable/retry
                ok = await self._call_service("podvoice_rearm_wake_word", {"token": token})
                if not ok:
                    self.wake_readiness = "fault"
                    raise RuntimeError("podvoice_rearm_wake_word blev ikke udført")
                # Firmware's bounded reset may spend up to 2 s reaching STOPPED and
                # then up to 3 s starting with fresh mic progress. The adapter must
                # outwait that full protocol or its late correlated ACK would be
                # needlessly discarded and retried.
                await asyncio.wait_for(waiter.wait(), timeout=5.5)
                outcome = self._rearm_outcome
                if outcome == "recovered":
                    self.wake_readiness = "recovered"
                    self._reply_token = self._reply_id = self._orphan_reply_token = None
                    self._reply_phase = "idle"
                    self._reply_stop_seen = False
                    self._reply_stopped.clear()
                    return "recovered"
                self.wake_readiness = "fault"
                raise RuntimeError(
                    "Voice PE-forbindelsen forsvandt under wake-rearm"
                    if outcome == "disconnected"
                    else "wake-motorens recovery fejlede"
                )
            except TimeoutError:
                self.wake_readiness = "fault"
                raise RuntimeError("wake-motoren kvitterede ikke for rearm") from None
            finally:
                if self._rearm_waiter is waiter:
                    self._rearm_waiter = None
                self._timer_rearm_idle_nonce = None
                self._rearm_outcome = None
                self._rearm_expected_token = None

    async def set_light(self, on: bool, rgb: tuple[float, float, float], brightness: float) -> None:
        """Drive a static ring; explicitly clear any previously selected effect."""
        await self._set_light(on, rgb, brightness, effect="None")

    async def set_work_light(self, rgb: tuple[float, float, float], brightness: float) -> None:
        """Use the device's advertised native animation, otherwise static color."""
        effect = "Thinking" if "Thinking" in self._light_effects else "None"
        await self._set_light(True, rgb, brightness, effect=effect)

    async def _set_light(
        self, on: bool, rgb: tuple[float, float, float], brightness: float, *, effect: str
    ) -> None:
        if self._light_key is None or self._client is None:
            return
        try:
            # VERIFY: light_command kwargs (key/state/rgb floats 0-1/brightness 0-1).
            if on:
                self._client.light_command(
                    key=self._light_key,
                    state=True,
                    rgb=rgb,
                    brightness=max(brightness, 0.0),
                    effect=effect,
                )
            else:
                self._client.light_command(key=self._light_key, state=False, effect="None")
        except Exception as e:
            log.debug("voicepe %s light_command failed: %s", self.host, e)

    async def _on_disconnect(
        self, expected_disconnect: bool = False
    ) -> None:  # VERIFY: cb signature
        self._retire_native_closing()
        self._invalidate_live_capture()
        self._api_audio_ready = False
        self._state_subscription_token = None
        self._wake_admitted = False
        self._announcing = False
        self._reply_phase = "disconnected"
        self._reset_stop_context()
        self._reply_stopped.set()
        self.confirmed_wake_word = None
        self._wake_word_token = None
        if self._wake_word_waiter is not None:
            self._wake_word_waiter.set()
            self._wake_word_waiter = None
        self._publish_wake_word()
        if self._direct_prepare_waiter is not None:
            self._direct_prepare_waiter.set()
            self._direct_prepare_waiter = None
        if self._rearm_waiter is not None:
            self._rearm_outcome = "disconnected"
            self._rearm_expected_token = None
            self._rearm_waiter.set()
        self.wake_readiness = "fault"
        if self._link_up:
            log.warning("voicepe %s disconnected (expected=%s)", self.host, expected_disconnect)
        else:  # e.g. an address rotation while already offline: no new state to report
            log.debug("voicepe %s generation retired while offline", self.host)
        self._set_link(False)

    def _set_link(self, connected: bool) -> None:
        if connected == self._link_up:
            return
        self._link_up = connected
        if self.on_link is not None:
            self._run_cb(self.on_link, connected)

    def _unsubscribe_native_api(self) -> None:
        # Native VA unsubscribe can send on a newly handshaking connection and raise.
        # Detach first, attempt each handle once, and always proceed to native stop.
        callbacks = (self._unsub_va, self._unsub_states)
        self._unsub_va = self._unsub_states = None
        for unsubscribe in callbacks:
            if unsubscribe is not None:
                try:
                    unsubscribe()
                except Exception as error:
                    log.warning("voicepe %s native unsubscribe failed: %s", self.host, error)

    async def _handle_start(self, *args: Any, **kwargs: Any) -> int | None:
        # This callback exists for the native API subscription and legacy diagnosis.
        # Clean firmware never starts stock Assist. If it somehow does, acknowledge it
        # defensively but do NOT turn it into a second PodVoice wake.
        log.error(
            "voicepe %s: CONTRACT VIOLATION — stock HA Assist started; "
            "PodVoice will not open a duplicate session",
            self.host,
        )
        return 0

    async def abort_va(self) -> None:
        """End the stock voice_assistant run the wake word started.

        Critical for REPEATED wakes: if the run is left open, the upstream
        micro_wake_word handler STOPS it on the next wake ('if voice_assistant.is_running:
        stop') instead of starting a fresh run — so the 2nd 'Okay Nabu' never reaches
        handle_start and PodVoice never wakes. On firmware WITH the podvoice_va_abort
        service we use it; everywhere else we end the run directly with a RUN_END event.
        Our mic comes from podvoice_audio (independent of the VA run), so ending the run
        costs no audio."""
        await self._call_service("podvoice_va_abort")
        if self._client is None:
            return
        try:
            from aioesphomeapi.model import VoiceAssistantEventType as T

            # Synchronous send (queues the message) — do NOT await.
            self._client.send_voice_assistant_event(T.VOICE_ASSISTANT_RUN_END, {})
            log.info("voicepe %s: ended stock VA run (RUN_END) so the next wake fires", self.host)
        except Exception as e:  # best-effort — never block the conversation start
            log.debug("voicepe %s: VA RUN_END failed: %s", self.host, e)

    async def _handle_stop(self, *args: Any, **kwargs: Any) -> None:
        # Awaited by aioesphomeapi (create_background_task). Stock-turn teardown is
        # driven by our own state machine, so this is a no-op — but it MUST be a
        # coroutine or aioesphomeapi raises "a coroutine was expected, got None".
        return None

    async def _handle_audio(
        self,
        data: bytes,
        data2: bytes | None = None,
        *,
        audio_epoch: int,
    ) -> None:
        # Test hook for direct native-frame injection; production queues synchronously
        # in handle_audio before aioesphomeapi schedules its completion coroutine.
        self._enqueue_audio(data, data2, audio_epoch=audio_epoch)

    def _parse_callback_source(
        self, pcm: bytes, header: bytes | None
    ) -> tuple[CallbackSourceProvenance | None, str | None]:
        if self._source_pcm_nonce is None:
            return None, None  # OFF/old firmware: native second-channel contract unchanged.
        if self._source_pcm_connection != self._connection_generation:
            return None, "retired_native_connection"
        if header is None or len(header) != _SOURCE_PCM_HEADER.size:
            return None, "missing_or_malformed_source_header"
        magic, *values = _SOURCE_PCM_HEADER.unpack(header)
        current = CallbackSourceProvenance(*values)
        if magic != b"PVC1" or current.nonce != self._source_pcm_nonce:
            return None, "retired_or_unknown_source_nonce"
        if (
            current.capture_epoch == 0
            or current.send_sequence == 0
            or current.sample_end <= current.sample_start
            or len(pcm) % 2 != 0
            or current.sample_end - current.sample_start != len(pcm) // 2
            or (current.fence_token == 0 and (current.fence_sample or current.fence_epoch))
            or (current.fence_token != 0 and not 0 < current.fence_epoch <= current.capture_epoch)
        ):
            return None, "invalid_source_interval"
        previous = self._source_pcm_previous
        if previous is not None:
            if (
                current.send_sequence <= previous.send_sequence
                or current.overwrite_loss_samples < previous.overwrite_loss_samples
                or current.native_send_loss_samples < previous.native_send_loss_samples
                or current.fence_token < previous.fence_token
                or (
                    current.fence_token == previous.fence_token
                    and (current.fence_sample, current.fence_epoch)
                    != (previous.fence_sample, previous.fence_epoch)
                )
            ):
                return None, "stale_or_out_of_order_source_header"
            if current.capture_epoch < previous.capture_epoch:
                return None, "retired_source_capture_epoch"
            if current.capture_epoch != previous.capture_epoch:
                self._source_pcm_previous = current
                return current, "source_capture_epoch_changed"
            sequence_gap = current.send_sequence - previous.send_sequence - 1
            send_loss = current.native_send_loss_samples - previous.native_send_loss_samples
            if (sequence_gap > 0) != (send_loss > 0) or send_loss < sequence_gap:
                return None, "unexplained_send_sequence_gap"
            gap = current.sample_start - previous.sample_end
            loss = (
                current.overwrite_loss_samples
                - previous.overwrite_loss_samples
                + current.native_send_loss_samples
                - previous.native_send_loss_samples
            )
            if gap < 0 or gap != loss:
                return None, "unexplained_source_gap"
        self._source_pcm_previous = current
        return current, None

    async def enable_callback_source_provenance(self) -> int:
        """Request one private ABI; first matching frame is its acknowledgement.

        This is not runtime close approval or physical source-fence proof.
        No service/capability is assumed for existing OFF or Alpha firmware.
        """
        if not self.supports_callback_source_provenance:
            raise RuntimeError("Firmware does not expose callback-source provenance")
        if (
            self._source_pcm_nonce is not None
            and self._source_pcm_connection == self._connection_generation
        ):
            return self._source_pcm_nonce
        nonce = secrets.randbelow(0x7FFFFFFF) + 1
        self._source_pcm_nonce = nonce
        self._source_pcm_connection = self._connection_generation
        self._source_pcm_previous = None
        try:
            if not await self._call_service("podvoice_source_provenance", {"nonce": nonce}):
                raise RuntimeError("Source provenance service request was not sent")
        except BaseException:
            self._source_pcm_nonce = None
            raise
        return nonce

    def _retire_native_closing(self) -> None:
        waiter = self._native_closing_waiter
        self._native_closing_owner = self._native_closing_waiter = None
        self._native_closing_admitted = False
        if waiter is not None and not waiter.done():
            waiter.cancel()

    def _accept_native_closing_status(self, value: str) -> None:
        owner, waiter = self._native_closing_owner, self._native_closing_waiter
        if owner is None or waiter is None or waiter.done() or len(value) > 512:
            return
        try:
            row = json.loads(value)
        except (ValueError, RecursionError):
            return
        connection, audio_epoch, nonce, capture_epoch, token = owner
        if (
            not isinstance(row, dict)
            or type(row.get("v")) is not int
            or row["v"] != 1
            or connection != self._connection_generation
            or audio_epoch != self._audio_epoch
            or nonce != self._source_pcm_nonce
            or any(
                type(row.get(k)) is not int or row[k] != v
                for k, v in (("nonce", nonce), ("token", token), ("capture_epoch", capture_epoch))
            )
        ):
            return
        phase = row.get("phase")
        if phase == "command_admitted":
            self._native_closing_admitted = True
        elif phase == "failed":
            waiter.set_exception(RuntimeError("Native closing LED refused"))
        elif phase == "led_tx_done" and self._native_closing_admitted:
            if (
                type(row.get("tx_sequence")) is int
                and 0 < row["tx_sequence"] < 2**32
                and type(row.get("tx_us")) is int
                and 0 <= row["tx_us"] < 2**32
            ):
                waiter.set_result(row.copy())

    async def begin_live_closing(self, token: int, *, deadline: float) -> dict:
        """Correlated command admission then actual RMT completion; no host clock map.

        The caller's absolute deadline starts BEFORE this command. RMT completion
        is electrical evidence only; upstream/optical guard remains separately gated.
        """
        previous = self._source_pcm_previous
        loop = asyncio.get_running_loop()
        if (
            not self.supports_closing_led_tx
            or self._source_pcm_nonce is None
            or previous is None
            or type(token) is not int
            or not 0 < token <= 0x7FFFFFFF
            or type(deadline) not in (int, float)
            or not math.isfinite(deadline)
            or not 0 < deadline - loop.time() <= 2.0
            or self._native_closing_owner is not None
        ):
            raise RuntimeError("No current native closing LED admission")
        owner = (
            self._connection_generation,
            self._audio_epoch,
            self._source_pcm_nonce,
            previous.capture_epoch,
            token,
        )
        waiter = loop.create_future()
        self._native_closing_owner, self._native_closing_waiter = owner, waiter
        self._native_closing_admitted = False
        try:
            async with asyncio.timeout_at(deadline):
                if not await self._call_service(
                    "podvoice_live_closing", {"nonce": owner[2], "token": token}
                ):
                    raise RuntimeError("Native closing LED command was not sent")
                return await waiter
        except BaseException:
            # The LED may already have been admitted when the waiter is cancelled
            # or its ACK times out. Retire and send the matching cancel before a
            # late TX completion can leak into the next conversation.
            if self._native_closing_owner == owner:
                with contextlib.suppress(Exception, asyncio.CancelledError):
                    await self.cancel_live_closing(token)
            raise

    async def cancel_live_closing(self, token: int) -> None:
        """Retire the exact local owner and report a known-unsent cancel, not a device ACK."""
        owner = self._native_closing_owner
        if owner is None or owner[4] != token:
            raise RuntimeError("No current native closing LED to cancel")
        self._retire_native_closing()
        if owner[0] != self._connection_generation or owner[2] != self._source_pcm_nonce:
            raise RuntimeError("Native closing LED owner changed before cancel")
        if not await self._call_service(
            "podvoice_live_closing_cancel", {"nonce": owner[2], "token": token}
        ):
            raise RuntimeError("Native closing LED cancel was not sent")

    async def request_callback_source_fence(self, token: int) -> None:
        """Preserve queue and PCM; observe matching token in the source ledger.

        Merely sending the request is not a fence ACK. This callback position
        cannot be called the physically visible Afslutter boundary.
        """
        if (
            self._source_pcm_nonce is None
            or self._source_pcm_connection != self._connection_generation
            or not 0 < token <= 0x7FFFFFFF
            or "podvoice_callback_fence" not in self._user_services
        ):
            raise RuntimeError("No current callback-source fence admission")
        if not await self._call_service(
            "podvoice_callback_fence", {"nonce": self._source_pcm_nonce, "token": token}
        ):
            raise RuntimeError("Callback-source fence request was not sent")

    def _enqueue_audio(
        self,
        data: bytes,
        data2: bytes | None = None,
        *,
        audio_epoch: int,
    ) -> None:
        # aioesphomeapi==45.3.* calls handle_audio(audio.data, audio.data2); the
        # second positional arg is the optional 2nd-channel bytes (or None), NOT
        # an `end` flag. A VoiceAssistantAudio{end=true} is intercepted by
        # aioesphomeapi and routed to handle_stop, never here. podvoice_audio
        # forwards mono. OFF leaves data2 absent; an explicitly negotiated private
        # Alpha ABI may carry callback-source provenance alongside the same PCM.
        """Push one raw 16 kHz PCM frame; retain the newest speech on backpressure."""
        if audio_epoch != self._audio_epoch:
            return
        callback_source, source_problem = self._parse_callback_source(data, data2)
        # Live S1 health: count frames + bytes so the panel can confirm the device is
        # streaming WITHOUT a competing diag subscription (we own the single VA slot).
        if self.frames_in == 0:
            log.info("voicepe %s: first device mic frame received (audio is flowing)", self.host)
        self.frames_in += 1
        self.bytes_in += len(data)
        received_monotonic = time.monotonic()
        self.last_audio_ts = received_monotonic
        if self._last_local_wake_at and self.first_audio_after_wake_ts < self._last_local_wake_at:
            self.first_audio_after_wake_ts = received_monotonic
        self._mic_callback_sequence += 1
        if self._audio_q.full():
            # Never block the native-API receive path. If the 12 s ceiling is ever
            # reached, discard the oldest 20 ms (normally wake/pre-roll) instead of
            # the end of the request, which carries the intent and tool arguments.
            with contextlib.suppress(asyncio.QueueEmpty):
                dropped = self._audio_q.get_nowait()
                self.audio_queue_dropped_frames += 1
                self.audio_queue_dropped_bytes += len(dropped.pcm)
        frame = NativeMicFrame(
            pcm=data,
            received_monotonic=received_monotonic,
            sequence=self._mic_callback_sequence,
            audio_generation=audio_epoch,
            connection_generation=self._connection_generation,
            dropped_frames_at_enqueue=self.audio_queue_dropped_frames,
            callback_source=callback_source,
            source_problem=source_problem,
        )
        try:
            self._audio_q.put_nowait(frame)
        except asyncio.QueueFull:
            self.audio_queue_dropped_frames += 1
            self.audio_queue_dropped_bytes += len(data)
        self.audio_queue_high_water = max(self.audio_queue_high_water, self._audio_q.qsize())

    def wake_diagnostics(self) -> dict[str, int | float | None]:
        """Host receipt/queue facts, not acoustic detection or firmware TX-loss proof."""
        return {
            "native_wake_received_mono_s": self._last_local_wake_at,
            "native_first_audio_after_wake_mono_s": (
                self.first_audio_after_wake_ts
                if self._last_local_wake_at
                and self.first_audio_after_wake_ts >= self._last_local_wake_at
                else None
            ),
            "native_audio_frames_total": self.frames_in,
            "native_audio_bytes_total": self.bytes_in,
            "native_queue_frames": self._audio_q.qsize(),
            "native_queue_high_water": self.audio_queue_high_water,
            "native_queue_dropped_frames_total": self.audio_queue_dropped_frames,
            "native_queue_dropped_bytes_total": self.audio_queue_dropped_bytes,
        }

    def drain_mic(self) -> int:
        """Drop queued mic frames at start and the correlated rearm boundary.

        The queue is shared across conversations, so the previous tail must never
        become the first audio of a new provider session.
        """
        n = 0
        while not self._audio_q.empty():
            try:
                self._audio_q.get_nowait()
                n += 1
            except asyncio.QueueEmpty:
                break
        return n

    @property
    def audio_generation(self) -> int:
        """Current device-audio generation used to reject delayed callbacks."""
        return self._audio_epoch

    @property
    def connection_generation(self) -> int:
        """Current admitted native API connection, independent of audio epoch."""
        return self._connection_generation

    @property
    def rearm_token(self) -> int | None:
        """Last exact firmware token that completed with ``recovered``."""
        return self._last_rearm_token

    def cut_audio_boundary(self, reason: str) -> tuple[int, int]:
        """Synchronously close one audio generation and discard its queued tail.

        ``aioesphomeapi`` invokes the native audio callback synchronously. It queues
        PCM immediately and schedules only a no-op completion coroutine. Advancing
        the generation and draining remove all pre-boundary *callback-delivered*
        frames. A physically older sample delivered after this cut is indistinguishable
        without a firmware sequence or sample fence; this is not source completeness.
        The caller owns *when* a boundary is authoritative; this primitive owns only
        the mechanical generation cut.
        """
        self._clear_wake_reference()
        self._retire_native_closing()
        self._source_pcm_nonce = None
        self._source_pcm_previous = None
        self._audio_epoch += 1
        dropped = self.drain_mic()
        log.debug(
            "voicepe %s: audio boundary cut reason=%s generation=%d dropped=%d",
            self.host,
            reason,
            self._audio_epoch,
            dropped,
        )
        return self._audio_epoch, dropped

    def pcm_frames(self) -> AsyncIterator[bytes]:
        """Async-iterate raw 16 kHz PCM frames as they arrive."""

        async def _gen() -> AsyncIterator[bytes]:
            while True:
                yield (await self._audio_q.get()).pcm

        return _gen()

    def timed_pcm_frames(self) -> AsyncIterator[NativeMicFrame]:
        """Read host callback provenance from pcm_frames' one shared queue."""

        async def _gen() -> AsyncIterator[NativeMicFrame]:
            while True:
                yield await self._audio_q.get()

        return _gen()

    def _on_state(self, state: object) -> None:
        """Route wake/button/media/mute state updates to the orchestrator."""
        key = getattr(state, "key", None)
        tname = type(state).__name__
        event_type = getattr(state, "event_type", None) or getattr(state, "event", None)
        if key is not None and key == self._closing_status_key and tname == "TextSensorState":
            self._accept_native_closing_status(getattr(state, "state", ""))
            return
        if key is not None and key == self._wake_reference_key and tname == "TextSensorState":
            # Diagnostic pre-wake audio has its own route: never enter the mic queue.
            if self._wake_reference_observer is not None and (
                self._stop_session != self._wake_reference_owner or self._stop_cancelled
            ):
                self._clear_wake_reference()
            if self._wake_reference_observer is not None:
                result = self._wake_reference.feed(
                    getattr(state, "state", ""),
                    now=time.monotonic(),
                    connection=self._connection_generation,
                    epoch=float(self._audio_epoch),
                    session_id=self._wake_reference_session,
                )
                if result is not None:
                    if self._wake_reference_expiry is not None:
                        self._wake_reference_expiry.cancel()
                        self._wake_reference_expiry = None
                    observer, self._wake_reference_observer = self._wake_reference_observer, None
                    try:
                        observer(result)
                    except (Exception, asyncio.CancelledError):
                        log.warning("wake reference observer failed")
            return
        if key == self._activity_status_key and tname == "TextSensorState":
            self._on_activity_status(str(getattr(state, "state", "")))
            return
        if key == self._timer_status_key and tname == "TextSensorState":
            self._on_timer_context(str(getattr(state, "state", "")))
            return
        if key == self._stop_context_key and tname == "TextSensorState":
            self._on_stop_context(str(getattr(state, "state", "")))
            return
        if key == self._reply_status_key and tname == "TextSensorState":
            self._on_reply_status(str(getattr(state, "state", "")))
            return
        # V2 replies are admitted and routed only through their correlated status.
        if self.supports_local_stop and event_type in (
            "podvoice_playback_started",
            "podvoice_playback_finished",
            "podvoice_playback_fault",
            "wake_stop",
            "reply_played",
        ):
            return
        if event_type in ("wake_okay_nabu", "wake"):
            self._clear_wake_reference()
            self._last_local_wake_at = time.monotonic()
        # Firmware-owned playback edges are authoritative.  Native API media-player
        # state did not reach the add-on in the physical 2026-08-17 trace even though
        # the announcement was audible, so the overlay emits these at the source.
        explicit_playback = key == self._event_key and self.supports_playback_events
        if explicit_playback and event_type == "podvoice_playback_started" and not self._announcing:
            self._announcing = True
            if self.on_media_state:
                self._run_cb(self.on_media_state, True)
        elif explicit_playback and event_type == "podvoice_playback_finished" and self._announcing:
            self._announcing = False
            if self.on_media_state:
                self._run_cb(self.on_media_state, False)
        elif explicit_playback and event_type == "podvoice_playback_fault":
            self._announcing = False
        if key == self._wake_word_ack_key and tname == "TextSensorState":
            token, separator, model = str(getattr(state, "state", "")).partition(":")
            if (
                separator
                and token == self._wake_word_token
                and self._wake_word_waiter is not None
                and model in WAKE_WORDS
                and model == self.wake_word
            ):
                self.confirmed_wake_word = model
                self._publish_wake_word()
                self._wake_word_waiter.set()
        if key == self._capture_status_key and tname == "TextSensorState":
            parts = str(getattr(state, "state", "")).split(":")
            if len(parts) != 3 or not parts[0].isdigit() or not parts[2].isdigit():
                return
            token, phase, high_water = parts
            if not 0 <= int(high_water) <= 0x7FFFFFFF:
                return
            self._capture_counter = max(self._capture_counter, int(high_water))
            waiter = self._capture_waiter
            if (
                phase in ("held", "resumed", "fault")
                and token == str(self._capture_token)
                and self._capture_connection == self._connection_generation
                and waiter is not None
                and not waiter.done()
            ):
                if phase == "fault":
                    waiter.set_exception(RuntimeError("firmware capture boundary failed"))
                elif phase == self._capture_phase:
                    try:
                        if phase == "held":
                            self.cut_audio_boundary("live-capture-held")
                    except Exception as exc:
                        waiter.set_exception(exc)
                    else:
                        waiter.set_result(None)
        if key == self._rearm_ack_key and tname == "TextSensorState":
            ack = str(getattr(state, "state", ""))
            token_text, separator, outcome = ack.partition(":")
            if (
                separator
                and token_text.isdigit()
                and int(token_text) == self._rearm_expected_token
                and outcome in ("recovered", "fault")
                and self._rearm_outcome is None
            ):
                if self._rearm_waiter is not None:
                    if outcome == "recovered":
                        # This synchronous state callback is the exact cross-generation
                        # barrier. Advance before waking Thin; already-scheduled audio
                        # tasks retain their old epoch and will fail closed when run.
                        try:
                            _generation, stale = self.cut_audio_boundary("rearm-ack")
                        except Exception:
                            log.exception(
                                "voicepe %s: mic boundary drain failed after rearm ACK",
                                self.host,
                            )
                            outcome = "fault"
                        else:
                            self._last_rearm_token = int(token_text)
                            self._stop_orphan = None
                            if self._retired_stop_session is not None:
                                self._rearmed_stop_session = (
                                    self._connection_generation,
                                    self._stop_reset_generation,
                                    self._retired_stop_session,
                                )
                            staged = self._timer_rearm_idle_nonce
                            if (
                                staged is not None
                                and staged[:3]
                                == (
                                    self._connection_generation,
                                    self._stop_reset_generation,
                                    int(token_text),
                                )
                                and self._stop_session is None
                            ):
                                self._timer_idle_nonce = (staged[0], staged[1], staged[3])
                            if stale:
                                log.info(
                                    "voicepe %s: cleared %d queued mic frames at rearm boundary",
                                    self.host,
                                    stale,
                                )
                    self._timer_rearm_idle_nonce = None
                    self._rearm_outcome = outcome
                    self._rearm_waiter.set()
            else:
                log.warning(
                    "voicepe %s: ignored stale/invalid wake-rearm ACK %r (expected token=%s)",
                    self.host,
                    ack,
                    self._rearm_expected_token,
                )
        # Media-player announce state -> "reply finished playing" ground truth.
        if (
            not self.supports_playback_events
            and key == self._media_key
            and tname == "MediaPlayerEntityState"
            and self.on_media_state
        ):
            try:
                from aioesphomeapi.model import MediaPlayerState  # lazy, like the client

                announcing = getattr(state, "state", None) == MediaPlayerState.ANNOUNCING
            except Exception:  # enum unavailable — compare the raw protobuf value
                announcing = getattr(getattr(state, "state", None), "value", None) == 4
            if announcing != self._announcing:
                self._announcing = announcing
                self._run_cb(self.on_media_state, announcing)
        # Hardware mute switch -> red ring + close session.
        elif (
            key is not None
            and key == self._mute_key
            and tname in ("SwitchEntityState", "BinarySensorEntityState")
        ):
            if bool(getattr(state, "state", False)):
                self._clear_wake_reference()
                self._revoke_timer_admission()
            if self.on_mute is not None:
                self._run_cb(self.on_mute, bool(getattr(state, "state", False)))
        if self.on_event is not None:
            # on_event may be a coroutine function; schedule without blocking the cb.
            self._run_cb(self.on_event, self.room, state)

    def _run_cb(self, cb: Callable[..., Any], *args: Any) -> None:
        """Invoke a state callback; if it returns a coroutine, schedule + keep a ref."""
        result = cb(*args)
        if asyncio.iscoroutine(result):
            task = asyncio.ensure_future(result)
            self._pending.add(task)
            task.add_done_callback(self._pending.discard)

    async def play_pcm(self, chunk: bytes) -> None:
        """DEAD on Voice PE firmware — kept for the sim/console fallback only.

        send_voice_assistant_audio only feeds a speaker that the VPE firmware never
        configures (it uses a media_player), so on real hardware this is a no-op.
        Real reply audio goes out via play_url() -> the media_player announce path.
        """
        self._client.send_voice_assistant_audio(chunk)

    async def play_url(self, url: str, *, playback_id: str | None = None) -> None:
        """Submit token and URL atomically; firmware rejects plays after a local stop."""
        admitted = self._stop_armed or (
            self.supports_live_semantic_stop and self._stop_playback_allowed
        )
        if self.supports_stop_context and (not admitted or self._stop_cancelled):
            raise RuntimeError("Voice PE Stop context is not armed")
        if self._reply_phase in ("requested", "started", "stopping", "stop_detected"):
            raise RuntimeError("Voice PE reply is still owned by the previous playback")
        self._reply_token = secrets.token_hex(16)
        self._reply_stop_context = (self._stop_session, self._stop_generation)
        self._reply_id = playback_id
        self._reply_phase = "requested"
        self._reply_stop_seen = False
        self._reply_stopped.clear()
        args: dict[str, Any] = {"token": self._reply_token, "url": url}
        if self.supports_stop_context:
            args.update(session=self._stop_session, generation=self._stop_generation)
        if not await self._call_service("podvoice_reply_play", args):
            self._reply_phase = "fault"
            raise RuntimeError("Voice PE could not admit reply playback")

    def accepts_activity(self, observation: dict) -> bool:
        """Source facts remain inert after any native context or playback boundary."""
        return (
            observation is self._activity_latest
            and self.supports_activity_observer
            and self._stop_session is not None
            and not self._stop_cancelled
            and observation.get("native_session") == self._stop_session
            and observation.get("native_generation") == self._stop_generation
            and observation.get("native_connection") == self._connection_generation
            and observation.get("native_reset") == self._stop_reset_generation
            and observation.get("reply_token") == (self._reply_token or "")
            and observation.get("playback_id") == self._reply_id
        )

    def _on_activity_status(self, value: str) -> None:
        """Validate optional firmware measurements; never classify output or close."""
        if not self.supports_activity_observer or len(value) > 4096:
            return
        try:
            row = json.loads(value)
        except (ValueError, RecursionError):
            return
        if not isinstance(row, dict) or type(row.get("v")) is not int or row["v"] != 1:
            return
        if (
            self._stop_session is None
            or self._stop_cancelled
            or row.get("owner") != self._stop_session
            or type(row.get("context_generation")) is not int
            or row["context_generation"] != self._stop_generation
        ):
            return

        def uint(value: object, maximum: int = (1 << 64) - 1) -> TypeGuard[int]:
            return type(value) is int and 0 <= value <= maximum

        sequence, source_ms = row.get("seq"), row.get("source_ms")
        if not uint(sequence) or not uint(source_ms, 0xFFFFFFFF):
            return
        owner = (
            self._connection_generation,
            self._stop_reset_generation,
            self._stop_session,
            self._stop_generation,
        )
        if owner == self._activity_owner:
            if sequence <= self._activity_sequence:
                return
            # millis wraps; backwards jumps cannot become fresh source evidence.
            if (
                self._activity_source_ms is not None
                and ((source_ms - self._activity_source_ms) & 0xFFFFFFFF) >= 0x80000000
            ):
                return
        inp, out = row.get("input"), row.get("output")
        if not isinstance(inp, dict) or not isinstance(out, dict):
            return
        input_fields = (
            "inference_seq",
            "inference_ms",
            "capture_epoch",
            "detector_run",
            "sample_end",
            "probability",
        )
        output_fields = (
            "source_epoch",
            "mix_seq",
            "mix_ms",
            "sample_rate",
            "peak",
            "sum_squares",
            "sample_count",
            "frame_begin",
            "frame_end",
            "consumed_frames",
            "consumed_us",
            "mixer_consumed_frames",
            "mixer_pending_frames",
        )
        if (
            inp.get("state") not in ("active", "quiet", "unknown")
            or type(inp.get("valid")) is not bool
            or any(not uint(inp.get(name)) for name in input_fields)
            or inp["probability"] > 255
            or inp["inference_ms"] > 0xFFFFFFFF
            or (not inp["valid"] and inp["state"] != "unknown")
            or any(not uint(out.get(name)) for name in output_fields)
            or any(
                type(out.get(name)) is not bool
                for name in ("valid", "producer_idle", "resampler_quiescent", "source_quiescent")
            )
            or out.get("reply_token") != (self._reply_token or "")
            or out["peak"] > 32768
            or out["consumed_us"] > 0x7FFFFFFFFFFFFFFF
            or out["mix_ms"] > 0xFFFFFFFF
            or out["frame_end"] < out["frame_begin"]
        ):
            return
        observation = {
            "source": "voice_pe_firmware",
            "source_timestamp_ms": source_ms,
            "received_monotonic": time.monotonic(),
            "sequence": sequence,
            "native_session": self._stop_session,
            "native_generation": self._stop_generation,
            "native_connection": self._connection_generation,
            "native_reset": self._stop_reset_generation,
            "reply_token": out["reply_token"],
            "playback_id": self._reply_id,
            "freshness_verified": False,
            "drain_confirmed": False,
            "input": {name: inp[name] for name in (*input_fields, "state", "valid")},
            "output": {
                name: out[name]
                for name in (
                    *output_fields,
                    "valid",
                    "producer_idle",
                    "resampler_quiescent",
                    "source_quiescent",
                )
            },
        }
        self._activity_owner = owner
        self._activity_sequence = sequence
        self._activity_source_ms = source_ms
        self._activity_latest = observation
        if self.on_activity is not None:
            # Optional measurement sinks cannot disrupt device event delivery.
            try:
                self.on_activity(observation)
            except (Exception, asyncio.CancelledError):
                log.warning("Voice PE activity observer failed")

    def _clear_wake_reference(self) -> None:
        if self._wake_reference_expiry is not None:
            self._wake_reference_expiry.cancel()
            self._wake_reference_expiry = None
        self._wake_reference_owner = ""
        self._wake_reference_request = None
        self._wake_reference.reset()
        self._wake_reference_observer = None
        self._wake_reference_session = ""

    async def request_wake_reference(
        self, session_id: str, observer: Callable[[Any], None]
    ) -> bool:
        if (
            not self.supports_wake_reference
            or not self._stop_session
            or self._stop_cancelled
            or not self._wake_admitted
            or not self._stop_playback_allowed
            or self._stop_outcome != "live"
            or not session_id
        ):
            return False
        self._clear_wake_reference()
        request = self._wake_reference_request = object()
        self._wake_reference_session = session_id
        self._wake_reference_owner = self._stop_session
        self._wake_reference_observer = observer
        self._wake_reference.begin(
            self._stop_session,
            self._stop_generation,
            now=time.monotonic(),
            connection=self._connection_generation,
            epoch=float(self._audio_epoch),
            session_id=session_id,
        )

        def expire() -> None:
            if self._wake_reference_request is not request:
                return
            if self._wake_reference_observer is observer:
                self._wake_reference.expire(now=time.monotonic())
                self._wake_reference_observer = None
                self._wake_reference_session = ""
                self._wake_reference_owner = ""
            self._wake_reference_expiry = None

        self._wake_reference_expiry = asyncio.get_running_loop().call_later(15.0, expire)
        try:
            async with asyncio.timeout(1.0):
                ok = await self._call_service(
                    "podvoice_wake_snapshot",
                    {
                        "session": self._stop_session,
                        "generation": self._stop_generation,
                    },
                )
        except asyncio.CancelledError:
            if self._wake_reference_request is request:
                self._clear_wake_reference()
            raise
        except Exception:
            if self._wake_reference_request is request:
                self._clear_wake_reference()
            return False
        if not ok and self._wake_reference_request is request:
            self._clear_wake_reference()
        return ok

    def wake_reference_status(self) -> dict:
        self._wake_reference.expire(now=time.monotonic())
        return self._wake_reference.snapshot()

    def _forget_closing_disable(self) -> None:
        self._closing_disable_revision += 1
        self._closing_disable_sent = self._closing_disable_proof = None

    def _revoke_timer_admission(self) -> None:
        self._timer_idle_nonce = None
        self._timer_rearm_idle_nonce = None
        pending = self._timer_pending
        if pending is not None and not pending[2].done():
            pending[2].set_result(False)
        cancel = self._timer_cancel_pending
        if cancel is not None and not cancel[4].done():
            cancel[4].set_result({"outcome": "unknown"})

    def _on_timer_context(self, value: str) -> None:
        parts = value.split(":")

        def valid(token):
            return len(token) == 32 and all(c in "0123456789abcdef" for c in token)

        if len(parts) == 2 and parts[0] == "idle" and valid(parts[1]):
            if parts[1] == self._timer_consumed_idle_nonce:
                return  # A retained capability consumed by the preceding timer stays spent.
            if (
                self._stop_session is None
                and self._rearm_waiter is not None
                and self._rearm_expected_token is not None
                and self._rearm_outcome is None
            ):
                # Native sensors may arrive out of publication order. This grants
                # nothing until the exact pending rearm succeeds on the same reset.
                self._timer_rearm_idle_nonce = (
                    self._connection_generation,
                    self._stop_reset_generation,
                    self._rearm_expected_token,
                    parts[1],
                )
                return
            if self._stop_session is None and self._stop_orphan is None:
                self._timer_idle_nonce = (
                    self._connection_generation,
                    self._stop_reset_generation,
                    parts[1],
                )
            return
        cancel = self._timer_cancel_pending
        if parts[0] == "cancel" and cancel is not None:
            connection, reset, request, token, waiter = cancel
            if (
                waiter.done()
                or len(parts) not in (4, 7)
                or parts[1] != request
                or parts[2] != token
                or (connection, reset) != (self._connection_generation, self._stop_reset_generation)
            ):
                return
            if len(parts) == 4 and parts[3] == "absent":
                waiter.set_result({"outcome": "absent"})
            elif (
                len(parts) == 7
                and parts[6] == "retired"
                and valid(parts[3])
                and valid(parts[5])
                and parts[4].isascii()
                and parts[4].isdecimal()
                and str(int(parts[4])) == parts[4]
                and 1 <= int(parts[4]) <= 0x7FFFFFFF
                and self._stop_session in (None, parts[3])
            ):
                # Terminal request proof grants cleanup only, never playback.
                self._stop_session, self._stop_generation = parts[3], int(parts[4])
                self._stop_orphan = None
                self._stop_cancelled = True
                self._stop_armed = self._stop_playback_allowed = False
                self._stop_outcome = "cancelled"
                self._reply_token, self._reply_phase = parts[5], "stopped"
                self._reply_stopped.set()
                waiter.set_result({"outcome": "retired"})
            return
        pending = self._timer_pending
        if (
            len(parts) != 4
            or pending is None
            or not valid(parts[0][:32])
            or not valid(parts[0][32:])
            or not all(valid(p) for p in parts[1:3])
        ):
            return
        identity, request, waiter = pending
        if (
            waiter.done()
            or request != parts[0]
            or identity != (self._connection_generation, self._stop_reset_generation, parts[1])
            or self._stop_session is not None
            or self._stop_orphan not in (None, (parts[2], 1))
        ):
            return
        if parts[3] != "armed":
            waiter.set_result(False)
            return
        self._stop_session, self._stop_generation = parts[2], 1
        self._stop_orphan = None
        self._stop_cancelled = False
        self._stop_armed = True
        self._stop_outcome = "armed"
        self._timer_idle_nonce = None
        waiter.set_result(True)

    def timer_output_request_blocker(self) -> str | None:
        identity = self._timer_idle_nonce
        if not self.supports_timer_output:
            return "unsupported"
        if identity is None:
            return "idle_nonce_missing"
        if self._stop_session is not None:
            return "stop_context_active"
        if identity[:2] != (self._connection_generation, self._stop_reset_generation):
            return "idle_nonce_stale"
        return None

    def timer_output_request(self) -> str | None:
        if self.timer_output_request_blocker() is not None:
            return None
        identity = self._timer_idle_nonce
        assert identity is not None  # The synchronous guard above owns this read.
        return identity[2] + secrets.token_hex(16)

    @staticmethod
    def valid_timer_request(request: str) -> bool:
        return len(request) == 64 and all(c in "0123456789abcdef" for c in request)

    async def retire_timer_context(self, request_id: str) -> dict:
        if not self.supports_timer_output or not self.valid_timer_request(request_id):
            return {"outcome": "unknown"}  # Legacy receipt grants no current authority.
        async with self._stop_control_lock:
            waiter = asyncio.get_running_loop().create_future()
            token = secrets.token_hex(16)
            pending = (
                self._connection_generation,
                self._stop_reset_generation,
                request_id,
                token,
                waiter,
            )
            self._timer_cancel_pending = pending
            try:
                if not await self._call_service(
                    "podvoice_timer_output_cancel",
                    {
                        "expected_idle_nonce": request_id[:32],
                        "request_id": request_id,
                        "token": token,
                    },
                ):
                    return {"outcome": "unknown"}
                return await asyncio.wait_for(waiter, timeout=3.0)
            finally:
                if self._timer_cancel_pending is pending:
                    self._timer_cancel_pending = None

    async def set_timer_context(self, request_id: str) -> bool:
        """Admit only exact firmware-owned idle output, never a conversation."""
        identity = self._timer_idle_nonce
        if (
            not self.supports_timer_output
            or identity is None
            or self._stop_session is not None
            or not self.valid_timer_request(request_id)
            or request_id[:32] != identity[2]
        ):
            return False
        async with self._stop_control_lock:
            if (
                identity != self._timer_idle_nonce
                or identity[:2] != (self._connection_generation, self._stop_reset_generation)
                or self._stop_session is not None
            ):
                return False
            waiter = asyncio.get_running_loop().create_future()
            pending = (identity, request_id, waiter)
            self._timer_pending = pending
            self._timer_idle_nonce = None
            self._timer_consumed_idle_nonce = identity[2]
            try:
                if not await self._call_service(
                    "podvoice_timer_output",
                    {"expected_idle_nonce": identity[2], "request_id": request_id},
                ):
                    return False
                return bool(await asyncio.wait_for(waiter, timeout=3.0))
            finally:
                if self._timer_pending is pending:
                    self._timer_pending = None

    def _reset_stop_context(self) -> None:
        self._revoke_timer_admission()
        self._forget_closing_disable()
        self._clear_wake_reference()
        self._activity_latest = None
        self._stop_reset_generation += 1
        self._stop_live_revision += 1
        self._stop_session = None
        self._stop_generation = 0
        self._stop_armed = False
        self._stop_playback_allowed = False
        self._stop_cancelled = False
        self._stop_expected = None
        self._stop_orphan = None
        self._stop_idle_confirmed = False
        self._stop_outcome = "disconnected"
        self._stop_changed.set()

    def _revoke_live_admission(self) -> None:
        self._clear_wake_reference()
        self._stop_live_revision += 1
        self._stop_playback_allowed = False
        if self._stop_expected is not None and self._stop_expected[2] == "live":
            self._stop_expected = None
            self._stop_outcome = "revoked"
            self._stop_changed.set()

    async def set_stop_context(self, enabled: bool, *, closing: bool = False) -> bool:
        """Transport an owner-selected state; never inspect the user's words."""
        return await self._set_stop_admission(enabled=enabled, closing=closing, live=False)

    async def set_live_context(self) -> bool:
        """Require firmware proof of playback admission with keyword detection disabled."""
        if not self.supports_live_semantic_stop:
            return False
        return await self._set_stop_admission(enabled=False, closing=False, live=True)

    async def _set_stop_admission(self, *, enabled: bool, closing: bool, live: bool) -> bool:
        if not self.supports_stop_context:
            return False
        closing_disable = closing and not enabled and not live
        if not closing_disable:
            self._forget_closing_disable()
        if not live:
            self._revoke_live_admission()
        else:
            self._stop_playback_allowed = False
        connection = self._connection_generation
        reset_generation = self._stop_reset_generation
        live_revision = self._stop_live_revision
        entry_closing_revision = self._closing_disable_revision
        async with self._stop_control_lock:
            if (
                connection != self._connection_generation
                or reset_generation != self._stop_reset_generation
                or (live and live_revision != self._stop_live_revision)
                or (closing_disable and entry_closing_revision != self._closing_disable_revision)
            ):
                return False

            identity = (connection, reset_generation, self._stop_session, self._stop_generation)
            if closing_disable and self._closing_disable_proof == identity:
                # Exact late ACK proves cleanup only, never permission to play.
                return True
            # No proof: keep recovery bounded by issuing a fresh request as before.
            self._forget_closing_disable()
            closing_revision = self._closing_disable_revision

            async def exchange() -> bool:
                # Firmware publishes a fresh nonce after physical wake. This wait
                # never clears the existing same-breath audio queue.
                while self._stop_session is None:
                    if closing and self._stop_idle_confirmed:
                        return True  # firmware worker proved no conversation context
                    if closing and self._stop_orphan is not None:
                        self._stop_session, self._stop_generation = self._stop_orphan
                        self._stop_cancelled = True  # recovery may only disable
                        break
                    self._stop_changed.clear()
                    await self._stop_changed.wait()
                    if (
                        connection != self._connection_generation
                        or self._stop_outcome == "disconnected"
                    ):
                        return False
                token = self._stop_session
                if live and (self._stop_cancelled or live_revision != self._stop_live_revision):
                    return False
                if (
                    connection != self._connection_generation
                    or reset_generation != self._stop_reset_generation
                ):
                    return False
                self._stop_generation += 1
                generation = self._stop_generation
                if generation > 0x7FFFFFFF:
                    return False
                wanted = "live" if live else ("armed" if enabled else "disabled")
                self._stop_expected = (token, generation, wanted)
                self._stop_outcome = None
                self._stop_armed = False
                self._stop_playback_allowed = False
                self._stop_changed.clear()
                args: dict[str, Any] = {"session": token, "generation": generation}
                if not live:
                    args["enabled"] = enabled
                if not await self._call_service(
                    "podvoice_live_context" if live else "podvoice_stop_context", args
                ):
                    return False
                if (
                    closing_disable
                    and closing_revision == self._closing_disable_revision
                    and connection == self._connection_generation
                    and reset_generation == self._stop_reset_generation
                    and self._stop_session == token
                    and self._stop_generation == generation
                ):
                    self._closing_disable_sent = (connection, reset_generation, token, generation)
                    if self._stop_outcome in ("disabled", "cancelled"):
                        self._closing_disable_proof = self._closing_disable_sent
                await self._stop_changed.wait()
                return (
                    connection == self._connection_generation
                    and reset_generation == self._stop_reset_generation
                    and self._stop_session == token
                    and self._stop_generation == generation
                    and (not live or live_revision == self._stop_live_revision)
                    and (not closing_disable or closing_revision == self._closing_disable_revision)
                    and (
                        self._stop_outcome == wanted
                        or (closing and not enabled and self._stop_outcome == "cancelled")
                    )
                    and (closing or not self._stop_cancelled)
                )

            success = False
            try:
                success = await asyncio.wait_for(exchange(), timeout=3.0)
                return success
            except TimeoutError:
                return False
            finally:
                self._stop_expected = None
                if not success:
                    self._stop_playback_allowed = False

    def accepts_stop_fault(self, event: object) -> bool:
        """Revalidate at delivery so a queued callback cannot cross rearm/reconnect."""
        if (
            getattr(event, "stop_connection", None) != self._connection_generation
            or getattr(event, "stop_reset", None) != self._stop_reset_generation
        ):
            return False
        if getattr(event, "stop_idle", False):
            return self._stop_session is None
        return (
            self._stop_session is not None
            and getattr(event, "stop_session", None) == self._stop_session
            and getattr(event, "stop_generation", None) == self._stop_generation
        )

    def _on_stop_context(self, value: str) -> None:
        parts = value.split(":")
        if len(parts) != 3:
            return
        token, raw_generation, outcome = parts
        if len(token) != 32 or any(c not in "0123456789abcdef" for c in token):
            return
        if (
            len(raw_generation) > 10
            or not raw_generation.isascii()
            or not raw_generation.isdecimal()
        ):
            return
        generation = int(raw_generation)
        if str(generation) != raw_generation or generation > 0x7FFFFFFF:
            return
        if token == "0" * 32 and generation == 0 and outcome == "fault":
            if self._stop_session is not None:
                return  # an idle sensor event cannot belong to an active conversation
            self._stop_idle_confirmed = False
            self._revoke_timer_admission()
            if self.on_event:
                self._run_cb(
                    self.on_event,
                    self.room,
                    SimpleNamespace(
                        event_type="stop_context_fault",
                        stop_idle=True,
                        stop_connection=self._connection_generation,
                        stop_reset=self._stop_reset_generation,
                    ),
                )
            return
        if token == "0" * 32 and generation == 0 and outcome == "idle":
            if self._stop_session is None:
                self._stop_idle_confirmed = True
                self._stop_outcome = "idle"
                self._stop_changed.set()
            return
        if token != self._stop_session and self._rearmed_stop_session == (
            self._connection_generation,
            self._stop_reset_generation,
            token,
        ):
            return  # Successful rearm retired this exact context, not a newer one.
        if (
            generation == 0
            and outcome == "disabled"
            and self._stop_session is None
            and token != self._retired_stop_session
        ):
            self._stop_idle_confirmed = False
            self._revoke_timer_admission()
            self._stop_session = token
            self._stop_outcome = "disabled"
            self._stop_changed.set()
            return
        if token != self._stop_session or generation != self._stop_generation:
            if self._stop_session is None and outcome in (
                "armed",
                "disabled",
                "live",
                "cancelled",
                "stopped",
                "fault",
            ):
                self._stop_idle_confirmed = False
                staged = self._timer_rearm_idle_nonce
                retiring_rearm = (
                    token == self._retired_stop_session
                    and self._rearm_waiter is not None
                    and self._rearm_outcome is None
                    and staged is not None
                    and staged[:3]
                    == (
                        self._connection_generation,
                        self._stop_reset_generation,
                        self._rearm_expected_token,
                    )
                )
                self._timer_rearm_idle_nonce = None
                if outcome in ("stopped", "fault", "cancelled"):
                    self._revoke_timer_admission()
                if retiring_rearm:
                    # Process old cleanup, but it cannot invalidate a provisional
                    # new idle capability that still awaits this rearm's own ACK.
                    self._timer_rearm_idle_nonce = staged
                self._stop_orphan = (token, generation)
                self._stop_outcome = "orphan"
                self._stop_changed.set()
            return
        identity = (self._connection_generation, self._stop_reset_generation, token, generation)
        if outcome in ("fault", "stopped"):
            self._forget_closing_disable()
        elif outcome in ("disabled", "cancelled") and self._closing_disable_sent == identity:
            self._closing_disable_proof = identity
            self._stop_armed = self._stop_playback_allowed = False
            self._stop_cancelled = self._stop_cancelled or outcome == "cancelled"
        if outcome in ("stopped", "fault") and (
            self._stop_armed or self._stop_playback_allowed or self._stop_expected is not None
        ):
            self._clear_wake_reference()
            self._stop_armed = False
            self._stop_playback_allowed = False
            self._stop_cancelled = True
            self._stop_outcome = outcome
            self._stop_changed.set()
            if self.on_event:
                self._run_cb(
                    self.on_event,
                    self.room,
                    SimpleNamespace(
                        event_type="stop_context_fault" if outcome == "fault" else "wake_stop",
                        stop_session=token,
                        stop_generation=generation,
                        stop_connection=self._connection_generation,
                        stop_reset=self._stop_reset_generation,
                        stop_idle=False,
                    ),
                )
            return
        expected = self._stop_expected
        if expected is None or expected[:2] != (token, generation):
            return
        if outcome != expected[2] and not (expected[2] == "disabled" and outcome == "cancelled"):
            return
        self._stop_armed = outcome == "armed"
        self._stop_playback_allowed = (
            outcome == "live" and self.supports_live_semantic_stop and not self._stop_cancelled
        )
        self._stop_cancelled = self._stop_cancelled or outcome == "cancelled"
        self._stop_outcome = outcome
        self._stop_changed.set()

    def _on_reply_status(self, value: str) -> None:
        token, separator, outcome = value.partition(":")
        if not separator or len(token) != 32 or any(c not in "0123456789abcdef" for c in token):
            return
        if token != self._reply_token:
            # Retained firmware state after add-on restart is useful ONLY to stop an
            # orphan during cleanup. It can never become a live playback/stop event.
            if self._reply_id is None:
                self._orphan_reply_token = token
            return
        if outcome in ("stop_detected", "stopped_word"):
            if self._reply_phase in ("idle", "finished", "disconnected", "fault"):
                return
            if not self._reply_stop_seen:
                self._reply_stop_seen = True
                self._reply_phase = "stop_detected"
                if self.on_event and self._reply_id is not None:
                    self._run_cb(
                        self.on_event,
                        self.room,
                        SimpleNamespace(
                            event_type="wake_stop",
                            playback_id=self._reply_id,
                        ),
                    )
        if outcome in ("stopped", "stopped_word", "fault"):
            if self._reply_stop_context == (self._stop_session, self._stop_generation):
                self._revoke_live_admission()
            self._reply_phase = outcome
            self._reply_stopped.set()
            # A stopped or faulted reply has ended just like a finished one: clear the
            # announcing flag and emit the same single falling edge.
            was_announcing = self._announcing
            self._announcing = False
            if was_announcing and self.on_media_state:
                self._run_cb(self.on_media_state, False, self._reply_id)
            if outcome == "fault" and self.on_event and self._reply_id is not None:
                self._run_cb(
                    self.on_event,
                    self.room,
                    SimpleNamespace(
                        event_type="podvoice_playback_fault",
                        playback_id=self._reply_id,
                    ),
                )
            return
        if outcome == "started" and self._reply_phase == "requested":
            self._reply_phase = "started"
            self._announcing = True
            if self.on_media_state:
                self._run_cb(self.on_media_state, True, self._reply_id)
        elif outcome == "finished" and self._reply_phase == "started":
            self._reply_phase = "finished"
            self._announcing = False
            if self.on_media_state:
                self._run_cb(self.on_media_state, False, self._reply_id)

    # ------------------------------------------------------------------ direct speaker path (0.67)
    async def begin_direct_reply(self) -> bool:
        """Open the VA-speaker pipeline: raw 24 kHz PCM goes down the already-open
        encrypted API connection into resampler -> mixer -> speaker. No HTTP fetch, no
        FLAC encode, no announce round-trip.

        The three events, and why each one is exactly as it is (all verified against
        voice_assistant.cpp on the pinned 2026.6.x):

        TTS_START  MUST carry a NON-EMPTY "text". The handler opens with
                   `if (text.empty()) { ESP_LOGW("No text in TTS_START event"); return; }`
                   -- so an empty map makes it bail BEFORE it fires on_tts_start (our
                   24 kHz rate pin) and BEFORE speaker_->start(). That single empty dict
                   is the whole reason 0.67 played chipmunk audio: the resampler kept the
                   48 kHz input rate that external_media_player (which SHARES this
                   speaker) had latched, so our 24 kHz PCM ran at 2x. The text is only
                   logged on the device and re-triggers upstream's LED + stop-word
                   scripts, which is exactly what we want around a reply.
        TTS_STREAM_START  sets wait_for_stream_end_ so the device waits for our frames
                   instead of timing out.
        TTS_END    needs a non-empty "url" for the same early-return reason; the value is
                   never fetched on this path (VA's media_player is !remove'd, so the
                   URL_SENT branch is skipped) -- it exists purely to flip the state to
                   STREAMING_RESPONSE, which is the state that actually drains our frames
                   to the speaker.

        Returns False if the link isn't up (caller falls back to the announce path)."""
        if self._client is None or not self.supports_direct:
            return False
        if not self._api_audio_ready and not await self._prepare_direct_api_audio():
            return False
        try:
            from aioesphomeapi.model import VoiceAssistantEventType as T

            self._client.send_voice_assistant_event(
                T.VOICE_ASSISTANT_TTS_START, {"text": "PodVoice"}
            )
            self._client.send_voice_assistant_event(T.VOICE_ASSISTANT_TTS_STREAM_START, None)
            self._client.send_voice_assistant_event(
                T.VOICE_ASSISTANT_TTS_END, {"url": "stream://podvoice"}
            )
            return True
        except Exception as e:
            log.warning("voicepe %s: begin_direct_reply failed: %s", self.host, e)
            return False

    async def _prepare_direct_api_audio(self) -> bool:
        """Put ESPHome's VA in native-API audio mode without creating a user wake.

        The firmware action starts a stock VA run. Its request arrives in _handle_start;
        returning port 0 performs the mode switch, while the normal delayed RUN_END puts
        the stock state machine back in IDLE. The small settle delay is intentional: the
        aioesphomeapi response is queued only after _handle_start returns.
        """
        if self._api_audio_ready:
            return True
        if self._client is None or "podvoice_direct_prepare" not in self._user_services:
            log.warning(
                "voicepe %s: direct path is not API-audio safe — using announce",
                self.host,
            )
            return False

        waiter = asyncio.Event()
        self._direct_prepare_waiter = waiter
        try:
            await self._call_service("podvoice_direct_prepare")
            await asyncio.wait_for(waiter.wait(), timeout=2.0)
            if not self._api_audio_ready:
                return False
            await asyncio.sleep(0.35)
            return True
        except TimeoutError:
            log.warning(
                "voicepe %s: direct API-audio prepare timed out — using announce", self.host
            )
            return False
        finally:
            if self._direct_prepare_waiter is waiter:
                self._direct_prepare_waiter = None

    def send_direct_pcm(self, chunk: bytes) -> None:
        """One paced PCM frame into the device's 16 KB speaker buffer (synchronous send).

        Pacing is the CALLER's job and it is not optional: on_audio drops the WHOLE
        chunk with ESP_LOGE("Cannot receive audio, buffer is full") when it would
        overflow SPEAKER_BUFFER_SIZE (16 * 1024). An unpaced sender does not merely
        stutter -- it silently loses whole words."""
        if self._client is not None:
            self._client.send_voice_assistant_audio(chunk)

    async def end_direct_reply(self) -> None:
        """Close the stream: the device drains its buffer, then finishes the response."""
        if self._client is None:
            return
        try:
            from aioesphomeapi.model import VoiceAssistantEventType as T

            self._client.send_voice_assistant_event(T.VOICE_ASSISTANT_TTS_STREAM_END, None)
        except Exception as e:
            log.debug("voicepe %s: end_direct_reply failed: %s", self.host, e)

    async def set_stop_word(self, on: bool) -> None:
        """Arm/disarm the on-device 'stop' wake model around our replies (0.67 firmware
        actions). While armed, saying 'stop' fires podvoice_event wake_stop -> CLOSURE."""
        await self._call_service(
            "podvoice_stop_word_enable" if on else "podvoice_stop_word_disable"
        )

    async def stop_playback(self, *, playback_id: str | None = None) -> bool:
        """True only for a correlated firmware drain ACK; send success is insufficient."""
        if playback_id is None or playback_id == self._reply_id:
            self._revoke_live_admission()
        async with self._reply_stop_lock:
            if playback_id is not None and playback_id != self._reply_id:
                return False
            self._stop_playback_allowed = False
            if self._client is None or self._reply_status_key is None:
                return False
            if self._reply_id is None and self._orphan_reply_token:
                self._reply_token = self._orphan_reply_token
            if self._reply_token is None:
                self._reply_token = secrets.token_hex(16)
            already_stopped = self._reply_phase in ("stopped", "stopped_word")
            if not already_stopped:
                self._reply_stopped.clear()
                self._reply_phase = "stopping"
            if not await self._call_service("podvoice_reply_cancel", {"token": self._reply_token}):
                return False
            if not already_stopped:
                # The existing Thin teardown step supplies the timeout. Cancellation
                # leaves token ownership intact so its retry can await the same ACK.
                await self._reply_stopped.wait()
            stopped = self._reply_phase in ("stopped", "stopped_word")
            if stopped:
                self._announcing = False
            return stopped

    async def aclose(self) -> None:
        """Unsubscribe, stop reconnect, and disconnect."""
        async with self._lifecycle_lock:
            self._closed = True
            self._started = False
            self._connection_generation += 1
            self._recovery_token += 1
            if self._retiring is None:
                self._retiring = (self._reconnect, self._client)
            self._reconnect = self._client = None
            self._unsubscribe_native_api()
            self._set_link(False)
            recovery = self._recovery_task
            self._recovery_task = None
            if recovery is not None:
                recovery.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await recovery
            pending = [task for task in self._pending if task is not asyncio.current_task()]
            for task in pending:
                task.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
            self._pending.clear()
            self._set_link(False)
            # Bounded shutdown; retain the owner and propagate failure if cleanup
            # cannot finish. A subsequent start/close must finish it before reuse.
            await self._finish_retiring_generation()
