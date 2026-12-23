"""Voice "play X in room Y" through the same native room START as PodView touch.

Voice reaches it through PodView's own ``podview_play_music`` tool (and HA's
``HassMediaSearchAndPlay`` where HA still offers it). HA's generic tool only knows HA media_player names; the
PodView rooms ("Køkkenalrum", "Svend", "Frida") are PodConnect configured
aliases. This owner resolves the spoken room against that catalogue, picks the
exact administrator policy row for it, and starts content through the same
``setup_track``/``execute_track`` (or ``*_context``) and destination proof that a
PodView card uses. Search results are data; the policy row is the only grant.
"""

from __future__ import annotations

import asyncio
import logging
import secrets
from collections.abc import Callable
from typing import Any

from . import (
    podview_room_media,
    podview_room_player,
    podview_speakers,
    voice_profile_start,
    voice_rooms,
)
from .podview_music_control import PROFILE_ERRORS, setup_reason
from .podview_voice_faults import record_voice_event

_LOGGER = logging.getLogger("podvoice.voice_music_start")
_START_ACTIONS = ("play_track", "play_context")
# PodConnect lifts a released duck on its next one-second tick; until then the room's
# start descriptor reads "not ready". The read is passive, so it is retried briefly.
_SETUP_ATTEMPTS = 7
_SETUP_RETRY_S = 0.5
# Keep the entire passive wait bounded even when a Control read itself stalls.
_SETUP_BUDGET_S = 5.0
_POLL_CHANGED = frozenset({"stale_observation", "awaiting_observation"})
_NOT_READY = _POLL_CHANGED | {"unavailable", "unsupported_action", "native_start_unavailable"}
_FAILURE_STAGES = {
    "music_unavailable": "target",
    "target_not_granted": "permission",
    "target_unavailable": "target",
    "music_busy": "busy",
    "stale": "stale",
    "no_results": "search",
    "rejected": "execute",
    "unknown_outcome": "execute",
}


def _scope(bridge: Any) -> tuple[str, dict, list[dict]] | None:
    """The wall's configured room and its music rules, or None when not configured."""
    policy = getattr(bridge.controls, "policy", None)
    if not isinstance(policy, dict):
        return None
    room = policy.get("roomId")
    rules = policy.get("music")
    music = bridge.controls.music
    if (
        not isinstance(room, str)
        or room not in bridge.sessions
        or not isinstance(rules, list)
        or not any(
            isinstance(rule, dict) and set(_START_ACTIONS) & set(rule.get("actions", []))
            for rule in rules
        )
        or getattr(music, "tools", None) is not bridge.tools
        or not getattr(music, "room_start_available", False)
    ):
        return None
    return room, policy, rules


def _room_entity_matches(data: Any, scope: dict, hint: str) -> bool:
    """Control's HA context for the room setup's exact Spotify target names the hint.

    The policy row's targetId is the only room->speaker mapping; HA's entity id,
    name and aliases are language metadata for exactly that target, never a guess.
    """
    folded = hint.strip().casefold()
    for row in data.get("targets", []) if isinstance(data, dict) else []:
        context = row.get("ha_context") if isinstance(row, dict) else None
        if (
            row.get("kind") != "spotify_device"
            or row.get("target_id") != scope["targetId"]
            or not isinstance(context, dict)
        ):
            continue
        names = [context.get("entity_id"), context.get("name"), *context.get("aliases", [])]
        if any(isinstance(name, str) and name.strip().casefold() == folded for name in names):
            return True
    return False


def _room_plan(room: str, scope: dict, rows: list[tuple[dict, dict]]) -> dict:
    """The room's configured default output, named by its configured alias."""
    names = [
        row["name"]
        for _scope, row in rows
        if row["nativeRoomId"] == scope["nativeRoomId"]
        and row["homepodId"] == scope["nativeHomepodId"]
    ]
    return {
        "room": room,
        "account": scope["accountId"],
        "scope": scope,
        "speaker": None,
        "name": voice_rooms.display_name(names[0]) if len(names) == 1 else "",
    }


async def resolve_target(bridge: Any, hint: str | None, current: Callable[[], bool]):
    """None: PodView owns no voice start here. Otherwise {'plan'|None, 'known'}."""
    scoped = _scope(bridge)
    if scoped is None:
        return None
    room, _policy, _rules = scoped
    bindings = podview_room_media.room_bindings(bridge, room)
    if not bindings:
        return None
    if hint is None:
        scope = bindings[0]
        return {
            "known": [],
            "plan": {
                "room": room,
                "account": scope["accountId"],
                "scope": scope,
                "speaker": None,
                "name": "",
            },
        }
    speakers: list[tuple[dict, dict]] = []
    entities: list[dict] = []
    if "targets" in bridge.tools.podview_music_reads():
        for scope in bindings:
            try:
                data = await podview_speakers.read_service(bridge.tools, scope["accountId"])
                if not current():
                    return None
                catalogue = podview_speakers.project(
                    data,
                    boot=bridge.boot_id,
                    room=room,
                    account=scope["accountId"],
                    default_room=scope["nativeRoomId"],
                )
            except Exception:  # A failed passive read is "no names", never a guess.
                continue
            rows = [(scope, row) for row in catalogue["speakers"]]
            speakers.extend(rows)
            if _room_entity_matches(data, scope, hint):
                entities.append(_room_plan(room, scope, rows))
    matched, known = voice_rooms.resolve(hint, [row["name"] for _scope, row in speakers])
    if matched is None and not entities:
        plan = await _room_player_plan(bridge, room, bindings, speakers, hint, current)
        if plan is not None:
            return {"known": known, "plan": plan}
    if matched is None:
        # The room setup's own Spotify target, named by its exact HA media_player or
        # HA name, is this room's speaker: start it like "spil musik" without a room.
        return {"known": known, "plan": entities[0] if len(entities) == 1 else None}
    scope, speaker = next((s, row) for s, row in speakers if row["name"] == matched)
    return {
        "known": known,
        "plan": {
            "room": room,
            "account": scope["accountId"],
            "scope": scope,
            "speaker": speaker,
            "name": voice_rooms.display_name(matched),
        },
    }


async def _room_player_plan(
    bridge: Any,
    room: str,
    bindings: list[dict],
    speakers: list[tuple[dict, dict]],
    hint: str,
    current: Callable[[], bool],
) -> dict | None:
    """The hint is exactly one configured room's PodConnect room media_player.

    Control 0.10.44 publishes one media_player per room (unique_id
    ``<config_entry_id>_room_<room_id>``, the player PodView shows) and deleted the
    per-Spotify-device entities that carried ``ha_context``. The model names that
    room player, so it is matched by the same registry lookup as PodView's player.
    """
    if not hint.casefold().startswith("media_player."):
        return None
    folded = hint.strip().casefold()
    for scope in bindings:
        account = scope["accountId"]
        rows = [row for row_scope, row in speakers if row_scope is scope]
        rooms = [scope["nativeRoomId"]] + [
            row["nativeRoomId"] for row in rows if row["nativeRoomId"] != scope["nativeRoomId"]
        ]
        for native_room in dict.fromkeys(rooms):
            try:
                entity = await podview_room_player.entity_id(bridge, account, native_room)
            except Exception:  # A failed registry read is "no match", never a guess.
                return None
            if not current():
                return None
            if not isinstance(entity, str) or entity.casefold() != folded:
                continue
            if native_room == scope["nativeRoomId"]:
                return _room_plan(room, scope, [(scope, row) for row in rows])
            matches = [row for row in rows if row["nativeRoomId"] == native_room]
            if len(matches) != 1:
                return None
            return {
                "room": room,
                "account": account,
                "scope": scope,
                "speaker": matches[0],
                "name": voice_rooms.display_name(matches[0]["name"]),
            }
    return None


def _fenced(bridge: Any, room: str) -> bool:
    """An unproven earlier MOVE/START keeps every further room effect fenced."""
    return any(key[0] == room for key in bridge._music_move_fence)


def _failure(
    kind: str, text: str, *, possible_send: bool = False, stage: str = "", reason: str = ""
) -> dict:
    stage = stage or _FAILURE_STAGES[kind]
    cause = reason or ("outcome_unknown" if possible_send else kind)
    code = "unavailable" if kind == "music_unavailable" else "rejected"
    if cause == "timeout":
        code = "timeout"
    if possible_send:
        code = "unknown"
    record_voice_event("voice_music_start", code, stage=stage, cause=cause)
    _LOGGER.warning(
        "voice_music_start refused kind=%s stage=%s reason=%s",
        kind,
        stage,
        reason or "none",
    )
    return {
        "ok": False,
        "error_kind": kind,
        "error": text,
        "retry_allowed": False,
        "possible_send": possible_send,
        "physical_result_verified": False,
    }


def _rule(rules: list[dict], account: str, target: str, pair: tuple, action: str) -> dict | None:
    matches = [
        rule
        for rule in rules
        if isinstance(rule, dict)
        and rule.get("accountId") == account
        and rule.get("targetId") == target
        and (rule.get("nativeRoomId"), rule.get("nativeHomepodId")) == pair
        and action in rule.get("actions", [])
    ]
    return matches[0] if len(matches) == 1 else None


def _started(bridge: Any, plan: dict, action: str, choice: dict, path: str) -> dict:
    record_voice_event("voice_music_start", "ok", stage="execute", cause="accepted")
    bridge._music_cache.clear()
    return {
        "ok": True,
        "data": {
            "room": plan["name"] or None,
            "title": choice.get("name"),
            "artist": choice.get("artist"),
            "kind": "playlist" if action == "play_context" else "track",
            "account_id": plan["account"],
            **({"artwork": choice["artwork"]} if isinstance(choice.get("artwork"), dict) else {}),
            "path": path,
            "physical_result_verified": False,
        },
    }


async def _start_after_login(
    bridge: Any,
    room: str,
    plan: dict,
    action: str,
    choice: dict,
    player: voice_profile_start.Player,
    where: str,
    current: Callable[[], bool],
) -> dict:
    """The chosen profile's music through the wall's own start, which logs in first. Sent once."""
    if bridge.music_selection.busy(room) or ("music",) in bridge.controls.busy:
        return _failure("music_busy", "Der er allerede en musikhandling i gang.")
    bridge.controls.busy.add(("music",))
    try:
        outcome, text = await voice_profile_start.play(
            bridge.tools, player.entity, choice["uri"], where, current
        )
    finally:
        bridge.controls.busy.discard(("music",))
    _LOGGER.info("voice_music_start action=%s outcome=%s path=profile", action, outcome)
    if outcome == "accepted":
        started = _started(bridge, plan, action, choice, "podview_profile_start")
        if (note := await voice_profile_start.gave_way(bridge.tools, player, where)) is not None:
            started["data"]["note"] = note
        return started
    if outcome == "stale":
        return _failure("stale", "Musikvalget blev ændret undervejs; intet blev startet.")
    if outcome == "withdrawn":
        # The newer song may be on its way: a conversation must not hold the room again under it.
        return _failure(
            "stale",
            "Musikvalget blev ændret undervejs, så den musik spiller ikke.",
            possible_send=True,
        )
    if outcome == "rejected":
        return _failure("rejected", text)
    return _failure(
        "unknown_outcome",
        f"Jeg ved ikke, om musikken startede i {where}; jeg prøver ikke igen.",
        possible_send=True,
    )


async def start(
    bridge: Any,
    plan: dict,
    query: str,
    media_class: str | None,
    current: Callable[[], bool],
) -> dict:
    scoped = _scope(bridge)
    if scoped is None or scoped[0] != plan["room"]:
        return _failure("music_unavailable", "PodView kan ikke starte musik lige nu.")
    room, policy, rules = scoped
    account = plan["account"]
    scope = podview_room_media.binding(bridge, room, account)
    where = plan["name"] or "rummet"
    if scope is None or _fenced(bridge, room):
        return _failure("music_unavailable", f"PodView kan ikke starte musik i {where} lige nu.")
    speaker = plan["speaker"]
    pair = (
        (speaker["nativeRoomId"], speaker["homepodId"])
        if speaker is not None
        else (scope["nativeRoomId"], scope["nativeHomepodId"])
    )
    tools, facade = bridge.tools, bridge.controls.music
    reads = tools.podview_music_reads()
    wants_playlist = media_class != "track" and bool({"mood", "feeling"} & set(reads))
    actions = ("play_context", "play_track") if wants_playlist else ("play_track",)
    chosen = next(
        (
            (action, rule)
            for action in actions
            if (rule := _rule(rules, account, scope["targetId"], pair, action)) is not None
        ),
        None,
    )
    if chosen is None:
        return _failure(
            "target_not_granted", f"PodView har ikke lov til at starte musik i {where}."
        )
    action, rule = chosen
    if bridge.music_selection.busy(room) or ("music",) in bridge.controls.busy:
        return _failure("music_busy", "Der er allerede en musikhandling i gang.")

    def started_current() -> bool:
        return bool(
            current()
            and bridge.controls.policy is policy
            and bridge.tools is tools
            and bridge.controls.music is facade
            and any(row is rule for row in policy.get("music", []))
            and not _fenced(bridge, room)
            and podview_room_media.binding(bridge, room, account) == scope
        )

    destination = None
    if pair != (scope["nativeRoomId"], scope["nativeHomepodId"]):
        destination = await podview_speakers.start_destination(
            bridge, room, account, speaker["speakerId"], started_current
        )
        if destination is None:
            return _failure("target_unavailable", f"Højttaleren i {where} svarer ikke lige nu.")
    kind = "playlist_search" if action == "play_context" else "search"

    async def search() -> dict:
        try:
            return await tools.podview_read(kind, account, query)
        except Exception as exc:
            return {
                "ok": False,
                "error_kind": "timeout" if isinstance(exc, TimeoutError) else "unavailable",
            }

    found, other_login = await asyncio.gather(
        search(), voice_profile_start.player(bridge, account, pair[0])
    )
    if not started_current():
        return _failure("stale", "Musikvalget blev ændret undervejs; intet blev startet.")
    if found.get("ok") is not True:
        return _failure(
            "music_unavailable",
            "Jeg kunne ikke søge efter musik lige nu.",
            stage="search",
            reason=setup_reason(found.get("error_kind")),
        )
    rows = found.get("data", {}).get("playlists" if kind == "playlist_search" else "tracks")
    if not isinstance(rows, list) or not rows:
        return _failure("no_results", f"Jeg fandt ingen musik for '{query}'.")
    choice = rows[0]
    if destination is None or other_login is not None:
        # The room's own speaker: the conversation ducking it lets go first. PodConnect
        # holds a ducked room, and even the start descriptor reads "not ready" under it
        # (Green 10 Dec 2026: content_read_failed stage=c_output_read reason=not_ready).
        # A change of login is the whole speaker engine's and waits for every held room.
        await voice_rooms.unduck_for_music_start(room)
        if not started_current():
            return _failure("stale", "Musikvalget blev ændret undervejs; intet blev startet.")
    if other_login is not None:
        return await _start_after_login(
            bridge, room, plan, action, choice, other_login, where, started_current
        )
    setup = facade.setup_context if action == "play_context" else facade.setup_track
    # Control takes a playback snapshot on both sides of the descriptor read.
    # A poll between snapshots invalidates only that read, even for another room.
    # Do not retry policy/authority refusals, preparation, or a possible send.
    reason = "unavailable"
    try:
        async with asyncio.timeout(_SETUP_BUDGET_S):
            for attempt in range(_SETUP_ATTEMPTS):
                if attempt:
                    await asyncio.sleep(_SETUP_RETRY_S)
                if not started_current():
                    return _failure(
                        "stale", "Musikvalget blev ændret undervejs; intet blev startet."
                    )
                controls = await setup(account, scope["targetId"], *pair, started_current)
                if controls.get("ok") is True:
                    break
                reason = setup_reason(controls.get("error_kind"))
                if reason not in (_NOT_READY if destination is None else _POLL_CHANGED):
                    break
    except TimeoutError:
        return _failure(
            "music_unavailable",
            f"Højttaleren i {where} svarede ikke i tide.",
            stage="setup",
            reason="timeout",
        )
    if controls.get("ok") is not True or not started_current():
        return _failure(
            "music_unavailable",
            f"PodView kan ikke starte musik i {where} lige nu.",
            stage="setup",
            reason=reason if controls.get("ok") is not True else "stale",
        )
    task = {
        "id": "voice-start:" + secrets.token_hex(16),
        "candidateSetId": None,
        "action": action,
        "account": account,
        "target": scope["targetId"],
        "nativeBinding": pair,
        "destination": destination,
        "destinationRule": rule,
    }
    if bridge.music_selection.busy(room) or ("music",) in bridge.controls.busy:
        return _failure("music_busy", "Der er allerede en musikhandling i gang.")
    bridge.controls.busy.add(("music",))
    trace_ref = secrets.token_hex(8)
    try:
        result = await podview_room_media.execute_selected_destination(
            bridge,
            room,
            task,
            controls["data"],
            choice["uri"],
            rule["maxVolume"],
            started_current,
            trace_ref=trace_ref,
        )
    except Exception:
        # Without a validated receipt a send cannot be ruled out. Never replay it.
        result = {"outcome": "unknown"}
    finally:
        bridge.controls.busy.discard(("music",))
        # The destination proof retains its own task for touch receipts; a voice
        # start has no card, so nothing of it may remain in the selection broker.
        bridge.music_selection.tasks.pop(task["id"], None)
    outcome = result.get("outcome")
    _LOGGER.info(
        "voice_music_start action=%s outcome=%s trace_ref=%s",
        action,
        outcome if outcome in ("accepted", "rejected") else "unknown",
        trace_ref,
    )
    if outcome == "accepted":
        return _started(bridge, plan, action, choice, "podview_room_start")
    if outcome == "rejected":
        code = result.get("error_kind")
        text = f"Musikken kunne ikke startes i {where}."
        return _failure(
            "rejected",
            voice_profile_start.refusal(code, where) if code in PROFILE_ERRORS else text,
        )
    return _failure(
        "unknown_outcome",
        f"Jeg ved ikke, om musikken startede i {where}; jeg prøver ikke igen.",
        possible_send=True,
    )
