"""Voice PE reconnect: one exponential backoff with jitter, instant reconnect on mDNS.

Field case (2 Dec): the puck was unplugged for ~2 h and the add-on logged a discovery
timeout every few seconds. The link must back off 5 s -> 10 -> 20 ... capped at 5 min,
log only state changes, keep the panel phase "offline", and still reconnect within
seconds when the puck announces itself again.
"""

from __future__ import annotations

import asyncio
import itertools
import logging
import random

import aioesphomeapi
import pytest
from aioesphomeapi.reconnect_logic import ReconnectLogic
from zeroconf import DNSPointer, RecordUpdate
from zeroconf.const import _CLASS_IN, _TYPE_PTR

from gatekeeper.reconnect_backoff import ReconnectBackoff, paced_reconnect_logic
from gatekeeper.voice_phase import VoicePhaseTracker
from gatekeeper.voicepe import VoicePELink

NOMINAL = [5.0, 10.0, 20.0, 40.0, 80.0, 160.0, 300.0, 300.0, 300.0]


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def _no_jitter(low: float, high: float) -> float:
    return 0.0


def test_backoff_sequence_doubles_from_5s_and_caps_at_5_min():
    backoff = ReconnectBackoff("pv.local", clock=FakeClock(), uniform=_no_jitter)
    assert backoff.delay() == 0.0  # healthy: the first try after a drop is immediate
    assert [backoff.record_failure() for _ in NOMINAL] == NOMINAL
    for _ in range(200):  # a very long outage neither overflows nor exceeds the cap
        assert backoff.record_failure() == 300.0


def test_jitter_stays_within_20_percent_and_never_above_the_cap():
    rng = random.Random(7)
    backoff = ReconnectBackoff("pv.local", clock=FakeClock(), uniform=rng.uniform)
    for step, nominal in enumerate(NOMINAL, start=1):
        backoff.failures = step
        samples = [backoff.delay() for _ in range(500)]
        assert min(samples) >= nominal * 0.8
        assert max(samples) <= min(nominal * 1.2, 300.0)
        assert len(set(samples)) > 1  # really jittered, so many pucks don't sync up


def test_auth_failure_jumps_straight_to_the_cap():
    backoff = ReconnectBackoff("pv.local", clock=FakeClock(), uniform=_no_jitter)
    assert backoff.record_failure(to_cap=True) == 300.0


def test_reconnect_resets_the_backoff_and_logs_once(caplog):
    clock = FakeClock()
    backoff = ReconnectBackoff("pv.local", clock=clock, uniform=_no_jitter)
    for _ in range(6):
        clock.now += backoff.record_failure()
    with caplog.at_level(logging.INFO, logger="gatekeeper.reconnect_backoff"):
        backoff.reset()
        backoff.reset()
    lines = [r.getMessage() for r in caplog.records]
    assert lines == ["voicepe pv.local reconnected after 6 failed attempts (315 s unreachable)"]
    assert backoff.failures == 0
    assert backoff.record_failure() == 5.0  # the next outage starts at the bottom again


def test_two_hour_outage_logs_state_changes_not_attempts(caplog):
    clock = FakeClock()
    backoff = ReconnectBackoff("pv.local", clock=clock, uniform=random.Random(3).uniform)
    attempts = 1  # the immediate try right after the drop
    with caplog.at_level(logging.DEBUG, logger="gatekeeper.reconnect_backoff"):
        while True:
            wait = backoff.record_failure()
            if clock.now + wait - 1000.0 > 2 * 3600:
                break
            clock.now += wait
            attempts += 1
    info = [r for r in caplog.records if r.levelno >= logging.INFO]
    # Before: ~1500 lines. Now: ~29 attempts, 7 escalation lines + one per 10 min at the cap.
    assert 25 <= attempts <= 33
    assert len(info) <= 7 + 12


def test_reminder_at_the_cap_is_at_most_once_per_10_minutes(caplog):
    clock = FakeClock()
    backoff = ReconnectBackoff("pv.local", clock=clock, uniform=_no_jitter)
    with caplog.at_level(logging.INFO, logger="gatekeeper.reconnect_backoff"):
        stamps = []
        for _ in range(40):
            before = len(caplog.records)
            clock.now += backoff.record_failure()
            if len(caplog.records) > before:
                stamps.append(clock.now)
    capped = [b - a for a, b in itertools.pairwise(stamps[6:])]
    assert capped and all(gap >= 600.0 for gap in capped)


# ---------------------------------------------------------------- real ReconnectLogic


class _Zeroconf:
    def __init__(self) -> None:
        self.listeners: list[object] = []
        self.zeroconf = self

    def async_add_listener(self, listener, question) -> None:
        self.listeners.append(listener)

    def async_remove_listener(self, listener) -> None:
        self.listeners.remove(listener)


class _ZeroconfManager:
    has_instance = True

    def __init__(self) -> None:
        self.aiozc = _Zeroconf()

    def get_async_zeroconf(self) -> _Zeroconf:
        return self.aiozc

    async def async_close(self) -> None:
        return None


class _Client:
    """Only the wire is fake; the retry logic is aioesphomeapi's ReconnectLogic."""

    reachable = True
    attempts = 0

    def __init__(self, address, port, password, **kwargs):
        self.address = address
        self.log_name = address
        self.connected_address = None
        self.zeroconf_manager = _ZeroconfManager()
        self.cached_name = None

    def set_cached_name_if_unset(self, name):
        self.cached_name = self.cached_name or name

    async def start_resolve_host(self, on_stop=None, log_errors=True):
        type(self).attempts += 1
        if not type(self).reachable:
            raise aioesphomeapi.ResolveTimeoutAPIError("Timeout while resolving IP address")

    async def start_connection(self):
        return None

    async def finish_connection(self, login=False):
        return None

    async def disconnect(self, force=False):
        return None


def _announce(name: str) -> list[RecordUpdate]:
    ptr = DNSPointer("_esphomelib._tcp.local.", _TYPE_PTR, _CLASS_IN, 4500, name)
    return [RecordUpdate(ptr, None)]


async def _settle() -> None:
    for _ in range(20):
        await asyncio.sleep(0)


@pytest.fixture
def unplugged_link(monkeypatch):
    _Client.reachable = True
    _Client.attempts = 0
    resolves: list[str] = []

    async def no_discovery(hosts, port, **kwargs):
        resolves.extend(hosts)
        raise aioesphomeapi.ResolveTimeoutAPIError("timeout")

    monkeypatch.setattr(aioesphomeapi, "APIClient", _Client)
    monkeypatch.setattr("aioesphomeapi.host_resolver.async_resolve_host", no_discovery)
    monkeypatch.setattr(VoicePELink, "_host_resolves", lambda self: True)
    monkeypatch.setattr(VoicePELink, "_load_cached_ip", lambda self: "")
    link = VoicePELink("pv.local", "psk", room="stue")
    link._backoff._uniform = random.Random(11).uniform

    async def admitted(*, generation=None, client=None):
        # Full admission is covered in test_voicepe_contract; here only its outcome.
        link._backoff.reset()
        link._set_link(True)

    link._on_connect = admitted  # type: ignore[method-assign]
    return link, resolves


async def test_unplugged_puck_backs_off_then_reconnects_at_once_on_mdns(unplugged_link, caplog):
    link, resolves = unplugged_link
    tracker = VoicePhaseTracker()
    tracker.seed({"stue": False})
    link.on_link = lambda up: tracker.set_connected("stue", up)
    loop = asyncio.get_running_loop()

    await link.start()
    await _settle()
    reconnect = link._reconnect
    assert isinstance(reconnect, ReconnectLogic)
    assert reconnect.name == "pv"  # bare name, so the mDNS listener can match the puck
    assert tracker.phase("stue") == "rest"

    # Unplug: the drop is reported once and the immediate retry fails.
    _Client.reachable = False
    with caplog.at_level(logging.INFO):
        await reconnect._on_disconnect(False)
        await _settle()
        assert tracker.phase("stue") == "offline"
        waits = []
        for _ in NOMINAL:
            timer = reconnect._connect_timer
            assert timer is not None
            waits.append(timer.when() - loop.time())
            timer.cancel()
            reconnect._call_connect_once()  # fire the backoff timer now
            await _settle()
            assert tracker.phase("stue") == "offline"  # the red dot never flickers
        long_wait = reconnect._connect_timer.when() - loop.time()

    for wait, nominal in zip(waits, NOMINAL, strict=True):
        assert nominal * 0.8 - 0.5 <= wait <= min(nominal * 1.2, 300.0) + 0.5
    assert long_wait >= 240.0
    assert _Client.attempts == 1 + 1 + len(NOMINAL)
    assert resolves == []  # a .local target: ReconnectLogic resolves, we don't do it twice
    voicepe_lines = [
        r.getMessage()
        for r in caplog.records
        if r.levelno >= logging.INFO and r.name.startswith("gatekeeper")
    ]
    assert sum("disconnected" in line for line in voicepe_lines) == 1
    assert len(voicepe_lines) <= 1 + len(NOMINAL)

    # Plug back in: the puck's mDNS announcement connects now, not in ~5 min.
    _Client.reachable = True
    attempts = _Client.attempts
    reconnect.async_update_records(None, 0.0, _announce("pv._esphomelib._tcp.local."))
    await _settle()
    assert _Client.attempts == attempts + 1
    assert tracker.phase("stue") == "rest"
    assert link._backoff.failures == 0
    await link.aclose()
    assert tracker.phase("stue") == "offline"


async def test_announcement_from_another_device_does_not_cut_the_backoff(unplugged_link):
    link, _ = unplugged_link
    _Client.reachable = False
    await link.start()
    await _settle()
    reconnect = link._reconnect
    attempts = _Client.attempts
    reconnect.async_update_records(None, 0.0, _announce("kitchen._esphomelib._tcp.local."))
    await _settle()
    assert _Client.attempts == attempts
    assert reconnect._connect_timer is not None
    await link.aclose()


async def test_rejected_admission_waits_the_backoff_instead_of_looping(monkeypatch):
    clock = FakeClock()
    backoff = ReconnectBackoff("pv.local", clock=clock, uniform=_no_jitter)
    scheduled: list[float] = []

    class Base:
        _tries = 0

        def _schedule_connect(self, delay):
            scheduled.append(delay)

        def _connect_from_zeroconf(self):
            self._schedule_connect(0.0)

    paced = paced_reconnect_logic(Base)()
    paced.pv_backoff = backoff
    paced._schedule_connect(0.0)  # healthy drop: immediate
    backoff.record_failure()  # admission rejected after the handshake
    paced._schedule_connect(5.0)  # library's expected-disconnect cooldown
    paced._schedule_connect(0.0)  # a new generation's start while still failing
    paced._connect_from_zeroconf()  # but fresh mDNS evidence still goes at once
    assert scheduled == [0.0, 5.0, 5.0, 0.0]
    backoff.record_failure()
    paced._schedule_connect(0.0)
    assert scheduled[-1] == 10.0
    paced._tries = 100  # wrong encryption key: straight to the cap
    paced._schedule_connect(60.0)
    assert scheduled[-1] == 300.0


def test_paced_class_is_built_once_per_base():
    assert paced_reconnect_logic(ReconnectLogic) is paced_reconnect_logic(ReconnectLogic)
    assert issubclass(paced_reconnect_logic(ReconnectLogic), ReconnectLogic)
