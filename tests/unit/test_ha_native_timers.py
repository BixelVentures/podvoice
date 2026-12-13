"""Core's timer manager behind the bridge's calls, before and from Core 2026.12."""

import asyncio
import importlib.util
from datetime import timedelta
from pathlib import Path

import pytest

SOURCE = Path(__file__).resolve().parents[2] / "custom_components/podvoice/native_timers.py"
spec = importlib.util.spec_from_file_location("podvoice_ha_native_timers", SOURCE)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
native_timers = module.native_timers


class Core:
    """What every known Core has; the changing calls are added per generation."""

    def __init__(self):
        self.timers = {}
        self.calls = []

    def register_handler(self, device, handler):
        return lambda: None

    def is_timer_device(self, device):
        return False

    def start_timer(self, device, hours, minutes, seconds, language, name=None):
        return "1"


class CoreBefore2026_12(Core):
    def cancel_timer(self, timer_id):
        self.calls.append(("cancel", timer_id))

    def add_time(self, timer_id, seconds):
        self.calls.append(("add", timer_id, seconds))

    def pause_timer(self, timer_id):
        self.calls.append(("pause", timer_id))

    def unpause_timer(self, timer_id):
        self.calls.append(("unpause", timer_id))


class Core2026_12(Core):
    async def async_cancel_timer(self, timer_id):
        self.calls.append(("cancel", timer_id))

    async def async_add_time(self, timer_id, duration):
        self.calls.append(("add", timer_id, duration))

    async def async_pause_timer(self, timer_id):
        self.calls.append(("pause", timer_id))

    async def async_unpause_timer(self, timer_id):
        self.calls.append(("unpause", timer_id))


def use(timers):
    timers.pause_timer("1")
    timers.add_time("1", -60)
    timers.unpause_timer("1")
    timers.cancel_timer("1")


def test_the_calls_reach_a_core_from_before_2026_12_unchanged():
    core = CoreBefore2026_12()
    timers = native_timers(core)
    use(timers)
    assert core.calls == [("pause", "1"), ("add", "1", -60), ("unpause", "1"), ("cancel", "1")]
    assert timers.timers is core.timers and timers.start_timer("d", None, None, 5, "da") == "1"


def test_the_calls_reach_core_2026_12_at_once_and_time_is_a_timedelta():
    core = Core2026_12()
    use(native_timers(core))  # no event loop turn: each call has happened when it returns
    assert core.calls == [
        ("pause", "1"),
        ("add", "1", timedelta(seconds=-60)),
        ("unpause", "1"),
        ("cancel", "1"),
    ]


def test_a_core_error_reaches_the_bridge():
    class Missing(Core2026_12):
        async def async_cancel_timer(self, timer_id):
            raise LookupError(timer_id)

    with pytest.raises(LookupError):
        native_timers(Missing()).cancel_timer("1")


def test_a_core_call_that_would_wait_fails_instead_of_being_left_half_done():
    class Waits(Core2026_12):
        async def async_cancel_timer(self, timer_id):
            self.calls.append("before")
            await asyncio.sleep(1)
            self.calls.append("after")

    core = Waits()

    async def cancel():
        native_timers(core).cancel_timer("1")

    with pytest.raises(RuntimeError, match="did not finish at once"):
        asyncio.run(cancel())
    assert core.calls == ["before"]


def test_without_one_adjust_call_none_of_them_is_offered():
    core = Core2026_12()
    core.async_add_time = None
    timers = native_timers(core)
    assert not any(hasattr(timers, name) for name in module.ADJUST)
    timers.cancel_timer("1")
    assert core.calls == [("cancel", "1")]


@pytest.mark.parametrize("manager", [None, object(), Core()])
def test_a_manager_this_integration_does_not_know_is_refused(manager):
    assert native_timers(manager) is None
