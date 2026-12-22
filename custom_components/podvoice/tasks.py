"""Shared household chores. Each Monday's week is an independent HA Store.

Repeating chores live in one Store of their own: the rules, and what happened on single dates (ticked, moved,
removed). A week is always its own chores plus the dates the rules give it, so every coming week has them without
being written first, and no date can appear twice or come back. One change writes exactly one Store, and a week's
revision is the sum of both.
"""

from __future__ import annotations

import asyncio
import re
from collections import Counter
from collections.abc import Callable
from datetime import date, timedelta
from typing import Any
from uuid import UUID, uuid4, uuid5

import voluptuous as vol
from homeassistant.components import websocket_api
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.storage import Store

_KEY = "podvoice.tasks"
_PEOPLE = f"{_KEY}.people"
_REPEATS = f"{_KEY}.repeats"
_HIDDEN = f"{_KEY}.hidden"
_SLOTS = 4
_MAX_JOBS = 256
# Of a whole week's rows, so a week nobody has opened yet always has room for its own chores too.
_MAX_REPEATS = 192
_MAX_HIDDEN = 512
_USED_WEEKS = 9
_FIELDS = {"what", "when", "who", "day", "done"}
_HEADER = {"id", "type", "op", "week", "revision"}
_SERIES = {"what", "when", "who"}
_WEEKLY_ROWS = {"weekly": 1, "daily": 7}


def _monday(week: str) -> bool:
    try:
        start = date.fromisoformat(week)
    except ValueError:
        return False
    return start.weekday() == 0 and start.isoformat() == week


def _index(value: Any, limit: int) -> bool:
    return type(value) is int and 0 <= value < limit


def _valid_people(names: Any) -> bool:
    # Preserve slot order. Jobs only ever store indices, including movement history.
    return (
        isinstance(names, list)
        and len(names) == _SLOTS
        and all(
            isinstance(name, str)
            and 1 <= len(name) <= 16
            and name == name.strip()
            and name[0].isalpha()
            and all(c.isalpha() or c in " -'\u2019" for c in name)
            for name in names
        )
        and len({name.casefold() for name in names}) == _SLOTS
    )


def _valid(job: dict) -> bool:
    what, when = job.get("what"), job.get("when")
    return (
        isinstance(what, str)
        and 0 < len(what) <= 50
        and bool(what.strip())
        and what.isprintable()
        and isinstance(when, str)
        and (
            when == "I løbet af dagen"
            or re.fullmatch(r"Kl\. (?:[01][0-9]|2[0-3])\.[0-5][0-9]", when) is not None
        )
        and _index(job.get("day"), 7)
        and _index(job.get("who"), _SLOTS)
        and isinstance(job.get("done"), bool)
    )


def _apply(jobs: list[dict], msg: dict) -> list[dict] | None:
    """Build one complete replacement, never an in-place or partial write."""
    keys = msg.keys() - _HEADER
    if msg["op"] == "add" and keys == {"days", "who", "what", "when"}:
        days = msg["days"]
        if (
            not isinstance(days, list)
            or not 1 <= len(days) <= 7
            or len(jobs) + len(days) > _MAX_JOBS
        ):
            return None
        job = {key: msg[key] for key in ("who", "what", "when")}
        if not all(_valid(dict(job, day=day, done=False)) for day in days) or len(set(days)) != len(
            days
        ):
            return None
        return jobs + [
            dict(job, id=uuid4().hex, what=job["what"].strip(), day=day, done=False) for day in days
        ]

    for i, old in enumerate(jobs):
        if old["id"] != msg.get("taskId"):
            continue
        if msg["op"] == "delete" and keys == {"taskId"}:
            return jobs[:i] + jobs[i + 1 :]
        if msg["op"] != "update" or keys != {"taskId", "changes"}:
            return None
        changes = msg["changes"]
        if not isinstance(changes, dict) or not changes or changes.keys() - _FIELDS:
            return None
        if old["done"] and changes.keys() != {"done"}:
            return None
        new = old | changes
        if not _valid(new):
            return None
        new["what"] = new["what"].strip()
        if new["who"] != old["who"]:
            original = old.get("original", old["who"])
            new.update(original=original, previous=old["who"], moved=new["who"] != original)
        return [*jobs[:i], new, *jobs[i + 1 :]]
    return None


def _dates(rule: dict, week: str) -> list[date]:
    """The rule's dates in one week. Calendar dates only, so a clock change or a new year moves nothing."""
    monday = date.fromisoformat(week)
    days = range(7) if rule["kind"] == "daily" else (rule["day"],)
    dates = [monday + timedelta(days=day) for day in days]
    until = rule["until"]
    return [
        day
        for day in dates
        if rule["from"] <= day.isoformat() and (not until or day.isoformat() <= until)
    ]


def _due(repeats: dict, week: str) -> dict[str, tuple[str, str, dict]]:
    """Every repeating chore of the week as planned, by an id that follows from its series and date."""
    return {
        job["id"]: (rule["id"], day.isoformat(), job)
        for rule in repeats["rules"]
        for day in _dates(rule, week)
        for job in [
            {
                **{key: rule[key] for key in ("who", "what", "when")},
                "id": uuid5(UUID(rule["id"]), day.isoformat()).hex,
                "day": day.weekday(),
                "done": False,
                "repeat": rule["kind"],
                "series": rule["id"],
            }
        ]
    }


def _compose(stored: dict, repeats: dict) -> dict:
    """The week as every screen sees it: repeating chores in a fixed order, then the week's own."""
    jobs = []
    for series, day, job in _due(repeats, stored["week"]).values():
        changes = repeats["days"].get(series, {}).get(day, {})
        if changes is not None:
            jobs.append(job | changes)
    return {
        "week": stored["week"],
        "revision": stored["revision"] + repeats["revision"],
        "jobs": jobs + stored["jobs"],
    }


def _start(repeats: dict, msg: dict) -> list[dict] | None:
    """New repeating chores: weekly on each given day, or daily from the one given day."""
    days, job = msg.get("days"), {key: msg.get(key) for key in ("who", "what", "when")}
    if (
        msg.keys() - _HEADER != {"days", "who", "what", "when", "repeat"}
        or msg["repeat"] not in _WEEKLY_ROWS
        or not isinstance(days, list)
        or not 1 <= len(days) <= (1 if msg["repeat"] == "daily" else 7)
        or not all(_valid(dict(job, day=day, done=False)) for day in days)
        or len(set(days)) != len(days)
        or sum(_WEEKLY_ROWS[rule["kind"]] for rule in repeats["rules"] if not rule["until"])
        + _WEEKLY_ROWS[msg["repeat"]] * len(days)
        > _MAX_REPEATS
    ):
        return None
    monday = date.fromisoformat(msg["week"])
    return repeats["rules"] + [
        dict(
            job,
            id=uuid4().hex,
            what=job["what"].strip(),
            kind=msg["repeat"],
            day=day,
            until=None,
            **{"from": (monday + timedelta(days=day)).isoformat()},
        )
        for day in days
    ]


def _onwards(repeats: dict, series: str, day: str, changes: dict | None) -> dict:
    """Change (or, without changes, end) a series from this date. The days before it stay as they were."""
    before = (date.fromisoformat(day) - timedelta(days=1)).isoformat()
    rules = []
    for rule in repeats["rules"]:
        if rule["id"] != series or (rule["until"] and rule["until"] < day):
            rules.append(rule)
            continue
        if rule["from"] < day:
            rules.append(rule | {"until": before})
        if changes is not None:
            rules.append(rule | changes | {"from": max(rule["from"], day)})
    # A single day's own change to the same thing is replaced; its tick, or its removal, stays.
    dropped = set(changes or ()) | (
        {"original", "previous", "moved"} if "who" in (changes or ()) else set()
    )
    days = {}
    for when, own in repeats["days"].get(series, {}).items():
        if when >= day and changes is None:
            continue
        if when >= day and own is not None:
            own = {key: value for key, value in own.items() if key not in dropped}
        if own != {}:
            days[when] = own
    return {"rules": rules, "days": repeats["days"] | {series: days}}


def _repeat(repeats: dict, week: dict, msg: dict) -> dict | None:
    """The repeating chores after a change that concerns one of them."""
    if msg["op"] == "add":
        rules = _start(repeats, msg)
        return rules and {"rules": rules, "days": repeats["days"]}
    found = _due(repeats, msg["week"]).get(msg.get("taskId", ""))
    onwards = "repeat" in msg
    if found is None or (onwards and msg["repeat"] != "future"):
        return None
    series, day, planned = found
    # The rules for one day's change also decide which changes a series accepts.
    single = {key: value for key, value in msg.items() if key != "repeat"}
    jobs = _apply(week["jobs"], single)
    if jobs is None:
        return None
    new = next((job for job in jobs if job["id"] == msg["taskId"]), None)
    if onwards:
        changes = msg.get("changes")
        if changes is not None and changes.keys() - _SERIES:
            return None
        return _onwards(repeats, series, day, changes and {key: new[key] for key in changes})
    own = new and {key: value for key, value in new.items() if planned.get(key) != value}
    days = {**repeats["days"].get(series, {}), day: own}
    if own == {}:
        days.pop(day)
    return {"rules": repeats["rules"], "days": repeats["days"] | {series: days}}


def _hidden_name(value: Any) -> bool:
    return isinstance(value, str) and 0 < len(value.strip()) <= 50 and value.isprintable()


class _Tasks:
    def __init__(self) -> None:
        self.lock = asyncio.Lock()
        self.people: list[str] | None = None
        self.listeners: dict[str, set[Callable[[dict | None], None]]] = {}

    async def load_people(self, hass: HomeAssistant) -> None:
        if self.people is None:
            data = await Store(hass, 1, _PEOPLE, private=True).async_load()
            if data is not None:
                if not _valid_people(data.get("people")):
                    raise ValueError("Invalid stored household labels")
                self.people = data["people"]

    @callback
    def subscribe(self, connection: Any, msg_id: int, week: str) -> Callable[[dict], None]:
        latest: dict | None = None

        @callback
        def push(snapshot: dict | None) -> None:
            nonlocal latest
            if snapshot is not None:
                latest = snapshot
            if latest is not None:
                event = latest if self.people is None else {**latest, "people": self.people}
                connection.send_message(websocket_api.event_message(msg_id, event))

        @callback
        def stop() -> None:
            if listeners := self.listeners.get(week):
                listeners.discard(push)
                if not listeners:
                    self.listeners.pop(week)

        # Register cleanup before awaiting disk, in case the socket closes during load.
        connection.subscriptions[msg_id] = stop
        return push


async def _save(hass: HomeAssistant, key: str, data: dict) -> None:
    await Store(hass, 1, key, private=True, atomic_writes=True).async_save(data)
    # HA Store may absorb a disk write error. Verify from a fresh reader before anyone is told.
    if await Store(hass, 1, key, private=True).async_load() != data:
        raise ValueError("Write unconfirmed")


def _iso(value: Any) -> bool:
    try:
        return date.fromisoformat(value).isoformat() == value
    except (TypeError, ValueError):
        return False


async def _read_repeats(hass: HomeAssistant) -> dict:
    data = await Store(hass, 1, _REPEATS, private=True).async_load()
    if data is None:
        return {"revision": 0, "rules": [], "days": {}}
    if (
        type(data["revision"]) is not int
        or data["revision"] < 0
        or any(
            not _valid(dict(rule, done=False))
            or not re.fullmatch("[0-9a-f]{32}", rule["id"])
            or rule["kind"] not in _WEEKLY_ROWS
            or not _iso(rule["from"])
            or not (rule["until"] is None or _iso(rule["until"]))
            for rule in data["rules"]
        )
        or not isinstance(data["days"], dict)
    ):
        raise ValueError("Invalid stored repeats")
    return data


async def _read(hass: HomeAssistant, week: str) -> dict:
    snapshot = await Store(hass, 1, f"{_KEY}.{week}", private=True).async_load()
    if snapshot is None:
        return {"week": week, "revision": 0, "jobs": []}
    jobs = snapshot["jobs"]
    if (
        snapshot["week"] != week
        or type(snapshot["revision"]) is not int
        or snapshot["revision"] < 0
        or not isinstance(jobs, list)
        or len(jobs) > _MAX_JOBS
        or any(not _valid(job) or not re.fullmatch("[0-9a-f]{32}", job["id"]) for job in jobs)
        or len({job["id"] for job in jobs}) != len(jobs)
    ):
        raise ValueError("Invalid stored week")
    return snapshot


async def _handle(hass: HomeAssistant, connection: Any, msg: dict, *, subscribe: bool) -> None:
    msg_id, week = msg["id"], msg["week"]
    user = getattr(connection, "user", None)
    if user is None or not user.is_active:
        connection.send_error(msg_id, websocket_api.ERR_UNAUTHORIZED, "Signed-in user required")
        return
    if not _monday(week) or (not subscribe and type(msg["revision"]) is not int):
        connection.send_error(msg_id, "invalid_task", "Invalid week or revision")
        return

    board: _Tasks = hass.data[_KEY]
    push = board.subscribe(connection, msg_id, week) if subscribe else None
    async with board.lock:
        try:
            stored = await _read(hass, week)
            repeats = await _read_repeats(hass)
            snapshot = _compose(stored, repeats)
            if subscribe:
                await board.load_people(hass)
        except Exception:
            if subscribe:
                connection.subscriptions.pop(msg_id, None)
            connection.send_error(msg_id, "storage_unavailable", "Cannot access household tasks")
            return

        if push is not None:
            if msg_id in connection.subscriptions:
                board.listeners.setdefault(week, set()).add(push)
                connection.send_result(msg_id)
                push(snapshot)
            return

        if msg["revision"] != snapshot["revision"]:
            connection.send_error(msg_id, "conflict", "Week has changed")
            return
        one_week = msg.get("taskId") not in _due(repeats, week) and "repeat" not in msg
        if one_week:
            jobs = _apply(stored["jobs"], msg)
            changed = jobs if jobs is None else {"week": week, "jobs": jobs}
            key, revision = f"{_KEY}.{week}", stored["revision"] + 1
        else:
            changed = _repeat(repeats, snapshot, msg)
            key, revision = _REPEATS, repeats["revision"] + 1
        if changed is not None:
            changed["revision"] = revision
            stored, repeats = (changed, repeats) if one_week else (stored, changed)
            snapshot = _compose(stored, repeats)
        if changed is None or len(snapshot["jobs"]) > _MAX_JOBS:
            connection.send_error(msg_id, "invalid_task", "Invalid task change")
            return

        try:
            await _save(hass, key, changed)
        except Exception:
            # It may already be durable. A retry could duplicate the user's intention.
            connection.send_error(msg_id, "unknown_error", "Write outcome unknown")
            return
        connection.send_result(msg_id, snapshot)
        for listener in tuple(board.listeners.get(week, ())):
            listener(snapshot)
        if one_week:
            return
        for other in [other for other in board.listeners if other != week]:
            try:
                snapshot = _compose(await _read(hass, other), repeats)
            except Exception:
                continue  # Its next change is refused as a conflict, and the panel reads the week again.
            for listener in tuple(board.listeners.get(other, ())):
                listener(snapshot)


async def _suggestions(hass: HomeAssistant, week: str, hidden: list[str]) -> dict:
    """What the family has had on the board at least twice lately, the most used first."""
    repeats = await _read_repeats(hass)
    counts: Counter[str] = Counter()
    names: dict[str, str] = {}
    for back in range(_USED_WEEKS):
        monday = (date.fromisoformat(week) - timedelta(weeks=back)).isoformat()
        for job in _compose(await _read(hass, monday), repeats)["jobs"]:
            counts[job["what"].casefold()] += 1
            names.setdefault(job["what"].casefold(), job["what"])
    used = [names[name] for name, count in counts.most_common(64) if count > 1]
    return {"used": used, "hidden": hidden}


@websocket_api.websocket_command(
    {vol.Required("type"): "podvoice/tasks_subscribe", vol.Required("week"): str}
)
@websocket_api.async_response
async def ws_tasks_subscribe(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    await _handle(hass, connection, msg, subscribe=True)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "podvoice/tasks_change",
        vol.Required("week"): str,
        vol.Required("revision"): int,
        vol.Required("op"): str,
        vol.Optional("days"): list,
        vol.Optional("what"): str,
        vol.Optional("when"): str,
        vol.Optional("who"): int,
        vol.Optional("taskId"): str,
        vol.Optional("changes"): dict,
        # On add: "weekly" or "daily". On a repeating chore: "future", or left out for that day alone.
        vol.Optional("repeat"): str,
    }
)
@websocket_api.async_response
async def ws_tasks_change(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    await _handle(hass, connection, msg, subscribe=False)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "podvoice/tasks_suggestions",
        vol.Required("week"): str,
        vol.Exclusive("hide", "change"): str,
        vol.Exclusive("show", "change"): str,
    }
)
@websocket_api.async_response
async def ws_tasks_suggestions(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    """The names the panel suggests for a new chore, and those the family took off that list."""
    user = getattr(connection, "user", None)
    if user is None or not user.is_active:
        connection.send_error(msg["id"], websocket_api.ERR_UNAUTHORIZED, "Signed-in user required")
        return
    name = msg.get("hide", msg.get("show"))
    if not _monday(msg["week"]) or (name is not None and not _hidden_name(name)):
        connection.send_error(msg["id"], "invalid_task", "Invalid week or name")
        return
    board: _Tasks = hass.data[_KEY]
    async with board.lock:
        try:
            data = await Store(hass, 1, _HIDDEN, private=True).async_load()
            hidden = data["hidden"] if data else []
            if not isinstance(hidden, list) or not all(map(_hidden_name, hidden)):
                raise ValueError("Invalid stored suggestions")
            answer = await _suggestions(hass, msg["week"], hidden)
        except Exception:
            connection.send_error(msg["id"], "storage_unavailable", "Cannot access household tasks")
            return
        if name is not None:
            name = name.strip()
            wanted = [item for item in hidden if item.casefold() != name.casefold()]
            if "hide" in msg:
                wanted.append(name)
            if len(wanted) > _MAX_HIDDEN:
                connection.send_error(msg["id"], "invalid_task", "Too many hidden names")
                return
            try:
                if wanted != hidden:
                    await _save(hass, _HIDDEN, {"hidden": wanted})
            except Exception:
                connection.send_error(msg["id"], "unknown_error", "Write outcome unknown")
                return
            answer["hidden"] = wanted
        connection.send_result(msg["id"], answer)


@websocket_api.require_admin
@websocket_api.websocket_command(
    {vol.Required("type"): "podvoice/tasks_configure", vol.Required("people"): list}
)
@websocket_api.async_response
async def ws_tasks_configure(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    """Set private household labels without editing or reordering any week's tasks."""
    if not connection.user.is_active:
        connection.send_error(msg["id"], websocket_api.ERR_UNAUTHORIZED, "Active admin required")
        return
    if not _valid_people(msg["people"]):
        connection.send_error(msg["id"], "invalid_people", "Four distinct names required")
        return
    board: _Tasks = hass.data[_KEY]
    data = {"people": msg["people"]}
    async with board.lock:
        try:
            await _save(hass, _PEOPLE, data)
        except Exception:
            connection.send_error(msg["id"], "unknown_error", "Write outcome unknown")
            return
        board.people = data["people"]
        connection.send_result(msg["id"], {"configured": True})
        for listeners in tuple(board.listeners.values()):
            for push in tuple(listeners):
                push(None)


async def async_setup_services(hass: HomeAssistant, entry: ConfigEntry) -> list[str]:
    """Register once across entry reloads. No storage access until a panel asks."""
    if _KEY not in hass.data:
        websocket_api.async_register_command(hass, ws_tasks_subscribe)
        websocket_api.async_register_command(hass, ws_tasks_change)
        websocket_api.async_register_command(hass, ws_tasks_suggestions)
        websocket_api.async_register_command(hass, ws_tasks_configure)
        hass.data[_KEY] = _Tasks()
    return []
