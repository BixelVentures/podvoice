"""Months of use never make Chad stutter: small files, written away from the talk (server-3, fart-1)."""

import asyncio
import datetime
import json
import threading

import pytest

from gatekeeper import history as history_module
from gatekeeper import usage as usage_module
from gatekeeper.history import History
from gatekeeper.usage import UsageMeter
from gatekeeper.voice import Usage

UNITS = {
    "input_tokens": 9000,
    "output_tokens": 120,
    "total_tokens": 9120,
    "input_tokens_details": {"cached_tokens": 7000, "cache_write_tokens": 0},
    "service_tier": "default",
}


def on_day(monkeypatch, day):
    class Date(datetime.date):
        @classmethod
        def today(cls):
            return cls(day.year, day.month, day.day)

    monkeypatch.setattr(usage_module.datetime, "date", Date)


def talk(meter, name, *, final=True, units=UNITS):
    meter.add_live_seconds(60, session_id=name, generation=1, final=final)
    for answer in range(3):
        meter.add_live_backend_usage(f"{name}-{answer}", units, session_id=name, generation=1)


@pytest.fixture
def months(monkeypatch, tmp_path):
    """The file as an earlier version wrote it: every single talk of 92 days, one by one."""
    path = tmp_path / "usage.json"
    monkeypatch.setattr(usage_module, "_DETAIL_DAYS", 10_000)
    monkeypatch.setattr(UsageMeter, "_save", lambda self: None)
    meter = UsageMeter(path=path)
    last = datetime.date(2026, 11, 30)
    for back in range(91, -1, -1):
        on_day(monkeypatch, last - datetime.timedelta(days=back))
        for number in range(8):
            talk(meter, f"{back}-{number}")
        if back == 20:
            talk(meter, "unfinished", final=False, units=None)
            meter.add("gpt-realtime-2.1", Usage(input_text_tokens=1000))
    path.write_text(meter._take_unsaved())
    monkeypatch.undo()
    on_day(monkeypatch, last)
    return path, meter


def test_months_of_talks_become_daily_sums_and_every_total_stays_the_same(months):
    path, before = months
    old_size = path.stat().st_size
    today, month = before.live_cost_status("today"), before.live_cost_status("month")
    assert month["live_sessions_unfinalized"] == 1 and month["unpriced_live_records"] == 3
    meter = UsageMeter(path=path)
    talk(meter, "0-7")  # Repeated from before the update: still counted once.
    assert path.stat().st_size < 100_000 < old_size
    for reader in (meter, UsageMeter(path=path)):
        for period, was in (("today", today), ("month", month)):
            now = reader.live_cost_status(period)
            assert now == pytest.approx(was)
        saved = json.loads(path.read_text())["days"]
        assert len(saved) == 92
        assert {k: v["usd"] for k, v in saved.items()} == {
            k: v["usd"] for k, v in before._days.items()
        }


def test_a_damaged_file_is_set_aside_and_a_failed_write_keeps_the_old_one(tmp_path, monkeypatch):
    path = tmp_path / "usage.json"
    path.write_text('{"days": {"2026-11-01": {"usd": 1.5')
    meter = UsageMeter(path=path)
    talk(meter, "a")
    assert (tmp_path / "usage.json.damaged").read_text().startswith('{"days": {"2026-11-01"')
    saved = path.read_bytes()

    def full(*_args):
        raise OSError("disk full")

    monkeypatch.setattr(usage_module.os, "replace", full)
    talk(meter, "b")
    assert path.read_bytes() == saved
    assert sorted(p.name for p in tmp_path.iterdir()) == ["usage.json", "usage.json.damaged"]


async def test_a_talk_is_saved_once_away_from_the_loop_and_before_the_stop(tmp_path, monkeypatch):
    monkeypatch.setattr(usage_module, "_WRITE_DELAY_S", 0.02)
    path = tmp_path / "usage.json"
    meter = UsageMeter(path=path)
    threads, write = [], meter._write
    monkeypatch.setattr(
        meter, "_write", lambda text: (threads.append(threading.get_ident()), write(text))
    )
    talk(meter, "first")
    assert threads == []
    async with asyncio.timeout(2):
        while not path.exists():  # noqa: ASYNC110 - the file is what is observed
            await asyncio.sleep(0.01)
    assert len(threads) == 1 and threads[0] != threading.get_ident()
    monkeypatch.setattr(usage_module, "_WRITE_DELAY_S", 60)
    talk(meter, "last")
    async with asyncio.timeout(2):
        await meter.aclose()
    assert len(UsageMeter(path=path)._live_sessions) == 2


def test_the_history_is_never_rewritten_in_the_middle_of_a_talk(tmp_path, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(history_module.time, "monotonic", lambda: clock[0])
    history = History(tmp_path / "history.jsonl", max_turns=100)
    rewrites, rewrite = [], history._rewrite
    monkeypatch.setattr(
        history, "_rewrite", lambda lines: rewrites.append(len(lines)) or rewrite(lines)
    )
    for number in range(600):
        history.append("kitchen", "in", f"m{number}", ts=float(number), session="s")
    assert rewrites == [] and not history.tidy_due()
    clock[0] += 61  # Nobody has spoken for a minute.
    assert history.tidy_due()
    history.tidy()
    assert rewrites == [100] and not history.tidy_due()
    texts = [text for _, text in history.session_text(room="kitchen", session="s")]
    assert texts == [f"m{number}" for number in range(500, 600)]


def test_words_spoken_while_the_history_is_tidied_do_not_wait_and_are_kept(tmp_path, monkeypatch):
    history = History(tmp_path / "history.jsonl", max_turns=2)
    for number in range(5):
        history.append("kitchen", "in", f"m{number}", ts=float(number), session="s")
    started, go, rewrite = threading.Event(), threading.Event(), history._rewrite

    def slow(lines):
        started.set()
        assert go.wait(2)
        return rewrite(lines)

    monkeypatch.setattr(history, "_rewrite", slow)
    worker = threading.Thread(target=history.tidy)
    worker.start()
    assert started.wait(2)
    history.append("kitchen", "in", "spoken meanwhile", ts=9.0, session="s")  # Returns at once.
    go.set()
    worker.join(2)
    texts = [text for _, text in history.session_text(room="kitchen", session="s")]
    assert texts == ["m3", "m4", "spoken meanwhile"]


def test_only_the_talk_itself_is_read_back(tmp_path, monkeypatch):
    history = History(tmp_path / "history.jsonl")
    for number in range(50):
        history.append("kitchen", "in", f"m{number}", ts=float(number), session=f"s{number}")
    history.append("kitchen", "out", "svar", ts=99.0, session="s7")
    read, loads = [], json.loads
    monkeypatch.setattr(history_module.json, "loads", lambda text: read.append(text) or loads(text))
    expected = (("user", "m7"), ("assistant", "svar"))
    assert history.session_text(room="kitchen", session="s7") == expected
    assert len(read) == 2
