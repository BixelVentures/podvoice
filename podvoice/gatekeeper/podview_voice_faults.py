"""Private, content-free add-on counters. Never wait on storage on the conversation path."""

from __future__ import annotations

import logging
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from contextvars import ContextVar
from pathlib import Path
from threading import BoundedSemaphore
from time import time

from . import __version__

_ACTIONS = {
    "voice_music_start",
    "voice_tool",
    "voice_duck",
    "card_publish",
    "card_archive",
    "card_revoked",
    "card_skip",
}
_CODES = {
    "ok",
    "recovered",
    "unavailable",
    "unknown",
    "rejected",
    "unconfirmed",
    "timeout",
    "blocked",
    "error",
    "not_sent",
    "policy",
}
_STAGES = set(
    "target permission busy search setup execute stale release restore engage dispatch other".split()
)
_CAUSES = set(
    (
        "music_unavailable target_not_granted music_busy target_unavailable stale no_results "
        "native_start_unavailable native_account_claim_required native_account_unproven "
        "owner_replaced stale_observation awaiting_observation authentication_required forbidden "
        "rate_limited unsupported_action malformed_response unavailable rejected outcome_unknown accepted "
        "error timeout music_start start_refused start_unknown attention privacy stop other no_summarizer "
        "no_loop data_answer superseded no_card stale_turn ungrounded image_context invalid room_limit "
        "panel_cancelled revoked not_saved bad_args stale_schema unknown_room approval_denied "
        "unknown_outcome not_ready owner_mismatch"
    ).split()
)
music_reported: ContextVar[bool] = ContextVar("music_reported", default=False)
_path: Path | None = None
_worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="voice-stats")
_pending = BoundedSemaphore(128)
_limited = 0
_DAYS = 14 * 86400
_LIMIT = 8192
_LOG = logging.getLogger(__name__)


def configure(path: Path) -> None:
    global _path
    _path = path


def _failed() -> None:
    global _limited
    now = int(time())
    if now - _limited > 60:
        _LOG.warning("voice_fault_counters incomplete")
    _limited = now


def record_voice_event(
    action: str, code: str, *, stage: str = "other", cause: str = "other", count: int = 1
) -> None:
    """One result from its owner, never one per transport attempt."""
    try:
        if action == "voice_music_start":
            music_reported.set(True)
        if _path is None:
            return
        if (
            action not in _ACTIONS
            or code not in _CODES
            or type(count) is not int
            or not 1 <= count <= 10000
        ):
            _failed()
            return
        now = int(time())
        values = (
            now // 900,
            __version__,
            action,
            code,
            stage if isinstance(stage, str) and stage in _STAGES else "other",
            cause if isinstance(cause, str) and cause in _CAUSES else "other",
            count,
            now,
            now,
        )
        if not _pending.acquire(blocking=False):
            _failed()
            return
        try:
            _worker.submit(_store, _path, values)
        except Exception:
            _pending.release()
            raise
    except Exception:
        _failed()


def _open(path: Path) -> sqlite3.Connection:
    db = sqlite3.connect(path, timeout=0.25)
    db.execute(
        "CREATE TABLE IF NOT EXISTS events(slot, version, action, code, stage, cause, n, first, last,"
        "PRIMARY KEY(slot, version, action, code, stage, cause)) WITHOUT ROWID"
    )
    return db


def _store(path: Path, values: tuple) -> None:
    try:
        with closing(_open(path)) as db, db:
            db.execute("DELETE FROM events WHERE slot <= ?", ((values[-1] - _DAYS) // 900,))
            db.execute(
                "INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET "
                "n=n+excluded.n, first=min(first, excluded.first), last=max(last, excluded.last)",
                values,
            )
            # Trim entire oldest slots only on overflow, and flag the resulting coverage gap.
            cutoff = db.execute(
                "SELECT slot FROM events ORDER BY slot DESC LIMIT 1 OFFSET ?", (_LIMIT,)
            ).fetchone()
            if cutoff:
                db.execute("DELETE FROM events WHERE slot <= ?", cutoff)
                _failed()
    except Exception:
        _failed()
    finally:
        _pending.release()


def _read(path: Path) -> dict:
    since = int(time()) - _DAYS
    with closing(_open(path)) as db, db:
        rows = db.execute(
            "SELECT * FROM events WHERE slot > ? LIMIT ?", (since // 900, _LIMIT)
        ).fetchall()
        # A quiet household must age out old counts even if no new events arrive.
        try:
            db.execute("DELETE FROM events WHERE slot <= ?", (since // 900,))
        except sqlite3.Error:
            _failed()
    return {"rows": rows, "limited": _limited > since}


def read_voice_events() -> dict:
    """Run off-loop. Serialize behind pending counters for a consistent read."""
    if _path is None:
        raise RuntimeError("unavailable")
    return _worker.submit(_read, _path).result(timeout=1)
