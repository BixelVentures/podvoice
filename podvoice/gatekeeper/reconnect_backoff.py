"""One retry schedule for the Voice PE link: exponential backoff with jitter.

aioesphomeapi's ``ReconnectLogic`` owns the connect attempts (and its zeroconf
listener reconnects the moment the device announces itself). Its built-in pace is
``1.8**tries`` capped at 60 s, so an unplugged puck was probed about once a minute
forever, and PodVoice's own address discovery ran a second schedule beside it.
This module replaces that pace with one per-link schedule that survives connection
generations: 5 s, 10 s, 20 s, ... capped at 5 min, each with +-20 % jitter.

Logging is part of the contract: one line when the backoff escalates to a new step,
then at most one reminder per 10 min at the cap, and one line when the device is
back. Individual attempts are DEBUG.
"""

from __future__ import annotations

import functools
import logging
import random
import time
from collections.abc import Callable

log = logging.getLogger(__name__)

BASE_DELAY_S = 5.0
MAX_DELAY_S = 300.0
JITTER = 0.2
REMINDER_INTERVAL_S = 600.0
# aioesphomeapi sets its try counter to this after an auth/encryption error.
_AUTH_FAILURE_TRIES = 100


class ReconnectBackoff:
    """Per-link failure counter, delay policy and rate-limited state logging."""

    def __init__(
        self,
        name: str,
        *,
        base_s: float = BASE_DELAY_S,
        max_s: float = MAX_DELAY_S,
        jitter: float = JITTER,
        reminder_s: float = REMINDER_INTERVAL_S,
        clock: Callable[[], float] = time.monotonic,
        uniform: Callable[[float, float], float] = random.uniform,
    ) -> None:
        self.name = name
        self.base_s = base_s
        self.max_s = max_s
        self.jitter = jitter
        self.reminder_s = reminder_s
        self._clock = clock
        self._uniform = uniform
        self.failures = 0
        self._failing_since: float | None = None
        self._logged_nominal = 0.0
        self._logged_at: float | None = None
        self._immediate_once = False

    @property
    def failing(self) -> bool:
        return self.failures > 0

    def nominal_delay(self, failures: int | None = None) -> float:
        """Un-jittered delay after ``failures`` consecutive failures (0 -> no wait)."""
        n = self.failures if failures is None else failures
        if n <= 0:
            return 0.0
        # Cap the exponent too, so a long outage never overflows a float.
        return min(self.max_s, self.base_s * 2.0 ** min(n - 1, 32))

    def delay(self) -> float:
        """Jittered delay for the current failure count, never above the cap."""
        nominal = self.nominal_delay()
        if nominal <= 0:
            return 0.0
        spread = nominal * self.jitter
        return min(self.max_s, max(0.0, nominal + self._uniform(-spread, spread)))

    def record_failure(self, *, to_cap: bool = False) -> float:
        """Count one failed attempt and return the wait before the next one."""
        if self._failing_since is None:
            self._failing_since = self._clock()
        if to_cap:
            while self.nominal_delay(self.failures + 1) < self.max_s:
                self.failures += 1
        self.failures += 1
        wait = self.delay()
        self._log_unreachable(wait)
        return wait

    def reset(self) -> None:
        """A fully admitted connection: forget the outage and log the recovery once."""
        if self._failing_since is not None and self.failures:
            log.info(
                "voicepe %s reconnected after %d failed attempts (%.0f s unreachable)",
                self.name,
                self.failures,
                self._clock() - self._failing_since,
            )
        self.failures = 0
        self._failing_since = None
        self._logged_nominal = 0.0
        self._logged_at = None
        self._immediate_once = False

    def allow_immediate_once(self) -> None:
        """The next scheduled attempt has fresh evidence (mDNS/new address): no wait."""
        self._immediate_once = True

    def take_immediate(self) -> bool:
        immediate, self._immediate_once = self._immediate_once, False
        return immediate

    def announced(self) -> None:
        log.info("voicepe %s announced itself on mDNS; reconnecting now", self.name)

    def _log_unreachable(self, wait: float) -> None:
        nominal = self.nominal_delay()
        now = self._clock()
        escalated = nominal > self._logged_nominal
        reminder_due = self._logged_at is None or now - self._logged_at >= self.reminder_s
        if not (escalated or reminder_due):
            log.debug("voicepe %s unreachable; next try in %.0f s", self.name, wait)
            return
        self._logged_nominal = max(self._logged_nominal, nominal)
        self._logged_at = now
        log.info(
            "voicepe %s still unreachable after %d attempts; next try in %.0f s",
            self.name,
            self.failures,
            wait,
        )


@functools.cache
def paced_reconnect_logic(base: type) -> type:
    """Subclass aioesphomeapi's ReconnectLogic so ``backoff`` owns every retry wait.

    The library keeps the attempt itself, its one-shot mDNS trigger and its 5 s
    cooldown after an expected (reboot) disconnect; only the waits change:

    * a failed attempt waits ``backoff.record_failure()`` instead of ``1.8**tries``;
    * while the link is failing (e.g. admission rejected after a handshake, or a new
      generation after an address rotation), even a "connect now" waits the backoff;
    * an mDNS announcement or a freshly discovered address connects immediately.
    """

    class PacedReconnectLogic(base):
        pv_backoff: ReconnectBackoff | None = None

        def _schedule_connect(self, delay: float) -> None:
            backoff = self.pv_backoff
            if backoff is not None:
                if backoff.take_immediate():
                    delay = 0.0
                elif delay > 0 and getattr(self, "_tries", 0) > 0:
                    to_cap = getattr(self, "_tries", 0) >= _AUTH_FAILURE_TRIES
                    delay = backoff.record_failure(to_cap=to_cap)
                elif backoff.failing:
                    delay = max(delay, backoff.delay())
            super()._schedule_connect(delay)

        def _connect_from_zeroconf(self) -> None:
            backoff = self.pv_backoff
            if backoff is not None:
                backoff.announced()
                backoff.allow_immediate_once()
            super()._connect_from_zeroconf()

    PacedReconnectLogic.__name__ = f"Paced{base.__name__}"
    PacedReconnectLogic.__qualname__ = PacedReconnectLogic.__name__
    return PacedReconnectLogic
