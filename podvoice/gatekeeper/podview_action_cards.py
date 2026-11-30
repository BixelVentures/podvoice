"""Svar cards for voice actions: music that started and home devices that changed.

Built only from the accepted tool result (never from the model's words), so the card
shows what the tool reported: the started title, artist and cover, or the device,
its new state and the room. Spoken-only answers and failed actions get no card.
"""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import urlsplit

from .podview_music import _artwork

MUSIC_TOOLS = frozenset({"podview_play_music", "HassMediaSearchAndPlay"})
_STATES = {
    "HassTurnOn": "Tændt",
    "HassTurnOff": "Slukket",
    "HassLightSet": "Justeret",
    "HassClimateSetTemperature": "Indstillet",
    "HassVacuumStart": "Startet",
    "HassVacuumReturnToBase": "Kører hjem",
    "HassVacuumCleanArea": "Rengør",
    "podvoice_start_timer": "Startet",
    "podvoice_cancel_timer": "Stoppet",
}
HOME_TOOLS = frozenset(_STATES)
# The card's domain rides in its one fact id ("home:<domain>"): fact ids survive the
# saved history, whose provenance keeps only its kind.
HOME_DOMAINS = ("light", "robot", "climate", "timer", "device")
_DEVICE = {"light": "Lys", "robot": "Robotstøvsuger", "climate": "Klima", "timer": "Timer"}
_COVER = re.compile(r"https://i\.scdn\.co/image/[a-f0-9]{40}")


def _name(value: object, maximum: int = 80) -> str | None:
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > maximum:
        return None
    if re.search(r"https?://|<[/!a-zA-Z]|[\x00-\x1f]", value):
        return None
    return value.strip()


def _music(result: dict) -> dict | None:
    data = result.get("data")
    if not isinstance(data, dict) or data.get("path") != "podview_room_start":
        return None
    title, artist, room = (
        _name(data.get("title")),
        _name(data.get("artist")),
        _name(data.get("room")),
    )
    if title is None:
        return None
    line = " · ".join(part for part in (title, artist, room) if part)
    raw = data.get("artwork")
    artwork = (
        _artwork(raw) or _artwork(raw, kind="playlist_cover") if isinstance(raw, dict) else None
    )
    url = artwork["url"] if artwork else ""
    if artwork and _COVER.fullmatch(url) and url == "https://i.scdn.co" + urlsplit(url).path:
        return {
            "family": "sourced-image",
            "summary": f"Spiller nu: {title}",
            "image": {
                "url": url,
                "alt": f"Albumomslag til {title}",
                "caption": line[:300],
                "credit": "Spotify",
                "kind": "album_cover",
            },
            "provenance": "tool_result",
        }
    facts = [
        {"id": "music:title", "label": "Nummer", "value": title, "detail": "Startet via PodView"}
    ]
    if artist:
        facts.append({"id": "music:artist", "label": "Kunstner", "value": artist, "detail": title})
    if room:
        facts.append({"id": "music:room", "label": "Rum", "value": room, "detail": "Afspiller"})
    return {
        "family": "fact-card",
        "summary": f"Spiller nu: {title}",
        "facts": facts,
        "provenance": "tool_result",
    }


def _targets(data: Any) -> tuple[list[str], list[str], list[str]]:
    """Entity names, their HA domains and area names from an HA intent result."""
    names: list[str] = []
    domains: list[str] = []
    areas: list[str] = []
    if not isinstance(data, dict):
        return names, domains, areas
    for row in data.get("results", []) if isinstance(data.get("results"), list) else []:
        if isinstance(row, dict):
            nested = _targets(row.get("result", {}).get("data"))
            names += nested[0] or ([row["target"]] if _name(row.get("target")) else [])
            domains += nested[1]
            areas += nested[2]
    inner = data.get("data") if isinstance(data.get("data"), dict) else data
    success = inner.get("success") if isinstance(inner, dict) else None
    for row in success if isinstance(success, list) else []:
        if not isinstance(row, dict) or (name := _name(row.get("name"))) is None:
            continue
        if row.get("type") == "area":
            areas.append(name)
        elif row.get("type") == "entity":
            names.append(name)
            if isinstance(row.get("id"), str) and "." in row["id"]:
                domains.append(row["id"].split(".", 1)[0])
    return names, domains, areas


def _home(tool_name: str, result: dict) -> dict | None:
    names, domains, areas = _targets(result.get("data"))
    names = list(dict.fromkeys(n for n in names if _name(n)))
    areas = list(dict.fromkeys(areas))
    if tool_name.startswith("HassVacuum"):
        domain = "robot"
    elif tool_name == "HassClimateSetTemperature":
        domain = "climate"
    elif tool_name == "HassLightSet":
        domain = "light"
    elif tool_name.startswith("podvoice_"):
        domain = "timer"
    else:
        kinds = {{"vacuum": "robot"}.get(d, d) for d in domains}
        domain = (
            kinds.pop() if len(kinds) == 1 and kinds <= {"light", "robot", "climate"} else "device"
        )
    if not names and not areas and domain not in {"robot", "timer"}:
        return None  # Nothing in the result says what changed: no card.
    if domain == "timer":
        data = result.get("data")
        label = _name(result.get("label")) or (
            _name(data.get("label")) if isinstance(data, dict) else None
        )
        names = [label] if label else []
    base = _DEVICE.get(domain) or (names[0] if len(names) == 1 else "Enheder")
    device = f"{base} · {areas[0]}" if areas else base
    shown = [] if names == [base] else names[:3]
    detail = " og ".join([", ".join(shown[:-1]), shown[-1]]) if len(shown) > 1 else "".join(shown)
    if len(names) > 3:
        detail += f" og {len(names) - 3} flere"
    state = _STATES[tool_name]
    return {
        "family": "fact-card",
        "summary": f"{base} {state.lower()}"[:600],
        "facts": [
            {
                "id": f"home:{domain}",
                "label": device[:80],
                "value": state,
                "detail": (
                    detail or ("Via PodVoice" if domain == "timer" else "Via Home Assistant")
                )[:200],
            }
        ],
        "provenance": "home_result",
    }


def action_card(tool_name: object, result: object) -> dict | None:
    """The card a successful voice action earns, or None (failed, unknown or chit-chat)."""
    if (
        not isinstance(tool_name, str)
        or not isinstance(result, dict)
        or result.get("ok") is not True
    ):
        return None
    try:
        if tool_name in MUSIC_TOOLS:
            return _music(result)
        if tool_name in HOME_TOOLS:
            return _home(tool_name, result)
    except (TypeError, ValueError, KeyError, AttributeError, IndexError):
        return None
    return None
