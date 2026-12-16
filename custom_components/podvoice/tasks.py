"""Shared household chores. Each Monday's week is an independent HA Store."""

from __future__ import annotations

import asyncio
import re
from collections.abc import Callable
from datetime import date
from typing import Any
from uuid import uuid4

import voluptuous as vol
from homeassistant.components import websocket_api
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.storage import Store

_KEY = "podvoice.tasks"
_PEOPLE = f"{_KEY}.people"
_SLOTS = 4
_MAX_JOBS = 256
_FIELDS = {"what", "when", "who", "day", "done"}
_HEADER = {"id", "type", "op", "week", "revision"}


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


async def _read(store: Store, week: str) -> dict:
    snapshot = await store.async_load()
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
            store = Store(hass, 1, f"{_KEY}.{week}", private=True, atomic_writes=True)
            snapshot = await _read(store, week)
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
        jobs = _apply(snapshot["jobs"], msg)
        if jobs is None:
            connection.send_error(msg_id, "invalid_task", "Invalid task change")
            return
        snapshot = {"week": week, "revision": msg["revision"] + 1, "jobs": jobs}

        try:
            await store.async_save(snapshot)
            # HA Store may absorb a disk write error. Verify from a fresh reader before push.
            if await Store(hass, 1, store.key).async_load() != snapshot:
                raise ValueError("Write unconfirmed")
        except Exception:
            # It may already be durable. A retry could duplicate the user's intention.
            connection.send_error(msg_id, "unknown_error", "Write outcome unknown")
            return
        connection.send_result(msg_id, snapshot)
        for listener in tuple(board.listeners.get(week, ())):
            listener(snapshot)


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
    }
)
@websocket_api.async_response
async def ws_tasks_change(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    await _handle(hass, connection, msg, subscribe=False)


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
            await Store(hass, 1, _PEOPLE, private=True, atomic_writes=True).async_save(data)
            if await Store(hass, 1, _PEOPLE, private=True).async_load() != data:
                raise ValueError("Write unconfirmed")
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
        websocket_api.async_register_command(hass, ws_tasks_configure)
        hass.data[_KEY] = _Tasks()
    return []
