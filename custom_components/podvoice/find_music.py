"""Panel services for Find musik B: Spotify search, Stemning/Humør and the add-on's AI picks.

Everything shown is a real Spotify object found through PodConnect's own search services (``search_tracks``,
``search_playlists``) for the one loaded PodConnect account; nothing is invented here. Spotify's Web API (February
2026) caps a search at 10 rows and has removed recommendations, featured and editorial playlists, new releases,
categories and related artists: none of those is used. Search answers are cached per account and query for ten
minutes and top artists for six hours (the account's quota is shared with PodConnect and the add-on), concurrent
equal reads share one call, and a rate limit pauses this module's Spotify reads for two minutes instead of retrying.
PodConnect's own budget is not Spotify's word: a read that came too soon for it waits its few seconds and asks again.

- ``podvoice.music_search``: a free-text search (tracks or playlists) or one Stemning/Humør theme (playlists).
  ``kind: all`` is Find musik's mixed search (a top result, then songs, playlists, albums, artists and podcasts, as
  Spotify's own app shows them): one Spotify search for the five types through HA's ``media_player.search_media`` on
  the account's PodConnect speaker (PodConnect's ``async_search_media``), each row a real Spotify object it can play
  (a track as itself; a playlist, an album, an artist or a podcast show as a context).
- ``podvoice.music_moods``: the Stemning and Humør themes, the add-on's own tables (podview_mood.THEMES and
  podview_feeling.THEMES, kept equal by tests/unit/test_podview_find_music.py). No Spotify call.
- ``podvoice.music_recent``: »Fortsæt med at lytte«: what was listened to as contexts (playlists, albums, artists,
  podcasts), newest first and each once, from PodConnect's ``recent_contexts`` (Spotify's recently played; a play
  without a context is not one).
- ``podvoice.music_top_artists``: the account's short-term top artists (Spotify's last ~4 weeks, PodConnect's
  ``top_artists``), kept six hours (the same read the AI picks name the artists from): they fill »Mest spillet«.
- ``podvoice.music_playlists``: »Jeres playlister«: the account's own or followed playlists (PodConnect's
  ``get_user_playlists``, its first page of 20), kept for fifteen minutes.
- podvoice.music_collection: one page of playlist or album tracks from PodConnect's get_collection_tracks.
  Opening a collection never starts playback. Only the source can advance past hidden entries.
- ``podvoice.music_context``: what the playlist or album a queue comes from is called (PodConnect's ``get_context``),
  and whether its page has songs to show: the page's own first read, so opening it costs no second one. Asked at most
  once per list and profile in fifteen minutes; what was not answered at all, at most every other minute.
- ``podvoice.music_picks``: the AI's shelves. The PodVoice add-on owns the AI (its OpenAI key and the mood selector's
  allowance); it is asked on loopback (``POST /view/api/find-music/picks``, the addon_bridge pattern) for search
  ideas and honest reasons, from the local date and hour, the panel's weather entity and the top artist names. The
  playlists come from PodConnect search here; the moment's shelf (Find musik's first) takes the best few from each
  of its ideas in turn until it has ten different playlists (usually four searches), the others two ideas each. What
  the family already plays comes first within an idea. Each of the moment's rows carries its idea's number, so Hjem
  can show three that differ. A stopped add-on is ``addon_unavailable`` within seconds, and search and moods keep
  working without it.

While Spotify asks us to wait (a rate limit), a read answers with the last answer of the same read that got through,
marked ``stale: "rate_limited"``: the panel keeps its shelves and says so quietly. For picks, one private
24-hour snapshot of the account's playlists also survives a restart. No model inputs or reasons are stored.
An incomplete refresh never replaces it. The panel omits time and weather claims on all stale picks.

Only an active, signed-in Home Assistant user (the panel's kiosk user need not be an admin) may call them.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import re
import time
from collections.abc import Awaitable, Callable
from typing import Any

import voluptuous as vol
from aiohttp import ClientError, ClientTimeout
from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.core import HomeAssistant, ServiceCall, SupportsResponse
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .music_bridge import account_key, lost_login, own_wait, patient, says_whose

DOMAIN = "podvoice"
PODCONNECT = "podconnect"
_LOGGER = logging.getLogger(__name__)

ADDON_PICKS = "http://127.0.0.1:8098/view/api/find-music/picks"
# The add-on's own model budget is 12 s (podview_find_music.py); its answer is waited for.
ADDON_TIMEOUT_S = 15
ADDON_MAX_BYTES = 16384
# Spotify Web API, February 2026: a search returns at most 10 rows.
SEARCH_LIMIT = 10
SEARCH_TTL_S = 600.0
ARTISTS_TTL_S = 6 * 3600.0
# The add-on keeps a plan for three hours; its playlists are kept as long (Spotify's shared quota).
PICKS_TTL_S = 3 * 3600.0
PICKS_MAX_AGE_S = 24 * 3600
RECENT_TTL_S = 900.0
PLAYLISTS_TTL_S = 900.0
PLAYLISTS_LIMIT = 20
COLLECTION_LIMIT = 20
# As long as a list's name is kept (music_context), so its page opens on the read that said it can be opened.
COLLECTION_TTL_S = 900.0
CONTEXT_TTL_S = 900.0
COLLECTION_MAX = 10_000
RECENT_LIMIT = 10
CONTEXT_KINDS = ("playlist", "album", "artist", "show")
PICKS_FAILED_TTL_S = 300.0
RATE_LIMIT_PAUSE_S = 120.0
READ_BUDGET_S = 10
CACHE_ENTRIES = 64
SHELF_ITEMS = 12
QUERIES_PER_SHELF = 2
# Find musik's first shelf: its row scrolls with ten playlists; up to six ideas (the add-on's five and the day
# part's own Stemning query), searched one after the other only until the best few of each fill the row.
MOMENT_ITEMS = 10
MOMENT_QUERIES = 6
MOMENT_PER_IDEA = 3
# The mixed search: the five types Find musik shows, each row at most this many (one Spotify call in all). A podcast
# is its show (PodConnect's room players start it as a context); an episode alone is left out (Spotify's search
# names no show for it).
MIXED_KINDS = ("track", "playlist", "album", "artist", "show")
MIXED_ROWS = 8
# HA's MediaPlayerEntityFeature.SEARCH_MEDIA (2025.5+).
SEARCH_MEDIA_FEATURE = 4194304

_TRACK = re.compile(r"^spotify:track:[A-Za-z0-9]{22}$")
_PLAYLIST = re.compile(r"^spotify:playlist:[A-Za-z0-9]{22}$")
_CONTEXT = re.compile(r"^spotify:(playlist|album|artist|show):[A-Za-z0-9]{22}$")
_MIXED = re.compile(r"^spotify:(track|playlist|album|artist|show):[A-Za-z0-9]{22}$")
# HA's media classes for the mixed search's five types (a show is HA's »podcast«).
_MEDIA_CLASS = {
    "track": "track",
    "playlist": "playlist",
    "album": "album",
    "artist": "artist",
    "show": "podcast",
}
_PLAYED_AT = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$")
_IMAGE = re.compile(
    r"^https://(?:i\.scdn\.co|image-cdn-fa\.spotifycdn\.com|image-cdn-ak\.spotifycdn\.com)"
    r"/image/[A-Za-z0-9_-]{1,128}$"
)

# Stemning: podvoice/gatekeeper/podview_mood.py THEMES; Humør: podview_feeling.py THEMES (title, search query).
THEMES: dict[str, dict[str, tuple[str, str]]] = {
    "mood": {
        "morning_acoustic": ("En rolig morgen", "morning acoustic"),
        "evening_jazz": ("Rolig aften", "evening jazz"),
        "cooking": ("Musik til madlavningen", "cooking"),
        "italian": ("En italiensk aften", "italian dinner"),
        "indie": ("Indie i baggrunden", "indie"),
        "calm": ("En rolig stund", "calm acoustic"),
    },
    "feeling": {
        "jazz_lounge": ("Jazz & lounge", "jazz lounge"),
        "hiphop_rnb": ("Hiphop & R&B", "hip hop r&b"),
        "pop_dance": ("Pop & dance", "dance pop"),
        "relaxed_pop": ("Afslappet pop", "chill pop"),
        "deep_house": ("Deep house", "deep house"),
        "jazz_classics": ("Jazzklassikere", "jazz classics"),
        "lounge": ("Lounge", "lounge music"),
        "nineties_techno": ("90\u2019er-techno", "90s techno"),
        "party": ("Festmusik", "festmusik"),
    },
}
# The old Find musik's own names for the two collections (podview/index.html, its refinement buttons).
GROUP_LABELS = {"mood": "Stemning", "feeling": "Humør"}
THEME_IDS = tuple(theme for group in THEMES.values() for theme in group)
SLOTS = ("moment", "daypart", "artist", "season")
ADDON_ERRORS = {"ai_unavailable", "ai_failed", "ai_spent_today", "ai_spent_month"}


def _query(value: Any) -> str:
    if not isinstance(value, str):
        raise vol.Invalid("query must be text")
    query = " ".join(value.split())
    if not 1 <= len(query) <= 160:
        raise vol.Invalid("query must contain 1 to 160 characters")
    return query


def _query_or_theme(value: dict) -> dict:
    if ("query" in value) == ("theme" in value):
        raise vol.Invalid("give a query or a theme")
    return value


def _collection_offset(value: Any) -> int:
    if type(value) is not int or not 0 <= value < COLLECTION_MAX:
        raise vol.Invalid("invalid collection offset")
    return value


_LIST_URI = vol.All(str, vol.Match(r"^spotify:(playlist|album):[A-Za-z0-9]{22}\Z"))
COLLECTION_SCHEMA = vol.Schema(
    {
        vol.Required("uri"): _LIST_URI,
        vol.Optional("offset", default=0): _collection_offset,
    }
)
CONTEXT_SCHEMA = vol.Schema({vol.Required("uri"): _LIST_URI})
SEARCH_SCHEMA = vol.Schema(
    vol.All(
        vol.Schema(
            {
                vol.Optional("query"): _query,
                vol.Optional("theme"): vol.In(THEME_IDS),
                vol.Optional("kind", default="track"): vol.In(("track", "playlist", "all")),
            }
        ),
        _query_or_theme,
    )
)
MOODS_SCHEMA = vol.Schema({})
RECENT_SCHEMA = vol.Schema({})
PLAYLISTS_SCHEMA = vol.Schema({})
PICKS_SCHEMA = vol.Schema(
    {vol.Optional("weather_entity"): vol.All(str, vol.Match(r"^weather\.[a-z0-9_]{1,200}$"))}
)


class _RateLimited(Exception):
    pass


class _Unavailable(Exception):
    def __init__(self, error: str, *, refused: bool = False, login: dict | None = None) -> None:
        super().__init__(error)
        self.refused = refused
        # What the wall is told; `login` says whose Spotify login has ended.
        self.told = {"error": error, **(login or {})}


def _failed(error: HomeAssistantError, *, refused: bool = False) -> _Unavailable:
    login = lost_login(error)
    if login is not None:
        return _Unavailable("spotify_login_needed", login=login)
    return _Unavailable("podconnect_unavailable", refused=refused)


def podconnect_account(hass: HomeAssistant) -> str | None:
    """The one loaded and active PodConnect account (its search services require it), or None."""
    loaded = [
        entry
        for entry in hass.config_entries.async_entries(PODCONNECT)
        if entry.state is ConfigEntryState.LOADED
        and isinstance(entry.entry_id, str)
        and getattr(getattr(entry, "runtime_data", None), "active", False)
    ]
    return loaded[0].entry_id if len(loaded) == 1 else None


def day_part(hour: int) -> str:
    """The add-on's own day parts (podview_mood.day_part)."""
    if 5 <= hour < 12:
        return "morning"
    if 12 <= hour < 18:
        return "afternoon"
    return "evening" if hour >= 18 else "night"


def _text(value: Any, maximum: int = 256) -> str | None:
    if not isinstance(value, str):
        return None
    text = " ".join(value.split())
    return text if 1 <= len(text) <= maximum else None


def _artwork(value: Any) -> str | None:
    url = value.get("url") if isinstance(value, dict) else None
    return url if isinstance(url, str) and _IMAGE.fullmatch(url) else None


def _music_item(kind: str, row: Any) -> dict:
    name = _text(row.get("name")) if isinstance(row, dict) else None
    uri = row.get("uri") if isinstance(row, dict) else None
    pattern = _TRACK if kind == "track" else _PLAYLIST
    if name is None or not isinstance(uri, str) or pattern.fullmatch(uri) is None:
        raise ValueError("unreadable row")
    return {
        "kind": kind,
        "uri": uri,
        "name": name,
        "byline": _text(row.get("artist"), 512) if kind == "track" else None,
        "artwork": _artwork(row.get("artwork")),
    }


def project_search(kind: str, value: Any, account: str, query: str) -> list[dict]:
    """Closed rows from one PodConnect search envelope (search_tracks.v1 / search_playlists.v1)."""
    track = kind == "track"
    schema = "podconnect.search_tracks.v1" if track else "podconnect.search_playlists.v1"
    rows = value.get("tracks" if track else "playlists") if isinstance(value, dict) else None
    if (
        not isinstance(value, dict)
        or value.get("ok") is not True
        or value.get("schema") != schema
        or value.get("config_entry_id") != account
        or value.get("source") != "spotify_web_api"
        or value.get("query") != query
        or not isinstance(rows, list)
        or len(rows) > SEARCH_LIMIT
    ):
        raise ValueError("unreadable search")
    items: list[dict] = []
    for row in rows:
        item = _music_item(kind, row)
        if not any(prev["uri"] == item["uri"] for prev in items):
            items.append(item)
    return items


def project_collection(value: Any, account: str, uri: str, offset: int) -> dict:
    """Keep Spotify order and repeats. The source cursor counts even the entries it filtered out."""
    if (
        not isinstance(value, dict)
        or value.get("ok") is not True
        or value.get("schema") != "podconnect.collection_tracks.v1"
        or value.get("config_entry_id") != account
        or value.get("source") != "spotify_web_api"
        or value.get("uri") != uri
        or type(value.get("offset")) is not int
        or value.get("offset") != offset
        or type(value.get("limit")) is not int
        or value.get("limit") != COLLECTION_LIMIT
        or "next_offset" not in value
    ):
        raise ValueError("unreadable collection")
    rows, total, next_offset = value.get("tracks"), value.get("total"), value["next_offset"]
    if (
        not isinstance(rows, list)
        or type(total) is not int
        or not offset <= total <= COLLECTION_MAX
    ):
        raise ValueError("unreadable collection")
    end = total if next_offset is None else next_offset
    if (
        type(end) is not int
        or not offset + len(rows) <= end <= offset + COLLECTION_LIMIT
        or (next_offset is not None and not offset < end < total)
    ):
        raise ValueError("unreadable collection cursor")
    return {
        "ok": True,
        "uri": uri,
        "offset": offset,
        "items": [_music_item("track", row) for row in rows],
        "next_offset": next_offset,
        "total": total,
    }


def project_context(value: Any, uri: str) -> dict:
    """The list's own name, maker (an album's; a playlist's is not shown anywhere) and cover."""
    kind = uri.split(":")[1]
    item = value.get("item") if isinstance(value, dict) and value.get("ok") is True else None
    name = _text(item.get("name")) if isinstance(item, dict) else None
    if name is None or item.get("uri") != uri or item.get("type") != kind:
        raise ValueError("unreadable context")
    return {
        "name": name,
        "byline": _text(item.get("byline"), 512) if kind == "album" else None,
        "artwork": _artwork({"url": item.get("image")}),
    }


def project_mixed(value: Any, entity_id: str) -> dict[str, list[dict]]:
    """Closed rows per type from HA's search_media answer of a PodConnect speaker, in Spotify's order.

    PodConnect names a track »Title — Artist, Artist« and gives its album's cover; a context its own name and cover.
    Anything else (an episode, an audiobook, an unreadable row) is left out.
    """
    answer = value.get(entity_id) if isinstance(value, dict) else None
    if answer is not None and not isinstance(answer, dict) and hasattr(answer, "as_dict"):
        answer = answer.as_dict()
    rows = answer.get("result") if isinstance(answer, dict) else None
    if not isinstance(rows, list):
        raise ValueError("unreadable search")
    found: dict[str, list[dict]] = {kind: [] for kind in MIXED_KINDS}
    for row in rows:
        if row is not None and not isinstance(row, dict) and hasattr(row, "as_dict"):
            row = row.as_dict()
        if not isinstance(row, dict):
            continue
        uri, title = row.get("media_content_id"), _text(row.get("title"), 800)
        if not isinstance(uri, str) or _MIXED.fullmatch(uri) is None or title is None:
            continue
        kind = uri.split(":")[1]
        byline = None
        if kind == "track" and " \u2014 " in title:
            title, byline = (part.strip() for part in title.rsplit(" \u2014 ", 1))
        name = _text(title)
        if name is None or len(found[kind]) >= MIXED_ROWS:
            continue
        if any(item["uri"] == uri for item in found[kind]):
            continue
        thumbnail = row.get("thumbnail")
        found[kind].append(
            {
                "kind": kind,
                "uri": uri,
                "name": name,
                "byline": _text(byline, 512) if byline else None,
                "artwork": thumbnail
                if isinstance(thumbnail, str) and _IMAGE.fullmatch(thumbnail)
                else None,
            }
        )
    return found


def top_result(query: str, found: dict[str, list[dict]]) -> dict | None:
    """Spotify's app leads with its best match; the Web API has none, so: the artist, song, album or playlist named
    exactly as searched (in that order, then a podcast), else the first song, else the first of anything."""
    wanted = " ".join(query.split()).casefold()
    for kind in ("artist", "track", "album", "playlist", "show"):
        for item in found[kind]:
            if item["name"].casefold() == wanted:
                return item
    for kind in ("track", "artist", "album", "playlist", "show"):
        if found[kind]:
            return found[kind][0]
    return None


def project_recent(value: Any, account: str) -> list[dict]:
    """Closed rows from PodConnect's recent_contexts.v1: each context once, in PodConnect's order (newest first)."""
    rows = value.get("contexts") if isinstance(value, dict) else None
    if (
        not isinstance(value, dict)
        or value.get("ok") is not True
        or value.get("schema") != "podconnect.recent_contexts.v1"
        or value.get("config_entry_id") != account
        or value.get("source") != "spotify_web_api"
        or not isinstance(rows, list)
        or len(rows) > 12
    ):
        raise ValueError("unreadable recent contexts")
    items: list[dict] = []
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("unreadable row")
        kind, uri, name = row.get("type"), row.get("uri"), _text(row.get("name"))
        if (
            kind not in CONTEXT_KINDS
            or not isinstance(uri, str)
            or _CONTEXT.fullmatch(uri) is None
            or uri.split(":")[1] != kind
            or name is None
        ):
            raise ValueError("unreadable row")
        if any(item["uri"] == uri for item in items):
            continue
        played = row.get("last_played_at")
        # How often it occurs in the recently played window, if PodConnect says so (it does not yet: »Mest
        # spillet« then orders by recency alone).
        count = row.get("play_count")
        extra = {"play_count": count} if type(count) is int and 1 <= count <= 50 else {}
        items.append(
            {
                "kind": kind,
                "uri": uri,
                "name": name,
                "byline": None,
                "artwork": _artwork(row.get("artwork")),
                "played_at": played
                if isinstance(played, str) and _PLAYED_AT.fullmatch(played)
                else None,
                **extra,
            }
        )
    return items[:RECENT_LIMIT]


def project_playlists(value: Any, account: str) -> list[dict]:
    """Closed rows from PodConnect's user_playlists.v1, in Spotify's order (the account's own list)."""
    rows = value.get("playlists") if isinstance(value, dict) else None
    if (
        not isinstance(value, dict)
        or value.get("ok") is not True
        or value.get("schema") != "podconnect.user_playlists.v1"
        or value.get("config_entry_id") != account
        or value.get("source") != "spotify_web_api"
        or not isinstance(rows, list)
        or len(rows) > PLAYLISTS_LIMIT
    ):
        raise ValueError("unreadable playlists")
    items: list[dict] = []
    for row in rows:
        name = _text(row.get("name")) if isinstance(row, dict) else None
        uri = row.get("uri") if isinstance(row, dict) else None
        if name is None or not isinstance(uri, str) or _PLAYLIST.fullmatch(uri) is None:
            raise ValueError("unreadable row")
        if any(item["uri"] == uri for item in items):
            continue
        items.append(
            {
                "kind": "playlist",
                "uri": uri,
                "name": name,
                "byline": None,
                "artwork": _artwork(row.get("artwork")),
            }
        )
    return items


def _earlier_shelf(key: str, title: str, items: list[dict]) -> dict:
    # Theme names remain useful as chips. Moment and artist headings describe private or dated facts.
    title = {"ai_moment": "Tidligere forslag", "ai_artist": "Fra jeres musiksmag"}.get(key, title)
    note = "Fra jeres seneste musikforslag"
    return {"id": key, "title": title, "why": note, "line": note, "items": items}


class FindMusic:
    """One per integration entry: the shared caches and the add-on call."""

    def __init__(
        self, hass: HomeAssistant, *, monotonic: Callable[[], float] = time.monotonic
    ) -> None:
        self.hass = hass
        self.monotonic = monotonic
        self._cache: dict[tuple, tuple[float, Any]] = {}
        self._inflight: dict[tuple, asyncio.Future] = {}
        self._paused_until = 0.0
        self._picks: dict[tuple, tuple[float, dict]] = {}
        # The last answers that got through, kept while HA runs: shown (marked) while Spotify asks us to wait.
        self._last: dict[tuple, Any] = {}
        self._last_picks: dict[str, dict] = {}
        self._picks_store = Store(hass, 1, "podvoice.music_picks", private=True, atomic_writes=True)

    # ---- PodConnect ---------------------------------------------------------------------------------------------

    async def _podconnect(self, service: str, data: dict) -> Any:
        if self.monotonic() < self._paused_until:
            raise _RateLimited(service)
        if not self.hass.services.has_service(PODCONNECT, service):
            raise _Unavailable("podconnect_unavailable")
        try:
            return await patient(
                lambda: self.hass.services.async_call(
                    PODCONNECT, service, data, blocking=True, return_response=True
                ),
                READ_BUDGET_S,
            )
        except TimeoutError as error:
            raise _Unavailable("podconnect_unavailable") from error
        except vol.Invalid as error:
            raise _Unavailable("unreadable") from error
        except HomeAssistantError as error:
            # PodConnect says »rate limited« in its own words; the text is never shown or logged.
            if "rate limit" in str(error).lower():
                self._pause(error)
                raise _RateLimited(service) from error
            # Spotify's own no to this very thing. PodConnect's text is the same for a fault that passes.
            status = getattr(error.__cause__, "status", None)
            raise _failed(error, refused=status in (403, 404)) from error

    def _pause(self, error: Exception) -> None:
        """Spotify itself asks us to wait: that holds for everybody's reads. PodConnect's own budget does not."""
        if own_wait(error) is None:
            self._paused_until = self.monotonic() + RATE_LIMIT_PAUSE_S

    def _key(self, shelf: str, account: str, *rest: Any) -> tuple:
        """Everything kept belongs to the profile it was read for, not to PodConnect's entry."""
        return (shelf, account_key(self.hass, account), *rest)

    async def _cached(
        self,
        account: str,
        key: tuple,
        ttl: float | Callable[[Any], float],
        read: Callable[[], Awaitable[Any]],
    ) -> Any:
        """One read per key and TTL; concurrent equal reads share it; failures are not cached."""
        hit = self._cache.get(key)
        if hit is not None and hit[0] > self.monotonic():
            return hit[1]
        pending = self._inflight.get(key)
        if pending is None:
            pending = asyncio.ensure_future(read())
            self._inflight[key] = pending
            pending.add_done_callback(lambda _done: self._inflight.pop(key, None))
        value = await asyncio.shield(pending)
        if account_key(self.hass, account) != key[1]:
            raise _Unavailable("account_unavailable")  # The profile changed while Spotify answered.
        now = self.monotonic()
        self._cache = {k: v for k, v in self._cache.items() if v[0] > now}
        while len(self._cache) >= CACHE_ENTRIES:
            self._cache.pop(next(iter(self._cache)))
        self._cache[key] = (now + (ttl(value) if callable(ttl) else ttl), value)
        self._last.pop(key, None)
        while len(self._last) >= CACHE_ENTRIES:
            self._last.pop(next(iter(self._last)))
        self._last[key] = value
        return value

    async def search_items(self, account: str, kind: str, query: str) -> list[dict]:
        service = "search_tracks" if kind == "track" else "search_playlists"
        data: dict[str, Any] = {"config_entry_id": account, "query": query, "limit": SEARCH_LIMIT}
        if kind == "playlist":
            data["include_artwork"] = True

        async def read() -> list[dict]:
            response = await self._podconnect(service, data)
            try:
                return project_search(kind, response, account, query)
            except ValueError as error:
                raise _Unavailable("unreadable") from error

        return await self._cached(
            account, self._key("search", account, kind, query.casefold()), SEARCH_TTL_S, read
        )

    def _search_speaker(self, account: str) -> str | None:
        """A speaker of this PodConnect account that searches Spotify (PodConnect's room players do not)."""
        from homeassistant.helpers import entity_registry as er

        registry = er.async_get(self.hass)
        found = []
        for entry in er.async_entries_for_config_entry(registry, account):
            if entry.domain != "media_player" or entry.platform != PODCONNECT:
                continue
            state = self.hass.states.get(entry.entity_id)
            features = state.attributes.get("supported_features") if state is not None else None
            if isinstance(features, int) and features & SEARCH_MEDIA_FEATURE:
                found.append(entry.entity_id)
        return sorted(found)[0] if found else None

    async def mixed_items(self, account: str, query: str) -> dict:
        """One Spotify search for songs, playlists, albums, artists and podcasts (cached like every search)."""

        async def read() -> dict:
            speaker = self._search_speaker(account)
            if speaker is None:
                raise _Unavailable("podconnect_unavailable")
            if self.monotonic() < self._paused_until:
                raise _RateLimited("search_media")
            state = self.hass.states.get(speaker)
            if state is not None and state.state == "unavailable":
                # So it is once the chosen account's login has ended. PodConnect's own search says why, if it can.
                await self.search_items(account, "track", query)
                raise _Unavailable("podconnect_unavailable")
            try:
                response = await patient(
                    lambda: self.hass.services.async_call(
                        "media_player",
                        "search_media",
                        {
                            "entity_id": speaker,
                            "search_query": query,
                            "media_filter_classes": [_MEDIA_CLASS[kind] for kind in MIXED_KINDS],
                        },
                        blocking=True,
                        return_response=True,
                    ),
                    READ_BUDGET_S,
                )
            except TimeoutError as error:
                raise _Unavailable("podconnect_unavailable") from error
            except vol.Invalid as error:
                raise _Unavailable("unreadable") from error
            except HomeAssistantError as error:
                if "rate limit" in str(error).lower() or "429" in str(error):
                    self._pause(error)
                    raise _RateLimited("search_media") from error
                raise _failed(error) from error
            try:
                found = project_mixed(response, speaker)
            except ValueError as error:
                raise _Unavailable("unreadable") from error
            return {
                "top": top_result(query, found),
                **{kind + "s": found[kind] for kind in MIXED_KINDS},
            }

        return await self._cached(
            account, self._key("mixed", account, query.casefold()), SEARCH_TTL_S, read
        )

    async def top_artists(self, account: str) -> list[str]:
        """The account's top artist names (PodConnect top_artists), or none: never a guess."""
        try:
            rows = await self.top_artist_items(account)
        except (_Unavailable, _RateLimited):
            return []
        return [row["name"][:128] for row in rows]

    async def top_artist_items(self, account: str) -> list[dict]:
        """The account's short-term top artists as playable rows (one read per six hours)."""

        async def read() -> list[dict]:
            response = await self._podconnect(
                "top_artists", {"config_entry_id": account, "limit": 5, "time_range": "short_term"}
            )
            rows = response.get("artists") if isinstance(response, dict) else None
            if (
                not isinstance(response, dict)
                or response.get("schema") != "podconnect.top_artists.v1"
                or response.get("config_entry_id") != account
                or not isinstance(rows, list)
            ):
                raise _Unavailable("unreadable")
            items: list[dict] = []
            for row in rows[:5]:
                name = _text(row.get("name"), 128) if isinstance(row, dict) else None
                uri = row.get("uri") if isinstance(row, dict) else None
                if (
                    name is None
                    or not isinstance(uri, str)
                    or not uri.startswith("spotify:artist:")
                ):
                    continue
                if _CONTEXT.fullmatch(uri) is None or any(item["uri"] == uri for item in items):
                    continue
                items.append(
                    {
                        "kind": "artist",
                        "uri": uri,
                        "name": name,
                        "byline": None,
                        "artwork": _artwork(row.get("artwork")),
                    }
                )
            return items

        return await self._cached(account, self._key("artists", account), ARTISTS_TTL_S, read)

    async def artists(self) -> dict:
        """»Mest spillet«'s fill: the short-term top artists, or the last good answer while Spotify waits."""
        account = podconnect_account(self.hass)
        if account is None:
            return {"ok": False, "error": "account_unavailable", "items": []}
        try:
            return {"ok": True, "items": await self.top_artist_items(account)}
        except _RateLimited:
            last = self._last.get(self._key("artists", account))
            if last is not None:
                return {"ok": True, "items": last, "stale": "rate_limited"}
            return {"ok": False, "error": "rate_limited", "items": []}
        except _Unavailable as error:
            return {"ok": False, **error.told, "items": []}

    # ---- Services -----------------------------------------------------------------------------------------------

    async def search(self, data: dict) -> dict:
        theme = data.get("theme")
        if theme is not None:
            group = next(name for name, themes in THEMES.items() if theme in themes)
            kind, query = "playlist", THEMES[group][theme][1]
        else:
            kind, query = data.get("kind", "track"), data["query"]
        base = {"kind": kind, "query": query, **({"theme": theme} if theme else {})}
        account = podconnect_account(self.hass)
        if account is None:
            return {"ok": False, "error": "account_unavailable", **base, "items": []}
        if kind == "all":
            return await self._search_all(account, query, base)
        try:
            items = await self.search_items(account, kind, query)
        except _RateLimited:
            last = self._last.get(self._key("search", account, kind, query.casefold()))
            if last is not None:
                return {"ok": True, **base, "items": last, "stale": "rate_limited"}
            return {"ok": False, "error": "rate_limited", **base, "items": []}
        except _Unavailable as error:
            return {"ok": False, **error.told, **base, "items": []}
        return {"ok": True, **base, "items": items}

    async def _search_all(self, account: str, query: str, base: dict) -> dict:
        empty = {"top": None, **{kind + "s": [] for kind in MIXED_KINDS}}
        try:
            found = await self.mixed_items(account, query)
        except _RateLimited:
            last = self._last.get(self._key("mixed", account, query.casefold()))
            if last is not None:
                return {"ok": True, **base, **last, "stale": "rate_limited"}
            return {"ok": False, "error": "rate_limited", **base, **empty}
        except _Unavailable as error:
            return {"ok": False, **error.told, **base, **empty}
        return {"ok": True, **base, **found}

    async def recent(self) -> dict:
        """»Fortsæt med at lytte«: the recently played contexts, or the last good answer when Spotify fails."""
        account = podconnect_account(self.hass)
        if account is None:
            return {"ok": False, "error": "account_unavailable", "items": []}
        key = self._key("recent", account)

        async def read() -> list[dict]:
            response = await self._podconnect(
                "recent_contexts", {"config_entry_id": account, "limit": RECENT_LIMIT}
            )
            try:
                return project_recent(response, account)
            except ValueError as error:
                raise _Unavailable("unreadable") from error

        try:
            return {"ok": True, "items": await self._cached(account, key, RECENT_TTL_S, read)}
        except _RateLimited:
            last = self._last.get(key)
            if last is not None:
                return {"ok": True, "items": last, "stale": "rate_limited"}
            return {"ok": False, "error": "rate_limited", "items": []}
        except _Unavailable as error:
            return {"ok": False, **error.told, "items": []}

    async def collection(self, uri: str, offset: int) -> dict:
        """One passive, account-scoped page per explicit read. No output or speaker is required."""
        account = podconnect_account(self.hass)
        if account is None:
            return {"ok": False, "error": "account_unavailable", "items": []}
        key = self._key("collection", account, uri, offset)
        try:
            return await self._page(account, uri, offset)
        except _RateLimited:
            last = self._last.get(key)
            if last is not None:
                return {**last, "stale": "rate_limited"}
            return {"ok": False, "error": "rate_limited", "items": []}
        except _Unavailable as error:
            return {"ok": False, **error.told, "items": []}

    async def _page(self, account: str, uri: str, offset: int) -> dict:
        async def read() -> dict:
            response = await self._podconnect(
                "get_collection_tracks",
                {
                    "config_entry_id": account,
                    "uri": uri,
                    "offset": offset,
                    "limit": COLLECTION_LIMIT,
                },
            )
            try:
                return project_collection(response, account, uri, offset)
            except ValueError as error:
                raise _Unavailable("unreadable") from error

        key = self._key("collection", account, uri, offset)
        return await self._cached(account, key, COLLECTION_TTL_S, read)

    async def context(self, uri: str) -> dict:
        """The name of the list a queue comes from, and whether its page can be opened. Each is None while it is not
        known. Only Spotify's own no is an answer that is kept; anything else is asked again, but not soon."""
        account = podconnect_account(self.hass)
        if account is None:
            return {"ok": False, "error": "account_unavailable"}
        if not self.hass.services.has_service(PODCONNECT, "get_context"):
            return {"ok": False, "error": "podconnect_unavailable"}  # An older PodConnect.

        async def read_name() -> dict:
            response = await self._podconnect(
                "get_context", {"config_entry_id": account, "uri": uri}
            )
            try:
                return project_context(response, uri)
            except ValueError as error:
                raise _Unavailable("unreadable") from error

        async def known(key: tuple, answer: Awaitable[dict]) -> tuple[dict | None, bool]:
            """What was read (or was read last), and whether that is an answer."""
            try:
                return await answer, True
            except _RateLimited:
                pass
            except _Unavailable as error:
                if error.refused:
                    return None, True
            return self._last.get(key), False

        async def read() -> dict:
            name_key = self._key("context_name", account, uri)
            page_key = self._key("collection", account, uri, 0)
            (item, named), (page, seen) = await asyncio.gather(
                known(name_key, self._cached(account, name_key, CONTEXT_TTL_S, read_name)),
                known(page_key, self._page(account, uri, 0)),
            )
            can_open = False if seen else None
            if page is not None:
                can_open = bool(page["items"]) or page["next_offset"] is not None
            return {"sure": named and seen, "item": item or {}, "can_open": can_open}

        try:
            found = await self._cached(
                account,
                self._key("context", account, uri),
                lambda value: CONTEXT_TTL_S if value["sure"] else RATE_LIMIT_PAUSE_S,
                read,
            )
        except _Unavailable as error:
            return {"ok": False, **error.told}
        return {
            "ok": True,
            "uri": uri,
            "kind": uri.split(":")[1],
            "name": None,
            "byline": None,
            "artwork": None,
            **found["item"],
            "can_open": found["can_open"],
        }

    async def playlists(self) -> dict:
        """»Jeres playlister«: the account's own or followed playlists, or the last good answer when Spotify waits."""
        account = podconnect_account(self.hass)
        if account is None:
            return {"ok": False, "error": "account_unavailable", "items": []}
        key = self._key("playlists", account)

        async def read() -> list[dict]:
            response = await self._podconnect(
                "get_user_playlists", {"config_entry_id": account, "limit": PLAYLISTS_LIMIT}
            )
            try:
                return project_playlists(response, account)
            except ValueError as error:
                raise _Unavailable("unreadable") from error

        try:
            return {"ok": True, "items": await self._cached(account, key, PLAYLISTS_TTL_S, read)}
        except _RateLimited:
            last = self._last.get(key)
            if last is not None:
                return {"ok": True, "items": last, "stale": "rate_limited"}
            return {"ok": False, "error": "rate_limited", "items": []}
        except _Unavailable as error:
            return {"ok": False, **error.told, "items": []}

    @staticmethod
    def moods() -> dict:
        return {
            "ok": True,
            "groups": [
                {
                    "id": group,
                    "label": GROUP_LABELS[group],
                    "themes": [
                        {"id": key, "title": title} for key, (title, _query) in themes.items()
                    ],
                }
                for group, themes in THEMES.items()
            ],
        }

    def _weather(self, entity_id: str | None) -> dict | None:
        state = self.hass.states.get(entity_id) if entity_id else None
        if state is None or state.state in ("unknown", "unavailable"):
            return None
        temperature = state.attributes.get("temperature")
        if (
            isinstance(temperature, bool)
            or not isinstance(temperature, int | float)
            or not math.isfinite(temperature)
            or not -80 <= temperature <= 80
        ):
            temperature = None
        return {"condition": state.state[:40], "temperature": temperature}

    async def _ask_addon(self, facts: dict) -> dict:
        """One loopback call to the add-on; never raises, never retries."""
        session = async_get_clientsession(self.hass)
        try:
            async with session.post(
                ADDON_PICKS,
                json=facts,
                headers={"X-PodView-Request": "1"},
                allow_redirects=False,
                timeout=ClientTimeout(total=ADDON_TIMEOUT_S),
            ) as response:
                if response.content_type != "application/json":
                    return {"ok": False, "error": "addon_unavailable"}
                body = bytearray()
                async for chunk in response.content.iter_chunked(8192):
                    body.extend(chunk)
                    if len(body) > ADDON_MAX_BYTES:
                        return {"ok": False, "error": "unreadable"}
                payload = json.loads(body)
                status = response.status
        except (ClientError, TimeoutError, ValueError):
            return {"ok": False, "error": "addon_unavailable"}
        if not isinstance(payload, dict):
            return {"ok": False, "error": "unreadable"}
        if status != 200 or payload.get("ok") is not True:
            error = payload.get("error")
            if status == 200 and isinstance(error, str) and error in ADDON_ERRORS:
                return {"ok": False, "error": error}
            return {"ok": False, "error": "addon_unavailable" if status >= 500 else "addon_refused"}
        return payload

    @staticmethod
    def _plan(payload: dict) -> list[dict] | None:
        shelves = payload.get("shelves")
        if payload.get("schema") != "podview.find_music_picks.v1" or not isinstance(shelves, list):
            return None
        plan = []
        for shelf in shelves[: len(SLOTS)]:
            if not isinstance(shelf, dict):
                return None
            title, why = _text(shelf.get("title"), 48), _text(shelf.get("why"), 200)
            # The short line under the title (»Regnvejr og mandag eftermiddag«); an older add-on has only »why«.
            line = _text(shelf.get("line"), 80) or why
            queries = shelf.get("queries")
            if (
                shelf.get("slot") not in SLOTS
                or title is None
                or why is None
                or not isinstance(queries, list)
            ):
                return None
            wanted = MOMENT_QUERIES if shelf["slot"] == "moment" else QUERIES_PER_SHELF
            clean = [query for query in (_text(q, 60) for q in queries[:wanted]) if query]
            if not clean or any(row["slot"] == shelf["slot"] for row in plan):
                return None
            plan.append(
                {
                    "slot": shelf["slot"],
                    "title": title,
                    "why": why,
                    "line": line,
                    "queries": clean,
                }
            )
        return plan

    @staticmethod
    def _distinct(found: list[list[dict]], used: set[str], limit: int) -> list[dict]:
        """Each playlist once on the page, and one name once on a shelf (Spotify has many »Rainy Jazz«)."""
        items: list[dict] = []
        names: set[str] = set()
        for item in (row for rows in found for row in rows):
            name = item["name"].casefold()
            if item["uri"] in used or name in names or len(items) >= limit:
                continue
            names.add(name)
            items.append(item)
        return items

    @classmethod
    def _mixed_ideas(cls, found: list[list[dict]], limit: int) -> list[dict]:
        """The best few of every idea in turn, so the row never shows one idea's near-copies side by side.

        Only a plan with too few ideas to fill the row takes more than MOMENT_PER_IDEA from one of them.
        """
        ideas: list[list[dict]] = []
        used: set[str] = set()
        names: set[str] = set()
        for number, rows in enumerate(found):
            fresh = [row for row in rows if row["name"].casefold() not in names]
            ideas.append([{**row, "idea": number} for row in cls._distinct([fresh], used, limit)])
            used.update(row["uri"] for row in ideas[-1])
            names.update(row["name"].casefold() for row in ideas[-1])
        turns = [
            [idea[turn] for idea in ideas if turn < len(idea)]
            for turn in range(max(map(len, ideas), default=0))
        ]
        return [item for turn in turns for item in turn][:limit]

    def _played_first(self, account: str, rows: list[dict], artists: list[str]) -> list[dict]:
        """Within one idea: what the family has played or saved, then lists named after an artist they hear a lot.

        Only answers this module already holds are used: no Spotify read is made for the order.
        """
        known = {
            item["uri"]
            for kind in ("recent", "playlists")
            for item in self._last.get((kind, account), [])
        }
        favourites = [f" {name.casefold()} " for name in artists]

        def rank(row: dict) -> int:
            if row["uri"] in known:
                return 0
            words = f" {row['name'].casefold()} "
            return 1 if any(artist in words for artist in favourites) else 2

        return sorted(rows, key=rank)

    async def _remember_picks(self, account: str, shelves: list[dict]) -> None:
        # One snapshot, no listening history, model facts, queries or reasons.
        rows = {}
        for shelf in shelves:
            key = shelf["id"]
            rows[key] = {
                "items": [
                    {
                        field: item[field]
                        for field in ("uri", "name", "artwork", "idea")
                        if field in item
                    }
                    for item in shelf["items"]
                ]
            }
            if key in ("ai_daypart", "ai_season"):
                rows[key]["title"] = shelf["title"]
        snapshot = {"account": account, "saved": int(time.time()), "rows": rows}
        self._last_picks[account] = snapshot
        try:
            await self._picks_store.async_save(snapshot)
        except (HomeAssistantError, OSError):
            _LOGGER.warning("Find musik could not save the latest suggestions")

    async def _previous_picks(self, account: str) -> list[dict]:
        snapshot = self._last_picks.get(account)
        if snapshot is None:
            try:
                snapshot = await self._picks_store.async_load()
            except (HomeAssistantError, OSError):
                _LOGGER.warning("Find musik could not load earlier suggestions")
                return []
        if not isinstance(snapshot, dict) or snapshot.get("account") != account:
            return []
        saved, rows = snapshot.get("saved"), snapshot.get("rows")
        if type(saved) is not int or not 0 <= time.time() - saved < PICKS_MAX_AGE_S:
            return []
        if not isinstance(rows, dict) or "ai_moment" not in rows:
            return []
        shelves = []
        for key, row in rows.items():
            if key not in {"ai_" + slot for slot in SLOTS} or not isinstance(row, dict):
                return []
            items = row.get("items")
            if not isinstance(items, list) or not 1 <= len(items) <= SHELF_ITEMS:
                return []
            try:
                playlists = [
                    _music_item("playlist", {**item, "artwork": {"url": item.get("artwork")}})
                    for item in items
                    if isinstance(item, dict)
                ]
            except ValueError:
                return []
            if len(playlists) != len(items):
                return []
            for playlist, item in zip(playlists, items, strict=True):
                if type(item.get("idea")) is int and 0 <= item["idea"] < MOMENT_QUERIES:
                    playlist["idea"] = item["idea"]
            title = _text(row.get("title"), 48) or "Tidligere forslag"
            shelves.append(_earlier_shelf(key, title, playlists))
        self._last_picks[account] = snapshot
        return shelves

    async def picks(self, weather_entity: str | None) -> dict:
        account = podconnect_account(self.hass)
        if account is None:
            return {"ok": False, "error": "account_unavailable", "shelves": []}
        now = dt_util.now()
        today = now.date().isoformat()
        whose = account_key(self.hass, account)
        key = (whose, today, day_part(now.hour), weather_entity)
        cached = self._picks.get(key)
        if cached is not None and cached[0] > self.monotonic():
            return cached[1]
        self._picks = {k: v for k, v in self._picks.items() if v[0] > self.monotonic()}
        shelves = []

        async def fallback(error: str, **login: str) -> dict:
            reason = "rate_limited" if error == "rate_limited" else "ai_failed"
            previous = await self._previous_picks(whose)
            if previous or shelves:
                kept = previous or [
                    _earlier_shelf(s["id"], s["title"], s["items"]) for s in shelves
                ]
                result = {"ok": True, "shelves": kept, "stale": reason}
            else:
                result = {"ok": False, "error": error, **login, "shelves": []}
            # Never extend a Spotify pause or keep a failed plan for the full three hours.
            until = (
                self._paused_until
                if reason == "rate_limited"
                else self.monotonic() + PICKS_FAILED_TTL_S
            )
            if previous:
                remaining = self._last_picks[whose]["saved"] + PICKS_MAX_AGE_S - time.time()
                until = min(until, self.monotonic() + remaining)
            self._picks[key] = (until, result)
            return result

        if self.monotonic() < self._paused_until:
            return await fallback("rate_limited")
        facts = {
            "date": today,
            "hour": now.hour,
            "weather": self._weather(weather_entity),
            "artists": await self.top_artists(account),
            # The add-on keeps one plan per day part, and per profile when the home has more than one.
            **({"account": whose} if whose != account else {}),
        }
        if self.monotonic() < self._paused_until:
            return await fallback("rate_limited")
        answer = await self._ask_addon(facts)
        if answer.get("ok") is not True:
            return await fallback(answer["error"])
        plan = self._plan(answer)
        if not plan:
            return await fallback("unreadable")

        failure = None

        async def lookup(query: str) -> list[dict]:
            nonlocal failure
            try:
                return await self.search_items(account, "playlist", query)
            except _RateLimited:
                failure = {"error": "rate_limited"}
            except _Unavailable as error:
                failure = failure or error.told
            return []

        used: set[str] = set()
        for shelf in plan:
            moment = shelf["slot"] == "moment"
            limit = MOMENT_ITEMS if moment else SHELF_ITEMS
            if moment:
                found = []
                for query in shelf["queries"]:
                    rows = await lookup(query)
                    found.append(self._played_first(account, rows, facts["artists"]))
                    best = [row for idea in found for row in idea[:MOMENT_PER_IDEA]]
                    if failure or len(self._distinct([best], used, limit)) >= limit:
                        break
                items = self._mixed_ideas(found, limit)
            else:
                found = await asyncio.gather(*(lookup(query) for query in shelf["queries"]))
                items = self._distinct(found, used, limit)
            used.update(item["uri"] for item in items)
            if items:
                shelves.append(
                    {
                        "id": "ai_" + shelf["slot"],
                        "title": shelf["title"],
                        "why": shelf["why"],
                        "line": shelf["line"],
                        "items": items,
                    }
                )
            if failure:
                return await fallback(**failure)
        filled = {s["id"] for s in shelves}
        if len(filled) != len(plan) or "ai_moment" not in filled:
            return await fallback("ai_failed")
        if len(filled) < len(SLOTS):
            previous = await self._previous_picks(whose)
            if any(s["id"] not in filled for s in previous):
                return await fallback("ai_failed")
        if account_key(self.hass, account) != whose:
            return {"ok": False, "error": "account_unavailable", "shelves": []}
        result = {"ok": True, "shelves": shelves}
        await self._remember_picks(whose, shelves)
        self._picks[key] = (self.monotonic() + PICKS_TTL_S, result)
        return result


async def async_setup_services(hass: HomeAssistant, entry: ConfigEntry) -> list[str]:
    """Register this module's services; return their names so unload removes them."""
    owner = FindMusic(hass)

    async def signed_in(call: ServiceCall) -> None:
        # The panel's user (a non-admin kiosk user is fine); never an anonymous call.
        user_id = call.context.user_id
        user = await hass.auth.async_get_user(user_id) if user_id else None
        if user is None or not user.is_active:
            raise Unauthorized(context=call.context)

    async def search(call: ServiceCall) -> dict:
        await signed_in(call)
        return await owner.search(dict(call.data))

    async def moods(call: ServiceCall) -> dict:
        await signed_in(call)
        return owner.moods()

    async def recent(call: ServiceCall) -> dict:
        await signed_in(call)
        return await owner.recent()

    async def collection(call: ServiceCall) -> dict:
        await signed_in(call)
        return await owner.collection(call.data["uri"], call.data["offset"])

    async def context(call: ServiceCall) -> dict:
        await signed_in(call)
        return await owner.context(call.data["uri"])

    async def playlists(call: ServiceCall) -> dict:
        await signed_in(call)
        return await owner.playlists()

    async def top_artists(call: ServiceCall) -> dict:
        await signed_in(call)
        return await owner.artists()

    async def picks(call: ServiceCall) -> dict:
        await signed_in(call)
        result = await owner.picks(call.data.get("weather_entity"))
        if not result["ok"]:
            # The code only; never facts, queries or the add-on's answer.
            _LOGGER.debug("Find musik AI picks unavailable: %s", result["error"])
        return result

    services = (
        ("music_search", says_whose(hass, search), SEARCH_SCHEMA),
        ("music_moods", moods, MOODS_SCHEMA),
        ("music_picks", says_whose(hass, picks), PICKS_SCHEMA),
        ("music_recent", says_whose(hass, recent), RECENT_SCHEMA),
        ("music_playlists", says_whose(hass, playlists), PLAYLISTS_SCHEMA),
        ("music_collection", says_whose(hass, collection), COLLECTION_SCHEMA),
        ("music_context", says_whose(hass, context), CONTEXT_SCHEMA),
        ("music_top_artists", says_whose(hass, top_artists), PLAYLISTS_SCHEMA),
    )
    for name, handler, schema in services:
        hass.services.async_register(
            DOMAIN, name, handler, schema=schema, supports_response=SupportsResponse.ONLY
        )
    return [name for name, _, _ in services]
