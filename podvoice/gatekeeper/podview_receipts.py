"""Bounded completed-tool receipts; no URLs, generated facts or provider calls.

The conversation owner offers only successfully submitted current results. This
optional sink never awaits speech work. Public routes must enforce ingress/room
access before looking up the opaque receipt IDs. No status-log inference.
"""

from __future__ import annotations

import asyncio
import copy
import json
import logging
import math
import re
import secrets
import time
from collections.abc import Callable
from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

if TYPE_CHECKING:
    from .history import History

from .podview_board import used, valid_board
from .podview_enrichment import AnswerCardSummarizer, VisualSelector
from .podview_presentation import validate_interaction
from .podview_voice_faults import record_voice_event
from .podview_weather import MAX_CURRENT_AGE_S, MAX_RETRIEVAL_AGE_S, weather_projection

_LOG = logging.getLogger("podvoice.podview")
# How long Svar may show »Svarer…« for a card on its way before giving up on it.
CARD_BUILDING_S = 15.0


def _text(value: object, maximum: int) -> bool:
    return isinstance(value, str) and 0 < len(value) <= maximum


def validated_archive_display(value: object) -> dict | None:
    """Validate only the passive closed display shape; never restore a receipt lease."""

    def text(value, maximum):
        return _text(value, maximum) and bool(value.strip())

    try:
        if (
            type(value) is not dict
            or set(value) != {"receiptId", "family", "title", "observedAt", "content", "provenance"}
            or type(value["receiptId"]) is not str
            or re.fullmatch(r"[a-f0-9]{32}", value["receiptId"]) is None
            or not text(value["title"], 160)
            or type(value["observedAt"]) not in (int, float)
            or not 0 <= value["observedAt"] <= time.time() + 5
            or type(value["provenance"]) is not dict
            or set(value["provenance"]) != {"kind"}
            or value["provenance"]["kind"]
            not in {"tool_result", "ha_weather", "owner_sources", "ai_explanation", "home_result"}
            or len(json.dumps(value, ensure_ascii=False, allow_nan=False).encode()) > 65536
        ):
            return None
        content, family = value["content"], value["family"]
        additions = {
            "concise": set(),
            "comparison": {"columns", "items"},
            "choices": {"items"},
            "chart": {"items", "unit", "unitSingular"},
            "steps": {"steps"},
            "checklist": {"items"},
            "fact-card": {"facts"},
            "answer-timeline": {"events"},
            "simple-diagram": {"nodes"},
            "sourced-image": {"image"},
            "sport-result": {"match", "scorers"},
            "key-points": {"points"},
            "board": {"topic", "hero", "facts", "actions"},
        }
        if family not in additions or type(content) is not dict:
            return None
        expected = {"summary", "sources"} | additions[family]
        if family == "concise" and "interaction" in content:
            if value["provenance"]["kind"] != "ai_explanation":
                return None
            validate_interaction(content["interaction"])
            expected.add("interaction")
        if family == "simple-diagram" and "illustration" in content:
            expected.add("illustration")
        if set(content) != expected or not text(content["summary"], 600):
            return None
        sources = content["sources"]
        if type(sources) is not list or not 1 <= len(sources) <= 4:
            return None
        source_ids = set()
        ai = value["provenance"]["kind"] == "ai_explanation"
        for source in sources:
            if type(source) is not dict or not text(source.get("id"), 80):
                return None
            if source["id"] in source_ids or not text(source.get("label"), 120):
                return None
            source_ids.add(source["id"])
            if source.get("kind") == "owner_receipt":
                if (
                    set(source) != {"id", "label", "kind", "receiptId", "scope"}
                    or source["receiptId"] != value["receiptId"]
                    or source["scope"]
                    not in ({"tool_result", "conversation_answer"} if ai else {"tool_result"})
                ):
                    return None
            elif (
                set(source) != {"id", "label", "url", "scope"}
                or not text(source.get("scope"), 240)
                or not _archive_link(source.get("url"))
            ):
                return None

        def rows(key, maximum, fields):
            values = content[key]
            if type(values) is not list or not 1 <= len(values) <= maximum:
                return False
            ids = set()
            for row in values:
                if type(row) is not dict or set(row) != {"id", *fields}:
                    return False
                if not text(row["id"], 80) or row["id"] in ids:
                    return False
                ids.add(row["id"])
                for name, bound in fields.items():
                    if bound and not text(row[name], bound):
                        return False
                if "sourceId" in fields and row["sourceId"] not in source_ids:
                    return False
            return True

        if family == "comparison":
            if not rows("columns", 3, {"label": 80}) or not rows(
                "items", 6, {"label": 80, "values": 0, "sourceId": 0}
            ):
                return None
            if any(
                type(row["values"]) is not list
                or len(row["values"]) != len(content["columns"])
                or any(not text(v, 80) for v in row["values"])
                for row in content["items"]
            ):
                return None
        elif family == "chart":
            if (
                ai
                or not text(content["unit"], 24)
                or not text(content["unitSingular"], 24)
                or not rows("items", 8, {"label": 80, "value": 0, "sourceId": 0})
            ):
                return None
            if any(
                type(row["value"]) not in (int, float) or not -1e9 <= row["value"] <= 1e9
                for row in content["items"]
            ):
                return None
        elif family in {
            "choices",
            "checklist",
            "fact-card",
            "steps",
            "answer-timeline",
            "simple-diagram",
        }:
            key, maximum, fields = {
                "choices": ("items", 6, {"label": 80, "detail": 200, "sourceId": 0}),
                "checklist": ("items", 12, {"label": 160, "checked": 0, "sourceId": 0}),
                "fact-card": ("facts", 6, {"label": 80, "value": 80, "detail": 200, "sourceId": 0}),
                "steps": ("steps", 12, {"text": 300, "sourceId": 0}),
                "answer-timeline": (
                    "events",
                    8,
                    {"time": 80, "label": 120, "detail": 240, "status": 0, "sourceId": 0},
                ),
                "simple-diagram": ("nodes", 5, {"label": 80, "detail": 200, "sourceId": 0}),
            }[family]
            if not rows(key, maximum, fields) or (ai and family == "fact-card"):
                return None
            if family == "checklist" and any(
                type(row["checked"]) is not bool or (ai and row["checked"]) for row in content[key]
            ):
                return None
            if family == "answer-timeline" and any(
                row["status"] not in ({"planned"} if ai else {"planned", "observed"})
                for row in content[key]
            ):
                return None
        elif family == "board":
            if not ai or not valid_board({k: content[k] for k in additions[family]}):
                return None
        elif family == "key-points":
            if not rows("points", 4, {"text": 240, "sourceId": 0}):
                return None
        elif family == "sport-result":
            match = content["match"]
            if type(match) is not dict or set(match) != {
                "home",
                "away",
                "homeScore",
                "awayScore",
                "date",
                "competition",
            }:
                return None
            if not all(text(match[k], 80) for k in ("home", "away", "date")) or (
                match["competition"] is not None and not text(match["competition"], 80)
            ):
                return None
            scores = (match["homeScore"], match["awayScore"])
            if (scores[0] is None) != (scores[1] is None) or any(
                v is not None and (type(v) is not int or not 0 <= v <= 999) for v in scores
            ):
                return None
            scorers = content["scorers"]
            if type(scorers) is not list or len(scorers) > 12:
                return None
            for row in scorers:
                if (
                    type(row) is not dict
                    or set(row) != {"id", "team", "name", "minute", "sourceId"}
                    or row["team"] not in {"home", "away"}
                    or not text(row["name"], 80)
                    or (row["minute"] is not None and not text(row["minute"], 24))
                    or row["sourceId"] not in source_ids
                ):
                    return None
        for name in ("image", "illustration"):
            if name not in content:
                continue
            image = content[name]
            if type(image) is not dict or set(image) != {
                "url",
                "alt",
                "caption",
                "credit",
                "kind",
                "sourceId",
            }:
                return None
            if (
                not all(
                    text(image[k], maximum)
                    for k, maximum in {
                        "url": 2048,
                        "alt": 300,
                        "caption": 300,
                        "credit": 160,
                    }.items()
                )
                or image["sourceId"] not in source_ids
            ):
                return None
            if image["kind"] not in (
                {"illustration"}
                if name == "illustration"
                else {"photo", "illustration", "album_cover"}
            ):
                return None
            if ai:
                if (
                    image["url"] != "assets/bicycle-drivetrain-illustration.webp"
                    or image["kind"] != "illustration"
                ):
                    return None
            elif not _archive_link(image["url"], image=True):
                return None
            if image["kind"] == "album_cover" and (
                image["credit"] != "Spotify"
                or re.fullmatch(r"https://i\.scdn\.co/image/[a-f0-9]{40}", image["url"]) is None
            ):
                return None
        return copy.deepcopy(value)
    except (ValueError, TypeError, KeyError, OverflowError, RecursionError):
        return None


def _archive_link(value, *, image: bool = False) -> bool:
    if not _text(value, 2048) or re.search(r"[\s\\]", value):
        return False
    if not image and value == "example-sources.html":
        return True
    parsed = urlsplit(value)
    return (
        parsed.scheme == "https"
        and bool(parsed.hostname)
        and not parsed.username
        and not parsed.password
    )


def _weather_result(response: dict) -> dict:
    """Decode only the exact loss-aware owner packing; absent values stay absent."""
    data = response.get("data")
    result = data.get("result") if isinstance(data, dict) else None
    packed = result.get("forecast") if isinstance(result, dict) else None
    if not isinstance(packed, dict):
        return response
    assert isinstance(data, dict) and isinstance(result, dict)
    columns, rows = packed.get("columns"), packed.get("rows")
    if (
        packed.get("format") != "columnar; null means absent or null; no values inferred"
        or packed.get("coverage") != "Only listed timestamps; continuity is not implied."
        or not isinstance(columns, list)
        or not 1 <= len(columns) <= 32
        or not all(_text(c, 64) for c in columns)
        or len(set(columns)) != len(columns)
        or "datetime" not in columns
        or not isinstance(rows, list)
        or not 1 <= len(rows) <= 512
        or type(packed.get("total_rows")) is not int
        or not len(rows) <= packed["total_rows"] <= 512
        or type(packed.get("returned_rows")) is not int
        or packed["returned_rows"] != len(rows)
        or type(packed.get("truncated")) is not bool
        or packed["truncated"] != (len(rows) < packed["total_rows"])
        or any(not isinstance(row, list) or len(row) != len(columns) for row in rows)
    ):
        return {}
    decoded = [
        {key: value for key, value in zip(columns, row, strict=True) if value is not None}
        for row in rows
    ]
    if packed.get("coverage_start") != decoded[0].get("datetime") or packed.get(
        "coverage_end"
    ) != decoded[-1].get("datetime"):
        return {}
    return {**response, "data": {**data, "result": {**result, "forecast": decoded}}}


_TZ = ZoneInfo("Europe/Copenhagen")
_WEEKDAYS = ("mandag", "tirsdag", "onsdag", "torsdag", "fredag", "lørdag", "søndag")
_MONTHS = (
    "januar",
    "februar",
    "marts",
    "april",
    "maj",
    "juni",
    "juli",
    "august",
    "september",
    "oktober",
    "november",
    "december",
)


def requested_day(question: object, now: float) -> tuple[date, str] | None:
    """The day a Danish weather question asks about; None means now/today."""
    if not isinstance(question, str) or len(question) > 1200:
        return None
    text = question.casefold()
    today = datetime.fromtimestamp(now, _TZ).date()
    if re.search(r"\bi\s*overmorgen\b|\bovermorgen\b", text):
        return today + timedelta(days=2), "i overmorgen"
    if re.search(r"\bi\s*morgen\b|\bimorgen\b", text) and not re.search(r"\bi\s*morges\b", text):
        return today + timedelta(days=1), "i morgen"
    for index, name in enumerate(_WEEKDAYS):
        if re.search(rf"\b(?:på\s+)?{name}(?:en)?\b", text):
            ahead = (index - today.weekday()) % 7
            if ahead == 0:
                return None
            return today + timedelta(days=ahead), name
    return None


def _day_label(day: date) -> str:
    return f"{_WEEKDAYS[day.weekday()]} {day.day}. {_MONTHS[day.month - 1]}"


def _forecast_day_facts(data: dict, day: date, phrase: str) -> list[dict] | None:
    rows = []
    for row in data.get("forecast") or []:
        try:
            when = datetime.fromisoformat(row["datetime"]).astimezone(_TZ).date()
        except (KeyError, TypeError, ValueError):
            continue
        if when == day:
            rows.append(row)
    if not rows:
        return None
    unit = data["units"]["temperature"]
    detail = (
        f"Prognose for {phrase} {_day_label(day)}"
        if phrase not in _WEEKDAYS
        else (f"Prognose for {_day_label(day)}")
    )
    if data.get("forecastType") == "daily":
        high = rows[0].get("highTemperature")
        low = rows[0].get("lowTemperature")
        condition = rows[0].get("condition")
        rain = rows[0].get("precipitation_probability")
    else:
        temps = [r["temperature"] for r in rows if isinstance(r.get("temperature"), (int, float))]
        high = max(temps) if temps else None
        low = min(temps) if temps else None
        midday = min(
            rows,
            key=lambda r: abs(datetime.fromisoformat(r["datetime"]).astimezone(_TZ).hour - 13),
        )
        condition = midday.get("condition")
        chances = [
            r["precipitation_probability"]
            for r in rows
            if isinstance(r.get("precipitation_probability"), (int, float))
        ]
        rain = max(chances) if chances else None
    facts = []
    if condition is not None:
        facts.append({"label": "Vejrforhold", "value": condition, "detail": detail})
    if high is not None:
        facts.append({"label": "Højeste", "value": f"{high} {unit}", "detail": detail})
    if low is not None:
        facts.append({"label": "Laveste", "value": f"{low} {unit}", "detail": detail})
    if rain is not None:
        facts.append({"label": "Risiko for regn", "value": f"{round(rain)} %", "detail": detail})
    return facts or None


def _facts(
    tool_name: str, result: object, question: str | None = None
) -> tuple[str, list[dict], bool, dict] | None:
    if not isinstance(result, dict) or result.get("ok") is not True:
        return None
    if tool_name in {"weather_forecast", "HassGetWeather"}:
        projected = weather_projection(_weather_result(result))
        if projected["status"] != "observed":
            return None
        data = projected["data"]
        asked = requested_day(question, time.time())
        day_facts = _forecast_day_facts(data, *asked) if asked is not None else None
        if day_facts is not None and asked is not None:
            return (
                f"Vejret i {data['location']} {asked[1] if asked[1] not in _WEEKDAYS else 'på ' + asked[1]}",
                day_facts,
                False,
                {
                    "kind": "ha_weather",
                    "source": data["source"],
                    "retrievedAt": data["retrievedAt"],
                    "stateUpdatedAt": data["stateUpdatedAt"],
                    "validUntil": math.floor(
                        (
                            datetime.fromisoformat(data["retrievedAt"]).timestamp()
                            + MAX_RETRIEVAL_AGE_S
                        )
                        * 1000
                    )
                    / 1000,
                },
            )
        facts = []
        current = data["current"]
        if current and current["temperature"] is not None:
            facts.append(
                {
                    "label": "Temperatur",
                    "value": f"{current['temperature']} {data['units']['temperature']}",
                    "detail": "Aktuel måling",
                }
            )
        if current and current["condition"] is not None:
            facts.append(
                {
                    "label": "Vejrforhold",
                    "value": current["condition"],
                    "detail": "Aktuel måling",
                }
            )
        if not facts:
            return None
        provenance = {
            "kind": "ha_weather",
            "source": data["source"],
            "retrievedAt": data["retrievedAt"],
            "stateUpdatedAt": data["stateUpdatedAt"],
            # Wire clocks are parsed at millisecond precision by the shared client.
            # Shorten expiry to that precision; never round a source lease upward.
            "validUntil": math.floor(
                min(
                    datetime.fromisoformat(data["retrievedAt"]).timestamp() + MAX_RETRIEVAL_AGE_S,
                    datetime.fromisoformat(data["stateUpdatedAt"]).timestamp() + MAX_CURRENT_AGE_S,
                )
                * 1000
            )
            / 1000,
        }
        return f"Vejret i {data['location']}", facts, False, provenance
    if tool_name == "google_web_sogning":
        data = result.get("data")
        if isinstance(data, dict):
            if data.get("success") is not True:
                return None
            data = data.get("result")
        if isinstance(data, (int, float)) and not isinstance(data, bool) and math.isfinite(data):
            data = str(data)
        if not _text(data, 80):
            return None
        # A scalar does not gain invented context, citations or automatic visual value.
        return (
            "Resultat fra webopslaget",
            [
                {
                    "label": "Svar",
                    "value": data,
                    "detail": "Ekstern kildehenvisning blev ikke leveret",
                }
            ],
            False,
            {"kind": "tool_result"},
        )
    return None


def _same_answer(left: tuple, right: tuple) -> bool:
    """One question: same owner, session, generation and user input.

    Live may answer one question through several delegations (Green 13 Nov: four
    searches for one match, each its own task), so turn and task may differ; the
    user's input revision is what makes a new question and a new card.
    """
    return (
        left[0] is right[0]
        and left[1:3] == right[1:3]
        and left[4] == right[4]
        and left[6] == right[6]
    )


def _web_text(result: object) -> str | None:
    """The web tool's own text, bounded; the card model reads it, nothing is shown verbatim."""
    if not isinstance(result, dict) or result.get("ok") is not True:
        return None
    data = result.get("data")
    if isinstance(data, dict) and data.get("success") is True:
        data = data.get("result")
    if isinstance(data, dict) and isinstance(data.get("output"), str):
        data = data["output"]
    if isinstance(data, (int, float)) and not isinstance(data, bool):
        data = str(data)
    if not isinstance(data, str):
        try:
            data = json.dumps(data, ensure_ascii=False)
        except (TypeError, ValueError):
            return None
    data = data.strip()
    return data[:4000] if data else None


class VisualReceiptOwner:
    """Owner-bound, bounded optional sink. Caller closes it with the add-on owner."""

    def __init__(self, *, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._rooms: dict[str, dict] = {}
        self._closed = False
        self._history: dict[str, dict] = {}
        self._history_boot: str | None = None
        self._durable_history: History | None = None
        self._durable_revision = -1
        self._durable_failed = False
        self._selector: VisualSelector | None = None
        self._selection: asyncio.Task | None = None
        self._research_mode = False
        self._research_admitted = False
        self._subscribers: dict[asyncio.Event, tuple[str, asyncio.AbstractEventLoop]] = {}
        self._summarizer: AnswerCardSummarizer | None = None
        self.new_answers = False
        self._card_tasks: dict[str, asyncio.Task] = {}
        self._card_sources: dict[str, dict] = {}
        self._pending_removals: list[tuple[str, dict]] = []
        self._writes: set[asyncio.Task] = set()
        self._write_lock = asyncio.Lock()

    def bind_history_boot(self, boot: str) -> None:
        """New bridge revisions reload passive snapshots, never current receipt authority."""
        if self._history_boot != boot:
            self._history.clear()
            self._history_boot = boot

    def bind_history(self, history: History | None) -> None:
        """Startup-only existing History binding; no second store or public admission."""
        if self._closed:
            return
        if self._durable_history is not history:
            self._durable_history = history
            self._durable_revision = -1
            self._durable_failed = history is not None and not history.visual_saved
            self._history.clear()

    def history_persistence_status(self) -> str:
        """Internal result only; the existing closed history wire DTO is unchanged."""
        if self._durable_history is None:
            return "disabled"
        if self._writes:
            return "pending"
        return (
            "saved"
            if not self._durable_failed and self._durable_history.visual_saved
            else "not_saved"
        )

    def _queue_write(
        self, room: str, *, save: tuple | None = None, remove: dict | None = None
    ) -> asyncio.Task:
        """Serialize only persistence. Receipt authority and notifications stay on the loop."""
        storage = self._durable_history
        assert storage is not None
        revision = storage.clear_revision

        async def persist():
            async with self._write_lock:
                if self._durable_history is not storage:
                    return
                removals = list(self._pending_removals)
                if remove is not None:
                    removals.append((room, remove))
                saves = [save] if save is not None else []
                if self._durable_failed and save is not None:
                    saves = self._remembered_cards()
                try:
                    ok = await asyncio.to_thread(storage.persist_cards, revision, removals, saves)
                except Exception:
                    ok = False
                if self._durable_history is not storage:
                    return
                if not ok:
                    self._durable_failed = True
                    self._pending_removals = removals
                    _LOG.warning("podview answer history not saved room=%s", room)
                    record_voice_event("card_archive", "blocked", cause="not_saved")
                else:
                    self._pending_removals.clear()
                    if save is not None:
                        self._durable_failed = False
                        record_voice_event("card_archive", "ok")

        def done(task):
            self._writes.discard(task)
            if not self._writes and not self._closed:
                self._sync_history()

        task = asyncio.create_task(persist())
        self._writes.add(task)
        task.add_done_callback(done)
        return task

    def _save_history_display(
        self, room: str, key: tuple, display: dict, thread: str | None, *, background: bool
    ) -> asyncio.Task | None:
        storage = self._durable_history
        if storage is None:
            return None
        if background or self._writes:
            return self._queue_write(room, save=(room, key[1], key[2], display, key[3], thread))
        if self._durable_failed:
            # A save failed earlier (a refusal, an eMMC hiccup): every answer still only in memory,
            # this one included, is saved again now, so one failure never stops saving for good.
            self._durable_failed = not self._resave_history(storage)
        else:
            self._durable_failed = not storage.save_visual_snapshot(
                room, key[1], key[2], display, turn=key[3], thread=thread
            )
        if self._durable_failed:
            # Room id only: never the answer. The next answer tries again.
            _LOG.warning("podview answer history not saved room=%s", room)
            record_voice_event("card_archive", "blocked", cause="not_saved")
        else:
            record_voice_event("card_archive", "ok")
        self._sync_history()
        return None

    def _remembered_cards(self) -> list[tuple]:
        return [
            (room, *row["binding"][1:], row["display"], row.get("turn"), row.get("thread"))
            for room, state in self._history.items()
            for row in reversed(state["items"])
        ]

    def _resave_history(self, storage: History) -> bool:
        """Retry removals before any save. An unchanged card is a no-op."""
        while self._pending_removals:
            room, binding = self._pending_removals[0]
            if not storage.remove_visual_snapshots(room, **binding):
                return False
            self._pending_removals.pop(0)
        for room, session, epoch, display, turn, thread in self._remembered_cards():
            if not storage.save_visual_snapshot(
                room, session, epoch, display, turn=turn, thread=thread
            ):
                return False
        return True

    async def replace_saved_display(self, room: str, before: dict, after: dict) -> bool:
        """The same saved answer in another shape (podview_remake.py): nothing is new, moved or opened."""
        storage = self._durable_history
        async with self._write_lock:
            if self._closed or storage is None or self._durable_failed:
                return False
            if not await asyncio.to_thread(storage.replace_visual_display, room, before, after):
                return False
            state = self._history.get(room)
            if state is not None:
                for row in state["items"]:
                    if row["display"] == before:
                        row["display"] = copy.deepcopy(after)
                        state["revision"] += 1
                        self._notify(room)
        self._sync_history()
        return True

    def _remove_history_display(self, room: str, **binding) -> None:
        storage = self._durable_history
        if storage is None:
            return
        if self._writes:
            self._queue_write(room, remove=binding)
            return
        if self._durable_failed:
            self._durable_failed = not self._resave_history(storage)
        if self._durable_failed or not storage.remove_visual_snapshots(room, **binding):
            # Kept until a later save succeeds, so an old answer is never read back from disk.
            self._pending_removals.append((room, binding))
            self._durable_failed = True

    def _sync_history(self) -> None:
        storage = self._durable_history
        if self._writes or storage is None or self._durable_revision == storage.visual_revision:
            return
        rooms: dict[str, list[dict]] = {}
        for row in storage.visual_snapshots():
            rooms.setdefault(row["room"], []).append(row)
        for room, state in self._history.items():
            rows = rooms.get(room, [])
            old = {r["display"]["receiptId"]: r for r in state["items"]}
            items = [
                {
                    "binding": old[row["display"]["receiptId"]]["binding"]
                    if row["display"]["receiptId"] in old
                    else (None, row["session"], row["epoch"]),
                    "display": row["display"],
                    "turn": row.get("turn"),
                    "thread": row.get("thread"),
                }
                for row in rows
            ]
            if self._durable_failed:
                # A later successful clear may remove memory, never restore failed disk state.
                items = [
                    old[row["display"]["receiptId"]]
                    for row in rows
                    if row["display"]["receiptId"] in old
                ]
            if items != state["items"]:
                if set(old) - {row["display"]["receiptId"] for row in items}:
                    state["removalRevision"] += 1
                state["revision"] += 1
                state["items"] = items
                self._notify(room)
        self._durable_revision = storage.visual_revision

    def _history_state(self, room: str, owner: object) -> dict | None:
        if self._closed:
            return None
        self._sync_history()
        state = self._history.get(room)
        if (
            state is None
            and self._durable_history is not None
            and not self._durable_failed
            and len(self._history) < 12
        ):
            rows = self._durable_history.visual_snapshots(room)
            if rows:
                state = {
                    "owner": owner,
                    "revision": 1,
                    "removalRevision": 0,
                    "items": [
                        {
                            "binding": (None, row["session"], row["epoch"]),
                            "display": row["display"],
                            "turn": row.get("turn"),
                            "thread": row.get("thread"),
                        }
                        for row in rows
                    ],
                }
                self._history[room] = state
        return state

    def _archive_display(
        self,
        room_id: str,
        state: dict,
        item: dict,
        *,
        replace_existing: bool = False,
        background: bool = False,
    ) -> asyncio.Task | None:
        # Called only after final owner/source admission, never pending selection.
        if (
            self._closed
            or self._rooms.get(room_id) is not state
            or item.get("displaySuggested") is not True
        ):
            return None
        try:
            if not state["current"]() and not (
                state["completed"]
                and item.get("schema") == "podview.presentation.v1"
                and state["read_current"](True)
            ):
                return None
        except Exception:
            return None
        record_voice_event("card_publish", "ok")
        kind = item["provenance"].get("kind")
        if kind not in {
            "tool_result",
            "ha_weather",
            "owner_sources",
            "ai_explanation",
            "home_result",
        }:
            return None
        display = copy.deepcopy(
            {
                "receiptId": item["receiptId"],
                "family": item["family"],
                "title": item.get("title", "Svar fra PodVoice"),
                "observedAt": item["observedAt"],
                "content": item["content"],
                "provenance": {"kind": kind},
            }
        )
        checked_display = validated_archive_display(display)
        if checked_display is None:
            record_voice_event("card_archive", "blocked", cause="invalid")
            return None
        display = checked_display
        key = state["key"]
        prior = self._history_state(room_id, key[0])
        if prior is None and len(self._history) >= 12:
            record_voice_event("card_archive", "blocked", cause="room_limit")
            return None
        if prior is None or prior["owner"] is not key[0]:
            if prior is not None and self._durable_history is not None:
                self._remove_history_display(room_id)
            prior = {
                "owner": key[0],
                "revision": (prior["revision"] if prior else 0) + 1,
                "removalRevision": (
                    prior["removalRevision"] + bool(prior["items"]) if prior else 0
                ),
                "items": [],
            }
            self._history[room_id] = prior
        existing = next(
            (row for row in prior["items"] if row["display"]["receiptId"] == item["receiptId"]),
            None,
        )
        if (existing is not None and not replace_existing) or (
            replace_existing and (existing is None or existing["binding"] != key[:3])
        ):
            return None
        if existing is not None:
            existing["display"] = display
            prior["revision"] += 1
            # A card updated by a later search for the same question keeps the turn it was saved
            # under. Saving it under the new turn was refused and stopped all saving (30 Nov).
            job = self._save_history_display(
                room_id,
                (*key[:3], existing.get("turn")),
                display,
                existing.get("thread"),
                background=background,
            )
            self._notify(room_id)
            return job
        thread = state.get("thread")
        prior["items"].insert(
            0, {"binding": key[:3], "display": display, "turn": key[3], "thread": thread}
        )
        if len(prior["items"]) > 20:
            prior["removalRevision"] += 1
        del prior["items"][20:]
        prior["revision"] += 1
        job = self._save_history_display(room_id, key, display, thread, background=background)
        self._notify(room_id)
        return job

    def _wall_row(self, room: str, owner: object, ref: object) -> dict | None:
        """The displayed answer the wall names, and nothing else."""
        if (
            type(ref) is not dict
            or not {"receiptId", "sessionId"}
            <= set(ref)
            <= {"receiptId", "sessionId", "turnId", "use"}
            or not _text(ref.get("sessionId"), 256)
            or not _text(ref.get("receiptId"), 32)
            or ("turnId" in ref and not _text(ref["turnId"], 160))
        ):
            return None
        state = self._history_state(room, owner)
        if not state or state["owner"] is not owner:
            return None
        for row in state["items"]:
            if (
                row["display"]["receiptId"] == ref["receiptId"]
                and row["binding"][1] == ref["sessionId"]
                and row.get("turn") == ref.get("turnId")
            ):
                return row
        return None

    def wall_use(self, room: str, owner: object, ref: object) -> str | None:
        """What the family just did with the open answer, for a conversation that is already running."""
        row = self._wall_row(room, owner, ref)
        told = (
            used(row["display"]["content"], ref.get("use")) if row and isinstance(ref, dict) else {}
        )
        return json.dumps(told, ensure_ascii=False) if told else None

    def wall_answer(self, room: str, owner: object, ref: object) -> tuple[str, str] | None:
        """Resolve only a displayed answer. No transcript, URLs, source IDs or executable receipt."""
        row = self._wall_row(room, owner, ref)
        if row is not None and isinstance(ref, dict):
            card = row["display"]
            content = {
                k: v
                for k, v in card["content"].items()
                if k not in {"sources", "image", "illustration"}
            }

            # Omit identity keys, including nested source references. Keep text as data.
            def visible(value):
                if isinstance(value, list):
                    return [visible(v) for v in value]
                if isinstance(value, dict):
                    return {
                        k: visible(v)
                        for k, v in value.items()
                        if k not in {"id", "sourceId", "url", "receiptId"}
                    }
                return value

            told = used(card["content"], ref.get("use"))
            done = {"brugt på skærmen": told} if told else {}
            text = json.dumps(
                {"title": card["title"], "content": visible(content), **done}, ensure_ascii=False
            )
            if len(text.encode()) > 5400:
                text = json.dumps(
                    {"title": card["title"], "summary": content["summary"], **done},
                    ensure_ascii=False,
                )
            return row.get("thread") or row["binding"][1], text
        return None

    def history(self, room_id: str, owner: object, *, include_items: bool = True) -> dict:
        """Inert display only. The HTTP caller must enforce ingress/configured room."""
        state = self._history_state(room_id, owner)
        if state is not None and state["owner"] is not owner:
            if self._durable_history is not None:
                self._remove_history_display(room_id)
            if state["items"]:
                state["removalRevision"] += 1
            state["items"] = []
            state["owner"] = owner
            state["revision"] += 1
        visual = (
            [
                {
                    **r["display"],
                    "sessionId": r["binding"][1],
                    **({"threadId": r["thread"]} if r.get("thread") else {}),
                    **({"turnId": r["turn"]} if r.get("turn") else {}),
                }
                for r in state["items"]
            ]
            if state and not self._closed
            else []
        )
        # Svar shows the visual answers the card summarizer made (owner, 30 Nov): never a spoken answer as text.
        items = sorted(visual, key=lambda row: row["observedAt"], reverse=True)[:20]
        return {
            "revision": state["revision"] if state else 0,
            "removalRevision": state["removalRevision"] if state else 0,
            "receiptIds": [row["receiptId"] for row in items],
            "items": copy.deepcopy(items) if include_items else [],
            **({"newAnswers": True} if self.new_answers and include_items else {}),
        }

    def subscribe(self, room_id: str) -> asyncio.Event | None:
        """One loop-owned wake per SSE reader; notification grants no read authority."""
        if self._closed or len(self._subscribers) >= 8:
            return None
        event = asyncio.Event()
        self._subscribers[event] = (room_id, asyncio.get_running_loop())
        return event

    def unsubscribe(self, event: asyncio.Event) -> None:
        self._subscribers.pop(event, None)

    def _notify(self, room_id: str) -> None:
        # Thin's normal calls are on the serving loop. Keep a cross-thread caller
        # observational too: asyncio.Event itself must only mutate on its own loop.
        for event, (room, loop) in tuple(self._subscribers.items()):
            if room == room_id:
                try:
                    loop.call_soon_threadsafe(event.set)
                except Exception:
                    # A closed observer must never change an accepted receipt.
                    pass

    def configure_selector(self, selector: VisualSelector | None) -> None:
        """Startup-only optional provider. No browser request can enable it."""
        if self._rooms or self._closed:
            raise RuntimeError("visual selector configuration is startup-only")
        self._selector = selector

    def configure_card_summarizer(self, summarizer: AnswerCardSummarizer | None) -> None:
        """The answer card: one quick model call per delegated answer, in parallel with speech."""
        self._summarizer = summarizer

    def switch_new_answers(self, on: bool) -> None:
        """The owner's switch »Nye svar« (settings.new_answers). Off: every answer is made and shown as before."""
        if on == self.new_answers:
            return
        self.new_answers = on
        for room, state in self._history.items():
            state["revision"] += 1  # The walls read their history again and change look at once.
            self._notify(room)

    def _supersede_card(self, room_id: str, pending: dict | None) -> None:
        task = self._card_tasks.pop(room_id, None)
        if task is None or task.done() or not pending or not pending.get("building_until"):
            return  # A card already in the archive may still be flushing to disk.
        task.cancel()
        self._card_over(room_id, pending, "superseded")

    def _note_card_source(
        self,
        key: tuple,
        *,
        room_id: str,
        tool_name: str,
        result: object,
        question: str | None,
        current: Callable[[], bool],
        read_current: Callable[[bool], bool] | None,
    ) -> None:
        """Remember what one question's delegation looked up; the card starts with its answer.

        All tool results of one question (also across several delegations) share one record:
        the web excerpts become the card model's sources, any other tool marks a data answer
        that has its own data-only card (weather, music, home) or none at all.
        """
        pending = self._card_sources.get(room_id)
        if pending is None or not _same_answer(pending["key"], key):
            self._supersede_card(room_id, pending)
            pending = {
                "key": key,
                "current": current,
                "read_current": read_current,
                "question": question,
                "texts": [],
                "tools": set(),
                "building_until": 0.0,
            }
            self._card_sources[room_id] = pending
        pending["tools"].add(tool_name)
        if tool_name != "google_web_sogning":
            return
        text = _web_text(result)
        if text is not None and len(pending["texts"]) < 4:
            pending["texts"].append(text)
        if self._summarizer is not None and self._summarizer.available:
            # Svar shows one calm »Svarer…« card while the answer, and then its card, is on its way.
            pending["building_until"] = self._clock() + CARD_BUILDING_S
            self._notify(room_id)

    def _start_answer_card(
        self,
        owner: object,
        *,
        room_id: str,
        session_id: str,
        session_epoch: float,
        turn_id: str,
        provider_generation: int,
        task_id: str,
        input_revision: int,
        delegation_id: str,
        response_id: str,
        message: str,
        current: Callable[[], bool],
        read_current: Callable[[bool], bool],
        question_context: str | None = None,
        thread_id: str | None = None,
    ) -> bool:
        """The delegation's final answer exists (before Live speaks it): start its card now."""
        started = self._clock()
        if (
            self._closed
            or not all(
                _text(v, 160)
                for v in (room_id, session_id, turn_id, task_id, delegation_id, response_id)
            )
            or task_id != "answer:" + delegation_id
            or not isinstance(message, str)
            or not message.strip()
            or type(provider_generation) is not int
            or type(input_revision) is not int
            or not current()
        ):
            return False
        summarizer = self._summarizer
        if summarizer is None or not summarizer.available:
            record_voice_event("card_skip", "blocked", cause="no_summarizer")
            _LOG.info("podview card stage=skip room=%s reason=no_summarizer", room_id)
            return False
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            record_voice_event("card_skip", "blocked", cause="no_loop")
            _LOG.info("podview card stage=skip room=%s reason=no_loop", room_id)
            return False
        key = (
            owner,
            session_id,
            session_epoch,
            turn_id,
            provider_generation,
            task_id,
            input_revision,
        )
        pending = self._card_sources.get(room_id)
        # A later answer replaces the illustration still being made, even for the same question.
        self._supersede_card(room_id, pending)
        if pending is None or not _same_answer(pending["key"], key):
            pending = {"key": key, "texts": [], "tools": set(), "question": None}
            self._card_sources[room_id] = pending
        if pending["tools"] - {"google_web_sogning"}:
            # Weather, music and home answers keep their own data-only card (or none).
            pending["building_until"] = 0.0
            self._notify(room_id)
            record_voice_event("card_skip", "ok", cause="data_answer")
            _LOG.info("podview card stage=skip room=%s reason=data_answer", room_id)
            return False
        # The answer's own owner decides currency from here; a tool batch may be over already.
        pending.update(
            current=current,
            read_current=read_current,
            thread=thread_id,
            completed=False,
            clear_revision=self._durable_history.clear_revision if self._durable_history else 0,
        )
        pending["building_until"] = self._clock() + CARD_BUILDING_S
        question = question_context or pending.get("question")
        _LOG.info(
            "podview card stage=start path=answer_summarizer room=%s sources=%d",
            room_id,
            len(pending["texts"]),
        )
        self._card_tasks[room_id] = loop.create_task(
            self._card(room_id, pending, question, message, started)
        )
        self._notify(room_id)
        return True

    def _card_over(self, room_id: str, pending: dict, reason: str) -> None:
        if self._card_sources.get(room_id) is pending:
            pending["building_until"] = 0.0
            self._notify(room_id)
        # No-card decisions and provider errors are counted at the model boundary.
        if reason != "no_card":
            expected = reason in {"panel_cancelled", "revoked", "superseded"}
            record_voice_event("card_skip", "ok" if expected else "blocked", cause=reason)
        _LOG.info(
            "podview card stage=skip path=answer_summarizer room=%s reason=%s", room_id, reason
        )

    async def _card(
        self, room_id: str, pending: dict, question: str | None, answer: str, started: float
    ) -> None:
        from .podview_enrichment import ungrounded_field
        from .podview_presentation import (
            FAMILIES,
            bicycle_context,
            board_content,
            explanation_content,
            owned_image_sources,
        )

        try:
            summarizer = self._summarizer
            if summarizer is None:
                return
            sources = list(pending["texts"])
            presentation = await (
                summarizer.summarize(question, answer, sources, board=True)
                if self.new_answers
                else summarizer.summarize(question, answer, sources)
            )
            if (
                self._closed
                or self._card_sources.get(room_id) is not pending
                or self._card_tasks.get(room_id) is not asyncio.current_task()
            ):
                return  # Retired while awaiting a provider that swallowed cancellation.
            if presentation is None:
                self._card_over(room_id, pending, "no_card")
                return
            if self._durable_history and self._durable_history.cleared_since(
                room_id, pending["clear_revision"]
            ):
                self._card_over(room_id, pending, "revoked")
                return
            if not pending["current"]() and not (
                pending["completed"] and pending["read_current"](True)
            ):
                self._card_over(room_id, pending, "stale_turn")
                return
            family = presentation.get("family")
            family = family if family in FAMILIES else "other"
            # A board (the new answers) has already had every detail held against the answer.
            board = family == "board"
            ungrounded = None if board else ungrounded_field(presentation, answer, sources)
            if ungrounded is not None:
                # Field name only: never names, scores or text from the card or the answer.
                _LOG.info(
                    "podview card stage=invalid path=answer_summarizer room=%s family=%s "
                    "field=%s rule=not_in_answer",
                    room_id,
                    family,
                    ungrounded,
                )
                self._card_over(room_id, pending, "ungrounded")
                return
            receipt_id = pending.get("receipt") or secrets.token_hex(16)
            label = (
                "Google-søgning, opsummeret af PodVoice"
                if pending["texts"]
                else "AI-forklaring fra PodVoice"
            )
            image = bicycle_context(question)
            if not board and not image and "ownedImage" in presentation["content"]:
                if presentation["family"] != "simple-diagram":
                    self._card_over(room_id, pending, "image_context")
                    return
                # The owned drivetrain sketch only illustrates the user's own bicycle question.
                presentation["content"] = {
                    k: v for k, v in presentation["content"].items() if k != "ownedImage"
                }
            try:
                content = (
                    board_content(presentation, receipt_id, source_label=label)
                    if board
                    else explanation_content(
                        presentation,
                        receipt_id,
                        owned_images=owned_image_sources() if image else {},
                        source_label=label,
                    )
                )
            except ValueError as error:
                # Field and rule names only: never names, scores or text from the card.
                _LOG.info(
                    "podview card stage=invalid path=answer_summarizer room=%s family=%s "
                    "field=%s rule=%s",
                    room_id,
                    family,
                    getattr(error, "field", "unknown"),
                    getattr(error, "rule", "unknown"),
                )
                self._card_over(room_id, pending, "invalid")
                return
            key = pending["key"]
            state = self._rooms.get(room_id)
            if pending["completed"] and state is not pending["sealed_state"]:
                self._card_over(room_id, pending, "superseded")
                return
            if state is None or not _same_answer(state["key"], key):
                if state is None and len(self._rooms) >= 12:
                    self._card_over(room_id, pending, "room_limit")
                    return
                state = {
                    "key": key,
                    "current": pending["current"],
                    "thread": pending.get("thread"),
                    "read_current": pending["read_current"],
                    "completed": pending["completed"],
                    "seen": set(),
                    "items": [],
                    "revision": (state["revision"] if state else 0) + 1,
                }
                self._rooms[room_id] = state
            else:
                state.update(current=pending["current"], read_current=pending["read_current"])
            now = time.time()
            item = {
                "schema": "podview.presentation.v1",
                "receiptId": receipt_id,
                "roomId": room_id,
                "sessionId": key[1],
                "sessionEpoch": key[2],
                "turnId": key[3],
                "providerGeneration": key[4],
                "taskId": key[5],
                "inputRevision": key[6],
                "answerRevision": state["revision"] + 1,
                "observedAt": now,
                "validUntil": now + 120,
                "family": presentation["family"],
                "title": presentation["title"],
                "displaySuggested": True,
                "allowedActions": [],
                "content": content,
                "provenance": {"kind": "ai_explanation"},
            }
            replacing = pending.get("receipt") == receipt_id
            state["items"] = [r for r in state["items"] if r["item"]["receiptId"] != receipt_id]
            state["items"].insert(
                0,
                {"item": item, "deadline": self._clock() + 120, "tool": "", "sourceText": ""},
            )
            del state["items"][3:]
            pending["receipt"] = receipt_id
            pending["building_until"] = 0.0
            state["revision"] += 1
            job = self._archive_display(
                room_id, state, item, replace_existing=replacing, background=True
            )
            self._notify(room_id)
            latency = round((self._clock() - started) * 1000)
            if job is not None:
                await asyncio.shield(job)
            _LOG.info(
                "podview card stage=publish path=answer_summarizer family=%s room=%s "
                "latency_ms=%d archived=%s",
                presentation["family"],
                room_id,
                latency,
                self.history_persistence_status(),
            )
        except asyncio.CancelledError:
            raise
        except (ValueError, TypeError, KeyError) as error:
            self._card_over(room_id, pending, type(error).__name__)

    def configure_research_mode(self, policy: str = "") -> None:
        """Supervisor-only startup opt-in; empty default preserves exact26 scope.

        Reuses already-paid completed conversation tool data and the same selector
        allowance. This expands selector purpose and needs separate authorization.
        It never enables background Google calls or another conversation/model.
        """
        if self._rooms or self._closed:
            raise RuntimeError("research presentation configuration is startup-only")
        self._research_mode = policy == "completed_receipts_v1"
        self._research_admitted = self._research_mode and self.selection_enabled

    @property
    def research_admitted(self) -> bool:
        """Already-admitted receipt format survives finite selector exhaustion."""
        return self._research_admitted and not self._closed

    @property
    def research_enabled(self) -> bool:
        return self._research_mode and self.selection_enabled

    @property
    def selection_enabled(self) -> bool:
        return bool(self._selector is not None and self._selector.available and not self._closed)

    async def _select(
        self, room_id: str, state: dict, row: dict, *, published: tuple[int, dict] | None = None
    ) -> None:
        selector = self._selector
        if selector is None:
            return
        try:
            current = self._current(room_id)
            if current is not state or row not in state["items"]:
                return
            deadline = self._clock() + 5
            revision = published[0] if published else state["revision"]
            original = published[1] if published else None
            selection_task = asyncio.current_task()

            def current_receipt() -> bool:
                current = self._current(room_id)
                return (
                    current is state
                    and row in state["items"]
                    and state["revision"] == revision
                    and self._clock() < deadline
                    and selection_task is not None
                    and not selection_task.cancelling()
                    and (
                        not published
                        or (
                            not state.get("completed")
                            and state["current"]() is True
                            and row["item"] == original
                        )
                    )
                )

            async with asyncio.timeout(5):
                selected = await selector.select(
                    copy.deepcopy(
                        {
                            **row.get("selection_content", row["item"]["content"]),
                            **(
                                {"queryContext": row["query_context"]}
                                if row.get("query_context")
                                else {}
                            ),
                        }
                    ),
                    current=current_receipt,
                )

            current = self._current(room_id)
            if (
                current is not state
                or row not in state["items"]
                or not selected
                or not current_receipt()
            ):
                return
            content = row.get("selection_content", row["item"]["content"])
            chosen = selected.get("content", {}).get("facts", [])
            # Independent owner closure: no provider fact can be added or edited.
            if not chosen or any(f not in content["facts"] for f in chosen):
                return
            ids = [f["id"] for f in chosen]
            if len(set(ids)) != len(ids):
                return
            if published and selected.get("family") != "fact-card":
                return
            source_ids = {f["sourceId"] for f in chosen}
            selected_sources = (
                content["sources"]
                if published
                else [s for s in content["sources"] if s["id"] in source_ids]
            )
            if published and chosen == content["facts"]:
                return  # Unchanged reads do not republish or restart UI motion.
            if row["item"]["family"] == "answer-timeline":
                # Model chooses only immutable candidate IDs; owner copies source
                # periods in original chronology, never model prose or timestamps.
                events = [e for e in row["item"]["content"]["events"] if e["id"] in ids]
                row["item"]["content"] = {
                    "summary": content["summary"],
                    "events": events,
                    "sources": selected_sources,
                }
                provenance = row["item"]["provenance"]
                provenance.update(
                    displayedPeriods=len(events),
                    displayedStart=events[0]["time"],
                    displayedEnd=events[-1]["time"],
                )
            else:
                row["item"]["content"] = {
                    "summary": content["summary"],
                    "facts": copy.deepcopy(chosen),
                    "sources": selected_sources,
                }
            row["item"]["displaySuggested"] = True
            state["revision"] += 1
            job = self._archive_display(
                room_id, state, row["item"], replace_existing=published is not None, background=True
            )
            self._notify(room_id)
            if job is not None:
                await asyncio.shield(job)
        except (Exception, asyncio.CancelledError):
            return  # Optional display cannot change ACK, playback, close or rearm.
        finally:
            if state.get("pending_row") is row:
                state.pop("pending_row", None)
                state.pop("pending_task", None)

    def offer(
        self,
        owner: object,
        *,
        room_id: str,
        session_id: str,
        session_epoch: float,
        turn_id: str,
        provider_generation: int | None,
        task_id: str,
        input_revision: int,
        call_id: str,
        tool_name: str,
        result: object,
        current: Callable[[], bool],
        tool_query: str | None = None,
        read_current: Callable[[bool], bool] | None = None,
        direct_weather: bool = False,
        thread_id: str | None = None,
        delegation_id: str | None = None,
        question: str | None = None,
    ) -> bool:
        """Offer after result submission; no coroutine, network request or retry."""
        if self._closed or not all(
            _text(x, 160) for x in (room_id, session_id, turn_id, task_id, call_id)
        ):
            return False
        if (
            type(session_epoch) not in (int, float)
            or not math.isfinite(session_epoch)
            or session_epoch < 0
            or type(input_revision) is not int
            or input_revision < 0
            or (
                provider_generation is not None
                and (type(provider_generation) is not int or provider_generation < 0)
            )
        ):
            return False
        try:
            if not current():
                return False
            self._note_card_source(
                (
                    owner,
                    session_id,
                    session_epoch,
                    turn_id,
                    provider_generation,
                    task_id,
                    input_revision,
                ),
                room_id=room_id,
                tool_name=tool_name,
                result=result,
                question=question,
                current=current,
                read_current=read_current,
            )
            research = None
            if self.research_enabled and provider_generation is not None:
                from .podview_research import extract

                research = extract(tool_name, result, now=time.time())
            query_context = (
                {"tool": tool_name, "query": tool_query}
                if tool_name == "google_web_sogning"
                and isinstance(tool_query, str)
                and _text(tool_query, 240)
                else None
            )
            from .podview_action_cards import action_card

            # A voice action's own result (music started, a device changed) is its card.
            action = action_card(tool_name, result) if research is None else None
            projected = (
                _facts(tool_name, result, question) if research is None and action is None else None
            )
            if projected is None and research is None and action is None:
                return False  # A web excerpt is the answer card's source, never a card itself.
            if research is not None:
                summary, provenance = research["summary"], research["provenance"]
                if research["family"] == "answer-timeline":
                    # Same bounded selector fact anatomy; preserve mapping to source
                    # periods. Six candidates fit existing model/request bounds.
                    research["events"] = research["events"][:6]
                    facts = [
                        {
                            "id": e["id"],
                            "label": e["time"],
                            "value": e["label"],
                            "detail": e["detail"],
                        }
                        for e in research["events"]
                    ]
                else:
                    facts = research["facts"]
            elif action is not None:
                summary, facts = action["summary"], action.get("facts", [])
                provenance = {"kind": action["provenance"]}
            else:
                assert projected is not None
                summary, facts, _suggested, provenance = projected
            if query_context and len(query_context["query"]) <= 200:
                summary = query_context["query"]
            if not all(_text(f["value"], 80) and _text(f["detail"], 200) for f in facts):
                return False
            if not current():
                return False
        except Exception:
            return False  # Optional presentation cannot break the conversation owner.
        key = (
            owner,
            session_id,
            session_epoch,
            turn_id,
            provider_generation,
            task_id,
            input_revision,
        )
        previous = self._rooms.get(room_id)
        if previous is None and len(self._rooms) >= 12:
            return False
        if previous is None or previous["key"] != key:
            from .podview_presentation import same_task

            related = (
                previous
                if isinstance(delegation_id, str)
                and task_id == "answer:" + delegation_id
                and previous is not None
                and previous.get("delegation_id") == delegation_id
                and same_task(previous["key"], key)
                else None
            )
            state: dict = {
                "delegation_id": delegation_id,
                "thread": thread_id,
                "selection_offered": related.get("selection_offered", False)
                if related is not None
                else False,
                "key": key,
                "current": current,
                "read_current": read_current,
                "completed": False,
                "seen": set(related.get("seen", set())) if related is not None else set(),
                "items": [],
                "revision": (previous["revision"] if previous else 0) + 1,
            }
            self._rooms[room_id] = state
        else:
            state = previous
        if call_id in state["seen"] or len(state["seen"]) >= 32:
            return False
        first_receipt = not state["seen"]
        state["seen"].add(call_id)
        receipt_id = secrets.token_hex(16)
        source_id = "source:" + receipt_id
        content = {
            "summary": summary,
            "facts": [
                {"id": f"fact:{number}", **fact, "sourceId": source_id}
                for number, fact in enumerate(facts)
            ],
            "sources": [
                {
                    "id": source_id,
                    "kind": "owner_receipt",
                    "receiptId": receipt_id,
                    "label": "HA-værktøjets resultat",
                    "scope": "tool_result",
                }
            ],
        }
        if action is not None and action["family"] == "sourced-image":
            content = {
                "summary": summary,
                "image": {**action["image"], "sourceId": source_id},
                "sources": [{**content["sources"][0], "label": "Spotify via PodConnect"}],
            }
        item = {
            "receiptId": receipt_id,
            "sessionId": session_id,
            "turnId": turn_id,
            "taskId": task_id,
            "inputRevision": input_revision,
            "observedAt": time.time(),
            "family": action["family"] if action is not None else "fact-card",
            "displaySuggested": action is not None,
            "provenance": provenance,
            "content": content,
        }
        row = {
            "item": item,
            "deadline": self._clock() + 120,
            "tool": tool_name,
            "query_context": query_context,
        }
        if tool_name in {"weather_forecast", "HassGetWeather"} and isinstance(result, dict):
            row["weather"] = weather_projection(_weather_result(result))
        if research is not None:
            item.update(
                schema="podview.research.v1",
                roomId=room_id,
                sessionEpoch=session_epoch,
                providerGeneration=provider_generation,
                answerRevision=state["revision"],
                validUntil=research["validUntil"],
                allowedActions=[],
            )
            provenance["validUntil"] = research["validUntil"]
            if research["family"] == "fact-card":
                # Timestamp shared with extractor; don't turn a later publish into
                # a fresh source observation.
                item["observedAt"] = provenance["retrievedAt"]
                row["sourceText"] = research["sourceText"]
            else:
                item["family"] = "answer-timeline"
                row["selection_content"] = copy.deepcopy(content)
                events = [{**event, "sourceId": source_id} for event in research["events"]]
                item["content"] = {
                    "summary": summary,
                    "events": events,
                    "sources": content["sources"],
                }
                provenance.update(
                    displayedPeriods=len(events),
                    displayedStart=events[0]["time"],
                    displayedEnd=events[-1]["time"],
                )
        # Trusted Thin completion hint plus exact typed projection, never a browser
        # intent or a heuristic interpretation of web prose. Never overrule AI.
        # Every weather answer gets the weather card (also when Live passes more arguments).
        if (
            research is None
            and provenance.get("kind") == "ha_weather"
            and tool_name in {"weather_forecast", "HassGetWeather"}
            and not self.selection_enabled
            and not state.get("selection_offered")
            and first_receipt
            and (self._selection is None or self._selection.done())
        ):
            item["displaySuggested"] = True
            _LOG.info("podview card stage=publish path=data room=%s family=weather", room_id)
        if action is not None:
            _LOG.info(
                "podview card stage=publish path=data room=%s family=%s",
                room_id,
                provenance["kind"],
            )
        state["items"].insert(0, row)
        self._archive_display(room_id, state, item)
        del state["items"][3:]
        state["revision"] += 1
        self._notify(room_id)
        # A delegated answer gets its card from the answer card summarizer, made from the
        # final answer. An optional fact selector must not reserve that answer.
        delegated_answer = (
            isinstance(delegation_id, str)
            and _text(delegation_id, 160)
            and task_id == "answer:" + delegation_id
        )
        if (
            self.selection_enabled
            and action is None
            and not delegated_answer
            and not state.get("selection_offered")
        ):
            state["selection_offered"] = True
            if self._selection is None or self._selection.done():
                try:
                    loop = asyncio.get_running_loop()
                except RuntimeError:
                    return True
                self._selection = loop.create_task(self._select(room_id, state, row))
                state["pending_row"] = row
                state["pending_task"] = self._selection
                state["pending_deadline"] = self._clock() + 5
        return True

    def offer_completed_answer(self, owner: object, **binding) -> bool:
        """A delegation's final answer: the one moment an answer card is made, from that answer."""
        try:
            return self._start_answer_card(owner, **binding)
        except Exception:
            return False  # Optional display cannot change speech, tool completion or close.

    def revoke(
        self,
        room_id: str,
        owner: object,
        session_id: str,
        epoch: float,
        *,
        cause: str = "other",
    ) -> None:
        """End live authority immediately. Only an ordinary wall stop preserves published cards."""

        def bound(key: tuple) -> bool:
            return key[0] is owner and key[1:3] == (session_id, epoch)

        pending = self._card_sources.get(room_id)
        if pending is not None and bound(pending["key"]):
            self._card_sources.pop(room_id)
            task = self._card_tasks.get(room_id)
            if task is not None and not task.done() and pending.get("building_until"):
                task.cancel()
                self._card_over(
                    room_id, pending, "panel_cancelled" if cause == "panel" else "revoked"
                )
            self._notify(room_id)
        state = self._rooms.get(room_id)
        if state is not None and bound(state["key"]):
            self._rooms.pop(room_id)
            if state.get("pending_task") is not None:
                state["pending_task"].cancel()
            self._notify(room_id)

        history = self._history_state(room_id, owner)
        if history is None or history["owner"] is not owner:
            return
        before = len(history["items"])
        retained = [
            r
            for r in history["items"]
            if not (
                (r["binding"][0] is None or r["binding"][0] is owner)
                and r["binding"][1:] == (session_id, epoch)
            )
        ]
        removed = before - len(retained)
        if not removed:
            return
        if cause == "panel":
            _LOG.info("podview card stage=preserved count=%d reason=panel", removed)
            return
        history["items"] = retained
        expected = cause in {"privacy", "stop"}
        record_voice_event(
            "card_revoked", "ok" if expected else "blocked", count=removed, cause=cause
        )
        _LOG.info("podview card stage=revoked count=%d", removed)
        history["revision"] += 1
        history["removalRevision"] += 1
        if self._durable_history is not None:
            self._remove_history_display(room_id, session=session_id, epoch=epoch)
            self._sync_history()
        self._notify(room_id)

    def complete(self, room_id: str, owner: object, session_id: str, epoch: float) -> None:
        """Seal admitted reads and an already final answer, never a pending tool or selection."""
        pending = self._card_sources.get(room_id)
        if (
            not self._closed
            and pending is not None
            and pending.get("completed") is False
            and pending["key"][0] is owner
            and pending["key"][1:3] == (session_id, epoch)
            and pending.get("building_until")
            and pending["current"]()
        ):
            # Only the independent illustration can finish. A later input, room change,
            # history clear or explicit stop still wins over this read-only grant.
            pending.update(completed=True, sealed_state=self._rooms.get(room_id))
        state = self._rooms.get(room_id)
        if (
            self._closed
            or state is None
            or (state["key"][0] is not owner or state["key"][1:3] != (session_id, epoch))
        ):
            return
        if state.get("read_current") is None:
            return
        state["items"] = [r for r in state["items"] if r["item"]["displaySuggested"] is True]
        state["completed"] = True

    def _current(self, room_id: str, owner: object | None = None) -> dict | None:
        state = self._rooms.get(room_id)
        if self._closed or state is None:
            return None
        owner_ok = owner is None or state["key"][0] is owner
        try:
            valid = owner_ok and state["current"]()
        except Exception:
            valid = False
        try:
            read_valid = (
                owner_ok
                and state.get("read_current") is not None
                and state["read_current"](state.get("completed") is True)
            )
        except Exception:
            read_valid = False
        before = len(state["items"])
        state["items"] = [
            r
            for r in state["items"]
            if (valid or (read_valid and r["item"]["displaySuggested"] is True))
            and self._clock() < r["deadline"]
            and time.time()
            < min(
                r["item"].get("validUntil", float("inf")),
                r["item"]["provenance"].get("validUntil", float("inf")),
            )
        ]
        if before != len(state["items"]):
            state["revision"] += 1
        return state

    def snapshot(self, room_id: str, owner: object | None = None) -> dict:
        state = self._current(room_id, owner)
        items = (
            copy.deepcopy(
                [r["item"] for r in state["items"] if r["item"]["displaySuggested"] is True]
            )
            if state
            else []
        )
        for item in items:
            assert state is not None
            if item.get("schema") in {"podview.research.v1", "podview.presentation.v1"}:
                item["answerRevision"] = state["revision"]
        pending = state.get("pending_row") if state else None
        task = state.get("pending_task") if state else None
        try:
            pending_current = bool(state and state["current"]())
        except Exception:
            pending_current = False
        pending_visible = bool(
            state
            and pending is not None
            and pending in state["items"]
            and task is not None
            and not task.done()
            and self._clock() < state["pending_deadline"]
            and pending_current
        )
        pending_payload = {}
        if pending_visible:
            assert state is not None and pending is not None
            pending_payload = {
                "pending": {
                    "roomId": room_id,
                    "revision": state["revision"],
                    **{
                        key: pending["item"][key]
                        for key in ("sessionId", "turnId", "taskId", "inputRevision")
                    },
                }
            }
        if not pending_payload:
            pending_payload = self._card_building(room_id, owner, state)
        return {
            **pending_payload,
            "schema": "podview.answers.v1",
            "roomId": room_id,
            "revision": state["revision"] if state else 0,
            "items": items,
            **(
                {"readOnlyCompleted": True}
                if state and state.get("completed") is True and items
                else {}
            ),
        }

    def _card_building(self, room_id: str, owner: object | None, state: dict | None) -> dict:
        """»Svarkort · bygges« while this question's answer card is on its way (one calm placeholder).

        The pending turn is the turn the card will carry, so the placeholder gives way to the card
        in the same push; when no card comes it simply ends.
        """
        pending = self._card_sources.get(room_id)
        if self._closed or pending is None or self._clock() >= pending.get("building_until", 0.0):
            return {}
        key = pending["key"]
        if owner is not None and key[0] is not owner:
            return {}
        try:
            if not pending["current"]():
                return {}
        except Exception:
            return {}
        return {
            "pending": {
                "roomId": room_id,
                "revision": state["revision"] if state else 0,
                "sessionId": key[1],
                "turnId": key[3],
                "taskId": key[5],
                "inputRevision": key[6],
            }
        }

    def read_weather_brief(self, room_id: str, owner: object | None = None) -> dict | None:
        """Same accepted weather projection and current owner, never another lookup."""
        state = self._current(room_id, owner)
        if state is None:
            return None
        for row in state["items"]:
            item, brief = row["item"], row.get("weather_brief")
            if (
                item.get("schema") != "podview.presentation.v1"
                or item.get("displaySuggested") is not True
            ):
                continue
            if item.get("provenance", {}).get("kind") != "owner_sources" or not isinstance(
                brief, dict
            ):
                return None
            if (
                not 0 < len(item["content"]["summary"]) <= 240
                or brief.get("weather", {}).get("status") != "observed"
            ):
                return None
            return {
                "schema": "podview.weather-brief.v1",
                **{
                    key: item[key]
                    for key in (
                        "receiptId",
                        "roomId",
                        "sessionId",
                        "turnId",
                        "taskId",
                        "inputRevision",
                        "providerGeneration",
                        "validUntil",
                    )
                },
                "summary": item["content"]["summary"],
                "summaryKind": "ai_advice",
                **copy.deepcopy(brief),
            }
        return None

    def source(self, room_id: str, receipt_id: str, owner: object | None = None) -> dict | None:
        state = self._current(room_id, owner)
        row = (
            next(
                (r for r in state["items"] if r["item"]["receiptId"] == receipt_id),
                None,
            )
            if state
            else None
        )
        if state is None or row is None or row["item"]["displaySuggested"] is not True:
            return None
        item = row["item"]
        if item.get("schema") == "podview.presentation.v1":
            result = copy.deepcopy(item)
            result["answerRevision"] = state["revision"]
            result["schema"] = "podview.presentation.source.v1"
            result["sourceText"] = row["sourceText"]
            return result
        if item.get("schema") == "podview.research.v1":
            result = copy.deepcopy(item)
            result["answerRevision"] = state["revision"]
            result.update(
                schema="podview.research.source.v1",
                kind="owner_receipt",
                toolName=row["tool"],
                externalSourcesProvided=False,
            )
            if "sourceText" in row:
                result["sourceText"] = row["sourceText"]
            return result
        return {
            "schema": "podview.source.v1",
            "kind": "owner_receipt",
            "receiptId": receipt_id,
            "toolName": row["tool"],
            "observedAt": item["observedAt"],
            "summary": item["content"]["summary"],
            "facts": copy.deepcopy(item["content"].get("facts", [])),
            "externalSourcesProvided": False,
            "provenance": copy.deepcopy(item["provenance"]),
        }

    def close(self) -> None:
        self._closed = True
        if self._selection is not None:
            self._selection.cancel()
        for task in self._card_tasks.values():
            task.cancel()
        self._rooms.clear()
        self._history.clear()

    async def aclose(self) -> None:
        self.close()
        if self._writes:
            await asyncio.gather(*self._writes, return_exceptions=True)
        if self._selection is not None:
            await asyncio.gather(self._selection, return_exceptions=True)
