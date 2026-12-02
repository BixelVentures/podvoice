"""Voice PE follow-up window through Thin (owner spec 2 Dec, VOICE-END).

Simulated native rows every 100 ms (tests/unit/test_live_idle.observation); they are
fixture evidence, not firmware or room proof. The device acceptance tests stay on Green.
"""

import asyncio
import logging
from types import SimpleNamespace

import pytest
from test_thin_live import until
from test_thin_live_idle import deliver
from test_thin_live_idle import setup as idle_setup

import gatekeeper.thin as thin_module
from gatekeeper.openai_live import LiveAudioChunk, LiveTranscript
from gatekeeper.voice_window import HEARING, WINDOW

pytestmark = pytest.mark.virtual_time


async def answered(monkeypatch, *, tail="Klokken er fem.", device_action=False):
    """A reply has played (consumed, speaker quiet); returns the patched clock and closes."""
    session, sdk, link = await idle_setup(output=False)
    clock = [100.0]
    closes = []
    monkeypatch.setattr(thin_module, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    monkeypatch.setattr(session, "_request_close", lambda reason, **kw: closes.append(reason))
    session._live_close_nonzero_output = True
    session._live_close_speech_played = True
    session._live_output_tail = tail
    session._live_device_action = device_action
    return session, sdk, link, clock, closes


async def feed(session, link, clock, start, stop, *, active=False, closes=None):
    """Deliver rows start..stop-1 and let the heartbeat see each; stop at the first close."""
    for i in range(start, stop):
        deliver(session, link, clock, i, empty=True, input_state="active" if active else "quiet")
        await asyncio.sleep(thin_module.HEARTBEAT_S)
        if closes:
            return i
    return None


def at(index):
    return round(index / 10, 1)  # seconds after the first row (t = 100.0)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("tail", "device_action", "seconds"),
    [
        ("Klokken er fem.", False, 8.0),  # an answer
        ("Radioen spiller.", True, 4.0),  # a media / smart-home action
        ("Hvilken by mener du?", False, 12.0),  # the assistant asked
    ],
)
async def test_window_closes_at_w_after_the_reply_played(monkeypatch, tail, device_action, seconds):
    session, _sdk, link, clock, closes = await answered(
        monkeypatch, tail=tail, device_action=device_action
    )
    try:
        index = await feed(session, link, clock, 0, 200, closes=closes)
        assert closes == ["app-idle-timeout"]
        assert session._voice_window.reason == "window_timeout"
        # T_end is the first quiet row plus the 150 ms settle; the close lands within a row.
        assert at(index) == pytest.approx(seconds, abs=0.25)
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_a_follow_up_just_before_the_deadline_is_not_cut(monkeypatch):
    session, _sdk, link, clock, closes = await answered(monkeypatch)
    try:
        assert await feed(session, link, clock, 0, 76, closes=closes) is None
        # Speech starts at 7.6 s and runs past the 8 s deadline.
        assert await feed(session, link, clock, 76, 95, active=True, closes=closes) is None
        assert session._voice_window.state == HEARING and session._voice_window.grace_used
        # Live answers: the deadline is gone.
        await session._on_live_event(
            LiveAudioChunk(generation=session.brain._connection_generation, pcm=b"\x01\x00" * 960)
        )
        assert session._voice_window.state == "REPLY" and closes == []
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_unanswered_speech_never_extends_the_window(monkeypatch):
    session, _sdk, link, clock, closes = await answered(monkeypatch)
    try:
        await feed(session, link, clock, 0, 10, closes=closes)
        await feed(session, link, clock, 10, 20, active=True, closes=closes)
        assert session._voice_window.state == HEARING
        index = await feed(session, link, clock, 20, 200, closes=closes)
        assert closes == ["app-idle-timeout"]
        assert session._voice_window.reason == "not_addressed"
        assert at(index) < 8.0  # earlier than the window, never later
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_tv_without_a_pause_closes_at_the_ceiling(monkeypatch):
    """A segment is never cut before it ends, except by the 30 s ceiling."""
    session, _sdk, link, clock, closes = await answered(monkeypatch)
    try:
        await feed(session, link, clock, 0, 3, closes=closes)
        index = await feed(session, link, clock, 3, 400, active=True, closes=closes)
        assert session._voice_window.reason == "hard_cap"
        assert at(index) == pytest.approx(30.0, abs=0.35)
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_wait_for_user_caps_the_deadline_and_the_second_closes(monkeypatch):
    session, _sdk, link, clock, closes = await answered(monkeypatch)
    window = session._voice_window
    try:
        await feed(session, link, clock, 0, 10, closes=closes)
        window.wait_for_user(clock[0])
        assert window.state == WINDOW and window.deadline == pytest.approx(clock[0] + 4.0)
        index = await feed(session, link, clock, 10, 200, closes=closes)
        assert window.reason == "window_timeout" and at(index) == pytest.approx(5.0, abs=0.25)
    finally:
        await session.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("word", ["stop", "Vent!", "stille"])
async def test_a_whole_stop_word_closes_within_half_a_second(monkeypatch, word):
    session, _sdk, link, clock, closes = await answered(monkeypatch)
    try:
        await feed(session, link, clock, 0, 5, closes=closes)
        await said(session, word)
        index = await feed(session, link, clock, 5, 20, closes=closes)
        # Whole word: 500 ms with no further delta, then the next row.
        assert closes == ["stop"] and at(index) - 0.4 <= 0.7
    finally:
        await session.aclose()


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


@pytest.mark.asyncio
async def test_a_goodbye_closes_after_the_debounce_with_the_end_cue(monkeypatch):
    session, _sdk, link, clock, closes = await answered(monkeypatch)
    cues = []
    monkeypatch.setattr(session, "_queue_end_cue", lambda: cues.append(clock[0]))
    try:
        await feed(session, link, clock, 0, 10, closes=closes)
        said_at = clock[0]
        await said(session, "Tak.")
        await feed(session, link, clock, 10, 40, closes=closes)
        assert closes == ["model-close"] and session._voice_window.reason == "closer"
        # 600 ms debounce plus the 300 ms end cue, then the close (spec: <= 1.0 s).
        assert clock[0] - said_at <= 1.0
        assert cues and session._voice_end_marks["ring_off"] <= cues[0]
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_a_goodbye_followed_by_a_request_is_a_request(monkeypatch):
    session, _sdk, link, clock, closes = await answered(monkeypatch)
    try:
        await feed(session, link, clock, 0, 10, closes=closes)
        await said(session, "Tak")
        await said(session, ", og hvad med i morgen?")
        await feed(session, link, clock, 10, 30, closes=closes)
        assert closes == []
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_ja_tak_after_a_question_is_an_answer(monkeypatch):
    session, _sdk, link, clock, closes = await answered(monkeypatch, tail="Skal jeg spille mere?")
    try:
        await feed(session, link, clock, 0, 10, closes=closes)
        await said(session, "Ja tak")
        await feed(session, link, clock, 10, 30, closes=closes)
        assert closes == []
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_music_comes_back_in_the_window_and_the_duck_holds_after_speech(monkeypatch):
    """B1: re-ducked for speech, the music stays down until a reply or the close."""
    session, _sdk, link, clock, closes = await answered(monkeypatch)
    attention = session.heartbeat._att
    try:
        await until(lambda: session.heartbeat._admitted)
        await feed(session, link, clock, 0, 5, closes=closes)
        await until(lambda: attention.release_calls)  # explicit POST, never a TTL expiry
        assert not session._live_duck_on and session.heartbeat.lease is None
        engaged = len(attention.engage_calls)
        await feed(session, link, clock, 5, 10, active=True, closes=closes)
        await until(lambda: len(attention.engage_calls) > engaged)
        assert session._live_duck_on and session._voice_window.reducks == 1
        released = len(attention.release_calls)
        await feed(session, link, clock, 10, 200, closes=closes)  # speech ended, no reply
        assert closes == ["app-idle-timeout"]
        assert session._voice_window.reason == "not_addressed"
        assert session._live_duck_on and len(attention.release_calls) == released
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_music_stays_down_right_after_the_wake_word(monkeypatch):
    session, _sdk, link = await idle_setup(output=False)
    clock = [100.0]
    monkeypatch.setattr(thin_module, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    monkeypatch.setattr(session, "_request_close", lambda reason, **kw: None)
    try:
        await feed(session, link, clock, 0, 20)
        assert session._voice_window.t_end_source == "wake"
        assert session._live_duck_on and session.heartbeat._att.release_calls == []
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_ring_dims_in_the_window_and_goes_off_at_once_on_close(monkeypatch):
    session, _sdk, link, clock, closes = await answered(monkeypatch)
    try:
        await feed(session, link, clock, 0, 100, closes=closes)
        await asyncio.sleep(0.1)
        lit = [b for on, _rgb, b in link.light_commands if on]
        assert len(lit) >= 2 and lit[-1] < lit[0]  # decaying while the window runs
        assert link.light_commands[-1][0] is False  # off with the close request
        assert session._voice_end_marks["ring_off"] == pytest.approx(clock[0], abs=0.3)
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_max_session_closes_at_the_end_of_the_last_reply(monkeypatch):
    session, _sdk, link, clock, closes = await answered(monkeypatch)
    session._conv_started, session.max_session_s = 90.0, 5.0  # over the cap: last turn
    try:
        index = await feed(session, link, clock, 0, 20, closes=closes)
        assert session._voice_window.kind == "last" and closes == ["app-idle-timeout"]
        assert at(index) <= 0.5
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_one_voice_end_line_per_conversation(monkeypatch, caplog):
    session, _sdk, _link, _clock, _closes = await answered(monkeypatch, device_action=True)
    monkeypatch.undo()  # real close transaction, real time from here
    caplog.set_level(logging.INFO, logger="podvoice.thin")
    try:
        session._voice_window.reply_ended(time_now := thin_module.time.monotonic(), "media")
        session._voice_window.end_requested("window_timeout")
        session._voice_window.t_end = time_now
        await session.stop(reason="app-idle-timeout")
        lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("voice_end")]
        assert len(lines) == 1
        assert "reason=window_timeout" in lines[0] and "W_ms=4000" in lines[0]
        assert "close=app-idle-timeout" in lines[0]
    finally:
        await session.aclose()
