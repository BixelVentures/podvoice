"""The Vejr screen's AI weather advice, cached by rule (owner 30 Nov: »husk cache for ai vejr besked«).

THE RULES (each one is proven in tests/unit/test_podview_weather_advice_cache.py):

1. One text per (place, day, day part, weather bucket). Day parts in Europe/Copenhagen: nat 00-06, morgen
   06-10, dag 10-17, aften 17-24. The place is the weather's own location (else its source).
2. The weather bucket is what the advice is about: precipitation in the next 6 hours yes/no (more than
   0.1 mm, a probability of 50 % or more, or a wet condition now), a warning yes/no (thunder, hail, an
   exceptional condition, or wind of 15 m/s or more now or in the next 6 hours) and the temperature now.
3. A text is made again only when the day part changes, precipitation or the warning flips, or the
   temperature has moved 3 °C or more from the one the text was made for. A new forecast that lands in the
   same bucket reuses the text: no model call.
4. A hard cap: at most MAX_CALLS_PER_DAY (12) model calls per Copenhagen day, counted when a call starts
   (also when it then fails) and kept across restarts. Past the cap nothing new is made that day.
5. Persisted in the add-on's data folder (podview-weather-advice-cache.json, written atomically off the
   event loop), so a restart reads the texts and makes nothing again. At most MAX_ENTRIES entries; entries
   older than KEEP_S (24 h) are dropped.
6. Stale-while-revalidate: while a new text is made, after a failed one or past the cap, the answer carries
   the place's last text from TODAY (Copenhagen day), so the panel never blanks it. A text from an earlier
   day is never carried (owner 2 Dec: yesterday's note stood when Vejr opened); the panel then waits. Without any text
   the panel shows its plain forecast line in the same slot.
7. A text holds until its day part ends (validUntil); then rule 3 asks for the next one.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

_LOG = logging.getLogger(__name__)

MAX_CALLS_PER_DAY = 12
MAX_ENTRIES = 16
KEEP_S = 24 * 3600
TEMPERATURE_STEP_C = 3.0
WIND_WARNING_MS = 15.0
AHEAD_S = 6 * 3600
# (first hour, name); a part runs to the next part's first hour.
DAY_PARTS = ((0, "nat"), (6, "morgen"), (10, "dag"), (17, "aften"))
WET = {"rainy", "pouring", "snowy", "snowy-rainy", "hail", "lightning-rainy"}
SEVERE = {"lightning", "lightning-rainy", "hail", "exceptional"}
WIND_MS = {"m/s": 1.0, "km/h": 1 / 3.6, "mph": 0.44704, "kn": 0.5144444444444445}


def _zone():
    try:
        from zoneinfo import ZoneInfo

        return ZoneInfo("Europe/Copenhagen")
    except Exception:  # No tz database: Danish standard time keeps the day parts close.
        return timezone(timedelta(hours=1))


ZONE = _zone()


def day_part(now: float) -> tuple[str, str, float]:
    """(day, part, the part's end as epoch seconds) for a moment, in Europe/Copenhagen."""
    local = datetime.fromtimestamp(now, ZONE)
    name, index = DAY_PARTS[0][1], 0
    for position, (hour, part) in enumerate(DAY_PARTS):
        if local.hour >= hour:
            name, index = part, position
    midnight = local.replace(hour=0, minute=0, second=0, microsecond=0)
    if index + 1 < len(DAY_PARTS):
        end = midnight.replace(hour=DAY_PARTS[index + 1][0])
    else:
        end = midnight + timedelta(days=1)
    return local.date().isoformat(), name, end.timestamp()


def _number(value: object) -> bool:
    return type(value) in (int, float) and math.isfinite(value)  # type: ignore[arg-type]


def _celsius(value: object, unit: object) -> float | None:
    if not _number(value):
        return None
    return (float(value) - 32) * 5 / 9 if unit in ("°F", "F") else float(value)  # type: ignore[arg-type]


def _stamp(value: object) -> float | None:
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed.timestamp() if parsed.tzinfo is not None else None


def bucket(weather: dict, now: float) -> dict[str, Any] | None:
    """Rule 1-2: the place, day part and weather bucket of an observed weather read, or None."""
    data = weather.get("data") if isinstance(weather, dict) else None
    if not isinstance(data, dict):
        return None
    units: dict[str, Any] = data["units"] if isinstance(data.get("units"), dict) else {}
    hourly: dict[str, Any] = data["hourly"] if isinstance(data.get("hourly"), dict) else data
    current: dict[str, Any] = data["current"] if isinstance(data.get("current"), dict) else {}
    rows = [
        row
        for row in hourly.get("forecast") or []
        if isinstance(row, dict)
        and (at := _stamp(row.get("datetime"))) is not None
        and now < at <= now + AHEAD_S
    ]
    temperature = _celsius(current.get("temperature"), units.get("temperature"))
    if temperature is None and rows:
        temperature = _celsius(rows[0].get("temperature"), units.get("temperature"))
    place = data.get("location") or data.get("source")
    if temperature is None or not isinstance(place, str) or not place:
        return None
    wind = WIND_MS.get(str(units.get("windSpeed")), 0.0)
    conditions = [current.get("condition"), *(row.get("condition") for row in rows)]
    wet = current.get("condition") in WET or any(
        row.get("condition") in WET
        or (_number(row.get("precipitation")) and row["precipitation"] > 0.1)
        or (
            _number(row.get("precipitation_probability")) and row["precipitation_probability"] >= 50
        )
        for row in rows
    )
    warning = any(condition in SEVERE for condition in conditions) or any(
        _number(row.get("wind_speed")) and row["wind_speed"] * wind >= WIND_WARNING_MS
        for row in (current, *rows)
    )
    day, part, until = day_part(now)
    return {
        "place": place[:160],
        "day": day,
        "part": part,
        "wet": wet,
        "warning": warning,
        "temperature": round(temperature, 1),
        "until": until,
    }


def _same(entry: dict, wanted: dict) -> bool:
    """Rule 3: the text still fits this weather."""
    return (
        all(entry.get(key) == wanted[key] for key in ("place", "day", "part", "wet", "warning"))
        and abs(entry["temperature"] - wanted["temperature"]) < TEMPERATURE_STEP_C
    )


class WeatherAdviceCache:
    """The texts and the day's call count, in memory and in one small JSON file."""

    def __init__(self, path: Path | None, *, clock=time.time):
        self.path, self.clock = path, clock
        self.entries: list[dict[str, Any]] = []
        self.calls: dict[str, Any] = {"day": "", "count": 0}
        self._expected: dict[str, dict[str, Any]] = {}
        self._dirty = False
        self._writer: asyncio.Task | None = None
        self._load()

    # Rule 5: what a restart reads.
    def _load(self) -> None:
        if self.path is None:
            return
        try:
            value = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        if not isinstance(value, dict):
            return
        calls = value.get("calls")
        if (
            isinstance(calls, dict)
            and isinstance(calls.get("day"), str)
            and type(calls.get("count")) is int
        ):
            self.calls = {"day": calls["day"], "count": max(0, calls["count"])}
        for entry in value.get("entries") or []:
            if (
                isinstance(entry, dict)
                and all(
                    isinstance(entry.get(key), str) for key in ("place", "day", "part", "summary")
                )
                and all(type(entry.get(key)) is bool for key in ("wet", "warning"))
                and all(_number(entry.get(key)) for key in ("temperature", "created", "until"))
                and 0 < len(entry["summary"]) <= 240
            ):
                self.entries.append(entry)
        self._prune()

    def _prune(self) -> None:
        now = self.clock()
        self.entries = [entry for entry in self.entries if now - entry["created"] < KEEP_S][
            -MAX_ENTRIES:
        ]

    def _save(self) -> None:
        if self.path is None:
            return
        self._dirty = True
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            self._write_now()
            return
        if self._writer is None or self._writer.done():
            self._writer = loop.create_task(self._write_loop())

    def _snapshot(self) -> str:
        return json.dumps(
            {"version": 1, "calls": self.calls, "entries": self.entries}, ensure_ascii=False
        )

    def _write(self, text: str) -> None:
        assert self.path is not None
        temporary = self.path.with_name(self.path.name + ".tmp")
        temporary.write_text(text, encoding="utf-8")
        os.replace(temporary, self.path)

    def _write_now(self) -> None:
        self._dirty = False
        try:
            self._write(self._snapshot())
        except OSError:
            _LOG.warning("weather_advice_cache_write_failed")

    async def _write_loop(self) -> None:
        # A slow disk never holds the event loop; the last state is what lands.
        while self._dirty:
            self._dirty = False
            try:
                await asyncio.to_thread(self._write, self._snapshot())
            except OSError:
                _LOG.warning("weather_advice_cache_write_failed")

    async def flush(self) -> None:
        if self._writer is not None:
            await asyncio.gather(self._writer, return_exceptions=True)

    def lookup(self, wanted: dict) -> dict | None:
        """Rule 1-3: the text made for this place, day part and bucket, or None."""
        for entry in reversed(self.entries):
            if _same(entry, wanted):
                return entry
        return None

    def last(self, place: str) -> dict | None:
        """Rule 6: the place's last text from today, for while a new one is made."""
        today = day_part(self.clock())[0]
        for entry in reversed(self.entries):
            if entry["place"] == place and entry["day"] == today:
                return entry
        return None

    def may_call(self) -> bool:
        """Rule 4: a model call is still allowed today."""
        day = day_part(self.clock())[0]
        return self.calls["day"] != day or self.calls["count"] < MAX_CALLS_PER_DAY

    def started(self, request_id: str, wanted: dict) -> None:
        """Rule 4: count a started call; its text is stored for `wanted` when it is ready."""
        day = day_part(self.clock())[0]
        self.calls = {
            "day": day,
            "count": (self.calls["count"] if self.calls["day"] == day else 0) + 1,
        }
        self._expected = {
            key: value for key, value in self._expected.items() if value["until"] > self.clock()
        }
        self._expected[request_id] = dict(wanted)
        self._save()

    def ready(self, request_id: str, summary: str) -> None:
        """The owner's hook when a started call ends with a text."""
        wanted = self._expected.pop(request_id, None)
        if wanted is None or not isinstance(summary, str) or not summary.strip():
            return
        self.entries = [entry for entry in self.entries if not _same(entry, wanted)]
        self.entries.append({**wanted, "summary": summary, "created": self.clock()})
        self._prune()
        self._save()
