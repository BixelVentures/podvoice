"""Panel services for music: a room's queue, moving music between rooms, and radio.

PodConnect Control owns the HomePod players, their queue and every move; this module only finds the PodConnect
room behind a panel's media_player (HA's entity registry: unique_id ``<config_entry_id>_room_<room_id>``), keeps
the rules the PodVoice add-on kept for these flows, and hands each tap to PodConnect exactly once:

- Another Spotify login playing in a room (``podconnect_account: other``) is shown, never controlled: its queue is
  not offered and its music is never moved.
- A queue choice is read again right before it is sent; a row that changed under the finger chooses nothing.
- An outcome PodConnect does not confirm is ``unknown`` and is never sent again.

Radio runs in PodConnect Speakers (its /api/radio routes, guarded by Speakers' radio token). The integration reaches
it at the Speakers URL PodConnect Control is configured with, using the token from the Speakers add-on's own options
(through the Supervisor). Unreachable or unconfigured radio is answered as such, never guessed.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import secrets
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any, TypeVar
from weakref import WeakKeyDictionary

import voluptuous as vol
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    State,
    SupportsResponse,
    callback,
)
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.helpers import entity_registry as er

DOMAIN = "podvoice"
PODCONNECT = "podconnect"
# PodConnect's mark on a family member's Spotify profile: it belongs to the home with this entry id and has no rooms.
_PROFILE_OF = "home_entry_id"
_LOGGER = logging.getLogger(__name__)

QUEUE_ACTION = "play_queue_occurrence"
QUEUE_ADD_ACTION = "enqueue_track"
QUEUE_PURPOSE = "queue_occurrence_v1"
ACTIVE = frozenset({"playing", "paused", "buffering"})
STATIONS = (
    ("p1", "P1"),
    ("p3", "P3"),
    ("p4-ostjylland", "P4 Østjylland"),
    ("p6-beat", "P6 Beat"),
    ("p8-jazz", "P8 Jazz"),
)
RADIO_ACTIONS = ("start", "stop", "move", "volume")
_OPTION = re.compile(r"^[a-f0-9]{24}$")
_TRACK = re.compile(r"^spotify:track:[A-Za-z0-9]{22}$")
_ENTITY = vol.All(str, vol.Match(r"^media_player\.[a-z0-9_]{1,200}$"))
_READ_BUDGET = 10
# PodConnect answers a profile change within 30 s: a conversation may finish first, then Spotify's login.
_CHOOSE_BUDGET = 33
_SEND_BUDGET = 15
_MAX_RADIO_BYTES = 32768


@dataclass(frozen=True)
class Room:
    """One PodConnect room as HA knows it."""

    entity_id: str
    config_entry_id: str
    room_id: str
    state: State | None

    @property
    def account(self) -> str:
        value = self.state.attributes.get("podconnect_account") if self.state else None
        return value if value in ("own", "other") else "unknown"

    @property
    def source(self) -> str | None:
        value = self.state.attributes.get("podconnect_source") if self.state else None
        return value if value in ("spotify", "radio") else None

    @property
    def active(self) -> bool:
        return self.state is not None and self.state.state in ACTIVE


def room_of(hass: HomeAssistant, entity_id: str) -> Room | None:
    """The PodConnect room behind a media_player, from the entity registry only."""
    entry = er.async_get(hass).async_get(entity_id)
    if (
        entry is None
        or entry.platform != PODCONNECT
        or entry.disabled_by is not None
        or not entry.config_entry_id
        or not isinstance(entry.unique_id, str)
    ):
        return None
    prefix = f"{entry.config_entry_id}_room_"
    if not entry.unique_id.startswith(prefix) or len(entry.unique_id) == len(prefix):
        return None
    room_id = entry.unique_id[len(prefix) :]
    return Room(entity_id, entry.config_entry_id, room_id, hass.states.get(entity_id))


def entity_for_room(hass: HomeAssistant, room_id: str) -> str | None:
    """The media_player of a PodConnect room (radio's targets are rooms)."""
    registry = er.async_get(hass)
    matches = [
        entry.entity_id
        for entry in list(registry.entities.values())
        if entry.platform == PODCONNECT
        and entry.domain == "media_player"
        and entry.disabled_by is None
        and entry.config_entry_id
        and entry.unique_id == f"{entry.config_entry_id}_room_{room_id}"
    ]
    return matches[0] if len(matches) == 1 else None


def account_key(hass: HomeAssistant, entry_id: str | None = None) -> str | None:
    """Whose Spotify lists PodConnect answers with now: an opaque key, never a name.

    PodConnect's entry (`entry_id`, else the active one) stays when the wall changes profile, so everything kept
    from one person's Spotify is kept under this key. Without profiles it is the entry's own id.
    """
    for entry in hass.config_entries.async_entries(PODCONNECT):
        data = getattr(entry, "runtime_data", None)
        if entry.entry_id == entry_id or (entry_id is None and getattr(data, "active", False)):
            key = getattr(data, "account_key", None)
            return key if isinstance(key, str) and key else entry.entry_id
    return entry_id


def _home(hass: HomeAssistant) -> str | None:
    """PodConnect's own loaded entry: the first account, which has the rooms. Added ones only keep a login."""
    for entry in hass.config_entries.async_entries(PODCONNECT):
        if getattr(getattr(entry, "runtime_data", None), "active", False):
            return entry.entry_id
    return None


def says_whose(hass: HomeAssistant, handler):
    """A list service whose answer carries the profile it was read for (`account`; absent is the first account).

    An answer that arrives after the profile changed is refused: the panel never keeps it under the new one.
    """

    async def answered(call: ServiceCall) -> dict:
        whose = account_key(hass)
        reply = await handler(call)
        if account_key(hass) != whose:
            empty = {key: [] for key, value in reply.items() if isinstance(value, list)}
            return {"ok": False, "error": "account_unavailable", **empty}
        return reply if whose == _home(hass) else {**reply, "account": whose}

    return answered


async def music_choose_profile(
    hass: HomeAssistant, profile_id: str, service: str = "choose_profile"
) -> dict:
    """Ask PodConnect once to use a profile's Spotify, or (choose_standard) to make it the one the wall goes back to.

    Without a readable answer the outcome is unknown.
    """
    lost = {"ok": False, "phase": "failed", "reason": "unknown", "chosen": None, "playing": None}
    home = _home(hass)
    if home is None or not hass.services.has_service(PODCONNECT, service):
        return {**lost, "reason": "needs_update"}
    try:
        async with asyncio.timeout(_CHOOSE_BUDGET):
            reply = await hass.services.async_call(
                PODCONNECT,
                service,
                {"config_entry_id": home, "profile_id": profile_id},
                blocking=True,
                return_response=True,
            )
    except (HomeAssistantError, vol.Invalid, TimeoutError):
        return lost
    if not isinstance(reply, dict) or type(reply.get("ok")) is not bool:
        return lost
    return {key: reply[key] if type(reply.get(key)) in (str, bool) else None for key in lost}


def own_wait(error: BaseException | None) -> float | None:
    """How long PodConnect's own budget asks a read to wait: a few seconds. None: it is not about that.

    PodConnect spreads its calls so that Spotify never has to say stop. Its »not yet« is worded like Spotify's pause,
    but the error behind it says whose it is (podconnect/api.py SpotifyBudgetExceeded).
    """
    for _ in range(4):
        if error is None:
            return None
        if getattr(error, "local_budget", False) is True:
            wait = getattr(error, "retry_after", None)
            return float(wait) if isinstance(wait, int | float) and wait > 0 else 1.0
        error = error.__cause__
    return None


async def patient(read: Callable[[], Awaitable[Any]], budget: float) -> Any:
    """A read that waits out PodConnect's own »not yet«, all within `budget` seconds. Then its last answer stands."""
    not_yet: HomeAssistantError | None = None
    try:
        async with asyncio.timeout(budget):
            while True:
                try:
                    return await read()
                except HomeAssistantError as error:
                    if (wait := own_wait(error)) is None:
                        raise
                    not_yet = error
                await asyncio.sleep(wait)
    except TimeoutError:
        if not_yet is None:
            raise
        raise not_yet from not_yet.__cause__


async def podconnect(hass: HomeAssistant, service: str, data: dict) -> Any:
    """One PodConnect service call with its response; raises when PodConnect does not answer."""
    if not hass.services.has_service(PODCONNECT, service):
        raise LookupError(service)
    async with asyncio.timeout(_READ_BUDGET):
        return await hass.services.async_call(
            PODCONNECT, service, data, blocking=True, return_response=True
        )


# Why PodConnect did nothing: its closed codes (custom_components/podconnect/reasons.py), which the wall says in Danish.
_CAUSES = frozenset(
    {
        "spotify_paused",
        "spotify_unreachable",
        "spotify_refused",
        "speaker_not_on_spotify",
        "speaker_unreachable",
        "speaker_not_ready",
        "other_room_busy",
        "room_not_playing",
        "not_for_radio",
        "superseded",
    }
)
# The same, but waiting does not help: somebody must log in, or the account is in use.
_LASTING = frozenset(
    {
        "spotify_login_needed",
        "profile_plays_elsewhere",
        "profile_unconfirmed",
        "profile_login_failed",
    }
)
# The family's speaker rules; these always mean that nothing happened.
_RULES = frozenset({"room_action_not_allowed", "other_account_playing", "room_unknown"})


def lost_login(error: Exception) -> dict | None:
    """Whose Spotify login has ended, when that is why: {"login": the name the wall shows}, or {} when PodConnect does
    not say whose (an older one)."""
    if (
        getattr(error, "translation_domain", None) != PODCONNECT
        or getattr(error, "translation_key", None) != "spotify_login_needed"
    ):
        return None
    name = _text((getattr(error, "translation_placeholders", None) or {}).get("account")).strip()
    return {"login": name} if name else {}


def _told(err: Exception) -> dict | None:
    """What PodConnect itself says about a call that failed; None when it says nothing the wall may pass on.

    Only a code from the closed lists goes further, never the message or its placeholders (they name rooms), but for
    whose login has ended. It is a refusal only when PodConnect says that nothing happened.
    """
    if getattr(err, "translation_domain", None) != PODCONNECT:
        return None
    code = getattr(err, "translation_key", None)
    outcome = (getattr(err, "translation_placeholders", None) or {}).get("outcome")
    if code in _RULES or (code in _CAUSES | _LASTING and outcome == "nothing_happened"):
        return {"ok": False, "outcome": "rejected", "reason": code, **(lost_login(err) or {})}
    return {"ok": False, "outcome": "unknown"} if outcome == "unknown" else None


def _text(value: object, limit: int = 256) -> str:
    return value[:limit] if isinstance(value, str) else ""


def _artwork(value: object) -> str | None:
    url = value.get("url") if isinstance(value, dict) else value
    return url if isinstance(url, str) and url.startswith("https://") and len(url) <= 2048 else None


# ---- Queue ---------------------------------------------------------------------------------------------------


def _bound(binding: object, room: Room) -> dict | str:
    if not isinstance(binding, dict) or not all(
        isinstance(binding.get(key), str) and binding[key]
        for key in ("target_id", "native_room_id", "homepod_id")
    ):
        return "unobserved"
    if binding["native_room_id"] != room.room_id:
        return "elsewhere"
    return binding


async def _speakers_binding(hass: HomeAssistant, room: Room) -> dict | str:
    """Where the music plays according to PodConnect Speakers alone (no Spotify Web API call).

    The room's queue is Speakers' own (go-librespot): it does not wait for the account observation, which Spotify's
    rate limit can hold back for hours. An older PodConnect without this read stays »unobserved«.
    """
    if not hass.services.has_service(PODCONNECT, "get_room_queue_binding"):
        return "unobserved"
    value = await podconnect(
        hass, "get_room_queue_binding", {"config_entry_id": room.config_entry_id}
    )
    if not isinstance(value, dict) or value.get("ok") is not True:
        return "unobserved"
    return _bound(value, room)


async def _observed_binding(hass: HomeAssistant, room: Room) -> tuple[dict | str, bool]:
    """Where the account's session plays: the binding (or why there is none), and whether Spotify rate limits."""
    snapshot = await podconnect(
        hass,
        "get_playback_snapshot",
        {"config_entry_id": room.config_entry_id, "include_output": True},
    )
    limited = isinstance(snapshot, dict) and snapshot.get("error_kind") == "rate_limited"
    output = snapshot.get("output") if isinstance(snapshot, dict) else None
    if isinstance(output, dict) and output.get("status") == "observed":
        return _bound(output.get("binding"), room), limited
    # The account observation has nothing for the room (rate limited, or not caught up with a start yet).
    return await _speakers_binding(hass, room), limited


async def _queue_controls(
    hass: HomeAssistant, room: Room, waits: set[str] | None = None, *, edit: bool = False
) -> tuple[dict, dict] | str:
    """The room's native queue offer (PodConnect's get_room_queue_controls), or why it has none."""
    if not room.active:
        return "idle"
    if room.account == "other":
        return "other_account"
    if room.source == "radio":
        return "radio"
    binding, limited = await _observed_binding(hass, room)
    if limited and waits is not None:
        waits.add("rate_limited")
    if isinstance(binding, str):
        return binding
    value = await podconnect(
        hass,
        "get_room_queue_controls",
        {
            "config_entry_id": room.config_entry_id,
            "kind": "spotify_device",
            "target_id": binding["target_id"],
            "room_id": room.room_id,
            "homepod_id": binding["homepod_id"],
            # A single song's start has no queue of its own: Spotify's autoplay supplies what comes next. Without
            # this opt-in Speakers refuses the whole read while autoplay is pending or previewed (an empty queue).
            **({"queue_edit": True} if edit else {"autoplay_preview": True}),
        },
    )
    if (
        not isinstance(value, dict)
        or value.get("ok") is not True
        or value.get("config_entry_id") != room.config_entry_id
        or not isinstance(value.get("items"), list)
    ):
        return "unavailable"
    if value.get("autoplay") == {"kind": "pending"}:
        return "pending"
    return value, binding


# Every song's name as PodConnect last gave it, by track uri: a song is named once, and a later read that has no name
# for it (the engine forgets its looked-up names after 30 s; Spotify's Web API may be rate limited) keeps it.
_NAMES: dict[str, dict] = {}
_NAMES_MAX = 2000


def _named(row: dict) -> dict:
    if row["title"]:
        _NAMES.pop(row["uri"], None)
        _NAMES[row["uri"]] = {
            "title": row["title"],
            "artist": row["artist"],
            "artwork": row["artwork"],
        }
        while len(_NAMES) > _NAMES_MAX:
            _NAMES.pop(next(iter(_NAMES)))
        return row
    known = _NAMES.get(row["uri"])
    return {**row, **known} if known else row


_LIST = re.compile(r"spotify:(playlist|album):[A-Za-z0-9]{22}")
# Where a queued song comes from, in PodConnect's words: somebody queued it, it belongs to the list that plays, or
# Spotify chose it. An older PodConnect says nothing.
_ORIGINS = ("queued", "context", "autoplay")


def _list_of(value: dict) -> dict | None:
    """The playlist or album the queue plays, as PodConnect names it; its title is a read of its own."""
    context = value.get("context")
    uri = context.get("uri") if isinstance(context, dict) else None
    known = _LIST.fullmatch(uri) if isinstance(uri, str) else None
    if known is None or context.get("type") != known[1]:
        return None
    return {"uri": uri, "kind": known[1]}


def _rows(value: dict, field: str = "items") -> list[dict]:
    rows = []
    # What was heard is told oldest first, so its newest rows are the last ones.
    said = value[field][-20:] if field == "played" else value[field][:20]
    for index, row in enumerate(said):
        if (
            not isinstance(row, dict)
            or not isinstance(row.get("option_id"), str)
            or not _OPTION.fullmatch(row["option_id"])
            or not isinstance(row.get("uri"), str)
            or not _TRACK.fullmatch(row["uri"])
        ):
            continue
        rows.append(
            _named(
                {
                    "id": row["option_id"],
                    # A song PodConnect has no name for yet has no title (never its placeholder »Nummer i køen«).
                    "title": _text(row.get("name"))
                    if row.get("metadata_known") is not False
                    else "",
                    "artist": _text(row.get("artist"), 512),
                    "artwork": _artwork(row.get("artwork")),
                    "uri": row["uri"],
                    "order": index + 1,
                    **({"origin": row["origin"]} if row.get("origin") in _ORIGINS else {}),
                }
            )
        )
    return rows


# Reasons a queue read or a choice did not get through that pass by themselves while the room plays: PodConnect's
# account observation (Spotify Web API) has not caught up with the room's own engine yet, Spotify is still choosing
# the autoplay songs, or another read or command held Speakers for a moment. The panel reads again; a choice is
# read again and prepared again (preparing has no effect), never sent twice.
TRANSIENT = frozenset(
    {"unobserved", "elsewhere", "unavailable", "pending", "read_only", "not_prepared"}
)
# The first rows the wall shows by name: read again at most _NAME_READS times, _NAME_WAIT apart, until they have one.
_NAMED_ROWS = 4
_NAME_READS = 2
_NAME_WAIT = 0.5
# An older PodConnect offers no jump until Spotify's next poll after the jump before this one: up to 15 s when its
# calls to Spotify are nearly used up. The wall waits 30 s for the song (podconnect.ts START_WAIT_MS).
_CHOICE_BUDGET = 16.0
# No song is sent to the queue later than this after the tap: the wall stops waiting after 15 s (queue-add.ts), and a
# song added after that could be added again by a new tap.
_ADD_BUDGET = 10.0
# How long a choice waits for a queue read that is under way before the read gives way and starts over after it.
_READ_YIELDS = 1.0
# How long next or previous may take to move the queue: until then, the song that plays may be on its way out.
_SKIP_LANDS = 3.0
# How long a pause may take to be seen on the room.
_PAUSE_LANDS = 5.0
_CHOICE_RETRY = 0.6
# After a tap on a paused room resumed it: how long the room's queue may take to offer the jump (OwnTone's session).
_RESUMED_BUDGET = 8.0


_T = TypeVar("_T")


@dataclass
class _Desk:
    """One order for everything this home asks of the queue, whoever presses (two walls, a phone's HA app, the voice).

    PodConnect keeps one queue read for the whole house: another read between a choice's read and its commit makes the
    choice invalid. So a read and a choice never overlap (`lock`). And the newest press in a room wins (`presses`): an
    older choice that is still waiting for PodConnect's offer is dropped, never committed after it.
    """

    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    presses: dict[str, int] = field(default_factory=dict)
    pressed_at: dict[str, float] = field(default_factory=dict)
    # When a pause was last asked for: it may land after a row that was pressed later.
    pauses: dict[str, float] = field(default_factory=dict)
    # When next or previous was last asked for.
    skips: dict[str, float] = field(default_factory=dict)
    reads: dict[str, asyncio.Task] = field(default_factory=dict)
    choosing: int = 0
    wanted: asyncio.Event = field(default_factory=asyncio.Event)
    adding: dict[tuple[str, str], asyncio.Task] = field(default_factory=dict)

    def press(self, entity_id: str) -> int:
        self.presses[entity_id] = self.presses.get(entity_id, 0) + 1
        self.pressed_at[entity_id] = asyncio.get_running_loop().time()
        return self.presses[entity_id]

    async def read(self, entity_id: str, work: Callable[[], Awaitable[_T]]) -> _T:
        """One read per room waits its turn; whoever asks meanwhile gets its answer. No choice waits for them all."""

        async def turn() -> _T:
            async with self.lock:
                del self.reads[entity_id]
                answer = await self._read_or_yield(work)
            while answer is None:
                async with self.lock:
                    answer = await self._read_or_yield(work)
            return answer

        waiting = self.reads.get(entity_id)
        if waiting is None:
            waiting = self.reads[entity_id] = asyncio.ensure_future(turn())
        return await asyncio.shield(waiting)

    async def _read_or_yield(self, work: Callable[[], Awaitable[_T]]) -> _T | None:
        """The read's answer, or None when it is slow and somebody's choice waits for it."""
        reading, wanted = asyncio.ensure_future(work()), asyncio.ensure_future(self.wanted.wait())
        try:
            await asyncio.wait({reading, wanted}, return_when=asyncio.FIRST_COMPLETED)
            if not reading.done():
                await asyncio.wait({reading}, timeout=_READ_YIELDS)
            return reading.result() if reading.done() else None
        finally:
            reading.cancel()
            wanted.cancel()

    @asynccontextmanager
    async def choice(self) -> AsyncIterator[None]:
        """The turn of something a person asked for."""
        self.choosing += 1
        self.wanted.set()
        try:
            async with self.lock:
                yield
        finally:
            self.choosing -= 1
            if not self.choosing:
                self.wanted.clear()


_DESKS: WeakKeyDictionary[HomeAssistant, _Desk] = WeakKeyDictionary()
# HA's own commands that say what the room should play now. Play is not one: it asks for the same music.
_NEWER_COMMANDS = frozenset(
    {
        "media_next_track",
        "media_previous_track",
        "media_pause",
        "media_play_pause",
        "media_stop",
        "play_media",
        "turn_off",
    }
)


def _desk(hass: HomeAssistant) -> _Desk:
    return _DESKS.setdefault(hass, _Desk())


def follow_commands(hass: HomeAssistant, data: dict) -> None:
    """A player command (from a wall, a phone's HA app or a voice) is a newer press than a waiting queue choice."""
    if data.get("domain") != "media_player" or data.get("service") not in _NEWER_COMMANDS:
        return
    targets = (data.get("service_data") or {}).get("entity_id")
    for entity_id in [targets] if isinstance(targets, str) else targets or []:
        if isinstance(entity_id, str):
            _desk(hass).press(entity_id)
            if data["service"] in ("media_pause", "media_play_pause"):
                _desk(hass).pauses[entity_id] = asyncio.get_running_loop().time()
            if data["service"] in ("media_next_track", "media_previous_track"):
                _desk(hass).skips[entity_id] = asyncio.get_running_loop().time()


async def music_queue(hass: HomeAssistant, entity_id: str) -> dict:
    """What comes next in a room: PodConnect's native queue rows, or an honest reason there are none."""
    room = room_of(hass, entity_id)
    if room is None:
        return {"ok": True, "status": "not_podconnect", "items": [], "selectable": False}
    waits: set[str] = set()

    async def work() -> tuple[tuple[dict, dict] | str, set[str]]:
        limits: set[str] = set()
        try:
            return await _queue_controls(hass, room, limits), limits
        except (LookupError, HomeAssistantError, TimeoutError, vol.Invalid):
            return "unavailable", limits

    async def attempt() -> tuple[dict, dict] | str:
        answer, limits = await _desk(hass).read(entity_id, work)
        waits.update(limits)
        return answer

    def unfinished(read: tuple[dict, dict] | str) -> bool:
        if isinstance(read, str):
            return read == "pending"
        items = _rows(read[0])
        return not items or not all(row["title"] for row in items[:_NAMED_ROWS])

    # One answer the wall can show as it is: the engine looks the queue's names up in the background when it is first
    # read, and Spotify picks a single song's autoplay songs a moment after the start. The queue is read again (twice
    # at most, half a second apart) until its first rows have names, the autoplay songs are there, or an empty queue
    # is confirmed; a later read that does not get through never replaces a good one (Green check 30 Nov: »Afspil 2 ·
    # Nummer i køen« → »Afspil 2 · Go Out · Blur«).
    read = await attempt()
    for _ in range(_NAME_READS):
        if not unfinished(read):
            break
        await asyncio.sleep(_NAME_WAIT)
        again = await attempt()
        if isinstance(again, str) and again != "pending" and not isinstance(read, str):
            break
        read = again
    if isinstance(read, str):
        answer = {"ok": True, "status": read, "items": [], "selectable": False}
        # Spotify asked PodConnect to wait: the panel says the queue comes in a moment (never a failure wall).
        if read in TRANSIENT and waits:
            answer["wait"] = "rate_limited"
        return answer
    value, _ = read
    items = _rows(value)
    plays = _list_of(value)
    return {
        "ok": True,
        "status": "ready" if items else "empty",
        "items": items,
        "selectable": QUEUE_ACTION in (value.get("actions") or []),
        "truncated": value.get("truncated") is True,
        **({"context": plays} if plays else {}),
        # The songs heard before the one that plays, newest last: the way »previous« goes. Absent from an older
        # PodConnect, which is not the same as none heard yet.
        **({"played": _rows(value, "played")} if isinstance(value.get("played"), list) else {}),
    }


def _chosen_row(value: dict, option_id: str, uri: str, following: str | None) -> dict | None:
    """The tapped occurrence in a fresh read.

    PodConnect names the occurrences anew when the queue changes (a jump, next, previous). The song itself is the
    choice then. When it is there more than once, the one with the same song after it (`following`), else the first.
    A row the last jump passed over is not in the queue any more, but it may still be on the screen: PodConnect names
    those that can still be chosen (`passed`). So it is with the songs heard before (`played`).
    """
    rows = [r for r in value["items"] if isinstance(r, dict)]
    row = next((r for r in rows if r.get("option_id") == option_id), None)
    if row is not None:
        return row if row.get("uri") == uri else None
    passed = value.get("passed")
    if isinstance(passed, list) and option_id in passed:
        return {"option_id": option_id}
    played = value.get("played")
    if isinstance(played, list) and any(
        isinstance(r, dict) and r.get("option_id") == option_id for r in played
    ):
        return {"option_id": option_id}
    same = [index for index, r in enumerate(rows) if r.get("uri") == uri]
    if not same:
        return None
    before = (i for i in same if i + 1 < len(rows) and rows[i + 1].get("uri") == following)
    return rows[next(before, same[0])]


def _queue_request(room: Room, value: dict, binding: dict, action: str, selection: dict) -> dict:
    queue = value["queue"]
    sequence, epoch = value["next_command_sequence"], value["owner_epoch"]
    return {
        "config_entry_id": room.config_entry_id,
        "kind": "spotify_device",
        "target_id": binding["target_id"],
        "owner_epoch": epoch,
        "expected_poll_sequence": value["poll_sequence"],
        "request_id": f"{epoch}:{sequence}",
        "command_sequence": sequence,
        "action": action,
        "args": {
            "observation_id": queue.get("observation_id"),
            "session_id": queue.get("session_id"),
            "queue_revision": queue.get("queue_revision"),
            **selection,
        },
        "purpose": QUEUE_PURPOSE,
        "room_id": room.room_id,
        "homepod_id": binding["homepod_id"],
        "native": value.get("native"),
        "route": value.get("route"),
    }


def _can_add(room: Room | None) -> bool:
    return (
        room is not None
        and room.state is not None
        and room.state.state == "playing"
        and room.account == "own"
        and room.source == "spotify"
    )


def _enqueue_offer(value: dict, binding: dict, room: Room) -> bool:
    """Only a new native queue offer for this exact speaker and session may be edited."""
    native, queue = value.get("native"), value.get("queue")
    actions = value.get("actions")
    if not isinstance(native, dict) or not isinstance(queue, dict):
        return False
    session, revision = queue.get("session_id"), queue.get("queue_revision")
    return (
        isinstance(actions, list)
        and QUEUE_ADD_ACTION in actions
        and isinstance(session, str)
        and bool(session)
        and native.get("session_id") == session
        and native.get("target_id") == binding["target_id"]
        and native.get("room_id") == room.room_id
        and native.get("homepod_id") == binding["homepod_id"]
        and isinstance(revision, int)
        and not isinstance(revision, bool)
        and 0 <= revision < 2**53
        and isinstance(queue.get("observation_id"), str)
        and re.fullmatch("[a-f0-9]{32}", queue["observation_id"]) is not None
        and isinstance(value.get("route"), dict)
        and bool(value["route"])
    )


def _same_command(reply: object, request: dict) -> bool:
    return isinstance(reply, dict) and all(
        reply.get(key) == request[key]
        for key in ("config_entry_id", "owner_epoch", "request_id", "command_sequence")
    )


async def music_queue_add(hass: HomeAssistant, entity_id: str, uri: str) -> dict:
    """Append one track without playing, resuming or ever repeating a commit.

    A refusal before the commit has sent nothing: it is read and prepared again for a few seconds (see TRANSIENT).
    A room without the offer has none to wait for, except right after a press: PodConnect offers it again shortly.
    The same song again while it is being added is the same wish, and gets its answer.
    """
    adding, wish = _desk(hass).adding, (entity_id, uri)
    under_way = adding.get(wish)
    if under_way is None:
        under_way = adding[wish] = asyncio.ensure_future(_add(hass, entity_id, uri))
        under_way.add_done_callback(lambda _: adding.pop(wish))
    return await asyncio.shield(under_way)


async def _add(hass: HomeAssistant, entity_id: str, uri: str) -> dict:
    loop, desk = asyncio.get_running_loop(), _desk(hass)
    deadline = loop.time() + _ADD_BUDGET
    while True:
        async with desk.choice():
            result = await _add_once(hass, entity_id, uri, deadline)
        reason = result.get("reason")
        since = desk.pressed_at.get(entity_id)
        offered_soon = since is not None and loop.time() - since < _CHOICE_BUDGET
        if (
            reason not in TRANSIENT
            or loop.time() + _CHOICE_RETRY >= deadline
            or (reason == "read_only" and not offered_soon)
        ):
            return result
        await asyncio.sleep(_CHOICE_RETRY)


async def _add_once(hass: HomeAssistant, entity_id: str, uri: str, deadline: float) -> dict:
    rejected = {"ok": False, "outcome": "rejected"}
    unknown = {"ok": False, "outcome": "unknown"}
    if not isinstance(uri, str) or not _TRACK.fullmatch(uri):
        return {**rejected, "reason": "invalid_track"}
    room = room_of(hass, entity_id)
    if room is None or not _can_add(room):
        return {**rejected, "reason": "no_session"}
    try:
        read = await _queue_controls(hass, room, edit=True)
        if isinstance(read, str):
            return {**rejected, "reason": read}
        value, binding = read
        if not _enqueue_offer(value, binding, room):
            return {**rejected, "reason": "read_only"}
        request = _queue_request(room, value, binding, QUEUE_ADD_ACTION, {"track_uri": uri})
        prepared = await podconnect(hass, "prepare_room_queue", request)
        if (
            not _same_command(prepared, request)
            or prepared.get("ok") is not True
            or not isinstance(prepared.get("prepare_id"), str)
            or not prepared["prepare_id"]
            or prepared.get("queue") != request["args"]
            or prepared.get("native") != request["native"]
            or prepared.get("route") != request["route"]
        ):
            return {**rejected, "reason": "not_prepared"}
    except (LookupError, TypeError, HomeAssistantError, TimeoutError, vol.Invalid):
        return {**rejected, "reason": "unavailable"}

    # While the read was in flight HA may have reassigned this entity or lost the household session.
    current = room_of(hass, entity_id)
    if (
        current is None
        or current.config_entry_id != room.config_entry_id
        or current.room_id != room.room_id
        or not _can_add(current)
    ):
        return {**rejected, "reason": "session_changed"}
    if asyncio.get_running_loop().time() >= deadline:
        return {**rejected, "reason": "not_prepared"}
    try:
        receipt = await podconnect(
            hass, "control_room_queue", {**request, "prepare_id": prepared["prepare_id"]}
        )
    except (LookupError, TypeError, HomeAssistantError, TimeoutError, vol.Invalid):
        return unknown
    if (
        not _same_command(receipt, request)
        or receipt.get("action") != QUEUE_ADD_ACTION
        or receipt.get("target") != {"kind": "spotify_device", "target_id": binding["target_id"]}
    ):
        return unknown
    if (
        receipt.get("ok") is True
        and receipt.get("accepted_native") is True
        and receipt.get("outcome") == "accepted"
    ):
        return {"ok": True, "outcome": "confirmed"}
    if (
        receipt.get("ok") is False
        and receipt.get("accepted_native") is False
        and receipt.get("outcome") == "rejected"
    ):
        if receipt.get("error_kind") == "room_queue_not_sent":
            return {**rejected, "reason": "not_prepared"}
        return rejected
    return unknown


def _playing_uri(room: Room) -> str | None:
    value = room.state.attributes.get("media_content_id") if room.state else None
    return value if isinstance(value, str) else None


async def _choose_once(
    hass: HomeAssistant, room: Room, option_id: str, uri: str, following: str | None
) -> tuple[str, dict]:
    """One read, prepare and (when prepared) commit. ("rejected", reason) means nothing was sent."""
    read = await _queue_controls(hass, room)
    if isinstance(read, str):
        return "rejected", {"reason": read}
    value, binding = read
    if value.get("playing") == option_id:
        # Paused, it is the current song without sound: the tap is a wish to hear it (music_queue_play resumes).
        paused = room.state is not None and room.state.state == "paused"
        return "rejected", {"reason": "read_only" if paused else "plays"}
    row = _chosen_row(value, option_id, uri, following)
    if row is None:
        # Tapped twice, or by two people: the song they asked for is the one that plays now.
        plays = (
            room.state is not None and room.state.state == "playing" and _playing_uri(room) == uri
        )
        return "rejected", {"reason": "plays" if plays else "queue_changed"}
    queue = value.get("queue")
    if QUEUE_ACTION not in (value.get("actions") or []) or not isinstance(queue, dict):
        return "rejected", {"reason": "read_only"}
    request = _queue_request(
        room, value, binding, QUEUE_ACTION, {"occurrence_id": row["option_id"]}
    )
    prepared = await podconnect(hass, "prepare_room_queue", request)
    if (
        not isinstance(prepared, dict)
        or prepared.get("ok") is not True
        or not isinstance(prepared.get("prepare_id"), str)
        or prepared.get("request_id") != request["request_id"]
    ):
        return "rejected", {"reason": "not_prepared"}
    return "sent", {**request, "prepare_id": prepared["prepare_id"]}


async def music_queue_play(
    hass: HomeAssistant, entity_id: str, option_id: str, uri: str, following: str | None = None
) -> dict:
    """Play one queue row: the room's own queue jumps to that occurrence (prepare + commit), exactly once.

    There is no other way to play a row: never a new start with the queue's songs (a Web API list start makes a
    queue context Speakers cannot follow). While the room plays, a choice that could not be prepared yet (see
    TRANSIENT) is read and prepared again for a few seconds; after the commit is sent it is never sent again. A newer
    press in the room ends a choice that was not committed yet (`superseded`).
    """
    rejected = {"ok": False, "outcome": "rejected"}
    room = room_of(hass, entity_id)
    if room is None:
        return {**rejected, "reason": "not_podconnect"}
    if room.account == "other":
        return {**rejected, "reason": "other_account"}
    desk = _desk(hass)
    mine = desk.press(entity_id)
    loop = asyncio.get_running_loop()
    deadline = loop.time() + _CHOICE_BUDGET
    # A room that played at the tap and stops meanwhile (a pause from the app, the wall or a voice) was given a newer
    # wish: the choice ends there and is never committed after it (Green check 29 Nov: the music started again).
    # A pause asked for just before the tap is the older wish, also when the room has not paused yet.
    plays = room.state is not None and room.state.state == "playing"
    playing = plays and loop.time() - desk.pauses.get(entity_id, -_PAUSE_LANDS) >= _PAUSE_LANDS
    resumed = False
    while True:
        # Read, prepared and committed as one: nothing else of this home comes between, and a newer press waits for a
        # commit already on its way, so the last one sent is the last one pressed.
        async with desk.choice():
            if desk.presses[entity_id] != mine:
                return {**rejected, "reason": "superseded"}
            room = room_of(hass, entity_id) or room
            try:
                kind, detail = await _choose_once(hass, room, option_id, uri, following)
            except (
                LookupError,
                KeyError,
                TypeError,
                HomeAssistantError,
                TimeoutError,
                vol.Invalid,
            ) as err:
                # Nothing is sent before the commit, so an unknown outcome here is still a choice that was not made.
                told = (_told(err) or {}).get("reason", "unavailable")
                kind, detail = "rejected", {"reason": told}
            if desk.presses[entity_id] != mine:
                return {**rejected, "reason": "superseded"}
            if kind == "sent":
                receipt = await _commit(hass, detail)
                # PodConnect's word for a choice that never reached the engine: it may be made again.
                if receipt.get("reason") != "not_sent":
                    return receipt
                detail = {"reason": "not_prepared"}
        reason = detail["reason"]
        if reason == "plays":
            if loop.time() - desk.skips.get(entity_id, -_SKIP_LANDS) >= _SKIP_LANDS:
                return {"ok": True, "outcome": "accepted"}
            # An older press, next or previous, may still take the song away: the choice is made again then.
            reason = "pending"
        room = room_of(hass, entity_id) or room
        # Between two songs a room may be idle for a moment (the song pressed before this one begins): not a pause.
        between = plays and room.state is not None and room.state.state == "idle"
        last = loop.time() + _CHOICE_RETRY >= deadline
        if playing and not (room.active and room.state.state != "paused") and (last or not between):
            return {**rejected, "reason": "paused"}
        if (
            reason == "read_only"
            and not playing
            and not resumed
            and room.state is not None
            and room.state.state == "paused"
        ):
            # Paused, the room's queue is shown read-only: OwnTone has no session to jump on (pause = OwnTone stop).
            # A tap on a row is a wish to hear that song: the room resumes once (PodConnect's resume gives sound or
            # an honest error), then the queue jumps to the row on the session that now plays. Never a new start.
            resumed = True
            try:
                await hass.services.async_call(
                    "media_player", "media_play", {"entity_id": entity_id}, blocking=True
                )
            except (HomeAssistantError, TimeoutError, vol.Invalid) as err:
                return _told(err) or {**rejected, "reason": "resume_failed"}
            deadline = loop.time() + _RESUMED_BUDGET
            continue
        passing = between or (room.active and (reason in TRANSIENT or reason in _CAUSES))
        if not passing or last:
            return {**rejected, "reason": reason}
        await asyncio.sleep(_CHOICE_RETRY)


# Why PodConnect did not send a committed choice: nothing reached the engine, or a newer wish came.
_RECEIPTS = {
    "room_queue_not_sent": "not_sent",
    "room_queue_expired": "not_sent",
    "room_queue_superseded": "superseded",
}


async def _commit(hass: HomeAssistant, command: dict) -> dict:
    try:
        receipt = await podconnect(hass, "control_room_queue", command)
    except (LookupError, KeyError, TypeError, HomeAssistantError, TimeoutError, vol.Invalid) as err:
        return _told(err) or {"ok": False, "outcome": "unknown"}
    if not isinstance(receipt, dict):
        return {"ok": False, "outcome": "unknown"}
    outcome = receipt.get("outcome")
    if outcome == "rejected" and (reason := _RECEIPTS.get(str(receipt.get("error_kind")))):
        return {"ok": False, "outcome": outcome, "reason": reason}
    if outcome not in ("accepted", "rejected", "unknown"):
        outcome = "unknown"
    return {"ok": outcome == "accepted", "outcome": outcome}


# ---- Moving music between rooms ---------------------------------------------------------------------------------


async def music_move(hass: HomeAssistant, entity_id: str, target_entity_id: str) -> dict:
    """Move the account's music from one room to another (PodConnect's move_playback to the room's alias)."""
    rejected = {"ok": False, "outcome": "rejected"}
    source, target = room_of(hass, entity_id), room_of(hass, target_entity_id)
    if source is None or target is None:
        return {**rejected, "reason": "not_podconnect"}
    if source.config_entry_id != target.config_entry_id:
        return {**rejected, "reason": "other_account"}
    if source.account == "other" or target.account == "other":
        return {**rejected, "reason": "other_account"}
    if source.room_id == target.room_id:
        return {**rejected, "reason": "same_room"}
    if not hass.services.has_service(PODCONNECT, "move_playback"):
        return {**rejected, "reason": "unavailable"}
    for room in (source, target):
        _desk(hass).press(room.entity_id)
    data = {
        "config_entry_id": source.config_entry_id,
        "kind": "configured_alias",
        "target_id": target.room_id,
    }
    try:
        async with asyncio.timeout(_SEND_BUDGET):
            await hass.services.async_call(
                PODCONNECT, "move_playback", data, blocking=True, return_response=True
            )
    except vol.Invalid:
        return {**rejected, "reason": "invalid"}
    except (HomeAssistantError, TimeoutError) as err:
        # PodConnect may have moved part of the way unless it says that nothing happened: the rooms' own states tell;
        # nothing is sent again.
        return _told(err) or {"ok": False, "outcome": "unknown"}
    return {"ok": True, "outcome": "accepted"}


# ---- Radio ------------------------------------------------------------------------------------------------------


class RadioUnavailable(Exception):
    """Radio cannot be reached; the reason is shown as such."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


async def _speakers_token(hass: HomeAssistant) -> str:
    """Speakers' radio token from the PodConnect Speakers add-on's options (the Supervisor holds them)."""
    try:
        from homeassistant.components.hassio.handler import get_supervisor_client

        client = get_supervisor_client(hass)
        addons = await client.addons.list()
        slugs = [
            addon.slug
            for addon in addons
            if isinstance(addon.slug, str)
            and (addon.slug == PODCONNECT or addon.slug.endswith("_" + PODCONNECT))
        ]
        if len(slugs) != 1:
            raise RadioUnavailable("not_installed")
        options = getattr(await client.addons.addon_info(slugs[0]), "options", None) or {}
    except RadioUnavailable:
        raise
    except Exception as err:  # No Supervisor (HA Core), or it did not answer.
        raise RadioUnavailable("no_supervisor") from err
    for key in ("radio_transport_token", "attention_token"):
        token = options.get(key)
        if isinstance(token, str) and token.strip():
            return token.strip()
    raise RadioUnavailable("no_token")


async def radio_endpoint(hass: HomeAssistant) -> tuple[str, str]:
    """Speakers' base URL (PodConnect Control's option) and its radio token."""
    urls = {
        entry.options.get("speakers_url")
        for entry in hass.config_entries.async_entries(PODCONNECT)
        if isinstance(entry.options.get("speakers_url"), str) and entry.options.get("speakers_url")
    }
    if len(urls) != 1:
        raise RadioUnavailable("not_configured")
    return urls.pop().rstrip("/"), await _speakers_token(hass)


class Radio:
    """Speakers' radio API: one read, one action, never replayed."""

    def __init__(self, hass: HomeAssistant, endpoint=radio_endpoint, session=None) -> None:
        self.hass = hass
        self.endpoint = endpoint
        self.session = session
        # Asked of the Supervisor once and kept until a request with it fails.
        self._known: tuple[str, str] | None = None

    def _session(self):
        if self.session is None:
            from homeassistant.helpers.aiohttp_client import async_get_clientsession

            self.session = async_get_clientsession(self.hass)
        return self.session

    async def _json(
        self, method: str, path: str, *, body: dict | None = None, budget: int = _READ_BUDGET
    ):
        known, self._known = self._known, None
        base, token = endpoint = known or await self.endpoint(self.hass)
        headers = {"X-PodConnect-Token": token, "Accept": "application/json"}
        try:
            async with asyncio.timeout(budget):
                async with self._session().request(
                    method, base + path, json=body, headers=headers, allow_redirects=False
                ) as response:
                    if response.status == 401 and known and method == "GET":
                        return await self._json(method, path, budget=budget)  # A new token.
                    if response.status == 401:
                        raise RadioUnavailable("unauthorized")
                    if response.status not in (200, 409, 503):
                        raise RadioUnavailable("unreachable")
                    raw = await response.content.read(_MAX_RADIO_BYTES + 1)
        except RadioUnavailable:
            raise
        except Exception as err:  # Timeouts, refused connections and aiohttp's ClientError family.
            raise RadioUnavailable("unreachable") from err
        self._known = endpoint
        if len(raw) > _MAX_RADIO_BYTES:
            raise RadioUnavailable("unreadable")
        try:
            return json.loads(raw)
        except ValueError as err:
            raise RadioUnavailable("unreadable") from err

    async def read(self) -> dict:
        value = await self._json("GET", "/api/radio/state")
        if not isinstance(value, dict) or value.get("schema") != "podconnect.radio.v1":
            raise RadioUnavailable("unreadable")
        return value

    async def state(self) -> dict:
        """The radio as Speakers reports it, with each target's HA media_player when HA has one."""
        try:
            raw = await self.read()
        except RadioUnavailable as err:
            return {"ok": True, "available": False, "reason": err.reason}
        # Shown in the catalogue's order, P1 first (owner, 25 Nov); a station it does not know comes last.
        order = [station for station, _ in STATIONS]
        stations = sorted(
            (
                {"id": row["id"], "name": row["name"]}
                for row in raw.get("stations") or []
                if isinstance(row, dict)
                and isinstance(row.get("id"), str)
                and isinstance(row.get("name"), str)
            ),
            key=lambda row: order.index(row["id"]) if row["id"] in order else len(order),
        )
        targets = [
            {
                "id": row["id"],
                "name": _text(row.get("name"), 160) or row["id"],
                "available": row.get("availability") == "available",
                "selectable": row.get("selectable") is True,
                "default": row.get("default") is True,
                "entity_id": entity_for_room(self.hass, row["id"]),
            }
            for row in raw.get("targets") or []
            if isinstance(row, dict) and isinstance(row.get("id"), str)
        ]
        volume = raw.get("volume_percent")
        state, source = raw.get("state"), raw.get("source_kind")
        return {
            "ok": True,
            "available": True,
            "enabled": raw.get("enabled") is True,
            "blocked": [
                reason for reason in raw.get("blocked_reasons") or [] if isinstance(reason, str)
            ][:24],
            "state": state if isinstance(state, str) else "unknown",
            "station_id": raw.get("station_id") or None,
            "target_id": raw.get("target_id") or None,
            "source_kind": source if isinstance(source, str) else "unknown",
            "volume_percent": volume if type(volume) is int and 0 <= volume <= 100 else None,
            "actions": [action for action in raw.get("actions") or [] if action in RADIO_ACTIONS],
            "stations": stations,
            "targets": targets,
        }

    @staticmethod
    def command(
        raw: dict, action: str, station: str | None, target: str | None, volume: int | None
    ) -> dict:
        """The action for Speakers, checked against what it offers right now (the add-on's rules)."""
        if action not in (raw.get("actions") or []) or raw.get("enabled") is not True:
            raise ValueError("not_offered")
        selectable = {
            row.get("id")
            for row in raw.get("targets") or []
            if isinstance(row, dict) and row.get("selectable")
        }
        playing_radio = raw.get("state") == "playing" and raw.get("source_kind") == "radio"
        if action == "start":
            if station not in dict(STATIONS) or target not in selectable or volume is not None:
                raise ValueError("destination")
            if raw.get("state") in ("preparing", "unknown"):
                raise ValueError("pending")
        elif action == "move":
            if (
                station is not None
                or target not in selectable
                or volume is not None
                or not playing_radio
            ):
                raise ValueError("destination")
        elif action == "stop":
            if station is not None or target is not None or volume is not None or not playing_radio:
                raise ValueError("not_playing")
        elif (
            station is not None
            or target is not None
            or type(volume) is not int
            or not playing_radio
        ):
            raise ValueError("volume")
        return {
            "action": action,
            "station_id": station,
            "target_id": target,
            "volume_percent": volume,
            "expected_revision": raw.get("revision"),
            "expected_process_id": raw.get("process_id"),
            "expected_generation": raw.get("generation"),
            "expected_owner_generation": raw.get("owner_generation"),
        }

    async def act(
        self, action: str, station: str | None, target: str | None, volume: int | None
    ) -> dict:
        """One radio action, sent once. Anything after the send that does not settle is unknown."""
        try:
            raw = await self.read()
            command = self.command(raw, action, station, target, volume)
        except RadioUnavailable as err:
            return {"ok": False, "outcome": "rejected", "reason": err.reason}
        except ValueError as err:
            return {"ok": False, "outcome": "rejected", "reason": str(err)}
        action_id = secrets.token_hex(16)
        try:
            receipt = await self._json(
                "POST",
                "/api/radio/action",
                body={**command, "action_id": action_id},
                budget=_SEND_BUDGET,
            )
        except RadioUnavailable:
            return {"ok": False, "outcome": "unknown"}
        status = receipt.get("status") if isinstance(receipt, dict) else None
        if not isinstance(receipt, dict) or receipt.get("action_id") != action_id:
            status = "unknown"
        if status not in ("accepted", "rejected", "unknown"):
            status = "unknown"
        return {"ok": status == "accepted", "outcome": status}


# ---- Registration -----------------------------------------------------------------------------------------------

QUEUE_SCHEMA = vol.Schema({vol.Required("entity_id"): _ENTITY})
QUEUE_ADD_SCHEMA = vol.Schema(
    {
        vol.Required("entity_id"): _ENTITY,
        vol.Required("uri"): vol.All(str, vol.Match(_TRACK.pattern)),
    }
)
QUEUE_PLAY_SCHEMA = vol.Schema(
    {
        vol.Required("entity_id"): _ENTITY,
        vol.Required("option_id"): vol.All(str, vol.Match(_OPTION.pattern)),
        vol.Required("uri"): vol.All(str, vol.Match(_TRACK.pattern)),
        # The song after the tapped one: tells two occurrences of the same song apart when they were named anew.
        vol.Optional("following"): vol.All(str, vol.Match(_TRACK.pattern)),
    }
)
MOVE_SCHEMA = vol.Schema(
    {vol.Required("entity_id"): _ENTITY, vol.Required("target_entity_id"): _ENTITY}
)
RADIO_STATE_SCHEMA = vol.Schema({})
SHELVES = ("top_tracks", "recently_played")
SHELF_SCHEMA = vol.Schema({vol.Required("shelf"): vol.In(SHELVES)})
SPEAKER_ROOMS_SCHEMA = vol.Schema({})
CHOOSE_PROFILE_SCHEMA = vol.Schema(
    {vol.Required("profile_id"): vol.All(str, vol.Match(r"^[A-Za-z0-9_-]{1,64}\Z"))}
)
RADIO_COMMAND_SCHEMA = vol.Schema(
    {
        vol.Required("action"): vol.In(RADIO_ACTIONS),
        vol.Optional("station_id"): vol.In([station for station, _ in STATIONS]),
        vol.Optional("target_id"): vol.All(str, vol.Length(min=1, max=128)),
        vol.Optional("volume_percent"): vol.All(int, vol.Range(min=0, max=100)),
    }
)


async def music_shelf(hass: HomeAssistant, shelf: str) -> dict:
    """One of PodConnect's library reads for Find musik (the only account, as PodConnect resolves it)."""
    if shelf not in SHELVES:
        raise HomeAssistantError("Unknown shelf")
    last, whose = _last_shelves(hass), account_key(hass)
    try:
        response = await patient(lambda: podconnect(hass, shelf, {}), _READ_BUDGET)
    except HomeAssistantError as error:
        # PodConnect says »rate limited« in its own words (the text is never shown): the last rows stay, marked.
        if "rate limit" in str(error).lower():
            if (whose, shelf) in last:
                return {"ok": True, "tracks": last[whose, shelf], "stale": "rate_limited"}
            return {"ok": False, "error": "rate_limited", "tracks": []}
        login = lost_login(error)
        if login is not None:
            return {"ok": False, "error": "spotify_login_needed", **login, "tracks": []}
        return {"ok": False, "error": "podconnect_unavailable", "tracks": []}
    except (LookupError, TimeoutError):
        return {"ok": False, "error": "podconnect_unavailable", "tracks": []}
    if account_key(hass) != whose:
        return {
            "ok": False,
            "error": "account_unavailable",
            "tracks": [],
        }  # The profile changed meanwhile.
    tracks = response.get("tracks") if isinstance(response, dict) else None
    if not isinstance(tracks, list):
        return {"ok": False, "error": "unreadable", "tracks": []}
    rows = []
    for track in tracks[:50]:
        if not isinstance(track, dict) or not _TRACK.match(str(track.get("uri", ""))):
            continue
        art = track.get("artwork")
        url = art.get("url") if isinstance(art, dict) else art
        rows.append(
            {
                "name": _text(track.get("name")) or None,
                "artist": _text(track.get("artist"), 512) or None,
                "uri": track["uri"],
                "artwork": url if isinstance(url, str) and url.startswith("https://") else None,
            }
        )
    last[whose, shelf] = rows
    return {"ok": True, "tracks": rows}


def _last_shelves(hass: HomeAssistant) -> dict:
    """The last rows each library shelf read, kept while HA runs (shown while Spotify asks us to wait)."""
    data = getattr(hass, "data", None)
    if not isinstance(data, dict):
        return {}
    return data.setdefault("podvoice_last_music_shelves", {})


async def speaker_rooms(hass: HomeAssistant) -> dict:
    """Which room each PodConnect speaker belongs to, from PodConnect's own room rules.

    PodConnect Control keeps the room of each configured HomePod (its account options, read with
    ``get_targets_with_room_context``); voice and the old PodView use the same source. HA's own areas are only the
    panel's fallback for a speaker PodConnect places nowhere, so rooms are never configured twice.
    """
    rows: list[dict] = []
    errors: list[str] = []
    for account in hass.config_entries.async_entries(PODCONNECT):
        if not isinstance(account.entry_id, str):
            continue
        if getattr(account, "disabled_by", None) or _PROFILE_OF in getattr(account, "data", {}):
            continue  # Turned off, or a profile: the home answers for the rooms.
        try:
            response = await podconnect(
                hass, "get_targets_with_room_context", {"config_entry_id": account.entry_id}
            )
        except (LookupError, TimeoutError, HomeAssistantError):
            errors.append("podconnect_unavailable")
            continue
        targets = response.get("targets") if isinstance(response, dict) else None
        # Control reports the three independent reads separately. A missing native Spotify
        # session can leave observed outputs intact but no aliases. That is not an empty room.
        failures = response.get("errors", {}) if isinstance(response, dict) else None
        if not isinstance(targets, list) or not isinstance(failures, dict):
            errors.append("unreadable")
            continue
        if "configured_alias" in failures:
            if failures["configured_alias"] != "not_configured":
                errors.append("podconnect_unavailable")
            continue
        for target in targets:
            if not isinstance(target, dict) or target.get("kind") != "configured_alias":
                continue
            area = target.get("ha_area")
            room_id = target.get("target_id")
            if not isinstance(area, dict) or not isinstance(room_id, str):
                continue
            entity_id = entity_for_room(hass, room_id)
            area_id, name = area.get("id"), area.get("name")
            if entity_id is None or not isinstance(area_id, str) or not isinstance(name, str):
                continue
            rows.append({"entity_id": entity_id, "area_id": area_id[:128], "area_name": name[:120]})
    return {"ok": not errors, "speakers": rows[:64], "errors": sorted(set(errors))}


async def async_setup_services(hass: HomeAssistant, entry: ConfigEntry) -> list[str]:
    """Register this module's services; return their names so unload removes them."""
    radio = Radio(hass)

    async def signed_in(call: ServiceCall) -> None:
        # The panel's user (a non-admin kiosk user is fine) or the add-on's Supervisor user; never an anonymous call.
        user_id = call.context.user_id
        user = await hass.auth.async_get_user(user_id) if user_id else None
        if user is None or not user.is_active:
            raise Unauthorized(context=call.context)

    async def queue(call: ServiceCall) -> dict:
        await signed_in(call)
        return await music_queue(hass, call.data["entity_id"])

    async def queue_add(call: ServiceCall) -> dict:
        await signed_in(call)
        return await music_queue_add(hass, call.data["entity_id"], call.data["uri"])

    async def queue_play(call: ServiceCall) -> dict:
        await signed_in(call)
        return await music_queue_play(
            hass,
            call.data["entity_id"],
            call.data["option_id"],
            call.data["uri"],
            call.data.get("following"),
        )

    async def move(call: ServiceCall) -> dict:
        await signed_in(call)
        return await music_move(hass, call.data["entity_id"], call.data["target_entity_id"])

    async def radio_state(call: ServiceCall) -> dict:
        await signed_in(call)
        return await radio.state()

    async def radio_command(call: ServiceCall) -> dict:
        await signed_in(call)
        data = call.data
        try:
            return await radio.act(
                data["action"],
                data.get("station_id"),
                data.get("target_id"),
                data.get("volume_percent"),
            )
        finally:
            # A subscribed panel reads the radio again now (radio_live.py), not at its next interval.
            from . import radio_live

            radio_live.poke(hass)

    async def shelf(call: ServiceCall) -> dict:
        await signed_in(call)
        return await music_shelf(hass, call.data["shelf"])

    async def choose_profile(call: ServiceCall) -> dict:
        await signed_in(call)
        return await music_choose_profile(hass, call.data["profile_id"])

    async def choose_standard(call: ServiceCall) -> dict:
        await signed_in(call)
        return await music_choose_profile(hass, call.data["profile_id"], "choose_standard")

    async def rooms(call: ServiceCall) -> dict:
        await signed_in(call)
        return await speaker_rooms(hass)

    services = (
        ("speaker_rooms", rooms, SPEAKER_ROOMS_SCHEMA),
        ("music_shelf", says_whose(hass, shelf), SHELF_SCHEMA),
        ("music_choose_profile", choose_profile, CHOOSE_PROFILE_SCHEMA),
        ("music_choose_standard", choose_standard, CHOOSE_PROFILE_SCHEMA),
        ("music_queue", queue, QUEUE_SCHEMA),
        ("music_queue_play", queue_play, QUEUE_PLAY_SCHEMA),
        ("music_queue_add", queue_add, QUEUE_ADD_SCHEMA),
        ("music_move", move, MOVE_SCHEMA),
        ("radio_state", radio_state, RADIO_STATE_SCHEMA),
        ("radio_command", radio_command, RADIO_COMMAND_SCHEMA),
    )
    for name, handler, schema in services:
        hass.services.async_register(
            DOMAIN, name, handler, schema=schema, supports_response=SupportsResponse.ONLY
        )
    entry.async_on_unload(
        hass.bus.async_listen(
            "call_service", callback(lambda event: follow_commands(hass, event.data))
        )
    )
    return [name for name, _, _ in services]
