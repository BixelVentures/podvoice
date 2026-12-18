"""A voice music start in the room the conversation ducks lifts that duck first, for good.

Green 10 Dec 2026 (2.1.125): the wall talk's »spil noget julemusik« called podview_play_music,
found the playlist, then read the room's start descriptor while the talk still ducked
Køkkenalrum. PodConnect answered ``content_read_failed stage=c_output_read reason=not_ready``
(``hold=duck``), so the start was refused as ``music_unavailable`` before the duck was ever
lifted and the model said it could not play music. The duck is now lifted before that read.

Green 8 Dec 2026: a wall Live talk ducked Køkkenalrum (heartbeat »duck 5%« every 1.5 s),
the model's podview_play_music started a track there, and PodConnect, holding the room
(``hold=duck``), failed the commit (``content_start_failed stage=c_barrier``) and left
the room's engines stuck for 15 minutes. The conversation now lets go of its own duck
before it starts music in that room, and does not re-duck it for the rest of the talk.
"""

import asyncio
import logging

import pytest
from integration.test_podview_idle_destination import destination_rig  # noqa: F401
from integration.test_podview_music_selection import rig as music_rig  # noqa: F401
from integration.test_podview_play_music import CONTEXT, HA_2026_11, _expose
from integration.test_thin_live import build, emit, until
from unit.test_openai_live import call, created, terminal

from gatekeeper import podview_voice_music, voice_rooms
from gatekeeper.talk import TalkHub


@pytest.fixture
def voice(destination_rig):  # noqa: F811
    rig, bridge, *_ = destination_rig
    _expose(rig.router, HA_2026_11)
    return rig, bridge


def _record_unducks(bridge):
    """The conversation's hook; notes whether the start was already sent at that moment."""
    seen = []

    async def unduck(room):
        seen.append((room, bridge.controls.music.execute_track.await_count))

    return seen, voice_rooms.MUSIC_START_UNDUCK.set(unduck)


async def test_start_on_the_rooms_own_speaker_unducks_before_the_start(voice):
    rig, bridge = voice
    seen, token = _record_unducks(bridge)
    try:
        result = await rig.router.dispatch(
            "podview_play_music",
            {"query": "Houdini Dua Lipa", "kind": "track"},
            execution_context=CONTEXT,
        )
    finally:
        voice_rooms.MUSIC_START_UNDUCK.reset(token)
    assert result["ok"] is True, result
    # Exactly once, for the wall's room, and before execute_track was sent.
    assert seen == [("kitchen", 0)]
    bridge.controls.music.execute_track.assert_awaited_once()


def _held_while_ducked(bridge, ticks_after_release=0):
    """PodConnect's start read: »not ready« while the room is ducked, and for the given
    number of reads after the release (it lifts the hold on its next one-second tick)."""
    facade = bridge.controls.music
    ready = facade.setup_track.return_value
    state = {"ducked": True, "after": ticks_after_release}
    order = []

    async def setup(*_args, **_kwargs):
        order.append("setup")
        if state["ducked"] or state["after"] > 0:
            if not state["ducked"]:
                state["after"] -= 1
            return {"ok": False, "error_kind": "unavailable", "physical_result_verified": False}
        return ready

    async def unduck(room):
        order.append(("unduck", room))
        state["ducked"] = False

    facade.setup_track.side_effect = setup
    return order, voice_rooms.MUSIC_START_UNDUCK.set(unduck)


async def test_own_room_start_lifts_the_duck_before_reading_the_start(voice, monkeypatch):
    rig, bridge = voice
    monkeypatch.setattr(podview_voice_music, "_SETUP_RETRY_S", 0)
    order, token = _held_while_ducked(bridge)
    try:
        result = await rig.router.dispatch(
            "podview_play_music",
            {"query": "juleklassikere", "kind": "track"},
            execution_context=CONTEXT,
        )
    finally:
        voice_rooms.MUSIC_START_UNDUCK.reset(token)
    assert result["ok"] is True, result
    assert order[0] == ("unduck", "kitchen")
    bridge.controls.music.execute_track.assert_awaited_once()


async def test_start_waits_for_podconnect_to_lift_the_hold(voice, monkeypatch):
    rig, bridge = voice
    monkeypatch.setattr(podview_voice_music, "_SETUP_RETRY_S", 0)
    order, token = _held_while_ducked(bridge, ticks_after_release=2)
    try:
        result = await rig.router.dispatch(
            "podview_play_music", {"query": "juleklassikere"}, execution_context=CONTEXT
        )
    finally:
        voice_rooms.MUSIC_START_UNDUCK.reset(token)
    assert result["ok"] is True, result
    assert order == [("unduck", "kitchen"), "setup", "setup", "setup"]
    bridge.controls.music.execute_track.assert_awaited_once()


async def test_a_room_that_never_gets_ready_is_refused_once_and_logged(voice, monkeypatch, caplog):
    rig, bridge = voice
    monkeypatch.setattr(podview_voice_music, "_SETUP_RETRY_S", 0)
    order, token = _held_while_ducked(bridge, ticks_after_release=99)
    caplog.set_level(logging.INFO)
    try:
        result = await rig.router.dispatch(
            "podview_play_music", {"query": "juleklassikere"}, execution_context=CONTEXT
        )
    finally:
        voice_rooms.MUSIC_START_UNDUCK.reset(token)
    assert result["error_kind"] == "music_unavailable"
    assert order.count("setup") == podview_voice_music._SETUP_ATTEMPTS
    bridge.controls.music.execute_track.assert_not_awaited()
    lines = [record.getMessage() for record in caplog.records]
    assert (
        "voice_music_start refused kind=music_unavailable stage=setup reason=unavailable" in lines
    )
    assert sum(line.startswith("tool podview_play_music -> FAILED") for line in lines) == 1


async def test_every_tool_call_leaves_one_outcome_line(voice, caplog):
    """podview_radio answered without a log line; now every dispatch has exactly one."""
    rig, bridge = voice
    bridge.radio = type("Radio", (), {"native": object()})()
    caplog.set_level(logging.INFO)
    result = await rig.router.dispatch(
        "podview_radio", {"operation": "execute"}, execution_context=CONTEXT
    )
    assert result["ok"] is False
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("tool ")]
    assert len(lines) == 1 and lines[0].startswith("tool podview_radio -> FAILED kind=")


async def test_start_on_another_rooms_speaker_leaves_this_rooms_duck(voice):
    rig, bridge = voice
    seen, token = _record_unducks(bridge)
    try:
        result = await rig.router.dispatch(
            "podview_play_music",
            {"query": "rolig musik", "room": "soveværelset"},
            execution_context=CONTEXT,
        )
    finally:
        voice_rooms.MUSIC_START_UNDUCK.reset(token)
    assert result["ok"] is True, result
    assert bridge.controls.music.setup_track.await_args.args[2:4] == ("r1", "43")
    assert seen == []


async def test_refused_start_does_not_unduck(voice):
    rig, bridge = voice
    bridge.controls.policy = None
    seen, token = _record_unducks(bridge)
    try:
        result = await rig.router.dispatch(
            "podview_play_music", {"query": "jazz"}, execution_context=CONTEXT
        )
    finally:
        voice_rooms.MUSIC_START_UNDUCK.reset(token)
    assert result["ok"] is False
    assert seen == []


def _music_tool(session, tools, room):
    """The session's tool router starts music in ``room``; records the duck at that moment."""
    seen = []

    async def dispatch(name, args, *, execution_guard=None, **kwargs):
        assert execution_guard is not None and execution_guard()
        await voice_rooms.unduck_for_music_start(room)
        seen.append(session.heartbeat.lease)
        tools.calls.append((name, args))
        return {"ok": True, "summary": "started"}

    tools.dispatch = dispatch
    return seen


async def _ducked_session(room):
    session, sdk, _, tools, _ = build()
    seen = _music_tool(session, tools, room)
    await session.start()
    await session.wake()
    attention = session.attention
    await until(lambda: session.heartbeat.lease is not None and attention.owned_calls)
    return session, sdk, tools, attention, seen


@pytest.mark.asyncio
async def test_conversation_releases_its_duck_before_music_starts_and_never_reducks():
    session, sdk, tools, attention, seen = await _ducked_session("kitchen")
    try:
        await emit(sdk, created(), call(arguments="{}"))
        await emit(sdk, terminal())
        await until(lambda: tools.calls)
        # The lease was released before the start ran: no duck held at that moment.
        assert seen == [None]
        assert [row["room"] for row in attention.release_calls] == ["kitchen"]
        assert session._music_unducked and not session._live_duck_on
        engages = len(attention.engage_calls)
        # The voice window wants music down while the assistant replies; it stays up.
        session._sync_voice_duck()
        await asyncio.sleep(0.2)  # ten heartbeat periods
        assert len(attention.engage_calls) == engages
        assert session.heartbeat.lease is None
        await session.stop()
        # The close has nothing left to release.
        assert [row["room"] for row in attention.release_calls] == ["kitchen"]
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_music_started_in_another_room_keeps_this_conversations_duck():
    session, sdk, tools, attention, seen = await _ducked_session("bedroom")
    try:
        await emit(sdk, created(), call(arguments="{}"))
        await emit(sdk, terminal())
        await until(lambda: tools.calls)
        assert seen[0] is not None
        assert attention.release_calls == []
        assert session._live_duck_on and not session._music_unducked
        engages = len(attention.engage_calls)
        await until(lambda: len(attention.engage_calls) > engages)  # still beating
        await session.stop()
    finally:
        await session.aclose()


@pytest.mark.asyncio
async def test_next_conversation_ducks_again():
    session, sdk, _tools, attention, _seen = await _ducked_session("kitchen")
    try:
        await emit(sdk, created(), call(arguments="{}"))
        await emit(sdk, terminal())
        await until(lambda: session._music_unducked)
        await session.stop()
        await session.wake()
        assert not session._music_unducked and session._live_duck_on
        engages = len(attention.engage_calls)
        await until(lambda: len(attention.engage_calls) > engages)
        await session.stop()
    finally:
        await session.aclose()


async def test_wall_music_start_with_talk_hub_reaches_the_player_once(voice):
    """The wall session and the room whose duck is lifted have distinct identities."""
    rig, bridge = voice
    session, _sdk, _, _tools, _ = build()
    events = []

    async def send(payload):
        if payload.get("type") == "timeline" and payload["event"] == "music_start_unduck":
            events.append(payload)

    session.hub = TalkHub(send, history_room="kitchen")
    session.room = "wall"
    await session.start()
    await session.wake()
    try:
        await until(lambda: session.heartbeat.lease is not None)
        token = voice_rooms.MUSIC_START_UNDUCK.set(session._unduck_for_music)
        try:
            result = await rig.router.dispatch(
                "podview_play_music", {"query": "demo", "kind": "track"}, execution_context=CONTEXT
            )
        finally:
            voice_rooms.MUSIC_START_UNDUCK.reset(token)
        assert result["ok"] is True, result
        bridge.controls.music.execute_track.assert_awaited_once()
        assert session.heartbeat.lease is None
        await until(lambda: events)
        (event,) = events
        assert event["music_room"] == "kitchen"
    finally:
        await session.aclose()
