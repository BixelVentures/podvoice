"""Chad's music start when the chosen Spotify profile is not the one the speaker is logged in as.

PodConnect refuses the prepared room start then (``profile_changed``): only the room player's own
``media_player.play_media``, the start a tap on the wall uses, changes login first. PodConnect says whose
login the speaker has in ``podconnect_profiles`` on every room player; a home with one account has no such
attribute. The room player's start is also the one that plays on Standard when the chosen person hears music
elsewhere (``gives_way``). The start is sent once and never again, whatever the answer is.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any, NamedTuple

from . import podview_room_player

# The read runs beside the search. Without an answer the start is the ordinary one, which PodConnect
# refuses itself if the profile does differ.
_READ_S = 3.0
# Two looks at whether the person listens elsewhere, the login (30 s), the room and the song.
BUDGET_S = 60.0
# Home Assistant's own no, before the player heard of it.
_NOT_RUN = frozenset({"not_found", "invalid_format", "unauthorized"})
_TEXTS = {
    "profile_changed": "Spotify-profilen blev skiftet imens.",
    "profile_unconfirmed": "Spotify svarede ikke på, om profilen er i brug et andet sted.",
    "profile_login_failed": "Højttaleren kunne ikke skifte til den valgte Spotify-profil.",
    "other_account_playing": "En anden Spotify-konto spiller på højttaleren.",
    "room_action_not_allowed": "Familiens højttalerregler tillader det ikke.",
    "spotify_paused": "Spotify holder en pause. Prøv igen om lidt.",
    "spotify_unreachable": "Spotify svarer ikke lige nu.",
    "spotify_login_needed": "Profilen skal logge ind på Spotify igen i Home Assistant.",
    "speaker_not_on_spotify": "Spotify kan ikke se højttaleren lige nu.",
    "speaker_unreachable": "Højttaleren svarer ikke.",
    "speaker_not_ready": "Højttaleren er ikke klar.",
}


class Player(NamedTuple):
    """The room player the start goes through, and the chosen profile it is for."""

    entity: str
    profile: str
    name: str


def refusal(code: object, where: str, name: str = "") -> str:
    """Why nothing was started, in words for the person who asked."""
    return f"{_why(code, where, name)} Intet blev startet."


def _why(code: object, where: str, name: str) -> str:
    if code == "profile_plays_elsewhere":
        whose = f"{name or 'Den valgte profil'} hører musik et andet sted."
        # An older PodConnect calls the Standard account »Huset« whatever its name is.
        return "Standardkontoen hører musik et andet sted." if name == "Huset" else whose
    return _TEXTS.get(str(code), f"Musikken kunne ikke startes i {where}.")


def _other_login(value: Any) -> bool:
    """The chosen profile is not the speaker's, or may have to give way, on a speaker that can change login."""
    if not isinstance(value, dict) or not isinstance(value.get("chosen"), str):
        return False
    rows = value.get("profiles")
    return (
        "playing" in value
        and (value["playing"] != value["chosen"] or value.get("gives_way") is True)
        and isinstance(rows, list)
        and not any(
            isinstance(row, dict)
            and row.get("home") is False
            and row.get("state") == "needs_update"
            for row in rows
        )
    )


async def _profiles(tools: Any, entity: str) -> Any:
    row = await podview_room_player._state(tools, entity)
    attributes = row.get("attributes") if row else None
    return attributes.get("podconnect_profiles") if isinstance(attributes, dict) else None


async def player(bridge: Any, account: str, native_room: str) -> Player | None:
    """The room's player when its start needs another login first; None is the ordinary start."""
    tools = bridge.tools
    if tools.home_event_connect is None or not podview_room_player.available(tools):
        return None
    try:
        async with asyncio.timeout(_READ_S):
            entity = await podview_room_player.entity_id(bridge, account, native_room)
            value: Any = await _profiles(tools, entity) if entity else None
    except Exception:
        return None
    if not entity or not _other_login(value):
        return None
    chosen = value["chosen"]
    row = next((r for r in value["profiles"] if isinstance(r, dict) and r.get("id") == chosen), {})
    return Player(entity, chosen, str(row.get("name") or "")[:64])


async def gave_way(tools: Any, asked: Player, where: str) -> str | None:
    """Why the music that just started plays on another profile (Standard) than the one it was for, in words;
    None: it does not, or that is not known."""
    try:
        async with asyncio.timeout(_READ_S):
            value = await _profiles(tools, asked.entity)
    except Exception:
        return None
    if not isinstance(value, dict) or value.get("playing") in (None, asked.profile):
        return None
    if value.get("reason") not in ("profile_plays_elsewhere", "profile_unconfirmed"):
        return None
    rows = value.get("profiles")
    standard = isinstance(rows, list) and any(
        isinstance(r, dict) and r.get("id") == value["playing"] and r.get("home") is True
        for r in rows
    )
    plays = "standardkontoen" if standard else "en anden Spotify-profil"
    return f"{_why(value['reason'], where, asked.name)} Musikken spiller på {plays} i stedet."


async def play(
    tools: Any, entity: str, uri: str, where: str, current: Callable[[], bool]
) -> tuple[str, str]:
    """»accepted«, »stale«, »withdrawn« by a newer press, »rejected« with its reason, or »unknown«. Home
    Assistant finishes a sent call."""
    sent = False
    try:
        async with asyncio.timeout(BUDGET_S), tools.home_event_connect() as socket:
            if (await socket.receive_json()).get("type") != "auth_required":
                return "rejected", refusal(None, where)
            await socket.send_json({"type": "auth", "access_token": tools._token})
            if (await socket.receive_json()).get("type") != "auth_ok":
                return "rejected", refusal(None, where)
            if not current():
                return "stale", ""
            sent = True
            await socket.send_json(
                {
                    "id": 1,
                    "type": "call_service",
                    "domain": "media_player",
                    "service": "play_media",
                    "target": {"entity_id": entity},
                    "service_data": {
                        "media_content_id": uri,
                        "media_content_type": (
                            "playlist" if uri.startswith("spotify:playlist:") else "music"
                        ),
                        # Without it PodConnect answers yes also when a newer press took the start back.
                        # An older PodConnect does not know it, and answers as before.
                        "extra": {"tell_withdrawn": True},
                    },
                }
            )
            answer = await socket.receive_json()
    except Exception:  # No socket text, token or name reaches a log or the model.
        return ("unknown", "") if sent else ("rejected", refusal(None, where))
    if answer.get("id") != 1 or answer.get("type") != "result":
        return "unknown", ""
    if answer.get("success") is True:
        return "accepted", ""
    error = answer.get("error")
    error = error if isinstance(error, dict) else {}
    key, said = error.get("translation_key"), error.get("translation_placeholders")
    said = said if isinstance(said, dict) else {}
    # PodConnect says itself whether something may have happened. The family's rules say nothing about
    # it: they stop a start before anything is sent. An error without a reason proves nothing.
    ours = bool(key) and error.get("translation_domain") == "podconnect"
    if ours and key == "superseded":
        return "withdrawn", ""
    if said.get("outcome", "nothing_happened") != "nothing_happened" or not (
        ours or error.get("code") in _NOT_RUN
    ):
        return "unknown", ""
    name = said.get("name")
    return "rejected", refusal(key, where, name[:64] if isinstance(name, str) else "")
