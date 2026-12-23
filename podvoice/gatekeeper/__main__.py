"""Add-on entrypoint: build one canonical ThinSession per Voice PE and run.

Reads settings + Supervisor credentials and wires GPT-Live, VoicePELink,
HA/MCP tools, PodConnect attention and the reply bus. There is no runtime engine
switch: production always follows ``docs/INVARIANTER.md``.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import logging
import os
import re
import secrets
import signal
import socket
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx

from . import __version__, runtime_artifact_identity
from . import constants as C
from .config import Config, RoomMap, load_config
from .diag import check_status, resolve_target, run_s1, run_s2
from .heartbeat import Heartbeat
from .history import History
from .hub import StatusHub
from .live_audio import LiveAudioStreams
from .loop_lag import LoopLagMonitor
from .mcp_client import HomeAssistantMCP
from .openai_realtime import OPENAI_RATE
from .playback import Playback
from .podconnect import AttentionClient
from .prompt import PROMPT_VERSION, SYSTEM_PROMPT_DA
from .reply import ReplyBus
from .settings import DEFAULTS as SETTINGS_DEFAULTS
from .settings import _resolve, load_settings, local_backend_limit, masked, save_settings
from .speech import Speech
from .tools import ToolRouter, supervisor_home_event_socket
from .usage import UsageMeter
from .voice_phase import VoicePhasePublisher, VoicePhaseTracker
from .voicepe import LIVE_FIRMWARE_BUILD, VoicePELink
from .web import DEFAULT_PORT, create_app, start_web

_LOG = logging.getLogger("podvoice")


class _Redactor(logging.Filter):
    """Scrub known secret values from log output (PLAN.md §8.6 / §10)."""

    def __init__(self, secrets: list[str]) -> None:
        super().__init__()
        self._secrets = [s for s in secrets if s]

    def filter(self, record: logging.LogRecord) -> bool:
        msg = record.getMessage()
        for s in self._secrets:
            if s and s in msg:
                msg = msg.replace(s, "***")
        record.msg = msg
        record.args = ()
        return True


def _setup_logging(cfg: Config) -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    redactor = _Redactor(
        [
            cfg.openai_api_key,
            cfg.podconnect_token,
            cfg.podconnect_radio_token.strip(),
            cfg.voicepe_noise_psk,
            cfg.supervisor_token,
        ]
    )
    for handler in logging.getLogger().handlers:
        handler.addFilter(redactor)
    # Quiet the per-request access spam (the panel polls /api/status every 3s) so the
    # add-on Log tab shows meaningful events (settings saved, tool calls, errors).
    # The same for each request PodVoice itself sends (a running timer gives thousands).
    logging.getLogger("aiohttp.access").setLevel(logging.WARNING)
    logging.getLogger("httpx").setLevel(logging.WARNING)


def _host_ip_for(target_host: str) -> str:
    """The local LAN IP the device can reach us back on. With host_network:true the
    add-on shares the host stack, so the route-local IP toward the device IS the LAN
    IP to put in the reply URL. No packets are sent (UDP connect just picks a route)."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect((target_host, 80))
        return s.getsockname()[0]
    except OSError:
        return "homeassistant.local"  # fallback; user can still reach by hostname
    finally:
        s.close()


class _NoAttention:
    """Ducking no-op for the Talk tab: a browser session owns no room's music, so every
    engage/release used to 404 ("unknown room 'talk'") and kill its own heartbeat."""

    @property
    def lease(self) -> None:
        return None

    def start(self, room: str, level: int, ttl_ms: int) -> None:
        return None

    def retarget(self, room: str, level: int, ttl_ms: int) -> None:
        return None

    async def stop(self) -> None:
        return None

    async def engage(self, room: str, level: int, ttl_ms: int) -> None:
        return None

    async def release(self, room: str) -> None:
        return None

    async def rooms(self) -> list[dict]:
        return []


class _WallRoomAttention:
    """The wall's long-press conversation ducks its room's music like that room's Voice PE: the
    session keeps its own name (``talk``), and every engage/challenge/release goes to ``room``."""

    def __init__(self, attention: Any, room: str) -> None:
        self._attention = attention
        self._room = room

    async def engage(self, _room: str, *args: Any, **kwargs: Any) -> Any:
        return await self._attention.engage(self._room, *args, **kwargs)

    async def challenge(self, _room: str) -> Any:
        return await self._attention.challenge(self._room)

    async def release(self, _room: str, **kwargs: Any) -> Any:
        return await self._attention.release(self._room, **kwargs)

    async def rooms(self) -> list[dict]:
        return await self._attention.rooms()


_ROOM_NAMES: dict[str, str] = {}  # PodConnect room id -> friendly speaker name
ROOM_NAMES_RETRY_S = 5  # until Speakers has named the rooms (it may start after PodVoice)


def _room_speaker_name(room_id: str) -> str:
    """The friendly speaker name for a PodConnect room (kept fresh by the health probe)."""
    return _ROOM_NAMES.get(room_id, "")


async def _refresh_room_names(attention: Any) -> None:
    """Take Speakers' current room names. No answer keeps the names already known."""
    names = {}
    for r in await attention.rooms():
        if rid := str(r.get("id") or r.get("room") or ""):
            names[rid] = str(r.get("name") or rid)
    if names and names != _ROOM_NAMES:
        _ROOM_NAMES.clear()
        _ROOM_NAMES.update(names)
        _LOG.info("podconnect rooms: %s", _ROOM_NAMES)


def _require_tools(tools: Any) -> None:
    """A talk keeps the functions it opens with, so none opens before the first list is known."""
    if tools.starting:
        from .talk import TalkUnavailable

        raise TalkUnavailable("starting", "PodVoice starter. Vent et øjeblik")


def _room_context(room_id: str) -> str:
    """WHERE a conversation stands, in the model's own words: its room's speaker."""
    speaker = _room_speaker_name(room_id)
    return (
        f"Du står i rummet med højttaleren '{speaker}'. Når brugeren IKKE nævner en "
        f"højttaler eller et rum, så brug ALTID name='{speaker}' i medie-kald."
        if speaker
        else ""
    )


def _start_protocol_owner_eval(
    service: Any,
    cfg: Config,
    *,
    max_cost_usd: Any,
) -> dict[str, Any]:
    """Forward the exact active physical Realtime configuration into the probe."""
    from .openai_realtime import MINI_MODEL

    return service.start_protocol_owner(
        api_key=cfg.openai_api_key,
        max_cost_usd=max_cost_usd,
        model=MINI_MODEL if cfg.force_mini else cfg.openai_model,
        voice=cfg.openai_voice,
        turn_preset=cfg.turn_preset,
        openai_turn=cfg.openai_turn,
        openai_threshold=cfg.openai_threshold,
        openai_prefix_ms=cfg.openai_prefix_ms,
        openai_silence_ms=cfg.openai_silence_ms,
        openai_eagerness=cfg.openai_eagerness,
        openai_noise=cfg.openai_noise,
    )


async def _prepare_saved_live_alpha(enabled: bool) -> None:
    """Warm pure SDK imports for the single production provider."""
    if not enabled:
        return
    from .openai_live import prepare_live_sdk

    try:
        await prepare_live_sdk()
    except Exception as exc:
        # Keep the settings panel available to diagnose the dependency failure. The real connection
        # path repeats preparation under its existing bounded startup owner.
        _LOG.warning("Live SDK preparation failed: %s", type(exc).__name__)


def _make_live_brain(
    cfg: Config,
    declarations: list[dict],
    *,
    room_context="",
    input_rate=C.INPUT_RATE,
    name="Nabu",
):
    from .live_prompt import live_instructions
    from .openai_live import OpenAILiveSession

    # Construction does not import the SDK or open a provider connection.
    instructions, backend_instructions = live_instructions(cfg.system_prompt, name)
    return OpenAILiveSession(
        api_key=cfg.openai_api_key,
        instructions=instructions,
        backend_instructions=backend_instructions,
        room_context=room_context,
        input_rate=input_rate,
        tool_declarations=declarations,
        local_token_limit=lambda api_key, model: local_backend_limit(
            load_settings(cfg.settings_path), api_key, model
        ),
    )


def _make_thin_session(cfg: Config, brain: Any, **bindings: Any):
    """Bind one Live provider and shared settings; callers own only their I/O wiring."""
    from .thin import ThinSession

    return ThinSession(
        brain=brain,
        live_brain=brain,
        duck_level=cfg.duck_level,
        idle_timeout_s=cfg.idle_timeout_s,
        max_session_s=cfg.max_session_min * 60,
        private_contract_source_prompt=cfg.system_prompt,
        **bindings,
    )


def _build_session(
    cfg: Config,
    room: RoomMap,
    attention: AttentionClient,
    tools: ToolRouter | None,
    hub: StatusHub,
    reply_bus: ReplyBus | None = None,
    reply_token: str = "",
    speech: Speech | None = None,
    usage: UsageMeter | None = None,
    audio_trace=None,
    live_audio: LiveAudioStreams | None = None,
    *,
    live_enabled: Callable[[], bool],
    settings_path: Path | None = None,
):
    psk = room.voicepe_noise_psk or cfg.voicepe_noise_psk
    declarations = tools.declarations() if tools is not None else []
    # WHERE this puck stands, in the model's own words. Without it, every media
    # command hits HA's "multiple targets" error because the model has no default
    # speaker to name (field log 14:36: HassMediaSearchAndPlay FAILED). Looked up per
    # conversation: Speakers may start after this session is built.
    brain = _make_live_brain(cfg, declarations, room_context=lambda: _room_context(room.room))
    voicepe = VoicePELink(room.voicepe_host, psk, room=room.room)
    voicepe.mic_channel = cfg.mic_channel
    voicepe.mic_gain = cfg.mic_gain
    voicepe.wake_word = cfg.wake_word

    # The device-reachable URL it fetches to play the AI reply (announce path). .flac because
    # the on-device micro_decoder rejects WAV at file-type detection but decodes FLAC (the
    # extension is one of the two signals it sniffs, alongside the audio/flac Content-Type).
    # ?t=<per-boot token>: /reply is exempt from the ingress lock (the device fetches it
    # over the LAN), so the token is what keeps reply audio from being fetchable by anyone.
    reply_url = f"http://{_host_ip_for(room.voicepe_host)}:{DEFAULT_PORT}/reply/{room.room}.flac"
    live_reply_url = (
        f"http://{_host_ip_for(room.voicepe_host)}:{DEFAULT_PORT}/reply/live/{{stream_id}}.wav"
    )
    if reply_token:
        reply_url += f"?t={reply_token}"
        live_reply_url += f"?t={reply_token}"

    guard_s, guard_ref = _saved_live_closing_guard(
        settings_path if settings_path is not None else cfg.settings_path
    )
    return _make_thin_session(
        cfg,
        brain,
        room=room.room,
        attention=attention,
        heartbeat=Heartbeat(attention, period_ms=cfg.heartbeat_ms),
        live_enabled=live_enabled,
        live_close_guard_s=guard_s,
        live_close_guard_ref=guard_ref,
        live_audio=live_audio,
        live_reply_url=live_reply_url,
        voicepe=voicepe,
        playback=Playback(sink=voicepe.play_pcm),
        tools=tools,
        hub=hub,
        speech=speech,
        reply_bus=reply_bus,
        reply_url=reply_url,
        usage=usage,
        speaker_path=cfg.speaker_path,
        full_duplex=False,
        audio_trace=audio_trace,
        private_contract_recorder=audio_trace,
    )


def _saved_live_closing_guard(path: Path | None = None) -> tuple[float | None, str | None]:
    """Use an explicitly recorded calibration for this firmware, never a guess.

    The reference binds operator measurement to the OTA digest and build marker.
    Loading it is configuration admission, not physical acceptance evidence.
    Talk and OFF do not receive a judge through this helper.
    """
    saved = load_settings(path)
    milliseconds = saved.get("live_closing_guard_ms")
    reference = saved.get("live_closing_guard_ref")
    prefix = "marker:" + LIVE_FIRMWARE_BUILD + "|sha256:"
    if (
        type(milliseconds) is not int
        or not 0 < milliseconds < 2000
        or not isinstance(reference, str)
        or not reference.startswith(prefix)
        or re.fullmatch(r"[0-9a-f]{64}\|trace:[A-Za-z0-9_.:-]{1,160}", reference[len(prefix) :])
        is None
    ):
        return None, None
    return milliseconds / 1000, reference


def _wall_brain(cfg: Config, declarations: list[dict], room: str):
    """The wall's own brain. Preparation and tap share it: their setup must be identical."""
    return _make_live_brain(
        cfg,
        declarations,
        input_rate=OPENAI_RATE,
        room_context=_room_context(room),
        name="Chad",
    )


def _wall_preparation(cfg: Config, tools: Any, room: str) -> dict:
    from .ha_timers import WALL_TIMERS
    from .thin import session_declarations

    _, declarations = session_declarations(tools, WALL_TIMERS, live=True, navigate=True)
    brain = _wall_brain(cfg, declarations, room)
    brain.confirmation_enabled = hasattr(tools, "execution_policy")
    return brain.webrtc_configuration()


def _make_talk_session(
    cfg: Config,
    send_json: Any,
    send_bytes: Any,
    *,
    room: str | None,
    sessions: dict,
    attention: Any,
    tools: Any,
    reply_token: str,
    read_live_alpha: Callable[[], bool],
    live_audio: Any,
    audio_trace: Any,
    history: Any,
    speech: Any,
    reply_bus: Any,
    usage: Any,
):
    """One REAL ThinSession per Talk socket: the browser as a device. The mic
    button fires the same wake() as 'Okay Nabu'; the reply plays from the same
    reply-bus stream the puck fetches — every engine rule proven in the tab.

    ``room`` (a configured room) is the wall's long-press conversation on PodView's Svar key:
    the same engine speaking for that room (its speaker is the model's default, its
    answers land on that room's Svar, and it ducks that room's music as its Voice PE does),
    while the session stays the browser's own: no puck, timer or reply-bus key of the room
    is touched. Its audio runs as the Talk tab's: with Live on, a WebRTC peer the wall offers
    over the relayed socket (live_offer_request / live_offer / live_answer); without Live, PCM
    over the socket. A BrowserLink has no Voice PE firmware, so the PCM/Live-WAV path cannot
    pass the Live gate (``live-firmware-unavailable``): the wall must speak WebRTC under Live."""
    from .talk import TALK_ROOM, BrowserLink, TalkHub, TalkUnavailable, wall_talk_room

    wall_room = wall_talk_room(room, sessions)
    if not cfg.openai_api_key:
        raise TalkUnavailable("missing_key", "Nøglen til OpenAI mangler. Tilføj den i PodVoice.")
    if attention is None:  # no PodConnect client — no ducking to run
        raise RuntimeError("talk session needs the attention client")
    # Browser I/O uses the same Live provider, with its existing 24 kHz boundary.
    # Legacy model/voice query parameters cannot select another runtime.
    declarations = tools.declarations() if tools is not None else []
    if wall_room is None:
        brain = _make_live_brain(cfg, declarations, input_rate=OPENAI_RATE)
    else:
        brain = _wall_brain(cfg, declarations, wall_room)
    link = BrowserLink(send_json, send_bytes)
    if wall_room is not None:
        wall_owner = sessions[wall_room]

        def resolve_answer(ref: object) -> tuple[str, str] | None:
            cards = getattr(tools, "podview_receipts", None)
            if cards is None or sessions.get(wall_room) is not wall_owner:
                return None
            return cards.wall_answer(wall_room, wall_owner, ref)

        def answer_use(ref: object) -> str | None:
            cards = getattr(tools, "podview_receipts", None)
            if cards is None or sessions.get(wall_room) is not wall_owner:
                return None
            return cards.wall_use(wall_room, wall_owner, ref)

        link.resolve_answer = resolve_answer
        link.answer_use = answer_use
        link.wall_current = lambda: sessions.get(wall_room) is wall_owner
    # RELATIVE url: the browser resolves it against the panel page, so it works
    # through HA Ingress (direct :8098 stays closed); the token still gates it.
    url = f"reply/{TALK_ROOM}.flac" + (f"?t={reply_token}" if reply_token else "")
    # The wall's talk ducks its room's music as that room's Voice PE does (owner, 6 Dec 2026);
    # the Talk tab (no room) owns no PodConnect room or attention lease.
    room_music: Any = _NoAttention()
    room_heartbeat: Any = room_music
    if wall_room is not None:
        room_music = _WallRoomAttention(attention, wall_room)
        room_heartbeat = Heartbeat(room_music, period_ms=cfg.heartbeat_ms)
    session = _make_thin_session(
        cfg,
        brain,
        room=TALK_ROOM,
        attention=room_music,
        heartbeat=room_heartbeat,
        live_enabled=read_live_alpha,
        live_audio=live_audio,
        live_reply_url="reply/live/{stream_id}.wav" + (f"?t={reply_token}" if reply_token else ""),
        voicepe=link,
        playback=Playback(sink=link.play_pcm),
        private_contract_recorder=audio_trace,
        tools=tools,
        hub=TalkHub(send_json, history=history, history_room=wall_room),
        speech=speech,
        reply_bus=reply_bus,
        reply_url=url,
        usage=usage,
        full_duplex=True,  # TALK tab = the duplex proving ground: the browser's own
        # AEC makes an open mic safe here (ARKITEKTUR §3). The puck stays gated.
        **(
            {"presentation_room": wall_room, "presentation_owner": sessions[wall_room]}
            if wall_room is not None
            else {}
        ),
    )
    wall_opened = getattr(tools, "wall_talk_opened", None)
    if wall_room is not None and callable(wall_opened):
        wall_opened(session)
    return session, link


async def _diag_status(room: str | None = None, *, path: Path | None = None) -> dict:
    return await check_status(*resolve_target(load_settings(path), room))


async def _diag_s2(room: str | None = None, *, path: Path | None = None) -> dict:
    return await run_s2(*resolve_target(load_settings(path), room))


async def _health_probe(cfg: Config, hub: StatusHub, attention: AttentionClient) -> None:
    """Keep the panel's service dots meaningful even with no rooms / no conversation.

    - PodConnect: actively GET /api/attention (HTTP, no device-exclusivity issue).
    - OpenAI: key presence is only "degraded/configured". A real GPT-Live
      connection is the only event allowed to turn it green.
    Voice PE is left to the room link (a 2nd device connection would clash with the
    single-client native-API subscription).
    """
    while True:
        try:
            state = await attention.state()
        except Exception as e:  # PodConnect down must degrade the dot, never crash the add-on
            _LOG.debug("podconnect health probe failed: %s", e)
            state = None
        if state is not None:
            with contextlib.suppress(Exception):
                await _refresh_room_names(attention)
            hub.set_service(
                "podconnect", "up", reason="Attention API svarede", source="aktiv probe"
            )
        else:
            hub.set_service(
                "podconnect",
                "degraded" if attention.degraded else "down",
                reason="Attention API svarede ikke",
                source="aktiv probe",
            )

        snapshot = hub.snapshot()
        current = snapshot["services"].get("openai")
        current_detail = snapshot["service_details"].get("openai", {})
        if not cfg.settings_source_untrusted and not cfg.openai_api_key:
            hub.set_service(
                "openai", "down", reason="OpenAI API-nøgle mangler", source="konfiguration"
            )
        elif not cfg.settings_source_untrusted and (
            current_detail.get("source") == "konfiguration"
            or (current == "down" and current_detail.get("observed_at") is None)
        ):
            hub.set_service(
                "openai",
                "degraded",
                reason="API-nøgle fundet; afventer rigtig GPT-Live-forbindelse",
                source="konfiguration",
            )
        await asyncio.sleep(30 if _ROOM_NAMES else ROOM_NAMES_RETRY_S)


async def _restart_addon(token: str) -> bool:
    """Restart this add-on via the Supervisor API (panel 'Save & restart')."""
    if not token:
        return False
    try:
        async with httpx.AsyncClient(timeout=10) as c:
            # VERIFY: supervisor self-restart endpoint (needs hassio_api: true).
            r = await c.post(
                "http://supervisor/addons/self/restart",
                headers={"Authorization": f"Bearer {token}"},
            )
        return r.status_code < 400
    except Exception as e:  # never crash the request on a restart failure
        _LOG.warning("self-restart failed: %s", e)
        return False


async def run(cfg: Config) -> None:
    from . import podview_voice_faults
    from .audio_trace import AudioTraceRecorder

    settings_path = cfg.settings_path or _resolve(None).absolute()
    podview_voice_faults.configure(settings_path.parent / "voice-faults.sqlite3")

    def read_live_alpha() -> bool:
        # Keep Thin's historical injection surface, but production has no mode choice.
        # The active provider snapshot remains owned by Thin at wake, never by Save.
        return True

    if not cfg.settings_source_untrusted:
        await _prepare_saved_live_alpha(read_live_alpha())
    history = History()  # persisted conversations (Talk + Voice PE rooms) for the History tab
    hub = StatusHub(history=history)
    if cfg.settings_error:
        reason = f"{cfg.settings_error} Ret opsætningen eller gendan filen, og genstart."
        hub.set_service("voicepe", "down", reason=reason, source="settings")
        if cfg.settings_source_untrusted:
            hub.set_service("openai", "down", reason=reason, source="settings")
    # Events without sound are always kept, bounded and local. Sound is recorded only when the
    # owner asks for it in Settings, or for the one next talk.
    audio_trace = AudioTraceRecorder(automatic=cfg.record_talks, diagnostics=True)
    live_audio = LiveAudioStreams()
    reply_bus = ReplyBus()  # AI-reply audio -> /reply/<room>.flac -> device media_player announce
    # Per-boot token protecting /reply/* (the one route exempt from the ingress lock,
    # because the device fetches it over the LAN).
    reply_token = secrets.token_urlsafe(16)
    attention: AttentionClient | None = None
    ha_client: httpx.AsyncClient | None = None
    tools: ToolRouter | None = None
    speech: Speech | None = None
    usage: UsageMeter | None = None
    probe: asyncio.Task | None = None
    prewarm: asyncio.Task | None = None
    opening: asyncio.Task | None = None  # what waits for Home Assistant, then the periodic probe

    if not cfg.rooms:
        _LOG.error("no rooms configured (set the Voice-PE -> room map); panel only")
    attention = AttentionClient(cfg.podconnect_base_url, cfg.podconnect_token or None)
    # Bounded timeouts so a slow/wedged HA service can never hang a tool call (and thus
    # the whole conversational turn). ha_tools also wraps dispatch in wait_for as a belt.
    ha_client = httpx.AsyncClient(timeout=httpx.Timeout(8.0, connect=3.0))

    # The assistant's own voice for the fixed spoken lines (errors, timer). Uses the
    # OpenAI TTS key + the configured voice; degrades to a tone if no key / on failure.
    speech = Speech(cfg.openai_api_key, voice=cfg.openai_voice)
    if not speech.available:
        _LOG.info("no OpenAI key for speech — fixed lines (errors/timer) play a tone")

    # Home control = HA's own MCP server on the LAN. Default: the Supervisor proxy
    # with the token the add-on already holds; Settings can point directly at
    # http://<ha>:8123/api/mcp/assist with a long-lived token for non-supervised setups.
    mcp_url = cfg.ha_mcp_url or f"{C.SUPERVISOR_CORE_API}/mcp/assist"
    if mcp_url.rstrip("/").endswith("/mcp"):
        # Migrate the former generic endpoint setting to the explicit HA LLM API.
        mcp_url = f"{mcp_url.rstrip('/')}/assist"
    mcp_token = cfg.ha_mcp_token or cfg.supervisor_token
    mcp = HomeAssistantMCP(mcp_url, mcp_token, ha_client) if mcp_token else None
    tools = ToolRouter(
        mcp,
        supervisor_token=cfg.supervisor_token,
        client=ha_client,
        hub=hub,
        cleaning_journal_path=settings_path.parent / "cleaning-journal.json",
        home_event_connect=supervisor_home_event_socket,
    )
    from .podview_radio import NativeRadio

    tools.podview_radio_native = NativeRadio(
        cfg.podconnect_base_url, cfg.podconnect_radio_token.strip() or cfg.podconnect_token
    )
    tools.podview_weather_city = cfg.podview_weather_city
    from .podview_weather_advice import MODEL, FastWeatherAdviceProvider
    from .podview_weather_budget import WeatherAllowance as WeatherAdviceAllowance
    from .provider_budget import PROVIDER_BUDGET

    weather_allowance = (
        WeatherAdviceAllowance.provision(settings_path.parent / "podview-weather-budget.json")
        if not cfg.settings_source_untrusted and cfg.openai_api_key
        else None
    )
    tools.podview_weather_provider = (
        FastWeatherAdviceProvider(
            ha_client,
            cfg.openai_api_key,
            model=MODEL,
            allowance=weather_allowance,
            budget=PROVIDER_BUDGET,
        )
        if weather_allowance is not None
        else None
    )
    from .podview_weather_advice_cache import WeatherAdviceCache

    # The advice's cache rules (podview_weather_advice_cache.py): one text per place, day part and weather bucket,
    # at most 12 model calls a day, kept across restarts.
    tools.podview_weather_advice_cache = (
        WeatherAdviceCache(settings_path.parent / "podview-weather-advice-cache.json")
        if tools.podview_weather_provider is not None
        else None
    )
    from .podview_enrichment import configured_robot_recipe_selector
    from .podview_mood import configured_mood_selector
    from .podview_mood_setup import setup_mood_budget
    from .podview_visual_grant import configured_visual_selector

    mood_setup_ready = setup_mood_budget(
        settings_path, cfg.podview_mood_policy, cfg.podview_mood_setup_policy
    )
    if cfg.podview_mood_setup_policy:
        _LOG.info("PodView mood cold setup: %s", "ready" if mood_setup_ready else "rejected")
    tools.podview_mood_selector = (
        configured_mood_selector(
            ha_client,
            cfg.openai_api_key,
            cfg.podview_mood_policy,
            settings_path.parent / "podview-mood-budget.json",
        )
        if mood_setup_ready
        else None
    )
    # Explicit robot recipe purpose shares the same approved aggregate allowance.
    # No new switch, credential, ledger, refill or model quota is introduced.
    tools.podview_robot_recipe_selector = configured_robot_recipe_selector(
        tools.podview_mood_selector
    )

    tools.podview_receipts.configure_selector(
        configured_visual_selector(
            ha_client,
            cfg.openai_api_key,
            cfg.podview_visual_policy,
            settings_path.parent / "podview-visual-budget.json",
            cfg.podview_visual_grant,
        )
    )
    tools.podview_receipts.configure_research_mode(cfg.podview_research_visual_policy)
    from .podview_enrichment import AnswerCardSummarizer

    # Sport and fact cards (the user's choice A): a parallel call that never delays speech.
    if cfg.openai_api_key:
        tools.podview_receipts.configure_card_summarizer(
            AnswerCardSummarizer(ha_client, cfg.openai_api_key)
        )
    _LOG.info("podview card summarizer=%s", "on" if cfg.openai_api_key else "off_no_api_key")
    tools.configure_device_control(load_settings(settings_path))
    tools.podview_receipts.switch_new_answers(bool(load_settings(settings_path)["new_answers"]))
    tools.configure_podview_robot_reads(cfg.podview_robot_read_policy)
    tools.configure_podview_vehicle_read(cfg.podview_vehicle_read_policy)

    def save_runtime_settings(values: dict) -> dict:
        saved = save_settings(values, settings_path, provider_api_key=cfg.openai_api_key)
        tools.configure_device_control(saved)
        audio_trace.automatic = saved["record_talks"]  # From the next talk, without a restart.
        tools.podview_receipts.switch_new_answers(bool(saved["new_answers"]))
        return saved

    async def _probe_loop() -> None:
        # Healthy discovery is re-proved periodically. A connection-shaped failure
        # wakes this loop and follows ToolRouter's bounded 1/2/5/10/30/60 recovery
        # schedule; it never requires an add-on or Voice PE restart.
        while True:
            delay = tools.next_probe_delay()
            try:
                await asyncio.wait_for(tools.wait_for_recovery_signal(), timeout=delay)
            except TimeoutError:
                with contextlib.suppress(Exception):
                    await tools.probe()

    if mcp is None:
        _LOG.warning(
            "no SUPERVISOR_TOKEN and no ha_mcp_token — home control disabled "
            "(live time, weather, web, music and home actions are unavailable)"
        )
        # Cost telemetry: every response's token usage -> /data + two HA cost sensors.
    usage = UsageMeter(cfg.supervisor_token, ha_client)
    # Voice phase for the PodView Svar pill: sensor.podvoice_voice_phase, same client/token.
    # Every configured room gets a body at startup, and the latest body is re-posted
    # every minute so the entity returns soon after an HA restart.
    phase_pub = VoicePhasePublisher(cfg.supervisor_token, ha_client)
    for configured in cfg.rooms:
        hub.register_room(configured.room)
    hub.attach_voice_phase(VoicePhaseTracker(phase_pub.publish))
    phase_refresh = (
        asyncio.create_task(phase_pub.run_refresh(), name="voice-phase-refresh")
        if phase_pub.enabled
        else None
    )
    sessions = {
        r.room: _build_session(
            cfg,
            r,
            attention,
            tools,
            hub,
            reply_bus,
            reply_token,
            speech,
            usage,
            audio_trace,
            live_audio=live_audio,
            live_enabled=read_live_alpha,
            settings_path=settings_path,
        )
        for r in cfg.rooms
    }

    # S1 (audio stream) reads the LIVE room session's audio reception when one is
    # running — it owns the single voice_assistant slot, so a separate run_s1
    # subscription would be rejected and falsely report "no audio". Falls back to the
    # standalone probe when no session is up (e.g. before first connect).
    async def _diag_s1_live(room: str | None = None) -> dict:
        sess = sessions.get(room) if room else next(iter(sessions.values()), None)
        if sess is not None and hasattr(sess, "audio_health"):
            h = sess.audio_health()
            if h is not None:
                return h
        return await run_s1(*resolve_target(load_settings(settings_path), room))

    diag = {
        "status": lambda room=None: _diag_status(room, path=settings_path),
        "s1": _diag_s1_live,
        "s2": lambda room=None: _diag_s2(room, path=settings_path),
    }

    from .live_instant import LiveTickets

    tickets = LiveTickets()

    async def _prepare_talk(room, owner, sdp):
        if not cfg.openai_api_key or room not in sessions or attention is None:
            raise ValueError("unavailable")
        _require_tools(tools)
        await tools.prepare_wall_timers()
        return await tickets.prepare(
            room, owner, cfg.openai_api_key, _wall_preparation(cfg, tools, room), sdp
        )

    def _make_talk(send_json, send_bytes, model=None, voice=None, room=None):
        """One Talk socket's engine (the Talk tab, or the wall's long press for ``room``)."""
        _require_tools(tools)
        session, link = _make_talk_session(
            cfg,
            send_json,
            send_bytes,
            room=room,
            sessions=sessions,
            attention=attention,
            tools=tools,
            reply_token=reply_token,
            read_live_alpha=read_live_alpha,
            live_audio=live_audio,
            audio_trace=audio_trace,
            history=history,
            speech=speech,
            reply_bus=reply_bus,
            usage=usage,
        )

        if room is not None:
            session.live_brain.instant_wall = (tickets, room)
        return session, link

    # The 25 questions for the new answers, run only by a press on PodVoice's own page.
    from .answer_trial import AnswerTrial
    from .live_prompt import live_instructions

    answer_trial = (
        AnswerTrial(
            ha_client,
            cfg.openai_api_key,
            lambda: live_instructions(cfg.system_prompt, "Chad")[1],
        )
        if ha_client is not None and not cfg.settings_source_untrusted
        else None
    )
    live_eval = None
    live_eval_service = None
    if cfg.openai_api_key and not cfg.settings_source_untrusted:
        from .eval_harness import LiveEvalService

        live_eval_service = LiveEvalService(
            production_tool_snapshot=lambda: tools.declarations() if tools is not None else []
        )

        async def live_eval(
            *,
            action="start",
            kind=None,
            scenario_ids=None,
            run_id=None,
            fixture=None,
            scenario=None,
            turn_index=0,
            repeats=None,
            text_repeats=None,
            mode=None,
            max_cost_usd=None,
        ):
            from .openai_realtime import MINI_MODEL

            if action == "status":
                return live_eval_service.status(run_id, kind=kind)
            if action == "audio-idle-probe":
                return live_eval_service.start_audio_idle_probe(api_key=cfg.openai_api_key)
            if action == "protocol-owner":
                return _start_protocol_owner_eval(
                    live_eval_service,
                    cfg,
                    max_cost_usd=max_cost_usd,
                )
            declarations = tools.declarations() if tools is not None else []
            if tools is not None and hasattr(tools, "timer_declarations"):
                for endpoint in sessions:
                    endpoint_timers = tools.timer_declarations(endpoint)
                    if endpoint_timers:
                        declarations.extend(endpoint_timers)
                        break
            if action == "replay":
                return live_eval_service.start_replay(
                    api_key=cfg.openai_api_key,
                    fixture=fixture,
                    scenario=scenario,
                    turn_index=turn_index,
                    repeats=3 if repeats is None else repeats,
                    text_repeats=1 if text_repeats is None else text_repeats,
                    mode=mode,
                    model=MINI_MODEL if cfg.force_mini else cfg.openai_model,
                    voice=cfg.openai_voice,
                    instructions=cfg.system_prompt,
                    tool_declarations=declarations,
                )
            if action != "start":
                return {"ok": False, "status": "invalid", "error": "Ukendt eval-handling."}
            return live_eval_service.start(
                api_key=cfg.openai_api_key,
                scenario_ids=scenario_ids,
                repeats=1 if repeats is None else repeats,
                model=MINI_MODEL if cfg.force_mini else cfg.openai_model,
                voice=cfg.openai_voice,
                instructions=cfg.system_prompt,
                tool_declarations=declarations,
            )

    from .audio_analysis import AudioAnalysis

    audio_analysis = AudioAnalysis(audio_trace.path, cfg.openai_api_key)
    app = create_app(
        hub,
        sessions,
        podview_control_policy=cfg.podview_control_policy,
        # The rooms' last reported players (kept where 2.1.43 and earlier wrote them).
        podview_room_player_store=settings_path.parent
        / "podview-client-diagnostics"
        / "room-player.json",
        podview_recipe_upload_token=cfg.recipe_upload_token,
        podview_recipe_shortcut_link=cfg.recipe_shortcut_link,
        podview_recipe_catalog_path=settings_path.parent / "podview-recipes" / "catalog.json",
        make_console=None,  # retired direct Realtime console is not a product entrypoint
        make_talk=None if cfg.settings_source_untrusted else _make_talk,
        prepare_talk=None if cfg.settings_source_untrusted else _prepare_talk,
        models_provider=None,
        settings_get=lambda: {
            **masked(load_settings(settings_path)),  # tokens/PSK never leave the box in cleartext
            "openai_backend_tpm": local_backend_limit(
                load_settings(settings_path), cfg.openai_api_key, "gpt-6-sol"
            ),
            "system_prompt_default": SETTINGS_DEFAULTS["system_prompt"],
            "live_sessions": {
                room: bool(session.live_alpha) if session._active else None
                for room, session in sessions.items()
            },
        },
        settings_set=save_runtime_settings,
        on_restart=lambda: _restart_addon(cfg.supervisor_token),
        diag=diag,
        tools=tools,
        pc_rooms=(attention.rooms if attention is not None else None),
        history=history,
        audio_trace=audio_trace,
        audio_analysis=audio_analysis,
        live_eval=live_eval,
        answer_trial=answer_trial,
        diagnostic_status=(
            (lambda: live_eval_service.diagnostic_active(cfg.openai_api_key))
            if live_eval_service is not None
            else None
        ),
        reply_bus=reply_bus,
        reply_token=reply_token,
        live_audio=live_audio,
        # Lock the panel to ingress/loopback when running under HA (Supervisor token
        # present) unless the owner explicitly re-opened LAN access in Settings.
        locked=bool(cfg.supervisor_token) and not cfg.panel_lan_open,
    )
    history_tidy = asyncio.create_task(_tidy_history(history), name="history-tidy")
    from .podview_remake import AnswerRemake

    # The answers saved before »Nye svar«, once and only while nobody talks.
    answer_remake = (
        asyncio.create_task(
            AnswerRemake(
                ha_client,
                cfg.openai_api_key,
                tools.podview_receipts,
                history,
                settings_path.parent / "podview-remade-answers.json",
                busy=lambda: (
                    any(session._active for session in sessions.values())
                    or (answer_trial is not None and answer_trial.running)
                ),
            ).run(),
            name="answer-remake",
        )
        if cfg.openai_api_key and not cfg.settings_source_untrusted
        else None
    )
    lag_monitor = LoopLagMonitor()
    lag_monitor.start()
    runner = await start_web(app)

    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        with contextlib.suppress(NotImplementedError):
            loop.add_signal_handler(sig, stop.set)

    async def _open_rooms() -> None:
        """What waits for Home Assistant. The panel is already served, however slow HA is."""
        # Room names power the model's default speaker (see _build_session): without
        # them every media call fails with HA's "multiple targets".
        # The health probe keeps asking when Speakers is not up yet.
        with contextlib.suppress(Exception):
            await _refresh_room_names(attention)
        if not _ROOM_NAMES:
            _LOG.info("podconnect rooms: none yet")
        await tools.start()  # a Voice PE hears nobody before Chad knows the home's functions
        artifact_kind, artifact_sha = runtime_artifact_identity()
        discovery = tools.discovery_status()
        _LOG.info(
            "startup identity version=%s git_sha=%s artifact=%s:%s engine=gpt-live "
            "prompt=v%s:%s tool_schema=%s mcp_api=%s",
            __version__,
            os.environ.get("PODVOICE_GIT_SHA", "unknown"),
            artifact_kind,
            artifact_sha,
            PROMPT_VERSION,
            hashlib.sha256(SYSTEM_PROMPT_DA.strip().encode()).hexdigest(),
            discovery.get("schema_sha256") or "unavailable",
            discovery.get("api_id") or "unavailable",
        )
        for s in sessions.values():
            await s.start()
        _LOG.info("PodVoice ready — rooms: %s", list(sessions))
        await _probe_loop()

    opening = asyncio.create_task(_open_rooms(), name="open-rooms")
    # Pre-warm the fixed spoken lines in the assistant's voice so the first error is
    # instant AND cached for when the live connection is later down (the whole point of
    # a spoken error). Degrades to a tone if the key/API is unavailable.
    if speech is not None and speech.available and not cfg.settings_source_untrusted:
        from . import constants as _C

        prewarm = asyncio.create_task(
            speech.prewarm(
                [
                    _C.FALLBACK_CONNECTION,
                    _C.FALLBACK_CAPACITY,
                    _C.FALLBACK_TIMEOUT,
                    _C.TIMER_DONE,
                    _C.FALLBACK_HOME_UNREACHABLE,
                    _C.FALLBACK_ACCOUNT,
                ]
            ),
            name="speech-prewarm",
        )
        _LOG.info("pre-warming spoken lines in the assistant's voice")
    if attention is not None:
        probe = asyncio.create_task(_health_probe(cfg, hub, attention), name="health-probe")
    # A fault in opening the rooms ends PodVoice, so the Supervisor starts it again.
    opening.add_done_callback(lambda _: stop.set())
    try:
        await stop.wait()
        if opening.done():
            opening.result()
    finally:
        await lag_monitor.aclose()
        _LOG.info("PodVoice shutting down — restoring music")
        for task in (opening, probe, prewarm, phase_refresh, history_tidy, answer_remake):
            if task is not None:
                task.cancel()
                await asyncio.wait({task})
        if answer_trial is not None:
            await answer_trial.aclose()
        if live_eval_service is not None:
            await live_eval_service.aclose()
        for s in sessions.values():
            await s.aclose()
        await audio_trace.wait_pending(timeout_s=3.0)
        await audio_trace.shutdown(timeout_s=1.0)
        await runner.cleanup()
        await usage.aclose()
        if attention is not None:
            await attention.aclose()
        if ha_client is not None:
            await ha_client.aclose()


async def _tidy_history(history: History) -> None:
    """Keep the saved conversations within their cap, between talks and off the event loop."""
    while True:
        await asyncio.sleep(60)
        if history.tidy_due():
            await asyncio.to_thread(history.tidy)


def main() -> None:
    cfg = load_config()
    _setup_logging(cfg)
    _LOG.info("PodVoice gatekeeper v%s", __version__)
    asyncio.run(run(cfg))


if __name__ == "__main__":
    main()
