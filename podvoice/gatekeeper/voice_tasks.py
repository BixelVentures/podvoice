"""Voice reads, ticks off and adds household chores through Pligter's own Home Assistant contract.

One authenticated websocket per call: subscribe to the week, then at most one accepted change
based on the revision just read. »conflict« is the integration's proof that nothing was written,
so the change is worked out once more from the newer week; an unproven write is never sent again.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from .data_result import fitted, missed, refused
from .voice_rooms import _variants

NAME = "podview_tasks"
ZONE = ZoneInfo("Europe/Copenhagen")
_BUDGET_S = 8.0
WEEKDAYS = ("mandag", "tirsdag", "onsdag", "torsdag", "fredag", "lørdag", "søndag")
# The panel's own names until the household has given its own (podview/src/lib/ha/tasks.ts).
_UNNAMED = ["Barn 1", "Barn 2", "Voksen 1", "Voksen 2"]
_ANY_TIME = "I løbet af dagen"
# The answers that prove nothing was written. invalid_format: an older integration without repeats.
_NOT_WRITTEN = frozenset(
    {"conflict", "invalid_task", "storage_unavailable", "unauthorized", "invalid_format"}
)

DECLARATION = {
    "name": NAME,
    "description": (
        "Familiens pligter. op read læser en dag; done krydser af, undo fjerner krydset (task = id "
        "eller titel); add tilføjer what til person, med repeat hver uge eller hver dag. day er "
        "dato, ugedag, »i dag« eller »i morgen« (udeladt = i dag); done forud kræver dato. Kan ikke slette."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "op": {"type": "string", "enum": ["read", "done", "undo", "add"]},
            "day": {"type": "string", "maxLength": 20},
            "person": {"type": "string", "maxLength": 32},
            "task": {"type": "string", "maxLength": 60},
            "what": {"type": "string", "minLength": 1, "maxLength": 50},
            "time": {"type": "string", "pattern": "^([01][0-9]|2[0-3]):[0-5][0-9]$"},
            "repeat": {"type": "string", "enum": ["weekly", "daily"]},
            "from": {"type": "integer", "minimum": 0},
        },
        "required": ["op"],
        "additionalProperties": False,
    },
}


@dataclass(frozen=True)
class _Board:
    revision: int
    jobs: list[dict]
    people: list[str]


_UNAVAILABLE = refused("tasks_unavailable", "Pligterne kan ikke læses lige nu. Intet blev ændret.")
_UNKNOWN = refused(
    "unknown_outcome",
    "Det er ikke bekræftet, om ændringen blev gemt. Prøv ikke igen; se listen på skærmen.",
    possible_send=True,
)


def day(text: str, today: date, *, this_week: bool = False) -> date | None:
    """A date, »i dag«, »i morgen«, »i går«, »i mandags« or a weekday.

    A weekday is the coming one (today included), or this week's: a chore someone says is done
    was on the board's week, not on next week's.
    """
    folded = re.sub(r"^(?:på|om)\s+|^i\s+", "", text.strip().casefold())
    if folded in ("", "dag", "today", "formiddag", "eftermiddag", "aften"):
        return today
    if folded.removesuffix("s") in WEEKDAYS and folded.endswith("s"):
        back = (today.weekday() - WEEKDAYS.index(folded.removesuffix("s")) - 1) % 7 + 1
        return today - timedelta(days=back)
    offset = {"morgen": 1, "overmorgen": 2, "går": -1}.get(folded)
    if offset is not None:
        return today + timedelta(days=offset)
    if folded in WEEKDAYS:
        ahead = WEEKDAYS.index(folded) - today.weekday()
        return today + timedelta(days=ahead if this_week else ahead % 7)
    try:
        return date.fromisoformat(folded)
    except ValueError:
        return None


def _person(people: list[str], text: str) -> int | None:
    folded = re.sub(r"['\u2019]s?$", "", text.strip().casefold())
    forms = _variants(folded) | {folded.removesuffix("s")}
    found = [i for i, name in enumerate(people) if name.casefold() in forms]
    return found[0] if len(found) == 1 else None


def _row(job: dict, people: list[str]) -> dict:
    row = {"id": job["id"][:8], "what": job["what"], "person": people[job["who"]]}
    if job["when"] != _ANY_TIME:
        row["time"] = job["when"].removeprefix("Kl. ")
    if job.get("repeat"):
        row["repeat"] = job["repeat"]
    return {**row, "done": job["done"]}


def _match(jobs: list[dict], text: str) -> list[dict]:
    wanted = text.strip().casefold()
    exact = [job for job in jobs if wanted in (job["id"][:8], job["what"].casefold())]
    words = re.findall(r"\w+", wanted)
    return exact or [
        job
        for job in jobs
        if words and all(any(f in job["what"].casefold() for f in _variants(w)) for w in words)
    ]


def _plan(board: _Board, when: date, args: dict) -> tuple[dict | None, dict]:
    """The one change this request means on this board (None = nothing to send), and its answer."""
    op, people = args["op"], board.people
    jobs = sorted(
        (job for job in board.jobs if job["day"] == when.weekday()),
        key=lambda job: (job["when"] != _ANY_TIME, job["when"]),
    )
    base: dict[str, Any] = {"date": when.isoformat(), "weekday": WEEKDAYS[when.weekday()]}
    who = None
    if args.get("person"):
        who = _person(people, args["person"])
        if who is None:
            return None, refused(
                "unknown_person", "Personen er ikke på pligttavlen.", people=people
            )
        jobs = [job for job in jobs if job["who"] == who]
    if op == "read":
        base |= {"count": len(jobs), "left": sum(not job["done"] for job in jobs)}
        rows = [_row(job, people) for job in jobs]
        return None, {
            "ok": True,
            "data": fitted(base, "tasks", rows, args.get("from", 0), "more_from"),
        }
    if op == "add":
        what = " ".join((args.get("what") or "").split())
        if not what or who is None:
            text = "Spørg, hvem pligten er til." if what else "Spørg, hvad pligten er."
            return None, refused("missing_detail", text, people=people)
        clock = args.get("time")
        repeat = args.get("repeat")
        at = "Kl. " + clock.replace(":", ".") if clock else _ANY_TIME
        same = next(
            (
                j
                for j in jobs
                if j["what"].casefold() == what.casefold()
                and j["when"] == at
                and (not repeat or j.get("repeat") == repeat)
            ),
            None,
        )
        if same is not None:
            row = {**base, "already": True, "task": _row(same, people)}
            return None, {"ok": True, "data": row}
        change = {"op": "add", "days": [when.weekday()], "who": who, "what": what, "when": at}
        task = {"what": what, "person": people[who], "done": False}
        if clock:
            task["time"] = at.removeprefix("Kl. ")
        if repeat:
            change["repeat"] = task["repeat"] = repeat
        return change, {"ok": True, "data": {**base, "added": task}}
    done = op == "done"
    found = _match(jobs, args.get("task") or "")
    # The same chore twice on a day: the one the request can change is the one it means.
    found = [job for job in found if job["done"] != done] or found
    if len(found) != 1:
        rows = [_row(job, people) for job in found or jobs]
        if found:
            text = "Flere pligter passer. Spørg hvilken."
            return None, refused("ambiguous", text, tasks=rows[:8])
        text = "Den pligt er ikke på dagens liste. Intet blev ændret."
        return None, missed("unknown_task", text, "tasks", rows)
    job = found[0]
    data = {**base, "task": {**_row(job, people), "done": done}}
    if job["done"] == done:
        return None, {"ok": True, "data": {**data, "already": True}}
    return {"op": "update", "taskId": job["id"], "changes": {"done": done}}, {
        "ok": True,
        "data": data,
    }


class _Week:
    """One week's subscription on an open socket; the newest board and the change's answer."""

    def __init__(self, socket: Any, week: str) -> None:
        self.socket, self.week = socket, week
        self.board: _Board | None = None

    async def open(self, token: str) -> bool:
        if (await self.socket.receive_json()).get("type") != "auth_required":
            return False
        await self.socket.send_json({"type": "auth", "access_token": token})
        if (await self.socket.receive_json()).get("type") != "auth_ok":
            return False
        await self.socket.send_json(
            {"id": 1, "type": "podvoice/tasks_subscribe", "week": self.week}
        )
        while self.board is None:
            message = await self.next()
            if message.get("type") == "result" and message.get("success") is not True:
                return False
        return True

    async def next(self) -> dict:
        message = await self.socket.receive_json()
        if not isinstance(message, dict):
            raise ValueError("invalid_message")
        if message.get("type") == "event" and message.get("id") == 1:
            event = message["event"]
            people = event.get("people") or _UNNAMED
            if event["week"] != self.week or len(people) != len(_UNNAMED):
                raise ValueError("invalid_week")
            self.board = _Board(event["revision"], list(event["jobs"]), list(people))
        return message

    async def change(self, identifier: int, change: dict) -> str:
        """»ok«, or the integration's own refusal code."""
        assert self.board is not None
        command = {
            "id": identifier,
            "type": "podvoice/tasks_change",
            "week": self.week,
            "revision": self.board.revision,
            **change,
        }
        await self.socket.send_json(command)
        while True:
            message = await self.next()
            if message.get("type") == "result" and message.get("id") == identifier:
                if message.get("success") is True:
                    return "ok"
                return str((message.get("error") or {}).get("code"))


async def run(
    connect: Callable[[], Any],
    token: str,
    args: dict,
    current: Callable[[], bool],
    now: datetime | None = None,
) -> dict:
    today = (now or datetime.now(ZONE)).astimezone(ZONE).date()
    when = day(args.get("day", ""), today, this_week=args["op"] in ("done", "undo"))
    if when is None:
        return refused("bad_args", "Dagen skal være en dato, en ugedag, »i dag« eller »i morgen«.")
    if args["op"] == "done" and when > today and args["day"].strip() != when.isoformat():
        # »Søndag« said on a Monday is as likely the Sunday that was: only a date ticks a chore off ahead.
        weekday = WEEKDAYS[when.weekday()]
        text = (
            f"Det er {weekday} den {when.isoformat()}, som ikke er kommet endnu. Spørg, hvilken dag der "
            "menes, og kald så igen med datoen. Intet blev ændret."
        )
        return refused("coming_day", text, date=when.isoformat(), weekday=weekday)
    week = (when - timedelta(days=when.weekday())).isoformat()
    sent = False
    try:
        async with asyncio.timeout(_BUDGET_S), connect() as socket:
            view = _Week(socket, week)
            if not await view.open(token) or view.board is None:
                return dict(_UNAVAILABLE)
            for identifier in (2, 3):
                change, answer = _plan(view.board, when, args)
                if change is None:
                    return answer
                if not current():
                    return refused("stale", "Samtalen er slut. Intet blev ændret.")
                sent = True
                code = await view.change(identifier, change)
                if code == "ok":
                    return answer
                if code not in _NOT_WRITTEN:
                    return dict(_UNKNOWN)
                sent = False  # The integration says nothing was written.
                if code != "conflict":
                    return refused(
                        "rejected", "Pligttavlen tog ikke imod ændringen. Intet blev gemt."
                    )
            return refused("conflict", "Pligterne blev ændret samtidig. Intet blev gemt.")
    except Exception:  # No socket text, token or household name reaches a log or the model.
        return dict(_UNKNOWN if sent else _UNAVAILABLE)
