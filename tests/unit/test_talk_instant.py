"""Instant wall signalling only. No browser, provider, microphone or playback."""

import asyncio
from unittest.mock import AsyncMock

import pytest

from gatekeeper.talk import BrowserLink, TalkConnection

OFFER = {
    "type": "live_offer",
    "microphone": True,
    "sdp": "v=0\r\no=offer",
    "instant_token": "a" * 43,
    "instant_owner": "b" * 64,
}
STARTED = {
    "type": "live_instant_started",
    "provider_session_id": "sess_ab-1",
    "event_id": "event_ab-2",
}
SDP = "v=0\r\no=answer"


async def offer(*, wall=True, **fields):
    send = AsyncMock()
    link = BrowserLink(send, AsyncMock())
    if wall:
        link.wall_current = lambda: True
    task = asyncio.create_task(link.prepare_live_transport())
    await asyncio.sleep(0)
    attempt = send.call_args.args[0]["attempt_id"]
    assert link.live_instant is None
    assert not link.receive_live({**OFFER, **fields, "attempt_id": attempt})
    _, answer = await task
    return link, send, attempt, answer


async def test_wall_activation_is_one_shot_and_does_not_replace_primary_start():
    link, send, attempt, answer = await offer()
    token, owner, activate = link.live_instant
    assert (token, owner) == (OFFER["instant_token"], OFFER["instant_owner"])
    assert token not in repr(link._live_handshake) and owner not in repr(link._live_handshake)
    valid = {**STARTED, "attempt_id": attempt}
    link.receive_live(valid)  # Too early.
    sent = asyncio.Event()
    send.side_effect = lambda _: sent.set()
    task = asyncio.create_task(activate(SDP))
    await asyncio.wait_for(sent.wait(), timeout=1)
    assert link.live_instant is None
    send.assert_awaited_with({"type": "live_instant", "attempt_id": attempt, "sdp": SDP})
    with pytest.raises(RuntimeError):
        await activate(SDP)
    with pytest.raises(RuntimeError):
        await answer("sess_ab-1", SDP, 1)
    for wrong in (
        {"attempt_id": "older"},
        {"provider_session_id": " "},
        {"provider_session_id": "x" * 257},
        {"event_id": "bad\n"},
        {"event_id": 1},
    ):
        link.receive_live({**valid, **wrong})
    await asyncio.sleep(0)
    assert not task.done()
    link.receive_live(valid)
    link.receive_live({**valid, "provider_session_id": "changed"})
    assert await task == ("sess_ab-1", "event_ab-2")
    with pytest.raises(RuntimeError):
        await answer("sess_wrong", SDP, 1)
    await answer("sess_ab-1", SDP, 1)
    frame = send.call_args.args[0]
    assert frame["type"] == "live_answer" and not link._live_handshake.started.done()
    assert not link._streaming
    link.receive_live(
        {
            **frame,
            "type": "live_started",
            "event": {"type": "session.started", "session": {"id": "sess_ab-1"}},
        }
    )
    await asyncio.wait_for(link.wait_live_started(), timeout=1)
    assert not link._streaming
    assert send.await_count == 3


@pytest.mark.parametrize(
    "fields",
    [
        {"wall": False},
        {"microphone": False},
        {"instant_owner": "z" * 64},
        {"instant_token": "a" * 42},
        {"instant_token": " " * 43},
        {"instant_owner": None},
    ],
)
async def test_ineligible_offer_retains_normal_transport(fields):
    link, send, _, answer = await offer(**fields)
    assert link.live_instant is None
    await answer("sess_1", SDP, 1)
    assert send.call_args.args[0]["type"] == "live_answer"


@pytest.mark.parametrize("stop", ["invalidate_live_handshake", "live_socket_closed"])
async def test_invalidation_cancels_pending_activation(stop):
    link, _, attempt, answer = await offer()
    _, _, activate = link.live_instant
    task = asyncio.create_task(activate(SDP))
    await asyncio.sleep(0)
    getattr(link, stop)()
    link.receive_live({**STARTED, "attempt_id": attempt})
    with pytest.raises(asyncio.CancelledError):
        await task
    with pytest.raises(RuntimeError):
        await answer("sess_ab-1", SDP, 1)
    assert link.live_instant is None


async def test_rotated_offer_does_not_reuse_instant():
    link, send, attempt, answer = await offer(instant_token=None)
    await answer("first", SDP, 1)
    hold = asyncio.create_task(link.hold_live_capture())
    await asyncio.sleep(0)
    link.receive_live({**send.call_args.args[0], "type": "live_held", "capture_held": True})
    rotation = await hold
    await link.note_live_finalized()
    task = asyncio.create_task(link.prepare_live_transport(rotation_token=rotation))
    await asyncio.sleep(0)
    new = send.call_args.args[0]["attempt_id"]
    assert new != attempt
    link.receive_live({**OFFER, "attempt_id": new})
    await task
    assert link.live_instant is None


async def test_authenticated_wall_and_connection_stay_bound():
    link, _, attempt, _ = await offer()
    _, _, activate = link.live_instant
    wire = AsyncMock()
    sent = asyncio.Event()
    wire.send_json.side_effect = lambda _: sent.set()
    connection = TalkConnection(wire)
    connection.start()
    link._send_json = connection.send_json
    try:
        task = asyncio.create_task(activate(SDP))
        await asyncio.wait_for(sent.wait(), timeout=1)
        frame = wire.send_json.call_args.args[0]
        assert frame["connection_id"] == connection.connection_id
        assert frame["attempt_id"] == attempt
        link.wall_current = lambda: False
        link.receive_live({**STARTED, "attempt_id": attempt})
        with pytest.raises(RuntimeError):
            await asyncio.wait_for(task, timeout=1)
    finally:
        link.live_socket_closed()
        await connection.aclose()


async def test_stop_cancels_an_instant_still_waiting_for_the_wire():
    link, send, _, _ = await offer()
    _, _, activate = link.live_instant
    entered = asyncio.Event()

    async def blocked(_):
        entered.set()
        await asyncio.Event().wait()

    send.side_effect = blocked
    task = asyncio.create_task(activate(SDP))
    await asyncio.wait_for(entered.wait(), timeout=1)
    link.invalidate_live_handshake()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, timeout=0.25)


async def test_failed_activation_cannot_be_retried_or_replaced_with_another_session():
    link, send, _, answer = await offer()
    _, _, activate = link.live_instant
    send.side_effect = ConnectionError
    with pytest.raises(RuntimeError, match="instant_send_failed"):
        await activate(SDP)
    with pytest.raises(RuntimeError):
        await activate(SDP)
    with pytest.raises(RuntimeError):
        await answer("sess_other", SDP, 2)
    assert send.await_count == 2  # Offer request and the failed activation.
