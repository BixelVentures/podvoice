"""Slow storage never holds the event loop: lag monitor."""

import asyncio
import logging
import time

from gatekeeper import loop_lag


async def test_lag_monitor_logs_once_for_an_injected_blocking_callback(caplog):
    caplog.set_level(logging.INFO, logger="podvoice.loop")
    monitor = loop_lag.LoopLagMonitor(tick_s=0.02, threshold_s=0.2, log_interval_s=30)
    monitor.start()
    try:
        await asyncio.sleep(0.1)
        loop = asyncio.get_running_loop()
        loop.call_soon(time.sleep, 0.4)
        await asyncio.sleep(0.2)
        loop.call_soon(time.sleep, 0.4)  # Within the interval: counted, not logged.
        await asyncio.sleep(0.2)
    finally:
        await monitor.aclose()
    lines = [r.getMessage() for r in caplog.records if "podvoice_loop_lag" in r.getMessage()]
    assert len(lines) == 1
    assert lines[0].startswith("podvoice_loop_lag lag_ms=")
    assert int(lines[0].split("lag_ms=")[1].split()[0]) >= 200
    assert monitor._suppressed == 1
    assert all(r.levelno == logging.INFO for r in caplog.records if r.name == "podvoice.loop")


def test_quiet_loop_logs_nothing(caplog):
    caplog.set_level(logging.INFO, logger="podvoice.loop")
    monitor = loop_lag.LoopLagMonitor()
    monitor.observe(0.15)
    assert [r.getMessage() for r in caplog.records] == []


def test_the_log_is_not_filled_with_one_line_per_request():
    """fart-5: a running timer wrote thousands of lines on the Green's slow storage."""
    from gatekeeper.__main__ import _setup_logging
    from gatekeeper.config import Config

    root, httpx, access = map(logging.getLogger, (None, "httpx", "aiohttp.access"))
    levels, handlers = [(log, log.level) for log in (root, httpx, access)], root.handlers
    root.handlers = []
    httpx.setLevel(logging.NOTSET)
    try:
        _setup_logging(Config("", "", "", ()))
        assert not httpx.isEnabledFor(logging.INFO) and httpx.isEnabledFor(logging.WARNING)
        assert logging.getLogger("podvoice.x").isEnabledFor(logging.INFO)
    finally:
        root.handlers = handlers
        for log, level in levels:
            log.setLevel(level)
