"""Voice reads the room's queue, adds one song to it, or jumps to one, through the wall's services.

The integration (music_bridge.py) prepares and commits each choice and says what became of it.
»rejected« is its proof that nothing was sent; anything unproven is unknown and never sent again.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from typing import Any

from . import podview_room_player, podview_voice_music, voice_rooms
from .data_result import fitted, missed, refused
from .integration_rules import ServiceError
from .voice_rooms import _variants

NAME = "podview_queue"

DECLARATION = {
    "name": NAME,
    "description": (
        "Musikkøen i et rum. op read læser hvad der kommer; add lægger sangen query sidst i køen "
        "uden at afbryde; play springer til item (id eller titel fra køen). room kun når brugeren "
        "nævner et. Ny musik nu startes med podview_play_music."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "op": {"type": "string", "enum": ["read", "add", "play"]},
            "query": {"type": "string", "minLength": 1, "maxLength": 160},
            "item": {"type": "string", "minLength": 1, "maxLength": 160},
            "room": {"type": "string", "maxLength": 80},
            "from": {"type": "integer", "minimum": 0},
        },
        "required": ["op"],
        "additionalProperties": False,
    },
}
_WHY = {
    "idle": "Der spiller ikke musik i rummet.",
    "no_session": "Der spiller ikke Spotify i rummet lige nu.",
    "session_changed": "Musikken i rummet skiftede undervejs.",
    "radio": "Radioen har ingen kø.",
    "elsewhere": "Musikken spiller i et andet rum.",
    "other_account": "En anden Spotify-konto spiller i rummet.",
    "read_only": "Køen kan ikke ændres lige nu.",
    "queue_changed": "Køen er ændret siden. Læs den igen.",
    "paused": "Musikken blev sat på pause undervejs.",
    "resume_failed": "Musikken kunne ikke genoptages.",
}
# Reasons that may only be the conversation holding the room's sound down.
_HELD = frozenset({"unavailable", "not_prepared", "read_only", "unobserved", "pending"})


def _refused(kind: str, text: str, **extra: Any) -> dict:
    return refused(kind, text, **{"possible_send": False, **extra})


def _rejected(reason: Any) -> dict:
    text = _WHY.get(str(reason), "Køen tog ikke imod det lige nu.")
    return _refused("queue_refused", text + " Intet blev ændret.")


_UNAVAILABLE = _refused("queue_unavailable", "Musikkøen kan ikke læses lige nu.")
_UNKNOWN = _refused(
    "unknown_outcome",
    "Det er ikke bekræftet, om køen blev ændret. Prøv ikke igen automatisk.",
    possible_send=True,
)


def _row(item: dict) -> dict:
    row = {"id": item["id"][:8], "title": item.get("title") or "ukendt titel"}
    if item.get("artist"):
        row["artist"] = item["artist"][:120]
    return row


def _match(items: list[dict], text: str) -> list[dict]:
    wanted = text.strip().casefold()
    exact = [row for row in items if wanted in (row["id"][:8], row["title"].casefold())]
    words = re.findall(r"\w+", wanted)

    def named(row: dict) -> bool:
        folded = f"{row['title']} {row.get('artist') or ''}".casefold()
        return all(any(form in folded for form in _variants(word)) for word in words)

    return exact or [row for row in items if words and named(row)]


async def run(bridge: Any, args: dict, current: Callable[[], bool]) -> dict:
    op, rules = args["op"], bridge.tools.integration_rules
    if op == "add" and not args.get("query"):
        return _refused("missing_detail", "Spørg, hvilken sang der skal i køen.")
    if op == "play" and not args.get("item"):
        return _refused("missing_detail", "Spørg, hvilken sang i køen det skal være.")
    hint = (args.get("room") or "").strip() or None
    target = await podview_voice_music.resolve_target(bridge, hint, current)
    plan = target and target["plan"]
    if not plan:
        if target is not None and hint:
            return {**voice_rooms.unknown_room_error(hint, target["known"]), "possible_send": False}
        return dict(_UNAVAILABLE)
    speaker, scope = plan["speaker"], plan["scope"]
    native = speaker["nativeRoomId"] if speaker is not None else scope["nativeRoomId"]
    own = native == scope["nativeRoomId"]  # The room this conversation holds the sound down in.
    sent = False
    try:
        player = await podview_room_player.entity_id(bridge, plan["account"], native)
        if player is None:
            return dict(_UNAVAILABLE)
        room = {"room": plan["name"]} if plan["name"] else {}
        if op == "add":
            found = await bridge.tools.podview_read("search", plan["account"], args["query"])
            tracks = found.get("data", {}).get("tracks") if found.get("ok") is True else None
            if tracks is None:
                return dict(_UNAVAILABLE)
            if not tracks:
                return _refused("no_results", "Sangen blev ikke fundet.")
            service, song = "music_queue_add", tracks[0]
            data = {"entity_id": player, "uri": song["uri"]}
            told = {"title": song.get("name"), "artist": song.get("artist")}
        else:
            queue = await rules.call("music_queue", {"entity_id": player})
            items, status = queue.get("items") or [], queue.get("status")
            if status not in ("ready", "empty"):
                return _rejected(status) if status in _WHY else dict(_UNAVAILABLE)
            if op == "read":
                rows = [_row(item) for item in items]
                base = {**room, "count": len(rows)}
                return {
                    "ok": True,
                    "data": fitted(base, "next", rows, args.get("from", 0), "more_from"),
                }
            chosen = _match(items, args["item"])
            if len(chosen) != 1:
                rows = [_row(item) for item in chosen or items]
                if chosen:
                    text = "Flere sange passer. Spørg hvilken."
                    return _refused("ambiguous", text, next=rows[:6])
                gone = missed("unknown_song", "Sangen er ikke i køen.", "next", rows)
                return {**gone, "possible_send": False}
            service, told = "music_queue_play", _row(chosen[0])
            data = {"entity_id": player, "option_id": chosen[0]["id"], "uri": chosen[0]["uri"]}
        if own and op == "play":
            await voice_rooms.unduck_for_music_start(plan["room"])
        if not current():
            return _refused("stale", "Samtalen er slut. Intet blev ændret.")
        sent = True
        answer = await rules.call(service, data)
        if (
            own
            and op == "add"
            and answer.get("outcome") == "rejected"
            and answer.get("reason") in _HELD
        ):
            # Proven not sent. The sound this conversation holds down goes free, and it is asked once more.
            sent = False
            await voice_rooms.unduck_for_music_start(plan["room"])
            if not current():
                return _refused("stale", "Samtalen er slut. Intet blev ændret.")
            sent = True
            answer = await rules.call(service, data)
    except (ServiceError, TimeoutError, OSError, ValueError, KeyError, TypeError):
        return dict(_UNKNOWN if sent else _UNAVAILABLE)
    outcome = answer.get("outcome")
    if outcome == "rejected":
        return _rejected(answer.get("reason"))
    if outcome != ("confirmed" if op == "add" else "accepted"):
        return dict(_UNKNOWN)
    return {"ok": True, "data": {**room, "added" if op == "add" else "playing": told}}
