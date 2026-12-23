"""The answers saved before »Nye svar«, made once more as boards from what was said back then.

Once, some minutes after a start and only while nobody talks: each old explanation is matched with its own
question and spoken answer in the saved conversations, and one card call (the one a new answer gets) makes a board of
those words alone. The answer keeps its receipt, time, session, turn and thread, so it is the same answer to the
wall: nothing is new, nothing opens and nothing is said. What cannot be matched for certain, or does not become a
better picture, stays as it is.

A small file remembers the receipts that have been asked about, written before each call: no answer is paid for twice,
also not when the add-on stops in the middle. Only receipts and counts are kept or logged, never a word of an answer.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import tempfile
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .answer_trial import ANSWER_MODEL, CARD_MODEL, _spent, _tokens, _usd
from .history import History
from .podview_board import PROMPT, SCHEMA, Evidence
from .podview_enrichment import CARD_FAMILIES, RESERVED_TOKENS, AnswerCardSummarizer
from .podview_presentation import board_content
from .podview_receipts import VisualReceiptOwner, validated_archive_display
from .provider_budget import PROVIDER_BUDGET, ProviderBudgetCoordinator

_LOG = logging.getLogger("podvoice.podview")

START_S = 300.0
QUIET_S = 120.0  # since anybody last said anything
BETWEEN_S = 20.0
REFUSED_PAUSE_S = 1800.0
MAX_REFUSED = 3  # in a row; then not before the next start
MAX_CALLS = 60  # for the life of the add-on: under 5 cents of a dollar
CALL_TIMEOUT_S = 20.0
MOST_USD = _usd(CARD_MODEL, _tokens(PROMPT + json.dumps(SCHEMA) + "x" * 2400), 700)
# A card may be ready a little after the last word; later than this it belongs to something else.
CARD_AFTER_S = 30.0
# The home's own results, weather and covers are data and already read well. A match keeps the scorers and the
# tournament its search found: what was searched is not saved, and the spoken words alone would lose them.
REMADE = frozenset(CARD_FAMILIES) - {"sport-result"}
# Refused before the provider made anything: not paid, so the answer may be asked about again.
UNPAID = {"rate_limited", "error", "authentication_required", "no_summarizer"}


# --- Which words belong to which answer ---------------------------------------------------------------


@dataclass
class Exchange:
    """What one person asked and what was said to it, until the next question."""

    asked: list[dict]
    said: list[dict]

    @property
    def question(self) -> str:
        return _joined(self.asked)

    @property
    def answer(self) -> str:
        return _joined(self.said)


@dataclass
class Old:
    """An old answer with the words it was made from."""

    room: str
    display: dict
    question: str
    answer: str


def _joined(records: list[dict]) -> str:
    return re.sub(r"\s+", " ", " ".join(row["text"] for row in records)).strip()


def _end(record: dict) -> float:
    return float(record.get("end_ts", record["ts"]))


def exchanges(words: list[dict]) -> list[Exchange]:
    """One conversation's words, in time order, as questions with their answers."""
    found: list[Exchange] = []
    for row in words:
        if row.get("dir") == "in":
            if not found or found[-1].said:
                found.append(Exchange([], []))
            found[-1].asked.append(row)
        elif row.get("dir") == "out" and found:
            found[-1].said.append(row)
    return found


def _shown(content: object) -> list[str]:
    """Every word an answer shows, without its identities and sources."""
    if isinstance(content, dict):
        hidden = {"id", "sourceId", "sources", "image", "illustration", "kind", "status"}
        return [t for key, v in content.items() if key not in hidden for t in _shown(v)]
    if isinstance(content, list):
        return [t for value in content for t in _shown(value)]
    return [content] if isinstance(content, str) else []


def _stems(text: str) -> set[str]:
    return {word[:5] for word in re.findall(r"[^\W\d_]{4,}", text.casefold())}


def _share(display: dict, exchange: Exchange) -> float:
    """How much of what the answer shows was said here."""
    shown = _stems(" ".join(_shown(display["content"])))
    here = _stems(f"{exchange.question} {exchange.answer}")
    return len(shown & here) / len(shown) if len(shown) >= 2 else 0.0


def own_exchange(row: dict, siblings: list[dict], words: list[dict]) -> Exchange | None:
    """The one exchange this saved answer was made from, or None when that is not certain.

    The session names the conversation to the nanosecond. In it, an answer is only saved before the person says
    something new, so its time lies after its own question and before the next. The words must agree as well: its
    summary's figures and at least half of its words were said there, and nowhere else in the talk are there more."""
    at = float(row["display"]["observedAt"])
    talk = exchanges(words)
    begun = [n for n, exchange in enumerate(talk) if float(exchange.asked[0]["ts"]) <= at]
    if not begun:
        return None
    place = begun[-1]
    mine = talk[place]
    until = float(talk[place + 1].asked[0]["ts"]) if place + 1 < len(talk) else float("inf")
    if (
        not mine.said
        or _end(mine.asked[-1]) > at  # Something was asked in between: which one is it?
        or at > max(map(_end, mine.said)) + CARD_AFTER_S
        or any(
            float(mine.asked[0]["ts"]) <= float(other["display"]["observedAt"]) < until
            for other in siblings
            if other is not row
        )
    ):
        return None
    turn = re.match(r"live:(\d+):", row.get("turn") or "")
    if turn and any(said.get("generation") != int(turn[1]) for said in mine.said):
        return None  # Another connection's words.
    share = _share(row["display"], mine)
    if (
        share < 0.5
        or any(_share(row["display"], other) > share for other in talk if other is not mine)
        or not Evidence([mine.question, mine.answer]).says(row["display"]["content"]["summary"])
    ):
        return None
    return mine


def old_answers(cards: list[dict], words: list[dict]) -> tuple[list[Old], int]:
    """The old explanations with their words, newest first, and how many could not be matched."""
    talks: dict[tuple, list[dict]] = {}
    for word in words:
        if word.get("session") and isinstance(word.get("text"), str):
            talks.setdefault((word.get("room"), word["session"]), []).append(word)
    saved: dict[tuple, list[dict]] = {}
    for row in cards:
        saved.setdefault((row["room"], row["session"]), []).append(row)
    found, unsure = [], 0
    for key, siblings in saved.items():
        for row in siblings:
            display = row["display"]
            if display["family"] not in REMADE or display["provenance"]["kind"] != "ai_explanation":
                continue
            exchange = own_exchange(row, siblings, talks.get(key, []))
            if exchange is None:
                unsure += 1
            else:
                found.append(Old(row["room"], display, exchange.question, exchange.answer))
    return sorted(found, key=lambda old: old.display["observedAt"], reverse=True), unsure


# --- Whether the new picture is better --------------------------------------------------------------


def _same_places(old: list[str], new: list[str]) -> bool:
    """The rows stand where they stood: a tick, a step or a choice made on the wall still means the same."""
    return len(old) == len(new) and all(
        _stems(a) & _stems(b) or a.casefold() == b.casefold() for a, b in zip(old, new, strict=True)
    )


def _labels(rows: list[dict]) -> list[str]:
    return [str(row.get("label") or row.get("text") or "") for row in rows]


def better(display: dict, content: dict) -> bool:
    """The board shows at least what the old answer showed, and what was done with it still fits."""
    family, old, hero = display["family"], display["content"], content["hero"]
    art = old.get("interaction") or {}
    if family == "concise" and art.get("kind") in (None, "orbit"):
        return True  # One sentence on the wall until now.
    if hero is None:
        return False
    if family == "steps":
        return hero["kind"] == "steps" and _same_places(
            _labels(old["steps"]), _labels(hero["steps"])
        )
    if family == "checklist":
        return (
            hero["kind"] == "list"
            and hero["check"]
            and _same_places(_labels(old["items"]), _labels(hero["items"]))
        )
    if family in {"choices", "comparison"}:
        rows = hero.get("items") if hero["kind"] == "list" else hero.get("rows")
        return bool(rows) and _same_places(_labels(old["items"]), _labels(rows))
    if art.get("kind") == "quantity":
        return hero["kind"] == "quantity" and hero["portions"] == art["portions"]
    return True


def as_board(display: dict, presentation: dict) -> dict | None:
    """The same saved answer with the board as its content, or None when the old one is kept."""
    if not better(display, presentation["content"]):
        return None
    label = display["content"]["sources"][0]["label"]
    try:
        content = board_content(presentation, display["receiptId"], source_label=label)
    except ValueError:
        return None
    return validated_archive_display(
        {**display, "family": "board", "title": presentation["title"], "content": content}
    )


# --- The one run ----------------------------------------------------------------------------------------


class Asked:
    """The receipts already asked about, on the disk before the question is sent."""

    def __init__(self, path: Path) -> None:
        self.path, self.calls = path, 0
        self.done: list[str] = []
        self.usable = True

    def load(self) -> None:
        try:
            value = json.loads(self.path.read_text(encoding="utf-8"))
            calls, done = value["calls"], value["done"]
            if (
                type(calls) is not int
                or calls < 0
                or not all(isinstance(receipt, str) for receipt in done)
            ):
                raise ValueError("unreadable")
            self.calls, self.done = calls, list(done)
        except FileNotFoundError:
            pass
        except (OSError, ValueError, TypeError, KeyError):
            self.usable = False  # What has been paid for is not known: ask about nothing.

    def save(self) -> bool:
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w", encoding="utf-8", dir=self.path.parent, delete=False
            ) as stream:
                temporary = Path(stream.name)
                json.dump({"version": 1, "calls": self.calls, "done": self.done}, stream)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, self.path)
            return True
        except OSError:
            if temporary is not None:
                with suppress(OSError):
                    temporary.unlink(missing_ok=True)
            return False


class AnswerRemake:
    """Owned by the add-on's run; no route, button or conversation can start it."""

    def __init__(
        self,
        client: Any,
        api_key: str,
        receipts: VisualReceiptOwner,
        history: History,
        path: Path,
        *,
        busy: Callable[[], bool],
        budget: ProviderBudgetCoordinator = PROVIDER_BUDGET,
        sleep: Callable[[float], Any] = asyncio.sleep,
    ) -> None:
        self._key, self._receipts, self._history = api_key, receipts, history
        self._busy, self._budget, self._sleep = busy, budget, sleep
        self._asked = Asked(path)
        self._cards = AnswerCardSummarizer(client, api_key)
        self.counts = {"made": 0, "kept": 0, "unsure": 0, "refused": 0}
        self._usd = 0.0

    def _quiet(self) -> bool:
        return (
            not self._busy()
            and self._history.quiet_s() >= QUIET_S
            and not self._budget.diagnostic_is_active(self._key)
            and not self._budget.snapshot(self._key, ANSWER_MODEL)["production_sessions"]
        )

    def _open(self) -> bool:
        return self._receipts.new_answers and self._quiet()

    def _allowed(self) -> bool:
        """The owner's switch is on, answers can be saved, nobody talks and a talk's own card has room."""
        cards = self._budget.snapshot(self._key, CARD_MODEL)
        return (
            self._open()
            and self._receipts.history_persistence_status() == "saved"
            and not cards["production_sessions"]
            and cards["remaining"] >= min(cards["limit"], 2 * RESERVED_TOKENS)
        )

    async def _wait(self, ready: Callable[[], bool]) -> None:
        while not ready():
            await self._sleep(BETWEEN_S)

    async def run(self) -> None:
        if not self._key:
            return
        try:
            await self._sleep(START_S)
            await self._wait(self._allowed)
            await self._run()
        except asyncio.CancelledError:
            raise
        except Exception as error:
            _LOG.warning("podview remake stopped (%s)", type(error).__name__)
        if any(self.counts.values()):
            _LOG.info(
                "podview remake made=%d kept=%d unsure=%d refused=%d usd=%.4f",
                *self.counts.values(),
                self._usd,
            )

    async def _run(self) -> None:
        await asyncio.to_thread(self._asked.load)
        if not self._asked.usable:
            _LOG.warning("podview remake skipped: its own record cannot be read")
            return
        revision = self._history.clear_revision
        found, self.counts["unsure"] = await asyncio.to_thread(self._read)
        refused = 0
        while found and self._asked.calls < MAX_CALLS and refused < MAX_REFUSED:
            old = found[0]
            if old.display["receiptId"] in self._asked.done or self._history.cleared_since(
                old.room, revision
            ):
                found.pop(0)
                continue
            await self._wait(self._allowed)
            if not await self._mark(old):
                return
            if not self._allowed() or self._history.cleared_since(old.room, revision):
                self._asked.done.pop()  # Somebody began to talk while the disk was slow.
                self._asked.calls -= 1
                await asyncio.to_thread(self._asked.save)
                continue
            cause = await self._remake(old)
            self.counts[cause] += 1
            if cause == "refused":
                refused += 1
                self._asked.done.pop()
                await asyncio.to_thread(self._asked.save)
                if not self._cards._disabled and refused < MAX_REFUSED:
                    await self._sleep(REFUSED_PAUSE_S)
                    continue
                return
            refused = 0
            found.pop(0)
            await self._sleep(BETWEEN_S)

    def _read(self) -> tuple[list[Old], int]:
        return old_answers(*self._history.saved_answers())

    async def _mark(self, old: Old) -> bool:
        self._asked.done.append(old.display["receiptId"])
        self._asked.calls += 1
        return await asyncio.to_thread(self._asked.save)

    async def _remake(self, old: Old) -> str:
        """One call, and the same answer in its new shape: made, kept or refused (not paid)."""
        # Counted in the shared budget, but with its own lease: a talk that begins now still gets its card.
        self._budget.account_usage(self._key, CARD_MODEL, RESERVED_TOKENS)
        self._cards.budget = ProviderBudgetCoordinator()
        trace: dict = {}
        presentation = await self._cards.summarize(
            old.question, old.answer, [], board=True, trace=trace, timeout_s=CALL_TIMEOUT_S
        )
        if trace.get("cause") in UNPAID:
            return "refused"
        self._usd += _spent(CARD_MODEL, trace.get("usage"), MOST_USD)
        if presentation is None or {"title", "summary"} & set(trace.get("left_out", [])):
            return "kept"
        display = as_board(old.display, presentation)
        if display is None:
            return "kept"
        await self._wait(self._open)  # The picture may be ready while somebody talks: it waits.
        changed = await self._receipts.replace_saved_display(old.room, old.display, display)
        return "made" if changed else "kept"
