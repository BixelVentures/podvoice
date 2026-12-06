"""The wall's long-press conversation (PodView's Svar key): a Talk socket that speaks for a configured room.

The integration relays the panel to ``/api/talk?room=<room>``. Without a room the socket is the Talk tab, unchanged;
with a configured room the session's transcripts and answer cards are that room's; any other room is refused before
an engine is built."""

from __future__ import annotations

import pytest
from aiohttp import WSMsgType
from aiohttp.test_utils import TestClient, TestServer
from fakes.fake_attention import FakeAttention
from test_thin import FakeTools, LiveFake, _wait_until

from gatekeeper.events import State
from gatekeeper.heartbeat import Heartbeat
from gatekeeper.history import History
from gatekeeper.hub import StatusHub
from gatekeeper.playback import Playback
from gatekeeper.reply import ReplyBus
from gatekeeper.talk import (
    TALK_ROOM,
    BrowserLink,
    TalkHub,
    UnknownTalkRoom,
    wall_talk_room,
)
from gatekeeper.thin import ThinSession
from gatekeeper.web import create_app

ROOMS = {"kokken": object(), "stue": object()}


def test_no_room_or_the_talk_room_is_the_talk_tab():
    assert wall_talk_room(None, ROOMS) is None
    assert wall_talk_room("", ROOMS) is None
    assert wall_talk_room(TALK_ROOM, ROOMS) is None


def test_a_configured_room_is_the_wall_room_and_anything_else_is_refused():
    assert wall_talk_room("kokken", ROOMS) == "kokken"
    for room in ("ukendt", "KOKKEN", "kokken ", "../kokken"):
        with pytest.raises(UnknownTalkRoom):
            wall_talk_room(room, ROOMS)


class _Wire:
    def __init__(self) -> None:
        self.json: list[dict] = []

    async def send_json(self, payload: dict) -> None:
        self.json.append(payload)

    async def send_bytes(self, data: bytes) -> None:
        pass


async def test_transcripts_land_in_the_wall_room_and_the_talk_tab_keeps_its_own(tmp_path):
    history = History(path=tmp_path / "history.json")
    wire = _Wire()
    TalkHub(wire.send_json, history=history, history_room="kokken").transcript(
        TALK_ROOM, "in", "Hvad er klokken?", session="talk:1"
    )
    TalkHub(wire.send_json, history=history).transcript(
        TALK_ROOM, "in", "Hej fra fanen", session="talk:2"
    )
    rooms = {conversation["room"] for conversation in history.conversations()}
    assert rooms == {"kokken", TALK_ROOM}


class _Cards:
    """The answer-card sink: records which room and owner a session names."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, object]] = []

    def revoke(self, room, owner, session_id, epoch):
        self.calls.append(("revoke", room, owner))

    def complete(self, room, owner, session_id, epoch):
        self.calls.append(("complete", room, owner))


def _session(tools, attention=None, **presentation):
    wire = _Wire()
    link = BrowserLink(wire.send_json, wire.send_bytes)
    attention = attention if attention is not None else FakeAttention()
    return ThinSession(
        room=TALK_ROOM,
        attention=attention,
        heartbeat=Heartbeat(attention, period_ms=20),
        brain=LiveFake(),
        voicepe=link,
        playback=Playback(sink=link.play_pcm),
        tools=tools,
        hub=TalkHub(wire.send_json),
        reply_bus=ReplyBus(),
        reply_url="reply/talk.flac",
        **presentation,
    ), link


async def test_the_wall_session_names_the_room_and_its_owner_for_answer_cards():
    room_owner = object()
    tools = FakeTools()
    tools.podview_receipts = _Cards()
    session, link = _session(tools, presentation_room="kokken", presentation_owner=room_owner)
    await session.start()
    try:
        link.fire_wake()
        await _wait_until(lambda: session.sm.state is State.LISTENING)
        await session.stop(reason="panel")
        await _wait_until(lambda: bool(tools.podview_receipts.calls))
    finally:
        await session.aclose()
    assert tools.podview_receipts.calls[0] == ("revoke", "kokken", room_owner)


async def test_the_wall_talk_ducks_its_rooms_music_like_its_voice_pe():
    """Owner, 6 Dec 2026: the wall's long press behaves as the room's Voice PE, so the room's music ducks while it
    listens and comes back when it ends; the session itself stays the browser's own."""
    from gatekeeper.__main__ import _WallRoomAttention

    fake = FakeAttention()
    session, link = _session(
        FakeTools(), attention=_WallRoomAttention(fake, "kokken"), presentation_room="kokken"
    )
    await session.start()
    try:
        link.fire_wake()
        await _wait_until(lambda: bool(fake.engage_calls))
        assert {call["room"] for call in fake.engage_calls} == {"kokken"}
        await session.stop(reason="panel")
        await _wait_until(lambda: bool(fake.release_calls))
    finally:
        await session.aclose()
    assert {call["room"] for call in fake.release_calls} == {"kokken"}
    assert session.room == TALK_ROOM


async def test_the_talk_tab_session_keeps_its_own_room_and_owner():
    tools = FakeTools()
    tools.podview_receipts = _Cards()
    session, link = _session(tools)
    await session.start()
    try:
        link.fire_wake()
        await _wait_until(lambda: session.sm.state is State.LISTENING)
        await session.stop(reason="panel")
        await _wait_until(lambda: bool(tools.podview_receipts.calls))
    finally:
        await session.aclose()
    assert tools.podview_receipts.calls[0] == ("revoke", TALK_ROOM, session)


async def _client(make_talk) -> TestClient:
    app = create_app(StatusHub(), dict(ROOMS), make_talk=make_talk)
    client = TestClient(TestServer(app))
    await client.start_server()
    return client


async def test_the_socket_passes_the_room_only_when_asked_for_one():
    seen: list[dict] = []

    def make(send_json, send_bytes, model=None, voice=None, **room):
        seen.append(room)
        raise RuntimeError("no engine in this test")

    client = await _client(make)
    try:
        for path in ("/api/talk", "/api/talk?room=kokken"):
            ws = await client.ws_connect(path)
            message = await ws.receive_json()
            assert message["type"] == "error"
            await ws.close()
    finally:
        await client.close()
    assert seen == [{}, {"room": "kokken"}]


async def test_an_unknown_room_is_refused_with_a_closed_code():
    def make(send_json, send_bytes, model=None, voice=None, room=None):
        wall_talk_room(room, ROOMS)
        raise AssertionError("an unknown room never builds an engine")

    client = await _client(make)
    try:
        ws = await client.ws_connect("/api/talk?room=garage")
        message = await ws.receive_json()
        assert message["code"] == "unknown_room"
        closing = await ws.receive()
        assert closing.type in (WSMsgType.CLOSE, WSMsgType.CLOSED)
        assert ws.close_code == 4404
    finally:
        await client.close()
