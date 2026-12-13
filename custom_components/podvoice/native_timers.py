"""Home Assistant's own timer manager behind the calls the timer bridge makes.

Core's intent TimerManager is not a public API. In 2026.12 its changing calls became coroutines with new
names: cancel_timer, add_time(seconds), pause_timer and unpause_timer are now async_cancel_timer,
async_add_time(timedelta), async_pause_timer and async_unpause_timer. The bridge is synchronous on purpose
(timer_bridge.py) and keeps the names from before 2026.12, so NativeTimers gives it those calls for
whichever Core is running.

A manager this module does not recognise gives None from core_timers(): the integration still sets up and
PodView still opens; only the timers say they are unavailable.
"""

from __future__ import annotations

import inspect
from collections.abc import Callable
from datetime import timedelta
from typing import Any

REQUIRED = ("timers", "register_handler", "is_timer_device", "start_timer")
ADJUST = ("add_time", "pause_timer", "unpause_timer")


def _finish(coroutine: Any) -> Any:
    """Run a Core timer coroutine to its end right here, without giving the event loop a turn.

    Core's coroutines do their whole job before they would wait for anything. One that does wait is closed
    and raises: the bridge then reports the outcome as unknown and never repeats the call.
    """
    try:
        coroutine.send(None)
    except StopIteration as done:
        return done.value
    coroutine.close()
    raise RuntimeError("Home Assistant's timer call did not finish at once")


def _call(manager: Any, name: str) -> Callable[..., Any] | None:
    """The manager's ``name`` (or 2026.12's ``async_<name>``) as a plain call, or None when it has neither."""
    method = getattr(manager, name, None)
    if not callable(method):
        method = getattr(manager, f"async_{name}", None)
    if not callable(method):
        return None

    def call(*arguments: Any) -> Any:
        result = method(*arguments)
        return _finish(result) if inspect.iscoroutine(result) else result

    return call


class NativeTimers:
    """Core's timer manager with the bridge's calls; the adjust calls are absent when Core lacks one."""

    def __init__(self, manager: Any) -> None:
        self.core = manager
        self.register_handler = manager.register_handler
        self.is_timer_device = manager.is_timer_device
        self.start_timer = manager.start_timer
        self.cancel_timer = _call(manager, "cancel_timer")
        adjust = {name: _call(manager, name) for name in ADJUST}
        if not all(adjust.values()):
            return
        self.pause_timer = adjust["pause_timer"]
        self.unpause_timer = adjust["unpause_timer"]
        add_time = adjust["add_time"]
        if callable(getattr(manager, "add_time", None)):
            self.add_time = add_time
        else:  # 2026.12: the time to add is a timedelta, no longer seconds.
            self.add_time = lambda timer_id, seconds: add_time(timer_id, timedelta(seconds=seconds))

    @property
    def timers(self) -> dict:
        return self.core.timers


def native_timers(manager: Any) -> NativeTimers | None:
    """The bridge's view of Core's manager, or None when it is not one this integration knows."""
    if manager is None or not all(hasattr(manager, name) for name in REQUIRED):
        return None
    if _call(manager, "cancel_timer") is None:
        return None
    return NativeTimers(manager)


def core_timers(hass: Any) -> NativeTimers | None:
    """The running Core's timers for the bridge; None when Core has moved or changed them."""
    try:
        from homeassistant.components.intent.const import TIMER_DATA
    except ImportError:
        return None
    return native_timers(hass.data.get(TIMER_DATA))
