"""An explicit wall conversation can temporarily borrow the paired iPad's own volume."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta

from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import async_track_state_change_event

from .panel_faults import record_device_fault
from .wall_screen import DATA_KEY, _web_ipad_identity

_LEASE = "podvoice.wall_volume"
_PENDING = "podvoice.wall_volume_observer"
_LATE_RESTORE = 2 * 60 * 60  # A sleeping iPad may only report the restored level on its next visit.
_TARGET = 90
_EXPIRY = 15  # Three missed five-second heartbeats.
_ACK = 12  # Allow a late iOS report even after leaving the conversation.
_MAX_AGE = timedelta(days=1)  # The volume sensor reports changes, not periodic samples.


def _reading(hass, user_id, device_id):
    """No client-supplied levels, notify targets or alternate devices. Brightness opt-in is unrelated."""
    try:
        wall = hass.data[DATA_KEY].wall
        device = _web_ipad_identity(hass, user_id)
        if not device or device["device_id"] != device_id:
            return None
        slug = device["slug"]
        if wall and (wall.get("device_id") != device_id or wall.get("slug") != slug):
            return None
        registry = er.async_get(hass)
        sensor = f"sensor.{slug}_kiosk_volume"
        route = f"sensor.{slug}_audio_output"
        now = datetime.now(UTC)
        for key in (sensor, route):
            entry = registry.async_get(key)
            state = hass.states.get(key)
            if (
                not entry
                or entry.disabled_by is not None
                or entry.device_id != device_id
                or entry.platform != "mobile_app"
                or entry.config_entry_id != device["entry_id"]
                or not state
                or state.attributes.get("restored")
                or not timedelta(0) <= now - state.last_reported < _MAX_AGE
            ):
                return None
            if key == route:
                # Companion joins concurrent routes with a comma. Only the single speaker is safe.
                if state.state != "Built-in Speaker":
                    return None
                continue
            if state.attributes.get("unit_of_measurement") != "%":
                return None
            level = float(state.state)
            if not 0 <= level <= 100:
                return None
        return device["notify"], sensor, route, level
    except Exception:
        # A missing registry, stale state or malformed sensor cannot authorize a volume change.
        return None


def _observe_return(hass, user_id, device_id, expected):
    """Observe the original level after a timeout, without keeping the socket or issuing another command."""
    notify, sensor, route, before = expected

    def stop():
        if hass.data.get(_PENDING) is stop:
            del hass.data[_PENDING]
            timeout.cancel()
            unsubscribe()

    @callback
    def changed(_event):
        if hass.data.get(_PENDING) is not stop:
            return
        reading = _reading(hass, user_id, device_id)
        if reading and reading[:3] == (notify, sensor, route):
            if reading[-1] == _TARGET:
                return
            if reading[-1] == before:
                record_device_fault(hass, "volume_restore_failed", active=False)
        stop()  # A different level, output or device ends observation too.

    hass.data[_PENDING] = stop
    timeout = asyncio.get_running_loop().call_later(_LATE_RESTORE, stop)
    unsubscribe = async_track_state_change_event(hass, [sensor, route], changed)


class _Lease:
    def __init__(self, hass, connection, msg_id, device_id, reading):
        self.hass = hass
        self.connection = connection
        self.user_id = connection.user.id
        self.msg_id = msg_id
        self.device_id = device_id
        self.notify, self.sensor, self.route, self.before = reading
        self.released = self.sent = self.boosted = self.restoring = False
        self.timer = None
        self.unsubscribe = async_track_state_change_event(
            hass, [self.sensor, self.route], self.changed
        )
        self.on_close = self.release
        connection.subscriptions[msg_id] = self.on_close

    def arm(self, seconds, fn):
        if self.timer:
            self.timer.cancel()
        self.timer = asyncio.get_running_loop().call_later(seconds, fn)

    def level(self):
        reading = _reading(self.hass, self.user_id, self.device_id)
        if reading and reading[:3] == (self.notify, self.sensor, self.route):
            return reading[-1]
        return None

    def finish(self, fault=None):
        if self.hass.data.get(_LEASE) is not self:
            return
        if fault:
            record_device_fault(self.hass, fault)
        del self.hass.data[_LEASE]
        if self.timer:
            self.timer.cancel()
        self.unsubscribe()
        # A websocket close can be iterating subscriptions.
        asyncio.get_running_loop().call_soon(self.detach)

    def detach(self):
        subs = self.connection.subscriptions
        if subs.get(self.msg_id) is self.on_close:
            subs.pop(self.msg_id)

    @callback
    def changed(self, _event=None):
        if self.hass.data.get(_LEASE) is not self:
            return
        level = self.level()
        if level is None:
            self.finish("volume_restore_failed" if self.boosted else "volume_unavailable")
        elif self.restoring:
            if level != _TARGET:
                if level == self.before:
                    record_device_fault(self.hass, "volume_restore_failed", active=False)
                self.finish()
        elif self.sent and level == _TARGET:
            if not self.boosted:
                self.boosted = True
                record_device_fault(self.hass, "volume_unconfirmed", active=False)
            if self.released:
                self.restoring = True
                self.arm(_ACK, self.expire)
                self.hass.async_create_task(self.send(restore=True))
        elif self.boosted or level != self.before:
            self.finish()  # A manual change, including mute, wins permanently.

    @callback
    def release(self):
        if self.released or self.hass.data.get(_LEASE) is not self:
            return
        self.released = True
        if not self.sent:
            self.finish()
            return
        self.arm(_ACK, self.expire)
        self.changed()

    def expire(self):
        if self.hass.data.get(_LEASE) is not self:
            return
        self.finish("volume_restore_failed" if self.restoring else "volume_unconfirmed")
        if self.restoring:
            _observe_return(
                self.hass,
                self.user_id,
                self.device_id,
                (self.notify, self.sensor, self.route, self.before),
            )

    async def send(self, *, restore=False):
        if self.hass.data.get(_LEASE) is not self:
            return
        expected = _TARGET if restore else self.before
        if self.level() != expected:
            self.changed()
            return
        self.sent = True
        try:
            async with asyncio.timeout(_ACK):
                await self.hass.services.async_call(
                    "notify",
                    self.notify,
                    {
                        "message": "kiosk_set_volume",
                        "data": {"volume": (self.before if restore else _TARGET) / 100},
                    },
                    blocking=True,
                )
        except Exception:
            # Unknown delivery. Still observe for a late acknowledgement, never resend.
            if self.hass.data.get(_LEASE) is self and (restore or not self.boosted):
                record_device_fault(
                    self.hass, "volume_restore_failed" if restore else "volume_unconfirmed"
                )


@callback
def update_volume(hass, connection, msg_id: int, action: str, device_id: str) -> bool:
    """True means the lease was handled, never that a physical change is confirmed."""
    lease = hass.data.get(_LEASE)
    if lease:
        if lease.connection is not connection or lease.device_id != device_id:
            return False
        if action == "stop":
            lease.release()
            return True
        if action == "ping" and not lease.released:
            lease.arm(_EXPIRY, lease.release)
            return True
        return False
    if action != "start":
        return False
    reading = _reading(hass, connection.user.id, device_id)
    if not reading:
        record_device_fault(hass, "volume_unavailable")
        return False
    record_device_fault(hass, "volume_unavailable", active=False)
    if reading[-1] == _TARGET:
        return True
    if stop := hass.data.get(_PENDING):
        stop()  # A new command supersedes any previous observation.
    lease = hass.data[_LEASE] = _Lease(hass, connection, msg_id, device_id, reading)
    lease.arm(_EXPIRY, lease.release)
    hass.async_create_task(lease.send())
    return True
