"""Follow-up window through the REAL close transaction (review of 2 Dec).

No monkeypatched _request_close: teardown, attention release and rearm run for real
against the fakes. Native rows are fixture evidence, not firmware or room proof.
"""

import asyncio
from types import SimpleNamespace

import pytest
from test_thin_live import emit, until
from test_thin_live_idle import deliver
from test_thin_live_idle import setup as idle_setup
from test_thin_live_idle_preclose import clock_patch
from unit.test_openai_live import call, created, delegated, terminal

import gatekeeper.thin as thin_module
from gatekeeper.openai_live import LiveAudioChunk, LiveTranscript
from gatekeeper.voice_window import HEARING, REPLY, WINDOW

pytestmark = pytest.mark.virtual_time


async def opened(monkeypatch, *, played=True, tail="Klokken er fem."):
    session, sdk, link = await idle_setup(output=False)
    clock = [100.0]
    clock_patch(monkeypatch, clock)
    if played:
        session._live_close_nonzero_output = True
        session._live_close_speech_played = True
        session._live_output_tail = tail
    return session, sdk, link, clock


async def feed(session, link, clock, start, stop, *, active=False):
    for i in range(start, stop):
        if not session._active or session._transport_closing:
            return i
        deliver(session, link, clock, i, empty=True, input_state="active" if active else "quiet")
        await asyncio.sleep(thin_module.HEARTBEAT_S)
    return None


async def said(session, text):
    await session._on_live_event(
        LiveTranscript(
            generation=session.brain._connection_generation,
            direction="in",
            text=text,
            start_ms=0,
            end_ms=300,
            input_index=1,
        )
    )


def audio(session):
    return LiveAudioChunk(generation=session.brain._connection_generation, pcm=b"\x01\x00" * 960)


@pytest.mark.asyncio
async def test_first_request_after_wake_survives_slow_live(monkeypatch):
    """Wake, speech 1-4 s, Live's first audio 2.6 s after the speech: never closed."""
    session, _sdk, link, clock = await opened(monkeypatch, played=False)
    try:
        await feed(session, link, clock, 0, 10)
        assert session._voice_window.t_end_source == "wake"
        await feed(session, link, clock, 10, 40, active=True)
        await feed(session, link, clock, 40, 66)
        assert session._active and session._close_task is None
        await session._on_live_event(audio(session))
        assert session._voice_window.state == REPLY and session._active
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_window_timeout_closes_for_real_and_the_next_wake_opens(monkeypatch):
    session, _sdk, link, clock = await opened(monkeypatch)
    try:
        index = await feed(session, link, clock, 0, 200)
        await until(lambda: not session._active)
        assert session._voice_window.reason == "window_timeout"
        assert index is not None and 80 <= index <= 84
        assert link.light_commands[-1][0] is False and not session._teardown_incomplete
        await session.wake()
        await until(lambda: session.brain._queue.empty())
        assert session._active and session._voice_window.state == REPLY
        assert session._voice_window.reason is None  # a fresh window per conversation
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_a_closer_during_a_delegation_closes_and_the_card_is_kept(monkeypatch):
    session, _sdk, link, clock = await opened(monkeypatch)
    receipts = SimpleNamespace(completed=[], revoked=[])
    session.tools.podview_receipts = SimpleNamespace(
        complete=lambda *a: receipts.completed.append(a),
        revoke=lambda *a: receipts.revoked.append(a),
    )
    try:
        await feed(session, link, clock, 0, 5)
        session.brain._pending_delegations["lookup"] = 1e12  # a lookup is in flight
        session._voice_window_reply(work=True)
        await said(session, "Tak, det var det")
        await feed(session, link, clock, 5, 30)
        await until(lambda: not session._active)
        assert session._voice_window.reason == "closer"
        assert session._trace_reason == "model-close"
        assert receipts.completed and not receipts.revoked  # the answer card stays
        assert "cue_skipped" in session._voice_end_marks  # mid-reply: cancelled, no cue
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_stop_then_musikken_is_a_request_not_a_close(monkeypatch):
    """B3: fragmented transcript "stop" + " musikken" keeps the conversation."""
    session, _sdk, link, clock = await opened(monkeypatch)
    try:
        await feed(session, link, clock, 0, 5)
        await said(session, "stop")
        await feed(session, link, clock, 5, 6, active=True)
        await said(session, " musikken")
        await feed(session, link, clock, 6, 20)
        assert session._active and session._close_task is None
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_a_whole_stop_closes_for_real(monkeypatch):
    session, _sdk, link, clock = await opened(monkeypatch)
    try:
        await feed(session, link, clock, 0, 5)
        await said(session, "stop")
        index = await feed(session, link, clock, 5, 30)
        await until(lambda: not session._active)
        # 500 ms debounce after the whole word, then the next row.
        assert session._trace_reason == "stop" and index is not None and index <= 12
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_live_speaking_in_the_window_ducks_and_cancels_the_deadline(monkeypatch):
    session, _sdk, link, clock = await opened(monkeypatch)
    attention = session.heartbeat._att
    try:
        await until(lambda: session.heartbeat._admitted)
        await feed(session, link, clock, 0, 5)
        await until(lambda: not session._live_duck_on)
        engaged = len(attention.engage_calls)
        await session._on_live_event(audio(session))
        await until(lambda: len(attention.engage_calls) > engaged)
        assert session._voice_window.state == REPLY and session._live_duck_on
        assert session._voice_window.deadline is None
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_user_barge_in_over_a_window_reply_keeps_the_conversation(monkeypatch):
    """N5: the user talks over Live's reply to a window turn: nothing closes, no
    deadline runs and the music stays down while the reply is owed."""
    session, _sdk, link, clock = await opened(monkeypatch)
    try:
        await until(lambda: session.heartbeat._admitted)
        await feed(session, link, clock, 0, 10)  # window open, music back
        await feed(session, link, clock, 10, 15, active=True)  # a window turn
        await session._on_live_event(audio(session))  # Live answers it
        assert session._voice_window.state == REPLY
        await feed(session, link, clock, 15, 40, active=True)  # the user talks over it
        assert session._active and session._close_task is None
        assert session._voice_window.state == REPLY and session._live_duck_on
        assert session._voice_window.window_turns == 1
        await feed(session, link, clock, 40, 50)  # the reply's audio is still queued
        assert session._active and session._voice_window.state == REPLY
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_teardown_during_a_window_release_still_restores_the_music(monkeypatch):
    """S2: a cancelled release keeps the lease; the close releases it."""
    session, _sdk, link, clock = await opened(monkeypatch)
    attention = session.heartbeat._att
    original = attention.release
    blocked = asyncio.Event()

    async def slow_release(room, *, lease=None):
        if not blocked.is_set():
            blocked.set()
            await asyncio.Event().wait()  # cancelled by the close
        return await original(room, lease=lease)

    monkeypatch.setattr(attention, "release", slow_release)
    try:
        await until(lambda: session.heartbeat._admitted)
        lease = session.heartbeat.lease
        await feed(session, link, clock, 0, 5)
        await asyncio.wait_for(blocked.wait(), 2)
        await session.stop(reason="stop")
        assert not session._active and not session._teardown_incomplete
        assert {"op": "release", "lease": lease} in attention.owned_calls
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_wait_for_user_through_the_live_dispatch_caps_the_window(monkeypatch):
    session, sdk, link, clock = await opened(monkeypatch)
    window = session._voice_window
    try:
        await feed(session, link, clock, 0, 10)
        assert window.state == WINDOW and window.deadline is not None
        first = window.deadline
        await feed(session, link, clock, 10, 15, active=True)
        assert window.state == HEARING
        await emit(
            sdk,
            delegated("d1"),
            created(),
            call(name="wait_for_user", arguments="{}"),
            terminal(),
        )
        await until(lambda: window.waits == 1 or window.state == "CLOSING")
        assert window.waits == 1 and window.window_turns == 0
        assert window.deadline is not None and window.deadline <= first
        assert window.deadline <= clock[0] + 4.0 + 1e-6
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_the_ring_is_bright_in_the_window_after_the_wake_word(monkeypatch):
    """N4: the wake window ring stays bright (the dim decay is for follow-ups only),
    and no work-LED repaint overrides the window's ring."""
    session, _sdk, link, clock = await opened(monkeypatch, played=False)
    try:
        session._set_led(thin_module.State.LISTENING)  # an ordinary wake paint
        await feed(session, link, clock, 0, 30)
        await asyncio.sleep(0.1)
        full = thin_module.led_command_for(thin_module.State.LISTENING, muted=False).brightness
        lit = [b for on, _rgb, b in link.light_commands if on]
        assert lit and all(b == pytest.approx(full) for b in lit)
        assert session._voice_window.t_end_source == "wake"
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_a_gap_inside_a_reply_is_not_its_end(monkeypatch):
    """S4: T_end needs 400 ms without new Live audio, not just a quiet row."""
    session, _sdk, link, clock = await opened(monkeypatch)
    try:
        session._live_output_at = 100.0
        await feed(session, link, clock, 0, 3)
        assert session._voice_window.state == REPLY
        await feed(session, link, clock, 3, 8)
        assert session._voice_window.state == WINDOW
        assert session._voice_window.t_end >= 100.4
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_a_lost_answer_never_keeps_the_music_down(monkeypatch):
    """The provider begins an answer and is never heard from again: it is told, and the window ends."""
    session, sdk, link, clock = await opened(monkeypatch)
    try:
        await until(lambda: session.heartbeat._admitted)
        await feed(session, link, clock, 0, 5)
        await emit(sdk, delegated("d1"), created())
        await until(lambda: bool(session.brain._responses))
        told = sdk.session.instructions.append.await_count
        index = await feed(session, link, clock, 5, 400)
        assert index is not None, "the talk waited for the lost answer"
        await until(lambda: not session._active)
        assert sdk.session.instructions.append.await_count == told + 1
        assert not session._teardown_incomplete and not session.heartbeat._admitted
    finally:
        await session.aclose()
