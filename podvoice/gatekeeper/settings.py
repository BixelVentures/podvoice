"""Panel-managed settings, persisted to the add-on's own /data (not options.json).

Everything except the OpenAI API key lives here and is edited in the sidebar
panel's Settings page — keeping the HA add-on Configuration tab down to a single
field (the key). The key stays an add-on option because HA's masked secret field
is the right place for it.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import pathlib
import sys
import tempfile

from . import constants as C
from .device_control import validate_entities
from .prompt import SYSTEM_PROMPT_DA
from .provider_budget import MAX_LOCAL_TOKEN_LIMIT
from .wake_words import DEFAULT_WAKE_WORD, WAKE_WORDS, load_wake_word

_LOG = logging.getLogger("podvoice.settings")

SETTINGS_PATH = pathlib.Path("/data/podvoice.json")


def _resolve(path: pathlib.Path | None) -> pathlib.Path:
    """Resolve the settings file: explicit arg > PODVOICE_SETTINGS env > default.

    Reading the module global at call time keeps it monkeypatch-friendly in tests.
    """
    if path is not None:
        return path
    env = os.environ.get("PODVOICE_SETTINGS")
    return pathlib.Path(env) if env else SETTINGS_PATH


# This schema retains the documented read-only migration projection: any saved
# file with an older (or missing) version gets its TUNING_KEYS dropped, so values saved
# under old defaults (watchdog 800ms, lounge 0s, near_field noise…) can't keep overriding
# retuned defaults forever. Identity settings (keys, rooms, prompts) are kept.
# v3: the OpenAI-only overhaul — drops saved gemini_*/provider knobs (now unknown keys)
# and resets openai_model so the then-current default actually lands.
# v6: drops a saved speaker_path again — 1.11.0 shipped "auto", which wedged the puck.
# v7: reset saved mic/noise tuning to ch1 without AGC and firmware gain 4.
# v8: quality-first shared ASR baseline. Reset the saved mini model; Voice PE already
# has XMOS noise suppression, so do not apply a second provider filter to that source.
# v9: the first two-boundary physical trace measured gain 4 at only RMS 79.5 / 8.85%
# peak with zero clipping at the owner's real desk. Restore gain 16 (+12 dB over
# that capture, still leaving roughly 9 dB peak headroom).
# v10: two gain-16 traces proved usable audio but server_vad split a natural follow-up
# into an empty micro-turn plus the real question.  OpenAI's semantic VAD is designed
# to wait for semantic completion; auto eagerness keeps the latency/continuity balance.
# v11: the binding four-second physical follow-up window must also land on an upgraded
# installation. Only idle_timeout_s is reset for a v10 file; all other proven tuning
# survives this targeted lifecycle migration.
SETTINGS_VERSION = 11

# sha256 of RETIRED default system prompts. A saved prompt matching one of these is
# just a persisted copy of an old default (the panel saves every field on Save) —
# drop it on load so the CURRENT default applies. A genuinely customized prompt
# never matches and is always kept.
LEGACY_PROMPT_HASHES = frozenset(
    {
        # v17: bound wait-between-steps to unfinished requests; preserve custom prompts.
        "99a72e2a62a40787c3549147045abcd596876cf3de96d652e08f9c4e1dbeb67f",
        # v16: finite action sequences; preserve genuinely customized prompts.
        "5303c6a88fb56ed7631243b40cdce0f6bfb0d09870df64a9b91c91a92cd3280d",
        # v15: shared music-close policy; preserve genuinely customized prompts.
        "9f18bc2bdeafd28b30c5d6022adcf152975dce7cbcd920d2c5cc03d0331056c9",
        # v14: quiet acknowledgement uses the existing silent wait, preserving custom prompts.
        "0df6f944c580d1380ea8159480595d88be55a2114e66ad1c01d946e3d49b24b9",
        # v13: relevant bounded data; never replace a customized prompt.
        "52f7bd861395f56f4ade37d17147ec087efcff71812ef9e3216f3c16f7f16526",
        # v12: add weather failure fallback while preserving custom prompts.
        "39996a1d72e77a4c074332a2d31519674cff36ec2ede84e2e88bc0c8548a6bff",
        # v11: preserve the service receipt source, without changing custom prompts.
        "d9fcace7b724edde099aa706839f07a2e6eb560e3505d0d7189f7c9f3da3b1da",
        # v10: clarify accepted start versus physical completion, without changing custom prompts.
        "265cc6c2220c212ddcc9d902c124c702da40411137a734532b4a5ed4b5c34a6c",
        # v9: stock prompt receives model-selected silent interruption.
        "08403d40be0f4d1bac6f36438928de8329bec35d02b6673b23a9b1fbddaa4481",
        # v8: saved stock prompt must receive semantic task completion.
        "10fd196068e204abcef635aca12bf34c7d74a3a0df79109328536e439f960cd0",
        # 1.13.59 default: direct connected Spotify music access.
        "5320c5569570b35ad41570d0ffc1038830b418dde384ed815c3cd0ff752a4d5b",
        # pre-MCP default (referenced list_home/list_services/home_call) — retired 0.91
        "38e4311b176b5f3696516e36c5d3c38ee4b23294f84753860c01e7a03991619b",
        "0f96cf58ee764eb07fb0d98618ce592e17fea22d92bc1b44fff8d3b79f964ae4",
        "93e0a784292b139f0af3e2ab514295c229f32ca08a0360f6719a84a7a8e656c5",
        "fbdfefcea1f6da605e9db71121a3b3eb129f88f490263831ac74fb05ad0bf238",
        "110b997af4109665dca58344c421d43096c220d4a4bd2e817794d988a5ad2051",
        "15190f65641d422d3ce1406c4aefafc7943d8e24ffbfd281183b4fad50324559",
        "362dd769128e25955d51c99388f97746fbade4ed848063c7c736870d98792253",
        "3c00a2f3527c4da041dfac3186589adb36efaee1cc03a40f9cc0d0b607c871c0",
        "48fb7e5e8aa9bf09d0af0dd835ae845034a54137d06e605bb096ef61e8b92d8c",
        "502f06d06e168bcca2fdb24267cc1b92bcf11e05822afdf5701dd22e68361559",
        "6a011af37bff0706624c9fb2172b60e32c2b840c3b7a619238acce2a89f12c7c",
        "a666b92c790f220210c648e82f248e9167c8ff54e1f4f60ff3a8263312c76371",
        "ab05b51319d2e3ee41b87170017b944c25e79bc983cc419e3c51dd1137cea3cb",
        "b477a58004a5404e5ec43808d2848628db8bae492e0657e89ab425171a3a5291",
        "bf688e5ce5fc74b9828b4d92473a3b832f823501b502b220ad78c08cd165123c",
        "c4225cd129121611a8a02b29c7fca3289d55bcc5edc612eb3a3a448b41b12f7a",
        "ce4450bcdddc7dabb0adb74fad2231f2f071e993f61957d3a1a1cdca71ad2fff",
        "dec42bbffe405fa6ce80758409300764843d6a8c7ad00b6c3d637ea90437e540",
        "f9ca666875134a52804ee2275f81ca17c8bfcd96278c973c83f574096274841d",
        # 1.11.1 default — retired after the live "AGF spille" -> unrelated weather
        # failure added the ambiguity/tool-result relevance contract.
        "cd3a5a2d12ae7e971a09ad1ad233138fd5d19fcf8e200c8a8d970b51f4463bb0",
        # 1.12.0 default — retired after the panel history proved the same ASR
        # family ("AGF spille" heard as "give spil") needs an explicit prompt
        # contract, not a deterministic tool bypass.
        "9ee6d67e7275b36a146ba86ffc5b061aba8fe6bc18c7b308c896df173228adf9",
        # 1.12.6 default — retired when weather/home/music were made explicitly
        # HA-first instead of merely "relevant tools".
        "65e1d425feebfef3e2b57071608b38aea8e18ebf03715bb24499c0d88ce01fef",
        # 1.12.20 default — retired when measured room latency showed that spoken
        # "Det tjekker jeg" serialized the tool behind filler. 1.12.21 starts tools
        # immediately and uses the thinking LED as non-blocking progress feedback.
        "d7d4d5276377e8156cbd1eca4ce732b8a6c327fbf0648cc6562ec550e158dfed",
        # 1.13.12 default — retired for Prompt V2. The old 1,749-word prompt had
        # overlapping ambiguity, tool-routing and result rules. A panel save persists
        # the default verbatim, so its hash must be migrated or it shadows V2 forever.
        "914647bba21528f2a124900a76e72341d04ed20482641e899d270440f5562857",
        # 1.13.15 Prompt V3 — retired when its same-response continue contract was
        # disproved by the live Talk preflight. A saved default must pick up V4.
        "da41f449566176f11b9b3cc492deaa0ab04f4d9c0ff16254781782af81faa644",
        # 1.13.16-1.13.22 Prompt V4 — retired after the physical trace showed that
        # forcing every direct answer through continue_conversation and a second
        # response could distort a correctly heard question and falsely end follow-up.
        "84ff3a0cb9234681ecefacc868248b9f326687b6249fbee3e5ee4baf0227a74e",
        # 1.13.26 Prompt V5 — retired only to add the server-owned approve_action
        # protocol. An untouched panel-saved V5 must not shadow the tested V6
        # declaration/prompt contract, while genuinely custom prompts still survive.
        "a94586b75ef6e91affe0e6c8ba29e000ebf2d5ac0741a101d6f4ab3fb0b3ff34",
        # 1.13.13/1.13.14 Prompt V2 — this exact old default survived in the owner's
        # /data because it was saved from the panel. V4 is V2 plus the mandatory
        # per-turn continue/end/wait decision contract; an exact V2 copy is not a
        # user customization and must not shadow that lifecycle fix forever.
        "f34e99761e98b86f7aa740ba201a6fd80188ac5e7a127abb30a509aeea6f9017",
        # 1.13.41 Prompt V6 — retired when the repeated lifecycle instructions were
        # reduced to one semantic close rule. Follow-ups remain in the same context;
        # terminal output may now be one short farewell or no audio.
        "8c85a3d0e500eec5f0d829ab7bbfa1ce1b7be5a6fc11ea8095f7e3e049d425a4",
    }
)

# The tunable knobs that the version bump resets. Everything NOT here survives a reset.
TUNING_KEYS: frozenset[str] = frozenset(
    {
        "duck_level",
        "lounge_level",
        "lounge_window_s",
        "heartbeat_ms",
        "watchdog_ms",
        "vad_threshold",
        "openai_model",
        "turn_preset",
        # v4: full_duplex is GATED (ARKITEKTUR matrix-C). A `true` saved back in the
        # 0.68 experiments survived every migration and silently disabled the echo
        # shield on 0.92+ (self-interrupting puck, broken audio, 2026-08-06). Any
        # saved value is dropped on upgrade — it can only be turned on deliberately,
        # after the gate. Same for a stale semantic_vad turn from that era.
        "full_duplex",
        "openai_turn",
        "openai_threshold",
        "openai_prefix_ms",
        "openai_silence_ms",
        "openai_eagerness",
        "openai_noise",
        "mic_channel",
        "mic_gain",
        # v5 dropped a saved speaker_path so the self-detecting "auto" could land; v6
        # drops it AGAIN, because "auto" turned out to wedge the device (see DEFAULTS)
        # and a settings file written under 1.11.0 still carries it.
        "speaker_path",
        "idle_timeout_s",
        "max_session_min",
    }
)

# Panel-editable fields and their defaults. The OpenAI API key is intentionally
# NOT here (it's the one add-on option).
DEFAULTS: dict = {
    "openai_backend_tpm": 0,  # confirmed project ceiling; zero uses local fallback
    "openai_backend_tpm_model": "",
    "openai_backend_tpm_key_id": "",
    "live_alpha": True,  # compatibility key: GPT-Live is the only production provider
    # Operator calibration for this experimental native boundary; 0 stays inactive.
    # Alpha ON alone cannot fabricate a measured guard or enable this candidate.
    "live_closing_guard_ms": 0,
    "live_closing_guard_ref": "",
    "extended_device_control": False,
    "new_answers": False,  # »Nye svar«: the wall's new visual answers (podview_board.py)
    "device_control_entities": [],
    "wake_word": DEFAULT_WAKE_WORD,
    "settings_version": SETTINGS_VERSION,
    "full_duplex": False,  # half-duplex (continued conversation) is the shipped mode; True is
    # the experimental open-mic duplex opt-in (Phase 1.4 test matrix gates promotion)
    "system_prompt": SYSTEM_PROMPT_DA,  # who the assistant is + what it can do (editable)
    "openai_model": "gpt-realtime-2.1",
    "openai_voice": "marin",
    "force_mini": False,  # cost guard: clamp EVERY session (rooms + Talk) to the mini model
    # Turn detection: a preset, or "custom" driven by the raw knobs below.
    # conservative = server_vad tuned hard-to-interrupt (residual echo past the XMOS AEC
    # must not read as barge-in); responsive = semantic_vad, easiest to interrupt.
    "turn_preset": "responsive",  # conservative|responsive|custom
    "openai_turn": "semantic_vad",  # custom: server_vad|semantic_vad|none
    "openai_threshold": 0.5,  # custom, server_vad only
    "openai_prefix_ms": 300,  # custom, server_vad only
    "openai_silence_ms": 500,  # custom, server_vad only
    "openai_eagerness": "auto",  # custom, semantic_vad: auto|low|medium|high
    "openai_noise": "off",  # Voice PE only: XMOS ch1 already has NS; Talk overrides far_field
    # Microphone tuning, re-asserted on EVERY device connect. The firmware's own
    # defaults are only a starting point: a live tweak that lives in RAM is lost the
    # moment the puck reboots, and nobody notices until transcription quietly gets
    # worse again. These are the source of truth.
    "mic_channel": 1,  # 1 = AEC/NS without AGC, 0 = the full processed channel
    "mic_gain": 16,  # physically measured desk baseline; re-asserted on every connect
    "idle_timeout_s": 4,  # close the conversation after this much user silence (owner-tunable 3+)
    "max_session_min": 15,  # hard ceiling on one conversation (cost control)
    "engine": "thin",  # canonical one-session PodVoice lifecycle
    # the model owns the conversation — turn-taking, barge-in, idle — via server VAD)
    "reply_streaming": False,  # stream the reply FLAC as it's generated (kills the pre-reply
    # silence) — experimental until verified on the device; buffered is the safe default
    # One response path. The retired direct experiment depended on a stock-VA run.
    "speaker_path": "announce",
    "record_talks": False,  # sound from every Voice PE talk; on only while hunting a fault
    "panel_lan_open": False,  # False = panel/API only via HA Ingress (the sidebar). True
    # re-opens direct LAN access to :8098 (unauthenticated — you're on your own)
    "podconnect_base_url": "http://homeassistant.local:8099",
    "podconnect_token": "",
    "podconnect_radio_token": "",
    "voicepe_noise_psk": "",
    # HA MCP server (home control). Empty url = the Supervisor proxy default
    # (http://supervisor/core/api/mcp with the add-on's own token). Which entities
    # the assistant may touch is governed by HA: Settings -> Voice assistants.
    "ha_mcp_url": "",
    "ha_mcp_token": "",
    "rooms": [],  # list of {"voicepe_host": str, "room": str}
    "duck_level": C.DUCK_LEVEL,
    # Written by every Save since the default became faint music: a 0 saved beside it is the
    # owner's own silence, a 0 without it is only a copy of the old default.
    "duck_level_faint": True,
    "lounge_level": C.LOUNGE_LEVEL,
    "lounge_window_s": C.LOUNGE_WINDOW_S,
    "heartbeat_ms": C.HEARTBEAT_MS,
    "watchdog_ms": C.WATCHDOG_MS,
    "vad_threshold": C.VAD_THRESHOLD,
}


def _unique_object(pairs: list[tuple[str, object]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Settingsfilen har gentagne felter; gendan den tidligere fil.")
        result[key] = value
    return result


def _reject_constant(value: str) -> None:
    raise ValueError("Settingsfilen indeholder et ugyldigt tal; gendan den tidligere fil.")


def _finite_float(value) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("Settingsfilen indeholder et ugyldigt tal; gendan den tidligere fil.")
    return number


def _read_source(src: pathlib.Path) -> tuple[dict, bytes | None]:
    try:
        raw = src.read_bytes()
    except FileNotFoundError:
        return {}, None
    try:
        saved = json.loads(
            raw.decode("utf-8"),
            object_pairs_hook=_unique_object,
            parse_constant=_reject_constant,
            parse_float=_finite_float,
        )
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise ValueError("Settingsfilen kan ikke læses; gendan den tidligere fil.") from exc
    if not isinstance(saved, dict):
        raise ValueError("Settingsfilen skal indeholde et objekt; gendan den tidligere fil.")
    version = saved.get("settings_version", 1)
    if type(version) is not int or not 1 <= version <= SETTINGS_VERSION:
        raise ValueError(
            "Settingsfilens version understøttes ikke; brug den tilsvarende version eller gendan filen."
        )
    return saved, raw


def validate_rooms(value: object) -> list[dict]:
    """Validate complete identities before admitting any room owner or Save."""
    if not isinstance(value, list):
        raise ValueError("rooms: expected a list")
    hosts: set[str] = set()
    rooms: set[str] = set()
    for row in value:
        if not isinstance(row, dict) or any(
            not isinstance(row.get(key), str) or not row[key].strip()
            for key in ("voicepe_host", "room")
        ):
            raise ValueError("Rum: hver række skal have en Voice PE-adresse og et rum som tekst.")
        if "voicepe_noise_psk" in row and not isinstance(row["voicepe_noise_psk"], str):
            raise ValueError("Rum: krypteringsnøglen skal være tekst.")
        host, room = row["voicepe_host"].strip().casefold(), row["room"].strip()
        if host in hosts or room in rooms:
            raise ValueError("Rum: hver Voice PE-adresse og hvert rum må kun forekomme én gang.")
        hosts.add(host)
        rooms.add(room)
    return value


def _project_settings(saved: dict) -> dict:
    """Project the existing ≤9/v10 migration policy without writing the source."""
    data = dict(DEFAULTS)
    saved = dict(saved)
    saved_version = int(saved.get("settings_version") or 1)
    if saved_version < SETTINGS_VERSION:
        migration_keys = frozenset({"idle_timeout_s"}) if saved_version == 10 else TUNING_KEYS
        stale = sorted(k for k in saved if k in migration_keys)
        if stale:
            _LOG.info(
                "settings v%s -> v%s: resetting stale tuning to defaults: %s",
                saved.get("settings_version") or 1,
                SETTINGS_VERSION,
                ", ".join(stale),
            )
        saved = {k: v for k, v in saved.items() if k not in migration_keys}
        saved["settings_version"] = SETTINGS_VERSION
    sp = saved.get("system_prompt")
    # A saved prompt that still teaches the RETIRED REST tools (list_home /
    # list_services / home_call) is stale by construction: those tools were
    # deleted with the MCP switch, so the model is being told to call things
    # that do not exist (the 0.88 class — prompt promises, toolset can't).
    # Hash-matching only catches untouched defaults; this catches edited ones.
    if isinstance(sp, str) and any(
        dead in sp for dead in ("list_home", "list_services", "home_call")
    ):
        _LOG.warning(
            "saved system_prompt names RETIRED tools (list_home/list_services/"
            "home_call) — dropping it and using the current default"
        )
        saved.pop("system_prompt", None)
        sp = None
    if isinstance(sp, str):
        import hashlib

        if hashlib.sha256(sp.strip().encode()).hexdigest() in LEGACY_PROMPT_HASHES:
            saved.pop("system_prompt", None)  # stale copy of an old default
    if "duck_level_faint" not in saved and str(saved.get("duck_level")) == "0":
        saved.pop("duck_level")  # stale copy of an old default (Save writes every field)
    data.update({k: v for k, v in saved.items() if k in DEFAULTS})
    # Architecture invariants, not user preferences. Old settings cannot resurrect a
    # second engine, the stock-VA-dependent direct speaker experiment, or the parked
    # full-duplex puck path. Talk opts into browser duplex in its own adapter wiring;
    # this persisted value is exclusively the physical Voice PE configuration.
    data["engine"] = "thin"
    data["wake_word"] = load_wake_word(data.get("wake_word"))
    data["speaker_path"] = "announce"
    data["full_duplex"] = False
    # Read-only migration to the single provider. Keep the old schema and all other
    # saved values for image rollback; the first Save also backs up exact source bytes.
    # No tuning/version reset accompanies this product-selection migration.
    data["live_alpha"] = True
    for key, template in DEFAULTS.items():
        if isinstance(template, float):
            try:
                number = float(data[key])
            except (TypeError, ValueError):
                continue  # preserve Config's existing fallback for nonnumeric saved strings
            except OverflowError:
                raise ValueError(
                    "Settingsfilen indeholder et ugyldigt tal; gendan den tidligere fil."
                ) from None
            _finite_float(number)
    return data


def load_settings(path: pathlib.Path | None = None, *, require_existing: bool = False) -> dict:
    """Read-only projection; faults preserve the source and keep the panel available."""
    src = _resolve(path)
    try:
        saved, raw = _read_source(src)
        if require_existing and raw is None:
            raise ValueError("Settingsfilen mangler; gendan den tidligere fil.")
        data = _project_settings(saved)
    except (OSError, ValueError) as exc:
        _LOG.warning("settings unavailable: %s", type(exc).__name__)
        data = _project_settings({})
        data["settings_error"] = (
            str(exc)
            if isinstance(exc, ValueError)
            else "Settingsfilen kan ikke læses; kontrollér filadgang eller gendan den tidligere fil."
        )
        data["settings_source_untrusted"] = True
        return data
    try:
        validate_rooms(data["rooms"])
    except ValueError as exc:
        # Keep the rejected rows visible for correction; Config/diagnostics admit none.
        data["settings_error"] = str(exc)
    return data


# Secret-valued settings: masked on read (panel GET), and a masked value coming BACK
# on save is ignored so a round-tripped form can't overwrite the real secret.
SECRET_SETTINGS = frozenset(
    {"podconnect_token", "podconnect_radio_token", "voicepe_noise_psk", "ha_mcp_token"}
)
SECRET_MASK = "********"


def masked(settings: dict) -> dict:
    """Copy with secret values replaced by the mask (empty stays empty)."""
    out = dict(settings)
    out.pop("openai_backend_tpm_model", None)
    out.pop("openai_backend_tpm_key_id", None)
    for k in SECRET_SETTINGS:
        if out.get(k):
            out[k] = SECRET_MASK
    return out


def local_backend_limit(settings: dict, api_key: str, model: str) -> int:
    """A saved project ceiling applies only to the exact server-bound key/model."""
    tokens = settings.get("openai_backend_tpm")
    expected = hashlib.sha256(api_key.encode() + b"\0" + model.encode()).hexdigest()
    if (
        api_key
        and type(tokens) is int
        and 0 < tokens <= MAX_LOCAL_TOKEN_LIMIT
        and settings.get("openai_backend_tpm_model") == model
        and settings.get("openai_backend_tpm_key_id") == expected
    ):
        return tokens
    return 0


def _coerce(key: str, value, template) -> object:
    """Coerce ``value`` to the DEFAULTS type for ``key``; raise ValueError if it can't.

    Persisting an unvalidated value used to crash-loop the whole add-on at next boot
    (int("loud") in config loading) — one bad panel POST bricked the assistant."""
    if key == "openai_backend_tpm":
        if type(value) is not int or not 0 <= value <= MAX_LOCAL_TOKEN_LIMIT:
            raise ValueError("OpenAI-kapacitet: skriv et gyldigt helt tal på mindst 0.")
        return value
    if key in {"openai_backend_tpm_model", "openai_backend_tpm_key_id"}:
        if not isinstance(value, str) or len(value) > 128:
            raise ValueError("Ugyldig gemt OpenAI-kapacitet.")
        return value
    if key == "device_control_entities":
        return list(validate_entities(value))
    if key == "live_closing_guard_ms":
        if type(value) is not int or not 0 <= value < 2000:
            raise ValueError("live_closing_guard_ms: expected integer milliseconds from 0 to 1999")
        return value
    if key == "live_closing_guard_ref":
        if not isinstance(value, str) or len(value) > 512:
            raise ValueError(
                "live_closing_guard_ref: expected bounded artifact and measurement reference"
            )
        return value
    if key == "wake_word" and (not isinstance(value, str) or value not in WAKE_WORDS):
        raise ValueError(
            "wake_word: vælg Okay Nabu, Hey Jarvis, Hey Mycroft, Hey Chat eller Hey Chat + Hey Jarvis"
        )
    if isinstance(template, bool):
        if isinstance(value, bool):
            return value
        raise ValueError(f"{key}: expected true/false")
    if isinstance(template, int) and not isinstance(template, bool):
        try:
            return int(value)
        except (TypeError, ValueError, OverflowError):
            raise ValueError(f"{key}: expected a number") from None
    if isinstance(template, float):
        try:
            return _finite_float(value)
        except (TypeError, ValueError, OverflowError):
            raise ValueError(f"{key}: expected a finite number") from None
    if isinstance(template, str):
        if isinstance(value, str):
            return value
        raise ValueError(f"{key}: expected text")
    if isinstance(template, list):
        if not isinstance(value, list):
            raise ValueError(f"{key}: expected a list")
        if key == "rooms":
            return validate_rooms(value)
        return value
    return value


def save_settings(
    values: dict, path: pathlib.Path | None = None, *, provider_api_key: str = ""
) -> dict:
    """Validate + merge ``values`` (only known keys) into the saved settings and persist.

    Raises ValueError (with a human-readable message for the panel) instead of ever
    persisting a value the boot path can't parse. Masked secrets are skipped."""
    src = _resolve(path)
    saved, previous = _read_source(src)  # strict refusal before any migration/write
    data = _project_settings(saved)
    for k, v in values.items():
        if k not in DEFAULTS or k in {"openai_backend_tpm_model", "openai_backend_tpm_key_id"}:
            continue
        if k in SECRET_SETTINGS and v == SECRET_MASK:
            continue  # round-tripped mask — keep the stored secret
        if k == "settings_version" and (type(v) is not int or v != SETTINGS_VERSION):
            raise ValueError("settings_version: versionen administreres af PodVoice")
        data[k] = _coerce(k, v, DEFAULTS[k])
    if "openai_backend_tpm" in values:
        if data["openai_backend_tpm"] > 0:
            if not provider_api_key:
                raise ValueError("OpenAI API-nøgle mangler; kapaciteten blev ikke gemt.")
            model = "gpt-6-sol"
            if (
                saved.get("openai_backend_tpm_key_id")
                and data["openai_backend_tpm"] == saved.get("openai_backend_tpm")
                and not local_backend_limit(saved, provider_api_key, model)
            ):
                raise ValueError(
                    "OpenAI-nøglen er ændret. Gem 0 før du bekræfter kapaciteten igen."
                )
            data["openai_backend_tpm_model"] = model
            data["openai_backend_tpm_key_id"] = hashlib.sha256(
                provider_api_key.encode() + b"\0" + model.encode()
            ).hexdigest()
        else:
            data["openai_backend_tpm_model"] = ""
            data["openai_backend_tpm_key_id"] = ""
    data["engine"] = "thin"
    data["speaker_path"] = "announce"
    data["full_duplex"] = False
    data["live_alpha"] = True  # stale clients cannot reactivate the retired provider
    if data["settings_version"] != SETTINGS_VERSION:
        raise ValueError("settings_version: versionen administreres af PodVoice")
    data = {k: _coerce(k, v, DEFAULTS[k]) for k, v in data.items()}
    serialized = json.dumps(data, indent=2, allow_nan=False)  # before any backup or write
    src.parent.mkdir(parents=True, exist_ok=True)
    if previous is not None:
        _atomic_write(src.with_name(src.name + ".bak"), previous)
    _atomic_write(src, serialized)
    _LOG.info("settings saved to %s", src)
    return data


def _atomic_write(destination: pathlib.Path, contents: str | bytes) -> None:
    """Same-directory replace; .bak contains exact pre-Save bytes for 2.0.5 rollback."""
    fd, name = tempfile.mkstemp(prefix=f".{destination.name}.", dir=destination.parent)
    temporary = pathlib.Path(name)
    try:
        os.close(fd)
        if isinstance(contents, bytes):
            temporary.write_bytes(contents)
        else:
            temporary.write_text(contents, encoding="utf-8")
        with temporary.open("rb") as handle:
            os.fsync(handle.fileno())
        os.replace(temporary, destination)
    finally:
        active_error = sys.exception()
        try:
            temporary.unlink(missing_ok=True)
        except OSError as cleanup_error:
            if active_error is None:
                raise
            active_error.add_note(
                f"Settings temporary cleanup failed: {type(cleanup_error).__name__}"
            )
