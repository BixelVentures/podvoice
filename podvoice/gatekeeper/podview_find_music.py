"""Find musik's AI picks for the PodView panel: search ideas and honest reasons, never playlists.

The Home Assistant integration (custom_components/podvoice/find_music.py) posts the coarse real facts it has (the
local date and hour, the panel's weather entity, the account's top artist names) to
``POST /view/api/find-music/picks`` on loopback. This module asks the existing mood selector's provider (its
client, key, model and the same daily/monthly allowance: no new credential, switch or quota) for at most four
shelves, each with a short title, the facts it rests on and 1-3 Spotify playlist search queries (the moment's shelf,
Find musik's first, 3-5, and the day part's own Stemning query after them, so its row has 8-10 playlists). The
playlists themselves come only from PodConnect's Spotify search, run by the integration.

Every reason line (the long »why« and the short »line« under Find musik's first shelf, »Regnvejr og mandag
eftermiddag«) is composed here from the facts the model cited, never from model text, and a model title is kept only
when every fact-like word in it is true right now.

One plan per day part (morning, afternoon, evening, night) and date, at most MAX_CALLS_PER_DAY model calls a day
(the lead's decision, 30 Nov): the model's shelves are kept in ``/data/podview-find-music-plans.json`` (they survive
an add-on restart) and composed again with the facts of each request, so a reason or title that is no longer true
(the rain stopped) is never shown. A failed plan allows one later recovery within the same daily budget. The page asks
only when Find musik opens and works fully without AI. The ledger (calls today and this month) is logged at INFO once
a day, when the day turns.
"""

from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import math
import os
import pathlib
import re
import time
from collections.abc import Callable
from datetime import date
from typing import Any

import httpx

from .podview_enrichment import MODEL, RESERVED_TOKENS, VisualSelector, _closed_json
from .podview_mood import THEMES as MOOD_THEMES
from .podview_mood import day_part
from .podview_music import normalize_search_query
from .provider_budget import ProviderBudgetUnavailable

_LOG = logging.getLogger(__name__)

SCHEMA = "podview.find_music_picks.v1"
MAX_REQUEST_BYTES = 4096
MAX_RESPONSE_BYTES = 32768
RETRY_AFTER_S = 600
# One plan per day part: never more model calls than this a day, whatever asks.
MAX_CALLS_PER_DAY = 4
PLANS_PATH = pathlib.Path("/data/podview-find-music-plans.json")
PLANS_VERSION = 1
MAX_ARTISTS = 5
MODEL_BUDGET_S = 12
# Search ideas per shelf: the moment's shelf (Find musik's first) needs 8-10 playlists, so it asks for more.
MAX_QUERIES = 5
QUERIES = {"moment": 5}
DEFAULT_QUERIES = 3
# The day part's own Stemning theme (the panel's DAY_PART_THEME): its query closes the moment's ideas.
DAY_PART_THEME = {
    "morning": "morning_acoustic",
    "afternoon": "indie",
    "evening": "evening_jazz",
    "night": "calm",
}

SLOTS = ("moment", "daypart", "artist", "season")
BASIS = ("weather", "weekday", "day_part", "season", "top_artists")
WEEKDAYS = ("mandag", "tirsdag", "onsdag", "torsdag", "fredag", "lørdag", "søndag")
DAY_PARTS = {"morning": "morgen", "afternoon": "eftermiddag", "evening": "aften", "night": "nat"}
DAY_PART_TITLES = {
    "morning": "Til morgenen",
    "afternoon": "Til eftermiddagen",
    "evening": "Til aftenen",
    "night": "Til natten",
}
# HA weather conditions -> (reason phrase, title words that fit).
WEATHER = {
    "rainy": ("det regner", {"regn", "regnvejr", "regnvejrs", "våd", "grå"}),
    "pouring": ("det øsregner", {"regn", "regnvejr", "regnvejrs", "øsregn", "grå"}),
    "lightning-rainy": ("der er torden og regn", {"torden", "regn", "regnvejr"}),
    "lightning": ("der er torden", {"torden"}),
    "snowy": ("det sner", {"sne", "snevejr", "hvid", "vinter"}),
    "snowy-rainy": ("der falder slud", {"slud", "grå"}),
    "hail": ("det hagler", {"hagl", "grå"}),
    "sunny": ("solen skinner", {"sol", "solskin", "solrig", "solskins", "lys"}),
    "clear-night": ("det er en klar nat", {"klar", "stjerne", "stjerner"}),
    "cloudy": ("det er overskyet", {"skyer", "overskyet", "grå"}),
    "partlycloudy": ("det er let skyet", {"skyer", "skyet", "grå"}),
    "fog": ("det er tåget", {"tåge", "tåget", "grå"}),
    "windy": ("det blæser", {"blæst", "blæsende", "vind"}),
    "windy-variant": ("det blæser", {"blæst", "blæsende", "vind"}),
}
# HA weather conditions -> the short line's noun (»Regnvejr og mandag eftermiddag«).
WEATHER_NOUNS = {
    "rainy": "regnvejr",
    "pouring": "øsregn",
    "lightning-rainy": "torden og regn",
    "lightning": "torden",
    "snowy": "snevejr",
    "snowy-rainy": "slud",
    "hail": "hagl",
    "sunny": "solskin",
    "clear-night": "klar nat",
    "cloudy": "overskyet",
    "partlycloudy": "let skyet",
    "fog": "tåge",
    "windy": "blæst",
    "windy-variant": "blæst",
}
_WEATHER_WORDS = re.compile(
    r"regn|øsregn|torden|sne|slud|hagl|solskin|\bsol|tåge|blæs|storm|\bvind|skyer|skyet|overskyet|grå"
)
_SEASON_WORDS = {
    "jul": lambda d: d.month == 11 or (d.month == 12 and d.day <= 26),
    "advent": lambda d: d.month == 11 or (d.month == 12 and d.day <= 24),
    "sommer": lambda d: d.month in (6, 7, 8),
    "vinter": lambda d: d.month in (12, 1, 2),
    "forår": lambda d: d.month in (3, 4, 5),
    "efterår": lambda d: d.month in (9, 10, 11),
    "påske": lambda d: False,
    "nytår": lambda d: (d.month == 12 and d.day >= 27) or (d.month == 1 and d.day <= 2),
}
_DAY_PART_WORDS = {
    "morgen": {"morning"},
    "formiddag": {"morning"},
    "morgenmad": {"morning"},
    "frokost": {"morning", "afternoon"},
    "eftermiddag": {"afternoon"},
    "aftensmad": {"afternoon", "evening"},
    "aften": {"evening"},
    "nat": {"night", "evening"},
}
_PROMPT = (
    "You choose music for a Danish family's wall screen. For each requested slot return a short "
    "Danish shelf title (at most 40 characters, sentence case, no emoji), the basis: which of the "
    "given facts the choice rests on, and short Spotify playlist search queries (genre or mood "
    "words, Danish or English, no personal data): 3-5 different ones for moment, 1-3 for the "
    "others. Slots: moment = this moment (weather, weekday, "
    "time of day); its title names the atmosphere, e.g. Hygge i gråvejret, never just the day or "
    "the time. Each moment query is an idea of its own in another genre or mood, best first: the "
    "first three stand alone on the home screen, so no two may share a genre or a main word, and "
    "at most one is about the weather. If topArtists is given, let two of the first three follow "
    "the genre, language and energy of those artists, without their names. Use 2-3 plain words "
    "that real playlists are called, e.g. dansk pop, soft indie, italian dinner; music the whole "
    "family can hear together, nothing explicit. "
    "artist = music in the spirit of the top artists. Always give two distinct "
    "themes with short Danish names (2-3 words, up to 24 characters) and matching queries: "
    "daypart = Stemning, an activity or atmosphere fitting the given time of day, e.g. Køkkenhygge; "
    "season = Humør, a musical feeling inspired by the current season, e.g. Vinterro or Sommerglæde. "
    "Offer feelings, never claim how anyone feels. Mention only facts that are given: no weather "
    "words without weather, no other weekday, no clock times, habits or listening history."
)
_ACCOUNT = re.compile(r"[A-Za-z0-9_-]{1,64}")
_REQUEST_KEYS = {"date", "hour", "weather", "artists"}
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def season(day: date) -> str:
    if day.month in (12, 1, 2):
        return "vinter"
    if day.month in (3, 4, 5):
        return "forår"
    return "sommer" if day.month in (6, 7, 8) else "efterår"


def _days_to_christmas(day: date) -> int | None:
    eve = date(day.year, 12, 24)
    return (eve - day).days if day.month in (11, 12) and day <= eve else None


def parse_request(value: Any) -> dict:
    """The integration's closed fact request, or ValueError."""
    if not isinstance(value, dict) or set(value) - {"account"} != _REQUEST_KEYS:
        raise ValueError("invalid request")
    # Whose plan it is (the integration's opaque key), only sent by a home with Spotify profiles.
    account = value.get("account", "home")
    if not isinstance(account, str) or _ACCOUNT.fullmatch(account) is None:
        raise ValueError("invalid account")
    if not isinstance(value["date"], str) or _DATE.fullmatch(value["date"]) is None:
        raise ValueError("invalid date")
    today = date.fromisoformat(value["date"])
    hour = value["hour"]
    if type(hour) is not int or not 0 <= hour <= 23:
        raise ValueError("invalid hour")
    weather = value["weather"]
    if weather is not None:
        if not isinstance(weather, dict) or set(weather) != {"condition", "temperature"}:
            raise ValueError("invalid weather")
        temperature = weather["temperature"]
        if temperature is not None and (
            isinstance(temperature, bool)
            or not isinstance(temperature, int | float)
            or not math.isfinite(temperature)
            or not -80 <= temperature <= 80
        ):
            raise ValueError("invalid temperature")
        if weather["condition"] not in WEATHER:
            # An unknown condition is no fact: never cited.
            weather = None
    artists = value["artists"]
    if (
        not isinstance(artists, list)
        or len(artists) > MAX_ARTISTS
        or not all(isinstance(name, str) and 1 <= len(name.strip()) <= 128 for name in artists)
    ):
        raise ValueError("invalid artists")
    return {
        "date": today,
        "hour": hour,
        "weather": weather,
        "artists": [" ".join(name.split()) for name in artists],
        **({"account": account} if "account" in value else {}),
    }


def facts_for(today: date, hour: int, weather: dict | None, artists: list[str]) -> dict:
    """The only inputs an AI shelf may rest on: clock, calendar, weather, top artists."""
    facts: dict[str, Any] = {
        "weekday": WEEKDAYS[today.weekday()],
        "dayPart": day_part(hour),
        "hour": hour,
        "date": today.isoformat(),
        "season": season(today),
    }
    christmas = _days_to_christmas(today)
    if christmas is not None:
        facts["daysToChristmas"] = christmas
    if weather is not None and weather.get("condition") in WEATHER:
        facts["weather"] = {"condition": weather["condition"]}
        temperature = weather.get("temperature")
        if isinstance(temperature, int | float) and math.isfinite(temperature):
            facts["weather"]["temperature"] = round(temperature)
    if artists:
        facts["topArtists"] = artists[:MAX_ARTISTS]
    return facts


def _join(parts: list[str]) -> str:
    return parts[0] if len(parts) == 1 else ", ".join(parts[:-1]) + " og " + parts[-1]


def honest_basis(slot: str, basis: list[str], facts: dict) -> list[str]:
    """Only facts that exist are cited; each slot cites what it is by definition."""
    available = {"weekday", "day_part", "season"}
    if "weather" in facts:
        available.add("weather")
    if facts.get("topArtists"):
        available.add("top_artists")
    required = {"daypart": "day_part", "season": "season", "artist": "top_artists"}.get(slot)
    cited = [item for item in basis if item in available and item in BASIS]
    if required is not None and required not in cited:
        if required not in available:
            return []
        cited.insert(0, required)
    if slot == "moment" and not cited:
        # Weather can disappear while a day-part plan is still valid.
        cited = ["day_part"]
    if slot == "artist":
        cited = ["top_artists"]
    return list(dict.fromkeys(cited))


def reason_for(basis: list[str], facts: dict) -> str | None:
    """One Danish reason line, composed only from the cited facts."""
    parts: list[str] = []
    if "weather" in basis and "weather" in facts:
        parts.append(WEATHER[facts["weather"]["condition"]][0])
    weekday = "weekday" in basis
    part = "day_part" in basis
    if weekday or part:
        words = [facts["weekday"]] if weekday else []
        if part:
            words.append(DAY_PARTS[facts["dayPart"]])
        parts.append("det er " + " ".join(words))
    if "season" in basis:
        christmas = facts.get("daysToChristmas")
        if christmas == 0:
            parts.append("det er juleaften")
        elif christmas is not None:
            parts.append(f"der er {christmas} {'dag' if christmas == 1 else 'dage'} til jul")
        else:
            parts.append("det er " + facts["season"])
    if "top_artists" in basis and facts.get("topArtists"):
        parts.append("I hører meget " + facts["topArtists"][0])
    if not parts:
        return None
    return "Fordi " + _join(parts) + "."


def short_reason(basis: list[str], facts: dict) -> str | None:
    """The short line under a shelf's title (»Regnvejr og mandag eftermiddag«), only from the cited facts."""
    parts: list[str] = []
    if "weather" in basis and "weather" in facts:
        parts.append(WEATHER_NOUNS[facts["weather"]["condition"]])
    words = [facts["weekday"]] if "weekday" in basis else []
    if "day_part" in basis:
        words.append(DAY_PARTS[facts["dayPart"]])
    if words:
        parts.append(" ".join(words))
    if "season" in basis:
        christmas = facts.get("daysToChristmas")
        if christmas == 0:
            parts.append("juleaften")
        elif christmas is not None:
            parts.append(f"{christmas} {'dag' if christmas == 1 else 'dage'} til jul")
        else:
            parts.append(facts["season"])
    if "top_artists" in basis and facts.get("topArtists"):
        parts.append("I hører meget " + facts["topArtists"][0])
    if not parts:
        return None
    line = _join(parts)
    if len(line) > 80:
        return (
            "Ud fra jeres musiksmag"
            if "top_artists" in basis
            else DAY_PART_TITLES[facts["dayPart"]]
        )
    return line[0].upper() + line[1:]


def fallback_title(slot: str, facts: dict) -> str:
    if slot == "artist":
        title = "Fordi I hører " + facts["topArtists"][0]
        return title if len(title) <= 48 else "Fra jeres musiksmag"
    if slot == "daypart":
        return DAY_PART_TITLES[facts["dayPart"]]
    if slot == "season":
        if facts.get("daysToChristmas") is not None:
            return "Op mod jul"
        return {"vinter": "Til vinteren", "forår": "Til foråret", "sommer": "Til sommeren"}.get(
            facts["season"], "Til efteråret"
        )
    return f"Til {facts['weekday']} {DAY_PARTS[facts['dayPart']]}"


def _day_part_words_true(lower: str, part: str) -> bool:
    # Longest word first, so "aftensmad" is judged as itself and not as "aften".
    for word in sorted(_DAY_PART_WORDS, key=len, reverse=True):
        pattern = r"\b" + word + r"\w*"
        if re.search(pattern, lower):
            if part not in _DAY_PART_WORDS[word]:
                return False
            lower = re.sub(pattern, " ", lower)
    return True


def honest_title(slot: str, title: Any, facts: dict) -> str:
    """The model's title only when every fact-like word in it is true right now."""
    if slot == "artist" or not isinstance(title, str):
        return fallback_title(slot, facts)
    text = " ".join(title.split())
    lower = text.lower()
    today = date.fromisoformat(facts["date"])
    weather = facts.get("weather")
    allowed_weather = WEATHER[weather["condition"]][1] if weather else set()
    honest = (
        1 <= len(text) <= 40
        and re.fullmatch(r"[\w .,:'\u2019&!?-]+", text) is not None
        and not re.search(r"\d", text)
        and all(day == facts["weekday"] for day in WEEKDAYS if day in lower)
        and _day_part_words_true(lower, facts["dayPart"])
        and all(rule(today) for word, rule in _SEASON_WORDS.items() if word in lower)
        and all(
            any(word.startswith(match.group().strip()) for word in allowed_weather)
            or any(match.group().strip() in word for word in allowed_weather)
            for match in _WEATHER_WORDS.finditer(lower)
        )
    )
    return text if honest else fallback_title(slot, facts)


def _model_body(facts: dict, slots: list[str]) -> bytes:
    body = {
        "model": MODEL,
        "store": False,
        "service_tier": "default",
        "reasoning": {"effort": "none"},
        "max_output_tokens": 1200,
        "input": [
            {"role": "system", "content": _PROMPT},
            {"role": "user", "content": json.dumps({**facts, "slots": slots}, ensure_ascii=False)},
        ],
        "text": {
            "format": {
                "type": "json_schema",
                "name": "podview_find_music",
                "strict": True,
                "schema": {
                    "type": "object",
                    "additionalProperties": False,
                    # An array allowed duplicate slots and missing themes even in strict mode.
                    "properties": {slot: {"$ref": "#/$defs/shelf"} for slot in slots},
                    "required": slots,
                    "$defs": {
                        "shelf": {
                            "type": "object",
                            "additionalProperties": False,
                            "properties": {
                                "title": {"type": "string"},
                                "basis": {
                                    "type": "array",
                                    "maxItems": len(BASIS),
                                    "items": {"type": "string", "enum": list(BASIS)},
                                },
                                "queries": {
                                    "type": "array",
                                    "minItems": 1,
                                    "maxItems": MAX_QUERIES,
                                    "items": {"type": "string"},
                                },
                            },
                            "required": ["title", "basis", "queries"],
                        }
                    },
                },
            }
        },
    }
    encoded = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()
    if len(encoded) > MAX_REQUEST_BYTES:
        raise ValueError("bounded request required")
    return encoded


def _model_shelves(result: Any, slots: list[str]) -> list[dict] | None:
    if not isinstance(result, dict) or set(result) != set(slots):
        return None
    shelves = []
    for slot in slots:
        row = result[slot]
        if (
            not isinstance(row, dict)
            or set(row) != {"title", "basis", "queries"}
            or not isinstance(row["title"], str)
            or not isinstance(row["basis"], list)
            or not all(isinstance(item, str) and item in BASIS for item in row["basis"])
            or not isinstance(row["queries"], list)
            or not 1 <= len(row["queries"]) <= MAX_QUERIES
            or not all(isinstance(query, str) for query in row["queries"])
        ):
            return None
        shelves.append({"slot": slot, **row})
    return shelves


_FILLER = {
    *("playlist", "playliste", "music", "musik", "songs", "sange", "hits", "best", "bedste"),
    *("the", "for", "and", "til", "og", "med", "i", "a", "of", "to", "in", "on"),
}


def _same_idea(one: str, other: str) -> bool:
    """Two searches that mostly say the same (»rainy jazz«, »jazz for rainy days«) are one idea."""
    first, second = (
        {word[:4] for word in re.findall(r"\w+", query.casefold()) if word not in _FILLER}
        for query in (one, other)
    )
    return bool(first and second) and 2 * len(first & second) >= min(len(first), len(second))


def _different_first(queries: list[str]) -> list[str]:
    """The model's order, but an idea that repeats an earlier one waits until the different ones."""
    ideas: list[str] = []
    repeats: list[str] = []
    for query in queries:
        (repeats if any(_same_idea(query, idea) for idea in ideas) else ideas).append(query)
    return ideas + repeats


def compose(facts: dict, rows: list[dict]) -> list[dict]:
    """Closed shelves: honest title, reasons from cited facts, normalized, de-duplicated queries.

    The moment's shelf keeps up to five of the model's ideas and then the day part's own Stemning query, so the
    integration finds enough playlists for Find musik's first row even when the model gave only one idea. Its first
    ideas are the three Hjem shows, so near-copies of an idea come after the different ones.
    """
    shelves = []
    for row in rows:
        slot = row["slot"]
        basis = honest_basis(slot, row["basis"], facts)
        reason = reason_for(basis, facts)
        queries: list[str] = []
        for query in row["queries"]:
            try:
                normalized = normalize_search_query(" ".join(query.split()))
            except ValueError:
                continue
            if len(normalized) <= 60 and normalized.casefold() not in (
                q.casefold() for q in queries
            ):
                queries.append(normalized)
        if reason is None or not queries:
            continue
        queries = queries[: QUERIES.get(slot, DEFAULT_QUERIES)]
        if slot == "moment":
            theme = MOOD_THEMES[DAY_PART_THEME[facts["dayPart"]]]["query"]
            if theme.casefold() not in (q.casefold() for q in queries):
                queries.append(theme)
            queries = _different_first(queries)
        shelves.append(
            {
                "slot": slot,
                "title": honest_title(slot, row["title"], facts),
                "why": reason,
                "line": short_reason(basis, facts) or reason,
                "queries": queries,
            }
        )
    order = {slot: index for index, slot in enumerate(SLOTS)}
    return sorted(shelves, key=lambda shelf: order[shelf["slot"]])


def unavailable_error(shared: Any) -> str:
    """Why the configured selector cannot plan now, so the panel can say it honestly.

    ``ai_failed``: paused after a provider refusal (back within half an hour). ``ai_spent_today`` /
    ``ai_spent_month``: the shared daily or monthly allowance is used up. ``ai_unavailable``: not set up.
    """
    if getattr(shared, "_disabled", False):
        return "ai_failed"
    allowance = getattr(shared, "allowance", None)
    if allowance is not None and getattr(allowance, "remaining", 1) <= 0:
        spent = getattr(allowance, "spent", None)
        if spent == "day":
            return "ai_spent_today"
        if spent == "month":
            return "ai_spent_month"
    # Not set up, or a finite pilot bundle that is used up (it never refills): not on for ongoing use.
    return "ai_unavailable"


def plans_path(path: pathlib.Path | None = None) -> pathlib.Path:
    if path is not None:
        return path
    env = os.environ.get("PODVOICE_FIND_MUSIC_PLANS")
    return pathlib.Path(env) if env else PLANS_PATH


class FindMusicPlanner:
    """AI plans on the mood selector's provider and allowance: one good plan per day part."""

    def __init__(
        self,
        shared: VisualSelector,
        *,
        path: pathlib.Path | None = None,
        clock: Callable[[], float] = time.time,
    ):
        self.shared = shared
        self.clock = clock
        self._planning = asyncio.Lock()
        self.path = path
        self.inflight: dict[tuple, asyncio.Task] = {}
        self.calls = 0
        self.state = self._load()

    @property
    def available(self) -> bool:
        return bool(getattr(self.shared, "available", False))

    # ---- The kept plans and the ledger ----

    @staticmethod
    def _empty() -> dict:
        return {
            "version": PLANS_VERSION,
            "plans": {},
            "ledger": {"day": "", "calls": 0, "month": "", "monthCalls": 0},
        }

    def _load(self) -> dict:
        if self.path is None:
            return self._empty()
        try:
            data = json.loads(self.path.read_text())
        except FileNotFoundError:
            return self._empty()
        except (OSError, ValueError) as error:
            _LOG.warning(
                "Find musik plans could not be read (%s): starting empty", type(error).__name__
            )
            return self._empty()
        ledger = data.get("ledger") if isinstance(data, dict) else None
        if (
            not isinstance(data, dict)
            or data.get("version") != PLANS_VERSION
            or not isinstance(data.get("plans"), dict)
            or not isinstance(ledger, dict)
            or type(ledger.get("calls")) is not int
            or type(ledger.get("monthCalls")) is not int
        ):
            return self._empty()
        return data

    def _save(self) -> None:
        if self.path is None:
            return
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            temporary = self.path.with_suffix(".tmp")
            temporary.write_text(json.dumps(self.state))
            temporary.replace(self.path)
        except OSError as error:
            _LOG.warning("Find musik plans could not be saved (%s)", type(error).__name__)

    def _roll(self, today: str) -> dict:
        """The ledger for today; when the day turns, yesterday's count is logged once (INFO)."""
        ledger = self.state["ledger"]
        if ledger["day"] != today:
            if ledger["day"]:
                _LOG.info(
                    "Find musik AI ledger: %s had %d of %d model calls; %d this month",
                    ledger["day"],
                    ledger["calls"],
                    MAX_CALLS_PER_DAY,
                    ledger["monthCalls"],
                )
            month = today[:7]
            ledger.update(
                day=today,
                calls=0,
                month=month,
                monthCalls=ledger["monthCalls"] if ledger["month"] == month else 0,
            )
            self.state["plans"] = {
                key: value for key, value in self.state["plans"].items() if key.startswith(today)
            }
        return ledger

    @property
    def ledger(self) -> dict:
        return dict(self.state["ledger"])

    async def plan(self, request: dict) -> dict:
        facts = facts_for(request["date"], request["hour"], request["weather"], request["artists"])
        # Another profile's plan was made from another person's artists: it is never served to this one.
        key = "|".join(
            [
                facts["date"],
                facts["dayPart"],
                *([request["account"]] if "account" in request else []),
            ]
        )
        ledger = self._roll(facts["date"])
        saved = self.state["plans"].get(key)
        if isinstance(saved, dict):
            if saved.get("rows"):
                return self._served(facts, saved)
            # Old versions persisted {"rows": null} as the finished plan. Recover once
            # even after restart, retaining the already charged attempt in the ledger.
            if saved.get("retried") or self.clock() < saved.get("retry_at", 0):
                return {"ok": False, "error": "ai_failed"}
        if ledger["calls"] >= MAX_CALLS_PER_DAY:
            return {"ok": False, "error": "ai_spent_today"}
        if not self.available:
            return {"ok": False, "error": unavailable_error(self.shared)}
        task = self.inflight.get((key,))
        if task is None:
            task = asyncio.get_running_loop().create_task(self._attempt(key, facts))
            self.inflight[(key,)] = task
            task.add_done_callback(lambda _done: self.inflight.pop((key,), None))
        await asyncio.shield(task)
        if key not in self.state["plans"]:
            # No model call was made (the shared allowance or provider said no): nothing is kept, so the day part
            # may ask again once it can.
            return {"ok": False, "error": unavailable_error(self.shared)}
        return self._served(facts, self.state["plans"][key])

    async def _attempt(self, key: str, facts: dict) -> None:
        # Protect the shared daily cap and the call counter across a day-part change.
        async with self._planning:
            ledger = self.state["ledger"]
            if ledger["day"] != facts["date"] or ledger["calls"] >= MAX_CALLS_PER_DAY:
                return
            before = self.calls
            rows = await self._ask(facts)
            if self.calls == before or ledger["day"] != facts["date"]:
                return
            ledger["calls"] += 1
            ledger["monthCalls"] += 1
            plans = self.state["plans"]
            if rows:
                plans[key] = {"rows": rows}
                _LOG.info("Find musik AI ready shelves=%d", len(rows))
            else:
                plans[key] = {"retry_at": self.clock() + RETRY_AFTER_S, "retried": key in plans}
            self._save()

    @staticmethod
    def _served(facts: dict, kept: Any) -> dict:
        rows = kept.get("rows") if isinstance(kept, dict) else None
        shelves = compose(facts, rows) if isinstance(rows, list) and rows else []
        if not shelves:
            return {"ok": False, "error": "ai_failed"}
        return {"ok": True, "schema": SCHEMA, "shelves": shelves}

    async def _ask(self, facts: dict) -> list[dict] | None:
        """The model's checked shelves (composed again with each request's facts), or None."""
        slots = ["moment", "daypart"]
        if facts.get("topArtists"):
            slots.insert(1, "artist")
        slots.append("season")
        try:
            encoded = _model_body(facts, slots)
        except ValueError:
            _LOG.warning("Find musik AI failed reason=request_size")
            return None
        result = await self._complete(encoded)
        if result is None:
            return None
        rows = _model_shelves(result, slots)
        if not rows:
            _LOG.warning("Find musik AI failed reason=invalid_shelves")
            return None
        if not compose(facts, rows):
            _LOG.warning("Find musik AI failed reason=no_usable_queries")
            return None
        return rows

    async def _complete(self, encoded: bytes) -> Any:
        """One budgeted, bounded Responses call on the shared provider; the parsed JSON or None."""
        shared, lease = self.shared, None
        try:
            # Four shelves of JSON take the model several seconds; the integration waits 15 s for this answer.
            async with asyncio.timeout(MODEL_BUDGET_S):
                if not shared.available:
                    return None
                lease = shared.budget.production_started(shared._key, MODEL, tokens=RESERVED_TOKENS)
                if not shared.budget.has_capacity(lease, RESERVED_TOKENS):
                    return None
                allowance = shared.allowance
                if allowance is None:
                    return None
                reserve = getattr(allowance, "reserve_async", None)
                reserved = await reserve() if reserve is not None else allowance.reserve()
                if not reserved:
                    return None
                shared.budget.account_usage(shared._key, MODEL, RESERVED_TOKENS, lease=lease)
                self.calls += 1
                async with shared.client.stream(
                    "POST",
                    "https://api.openai.com/v1/responses",
                    content=encoded,
                    headers={
                        "Authorization": f"Bearer {shared._key}",
                        "Content-Type": "application/json",
                    },
                    timeout=MODEL_BUDGET_S - 1,
                    follow_redirects=False,
                ) as response:
                    if response.status_code == 429:
                        shared._disabled = True
                    response.raise_for_status()
                    raw = bytearray()
                    async for chunk in response.aiter_bytes():
                        if len(raw) + len(chunk) > MAX_RESPONSE_BYTES:
                            _LOG.warning("Find musik AI failed reason=response_size")
                            return None
                        raw.extend(chunk)
            data = _closed_json(bytes(raw))
            if not isinstance(data, dict) or data.get("status") != "completed":
                details = data.get("incomplete_details") if isinstance(data, dict) else None
                limited = isinstance(details, dict) and details.get("reason") == "max_output_tokens"
                _LOG.warning(
                    "Find musik AI failed reason=%s", "output_limit" if limited else "incomplete"
                )
                return None
            messages = [m for m in data.get("output", []) if m.get("type") == "message"]
            if len(messages) != 1:
                _LOG.warning("Find musik AI failed reason=message_count")
                return None
            parts = messages[0].get("content", [])
            if len(parts) != 1 or parts[0].get("type") != "output_text":
                _LOG.warning("Find musik AI failed reason=missing_text")
                return None
            result = _closed_json(parts[0]["text"])
            if result is None:
                _LOG.warning("Find musik AI failed reason=empty_text")
            return result
        except httpx.HTTPStatusError as error:
            _LOG.warning("Find musik AI failed reason=http status=%d", error.response.status_code)
            return None
        except (
            httpx.HTTPError,
            TimeoutError,
            ProviderBudgetUnavailable,
            ValueError,
            TypeError,
            KeyError,
            AttributeError,
        ) as error:
            _LOG.warning("Find musik AI failed reason=%s", type(error).__name__)
            return None
        finally:
            shared.budget.release(lease)


def configured_planner(shared: Any, path: pathlib.Path | None = None) -> FindMusicPlanner | None:
    """Only on the existing, explicitly configured mood selector (its key, model and allowance)."""
    if not isinstance(shared, VisualSelector) or shared.model != MODEL or shared.allowance is None:
        return None
    return FindMusicPlanner(shared, path=plans_path(path))


def _loopback(remote: str | None) -> bool:
    try:
        return ipaddress.ip_address(remote or "").is_loopback
    except ValueError:
        return False


async def find_music_picks_http(request):
    """POST /view/api/find-music/picks: only Home Assistant Core on loopback (the integration)."""
    from aiohttp import web

    from .podview import BRIDGE, _error, _guard

    denied = await _guard(request)
    if denied is not None:
        return denied
    if not _loopback(request.remote) or any(
        name.lower() == "x-remote-user-id" for name in request.headers
    ):
        return _error("loopback_required", 403)
    try:
        raw = await request.content.read(MAX_REQUEST_BYTES + 1)
        if len(raw) > MAX_REQUEST_BYTES:
            raise ValueError("request too large")
        parsed = parse_request(_closed_json(raw))
    except (ValueError, TypeError, UnicodeError):
        return _error("invalid_request", 400)
    tools = request.app[BRIDGE].tools
    planner = getattr(tools, "podview_find_music", None)
    shared = getattr(tools, "podview_mood_selector", None)
    if planner is None or planner.shared is not shared:
        planner = configured_planner(shared)
        tools.podview_find_music = planner
    if planner is None:
        result: dict = {"ok": False, "error": "ai_unavailable"}
    else:
        result = await planner.plan(parsed)
    return web.json_response(result, headers={"Cache-Control": "no-store"})
