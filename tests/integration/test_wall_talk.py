"""The wall's long-press conversation (PodView's Svar key): a Talk socket that speaks for a configured room.

The integration relays the panel to ``/api/talk?room=<room>``. Without a room the socket is the Talk tab, unchanged;
with a configured room the session's transcripts and answer cards are that room's; any other room is refused before
an engine is built."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from types import SimpleNamespace
from unittest.mock import AsyncMock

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

    def revoke(self, room, owner, session_id, epoch, *, cause):
        self.cause = cause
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
    assert tools.podview_receipts.cause == "panel"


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


# --- the wall's long press under Live (production: live alpha is on) ---------------------------------------------


def _wall_talk(wire, *, attention):
    """The production builder (``_make_talk`` in run()) for the configured room ``kokken``, Live on as in production."""
    from gatekeeper import __main__ as main_mod
    from gatekeeper.live_audio import LiveAudioStreams

    cfg = SimpleNamespace(
        openai_api_key="sk-test",
        heartbeat_ms=20,
        duck_level=0.2,
        idle_timeout_s=8.0,
        max_session_min=10,
        system_prompt="",
    )
    return main_mod._make_talk_session(
        cfg,
        wire.send_json,
        wire.send_bytes,
        room="kokken",
        sessions={"kokken": object()},
        attention=attention,
        tools=FakeTools(),
        reply_token="",
        read_live_alpha=lambda: True,
        live_audio=LiveAudioStreams(),
        audio_trace=None,
        history=None,
        speech=None,
        reply_bus=ReplyBus(),
        usage=None,
    )


@pytest.fixture
def browser(monkeypatch):
    """A browser speaking the Talk tab's WebRTC protocol, and the real Live adapter on a fake SDK (no network)."""
    from test_talk_webrtc import BrowserWire

    from gatekeeper import __main__ as main_mod
    from gatekeeper.openai_live import OpenAILiveSession
    from gatekeeper.provider_budget import ProviderBudgetCoordinator

    wire = BrowserWire()

    def make(cfg, declarations, **_):
        return OpenAILiveSession(
            "test",
            tool_declarations=declarations,
            client_factory=wire.sdk.factory,
            provider_budget=ProviderBudgetCoordinator(),
            timeout_s=0.2,
        )

    monkeypatch.setattr(main_mod, "_make_live_brain", make)
    return wire


@pytest.mark.virtual_time
async def test_the_wall_long_press_holds_a_live_conversation_over_webrtc(browser, caplog):
    """8 Dec 2026 on Green: the wall's link was forced to PCM / Live WAV, which a browser cannot pass under Live, so
    every long press closed at once (live-firmware-unavailable). The wall now speaks the Talk tab's WebRTC Live."""
    from test_talk_webrtc import finish
    from test_thin_live import until

    from gatekeeper.talk import run_talk

    ducking = FakeAttention()
    session, link = _wall_talk(browser, attention=ducking)
    assert link.supports_live_webrtc
    task = asyncio.create_task(run_talk(browser, session, link))
    try:
        with caplog.at_level(logging.INFO):
            browser.send("wake", command_id="wall-1")
            await until(lambda: browser.result("wall-1") is not None)
        assert browser.result("wall-1")["status"] == "accepted"
        options = browser.sdk.client.live.create.call_args.kwargs
        assert options["session"]["model"] == "gpt-live-1.2"
        assert options["session"]["delegation"]["responses"]["model"] == "gpt-6-sol"
        assert "requested_model': 'gpt-live-1.2'" in caplog.text
        assert options["session"]["audio"]["output"]["voice"] == "marin"
        assert options["transport"]["type"] == "webrtc"
        assert session.brain.usage_snapshot()["model"] == "gpt-live-1.2"
        kinds = [event["type"] for event in browser.outgoing]
        # The live transport handshake ran: the engine asked for the wall's offer and answered it.
        assert "live_offer_request" in kinds and "live_answer" in kinds
        assert kinds.index("live_offer_request") < kinds.index("live_answer")
        assert "live_ready" in kinds  # the wall's microphone is let in only now
        assert session._active and session._live_webrtc and link._streaming
        assert "podview_navigate" not in session.brain._validators
        assert session.sm.state is State.LISTENING
        assert "live-firmware-unavailable" not in caplog.text
        # The room's music ducks as for its Voice PE.
        await until(lambda: bool(ducking.engage_calls))
        assert {call["room"] for call in ducking.engage_calls} == {"kokken"}
        browser.send("stop", command_id="stop")
        await until(lambda: browser.result("stop") is not None)
        assert browser.result("stop")["status"] == "accepted"
        assert not session._teardown_incomplete
        assert session.brain._lease is None
        assert not session._active and link._live_handshake is None
    finally:
        await finish(browser, task)


@pytest.mark.virtual_time
async def test_a_browser_link_without_webrtc_cannot_pass_the_live_gate(browser, caplog):
    """Why the wall must speak WebRTC: a BrowserLink has no Voice PE semantic stop, so Live refuses its WAV path."""
    from test_talk_webrtc import finish
    from test_thin_live import until

    from gatekeeper.talk import run_talk

    session, link = _wall_talk(browser, attention=FakeAttention())
    link.supports_live_webrtc = False  # what 2.1.117 did for the wall
    task = asyncio.create_task(run_talk(browser, session, link))
    try:
        with caplog.at_level(logging.INFO):
            browser.send("wake", command_id="wall-1")
            await until(lambda: browser.result("wall-1") is not None)
            await until(lambda: "live-firmware-unavailable" in caplog.text)
        assert "live_offer_request" not in [event["type"] for event in browser.outgoing]
    finally:
        await finish(browser, task)


def _output(wire, link, seq, at_s, energy):
    """One browser ``live_activity`` report: the wall's WebRTC output energy so far (as wall-talk.ts samples it)."""
    handshake = link._live_handshake
    stats = {
        "status": "observed",
        "stats_timestamp_ms": at_s * 1000,
        "total_audio_energy": energy,
        "total_samples_duration": at_s,
        "source_generation": 1,
        "audio_level": None,
    }
    wire.send(
        "live_activity",
        attempt_id=handshake.attempt_id,
        provider_session_id=handshake.provider_session_id,
        generation=handshake.generation,
        observation_seq=seq,
        browser_monotonic_ms=at_s * 1000,
        input={"status": "unknown"},
        output=stats,
        render={"status": "unknown"},
    )


@pytest.mark.virtual_time
async def test_wall_only_shortens_silence_after_a_reply_or_action(browser):
    """First request and a question from Chad still get time. Work in progress resets quiet."""
    from test_talk_webrtc import finish
    from test_thin_live import until

    from gatekeeper.talk import run_talk

    session, link = _wall_talk(browser, attention=FakeAttention())
    task = asyncio.create_task(run_talk(browser, session, link))
    try:
        browser.send("wake", command_id="wall-1")
        await until(lambda: browser.result("wall-1") is not None)
        await until(lambda: session.sm.state == State.LISTENING)
        now = asyncio.get_running_loop().time()
        assert not session._wall_talk_window_due(now + 6)
        session._live_output_tail = "Det er gjort."
        assert not session._wall_talk_window_due(now + 3.95)
        assert session._wall_talk_window_due(now + 4.1)
        session._live_device_action = True
        assert not session._wall_talk_window_due(now + 2.45)
        assert session._wall_talk_window_due(now + 2.55)
        session._live_output_tail = "Hvilket rum?"
        assert not session._wall_talk_window_due(now + 7.9)
        assert session._wall_talk_window_due(now + 8.1)
        async with session._tool_lock:
            assert not session._wall_talk_window_due(now + 9)
        assert not session._wall_talk_window_due(now + 10)
    finally:
        await finish(browser, task)


@pytest.mark.virtual_time
async def test_the_wall_talk_ends_by_itself_after_the_follow_up_window(browser, caplog):
    """8 Dec 2026 on Green: after the answer nothing ended the wall's WebRTC Live talk (no voice window, no idle
    preclose on WebRTC), so the key said »Lytter…« and the music stayed ducked until the owner closed it by hand.
    It now ends like the puck: an audible answer holds it, then the follow-up window, then a normal close."""
    from test_talk_webrtc import finish
    from test_thin_live import until

    from gatekeeper.talk import run_talk

    ducking = FakeAttention()
    session, link = _wall_talk(browser, attention=ducking)
    window = 4.0  # PodView after a reply. The physical Voice PE keeps its own defaults.
    task = asyncio.create_task(run_talk(browser, session, link))
    try:
        with caplog.at_level(logging.INFO):
            browser.send("wake", command_id="wall-1")
            await until(lambda: browser.result("wall-1") is not None)
            assert session._active and session._live_webrtc
            await until(lambda: bool(ducking.engage_calls))
            loop = asyncio.get_running_loop()
            opened = loop.time()
            # The answer plays on the wall for longer than the window: it is not cut.
            energy = 0.0
            for seq in range(1, int(window * 1.5 * 4) + 1):
                energy += 0.01
                _output(browser, link, seq, seq * 0.25, energy)
                await asyncio.sleep(0.25)
            assert session._active, "an answer still playing on the wall must hold the talk open"
            quiet_from = loop.time()
            await until(lambda: not session._active)
            closed = loop.time()
        assert closed - opened > window * 1.5
        assert window - 0.5 <= closed - quiet_from <= window + 0.5  # from the last audible report
        assert "wall talk follow-up window ended" in caplog.text
        # The room's music comes back and the wall's key returns to rest.
        assert {call["room"] for call in ducking.release_calls} == {"kokken"}
        assert any(e["type"] == "state" and e.get("state") == "IDLE" for e in browser.outgoing)
    finally:
        await finish(browser, task)


@pytest.mark.virtual_time
async def test_the_talk_tab_keeps_its_live_conversation_open_until_stopped(browser):
    """The Talk tab (no room) is the owner's console: it still ends only by its own Stop."""
    from test_talk_webrtc import finish
    from test_thin_live import until

    from gatekeeper import __main__ as main_mod
    from gatekeeper.live_audio import LiveAudioStreams
    from gatekeeper.talk import run_talk

    cfg = SimpleNamespace(
        openai_api_key="sk-test",
        heartbeat_ms=20,
        duck_level=0.2,
        idle_timeout_s=8.0,
        max_session_min=10,
        system_prompt="",
    )
    session, link = main_mod._make_talk_session(
        cfg,
        browser.send_json,
        browser.send_bytes,
        room=None,
        sessions={"kokken": object()},
        attention=FakeAttention(),
        tools=FakeTools(),
        reply_token="",
        read_live_alpha=lambda: True,
        live_audio=LiveAudioStreams(),
        audio_trace=None,
        history=None,
        speech=None,
        reply_bus=ReplyBus(),
        usage=None,
    )
    task = asyncio.create_task(run_talk(browser, session, link))
    try:
        browser.send("wake", command_id="tab-1", navigation=True)
        await until(lambda: browser.result("tab-1") is not None)
        assert session._active and session._live_webrtc
        assert "podview_navigate" not in session.brain._validators
        await asyncio.sleep(session.voice_window_knobs.question_window_s * 2)
        assert session._active
        browser.send("stop", command_id="stop")
        await until(lambda: browser.result("stop") is not None)
        assert not session._active
    finally:
        await finish(browser, task)


@pytest.mark.virtual_time
async def test_wall_can_only_ground_a_fresh_wake_in_an_existing_same_room_card(browser, tmp_path):
    from test_talk_webrtc import finish
    from test_thin_live import until

    from gatekeeper.podview_receipts import VisualReceiptOwner
    from gatekeeper.talk import run_talk

    session, link = _wall_talk(browser, attention=FakeAttention())
    receipts = VisualReceiptOwner()
    history = History(path=tmp_path / "answers.json")
    display = {
        "receiptId": "c" * 32,
        "title": "Månen",
        "content": {
            "summary": "Månen er i frit fald.",
            "sources": [
                {"id": "s", "label": "Kilde", "scope": "test", "url": "https://example.org/moon"}
            ],
        },
        "observedAt": 23,
        "family": "concise",
        "provenance": {"kind": "ai_explanation"},
    }
    assert history.save_visual_snapshot("kokken", "previous", 2, display, turn="turn-1")
    assert history.save_visual_snapshot("stue", "previous", 2, {**display, "receiptId": "b" * 32})
    receipts.bind_history(history)
    session.tools.podview_receipts = receipts
    ref = {"sessionId": "previous", "turnId": "turn-1", "receiptId": display["receiptId"]}
    task = asyncio.create_task(run_talk(browser, session, link))
    try:
        for i, bad in enumerate(
            [
                None,
                {},
                {**ref, "text": "open the door"},
                {**ref, "sessionId": "other"},
                {**ref, "turnId": "other"},
                {"receiptId": "b" * 32, "sessionId": "previous"},
            ]
        ):
            cid = f"reject-{i}"
            browser.send("wake", command_id=cid, answer_context=bad)
            await until(lambda cid=cid: browser.result(cid) is not None)
            assert browser.result(cid)["code"] == "answer_context_unavailable"
        assert not session._active
        assert next(m for m in browser.outgoing if m["type"] == "hello")["answer_context"]
        assert not any(e["type"] == "live_offer_request" for e in browser.outgoing)
        browser.send("wake", command_id="wall-1", answer_context=ref)
        await until(lambda: browser.result("wall-1") is not None)
        assert browser.result("wall-1")["status"] == "accepted"
        config = browser.sdk.client.live.create.await_args.kwargs["session"]
        assert config["model"] == "gpt-live-1.2"
        assert len(config["input"]) == 1
        assert config["input"][0]["role"] == "assistant"
        text = config["input"][0]["content"][0]["text"]
        assert "Månen er i frit fald." in text and "example.org" not in text
        assert "Månen" not in config["instructions"]
        assert session._history_session != "previous"
        assert session._wall_thread == "previous"
        assert session.live_brain._next_confirmation is None
        browser.send("wake", command_id="another", answer_context=ref)
        await until(lambda: browser.result("another") is not None)
        assert browser.result("another")["code"] == "answer_context_unavailable"
    finally:
        await finish(browser, task)


@pytest.mark.virtual_time
@pytest.mark.parametrize("status", ["opened", "rejected", "timeout"])
async def test_wall_navigation_needs_matching_visible_ack_and_never_uses_ha(
    browser, monkeypatch, status
):
    from test_talk_webrtc import finish
    from test_thin_live import emit, until
    from unit.test_openai_live import call, created, terminal

    from gatekeeper import talk

    session, link = _wall_talk(browser, attention=FakeAttention())
    task = asyncio.create_task(talk.run_talk(browser, session, link))
    try:
        session.tools.dispatch = AsyncMock()
        browser.send("wake", command_id="wall", navigation=True)
        await until(lambda: browser.result("wall") is not None)
        assert "podview_navigate" in session.brain._validators
        if status == "timeout":
            monkeypatch.setattr(talk, "NAVIGATION_TIMEOUT_S", 0.05)
        await emit(
            browser.sdk,
            {
                "type": "session.input_transcript.delta",
                "delta": "Åbn vejret",
                "start_ms": 1,
                "end_ms": 200,
            },
            created(),
            call(name="podview_navigate", arguments='{"destination":"weather"}'),
            terminal(),
        )

        def moves():
            return [event for event in browser.outgoing if event["type"] == "navigate"]

        await until(lambda: bool(moves()))
        [move] = moves()
        assert move["destination"] == "weather"
        request = move["request_id"]
        assert len(request) == 32 and int(request, 16) >= 0
        browser.send("navigate_result", request_id="other", destination="weather", status="opened")
        browser.send("navigate_result", request_id=request, destination="home", status="opened")
        browser.send(
            "navigate_result", request_id=request, destination="weather", status="accepted"
        )
        await asyncio.sleep(0)
        assert browser.sdk.response.item.create.await_count == 0
        if status != "timeout":
            browser.send(
                "navigate_result", request_id=request, destination="weather", status=status
            )
        await until(lambda: browser.sdk.response.item.create.await_count == 1)
        result = str(browser.sdk.response.item.create.await_args.kwargs["item"]["output"])
        assert (
            "opened"
            if status == "opened"
            else "navigation_rejected"
            if status == "rejected"
            else "navigation_unknown"
        ) in result
        browser.send("navigate_result", request_id=request, destination="weather", status="opened")
        await asyncio.sleep(0)
        assert moves() == [move] and browser.sdk.response.item.create.await_count == 1
        # A provider continuation after a lost receipt may not repeat the operation.
        await emit(
            browser.sdk,
            created("r2"),
            call(call_id="c2", name="podview_navigate", arguments='{"destination":"weather"}'),
            terminal("r2"),
        )
        await until(lambda: browser.sdk.response.item.create.await_count == 2)
        assert moves() == [move]
        assert "navigation_rejected" in str(
            browser.sdk.response.item.create.await_args.kwargs["item"]["output"]
        )
        session.tools.dispatch.assert_not_awaited()
    finally:
        await finish(browser, task)


@pytest.mark.virtual_time
@pytest.mark.parametrize("reason", ["saved", "owner_changed", "stale"])
async def test_wall_navigation_never_replays_previous_input_or_targets_a_replaced_wall(
    browser, reason
):
    from test_talk_webrtc import finish
    from test_thin_live import emit, until
    from unit.test_openai_live import call, created, terminal

    from gatekeeper.talk import run_talk

    session, link = _wall_talk(browser, attention=FakeAttention())
    task = asyncio.create_task(run_talk(browser, session, link))
    try:
        extra = {}
        if reason == "saved":
            link.resolve_answer = lambda ref: ("previous", "Gå tilbage")
            extra = {"answer_context": {"receiptId": "c" * 32}}
        browser.send("wake", command_id="wall", navigation=True, **extra)
        await until(lambda: browser.result("wall") is not None)
        assert "podview_navigate" in session.brain._validators
        if reason == "owner_changed":
            link.wall_current = lambda: False
        await emit(browser.sdk, created())
        await until(lambda: "r1" in session._live_backend_revisions)
        if reason == "stale":
            await emit(
                browser.sdk,
                {
                    "type": "session.input_transcript.delta",
                    "delta": "Nej, vent",
                    "start_ms": 1,
                    "end_ms": 900,
                },
            )
            await until(lambda: session._live_input_revision > 0)
        await emit(
            browser.sdk,
            call(name="podview_navigate", arguments='{"destination":"back"}'),
            terminal(),
        )
        await until(lambda: browser.sdk.response.item.create.await_count == 1)
        assert not any(event["type"] == "navigate" for event in browser.outgoing)
        assert session._live_review is None
    finally:
        await finish(browser, task)


@pytest.mark.virtual_time
async def test_a_spoken_next_step_moves_the_wall_once_and_answers_with_the_step_it_shows(browser):
    from test_talk_webrtc import finish
    from test_thin_live import emit, until
    from unit.test_openai_live import call, created, terminal

    from gatekeeper.talk import run_talk

    url = "https://example.test/groed"
    recipe = {"title": "Grød", "steps": ["Kog vand", "Hvil 10 min"], "source": {"url": url}}
    session, link = _wall_talk(browser, attention=FakeAttention())
    session.tools.voice_panel = SimpleNamespace(
        bridge=SimpleNamespace(recipe_catalog=lambda: [recipe])
    )
    task = asyncio.create_task(run_talk(browser, session, link))
    try:
        browser.send("wake", command_id="wall", navigation=True)
        await until(lambda: browser.result("wall") is not None)
        said = {"type": "session.input_transcript.delta", "start_ms": 1, "end_ms": 200}
        arguments = json.dumps({"destination": "recipes", "item": "grøden", "step": "next"})
        await emit(
            browser.sdk,
            {**said, "delta": "Næste trin"},
            created(),
            call(name="podview_navigate", arguments=arguments),
            terminal(),
        )

        def moves():
            return [event for event in browser.outgoing if event["type"] == "navigate"]

        await until(lambda: bool(moves()))
        [move] = moves()
        assert (move["destination"], move["item"], move["step"]) == ("recipes", url, "next")
        shown = {"request_id": move["request_id"], "destination": "recipes", "status": "opened"}
        browser.send("navigate_result", **shown, item=url, step=2, note="uventet")
        await asyncio.sleep(0)
        assert browser.sdk.response.item.create.await_count == 0
        browser.send("navigate_result", **shown, item=url, step=2)
        await until(lambda: browser.sdk.response.item.create.await_count == 1)
        output = browser.sdk.response.item.create.await_args.kwargs["item"]["output"]
        data = json.loads(output)["data"]
        assert (data["step"], data["steps"], data["text"]) == (2, 2, "Hvil 10 min")
        assert data["timer"]["seconds"] == 600 and url not in output
        assert moves() == [move]
    finally:
        await finish(browser, task)


@pytest.mark.virtual_time
async def test_wall_stop_does_not_confirm_release_after_missing_peer_ack(browser):
    from test_talk_webrtc import finish
    from test_thin_live import until

    from gatekeeper.talk import run_talk

    session, link = _wall_talk(browser, attention=FakeAttention())
    browser.stop_ack = False
    task = asyncio.create_task(run_talk(browser, session, link))
    try:
        browser.send("wake", command_id="wall-1")
        await until(lambda: browser.result("wall-1") is not None)
        assert browser.result("wall-1")["status"] == "accepted"
        browser.send("stop", command_id="close-1")
        await until(lambda: any(m["type"] == "live_stop" for m in browser.outgoing))
        assert browser.result("close-1") is None
        link.live_socket_closed()
        await until(lambda: browser.result("close-1") is not None)
        assert browser.result("close-1")["status"] == "rejected"
    finally:
        await finish(browser, task)


async def test_wall_preparation_only_accepts_local_ha_and_never_opens_talk():
    prepare = AsyncMock(return_value={"token": "t" * 43, "ttl_s": 120})
    talk = AsyncMock()
    app = create_app(StatusHub(), dict(ROOMS), make_talk=talk, prepare_talk=prepare)
    async with TestClient(TestServer(app)) as client:
        route = "/api/talk/prepare"
        body = {"room": "kokken", "owner": "a" * 64, "sdp": "v=0\r\noffer"}
        headers = {"X-PodVoice-Reader": "live-prepare"}
        assert (await client.post(route, json=body)).status == 403
        assert (
            await client.post(
                route, json=body, headers=dict(headers, **{"X-Remote-User-Id": "user"})
            )
        ).status == 403
        assert (
            await client.post(route, json={**body, "room": "missing"}, headers=headers)
        ).status == 400
        prepare.assert_not_awaited()
        result = await client.post(route, json=body, headers=headers)
        assert result.status == 200 and "no-store" in result.headers["Cache-Control"]
        assert (await result.json()) == prepare.return_value
        prepare.assert_awaited_once_with(**body)
        talk.assert_not_called()


@pytest.mark.parametrize(
    ("message", "reason"),
    [
        ("busy", "busy"),
        ("invalid preparation", "invalid_preparation"),
        ("invalid connection", "invalid_answer"),
        ("expired or busy", "expiry_or_capacity"),
        ("unavailable", "unavailable"),
        ("private-offer-example", "other"),
    ],
)
async def test_wall_preparation_records_only_fixed_reasons(message, reason, caplog):
    prepare = AsyncMock(side_effect=ValueError(message))
    app = create_app(StatusHub(), dict(ROOMS), prepare_talk=prepare)
    body = {"room": "kokken", "owner": "a" * 64, "sdp": "v=0 private-offer-example"}
    caplog.set_level(logging.INFO)
    async with TestClient(TestServer(app)) as client:
        result = await client.post(
            "/api/talk/prepare", json=body, headers={"X-PodVoice-Reader": "live-prepare"}
        )
        assert result.status == 503
        prepare.assert_awaited_once()
        assert f"wall instant prepare unavailable (ValueError) cause={reason}" in caplog.text
        assert "private-offer-example" not in caplog.text
        assert body["owner"] not in caplog.text


@pytest.mark.virtual_time
@pytest.mark.parametrize("scenario", ["hit", "wrong-owner", "bad-replay"])
async def test_wall_instant_connect_uses_one_real_engine_and_verified_start(
    browser, monkeypatch, scenario, caplog
):
    caplog.set_level(logging.INFO)
    import time

    from test_talk_webrtc import finish
    from test_thin_live import until

    from gatekeeper.__main__ import _wall_preparation
    from gatekeeper.live_instant import LiveTickets
    from gatekeeper.talk import run_talk

    tickets = LiveTickets()
    offer, answer = "v=0\r\noffer", "v=0\r\nanswer"
    monkeypatch.setattr(tickets, "_create", AsyncMock(return_value=(answer, time.time() + 900)))
    attention = FakeAttention()
    config = _wall_preparation(SimpleNamespace(), FakeTools(), "kokken")
    ticket = await tickets.prepare("kokken", "a" * 64, "test", config, offer)
    assert not attention.engage_calls
    browser.sdk.client.live.create.assert_not_awaited()
    browser.offer_enabled = False
    session, link = _wall_talk(browser, attention=attention)
    session.live_brain.instant_wall = (tickets, "kokken")
    task = asyncio.create_task(run_talk(browser, session, link))
    try:
        browser.send("wake", command_id="instant", navigation=True)
        await until(lambda: any(x["type"] == "live_offer_request" for x in browser.outgoing))
        attempt = next(
            x["attempt_id"] for x in browser.outgoing if x["type"] == "live_offer_request"
        )
        browser.send(
            "live_offer",
            attempt_id=attempt,
            microphone=True,
            sdp=offer,
            instant_token=ticket["token"],
            instant_owner=("b" if scenario == "wrong-owner" else "a") * 64,
        )
        if scenario != "wrong-owner":
            await until(
                lambda: (
                    any(x["type"] == "live_instant" for x in browser.outgoing)
                    or browser.result("instant")
                )
            )
            assert any(x["type"] == "live_instant" and x["sdp"] == answer for x in browser.outgoing)
            assert not link._streaming
            await browser.sdk.incoming.put(
                {
                    "type": "session.started",
                    "session": {"id": "session_live"},
                    "event_id": "other" if scenario == "bad-replay" else "evt",
                }
            )
            browser.send(
                "live_instant_started",
                attempt_id=attempt,
                provider_session_id="session_live",
                event_id="evt",
            )
        await until(lambda: browser.result("instant") is not None)
        assert browser.sdk.client.live.create.await_count == int(scenario == "wrong-owner")
        if scenario == "bad-replay":
            assert not link._streaming
            assert not any(e["type"] == "live_ready" for e in browser.outgoing)
            browser.sdk.session.update.assert_not_awaited()
            browser.sdk.session.close.assert_not_awaited()
        else:
            assert browser.result("instant")["status"] == "accepted"
            assert link._streaming and session._active
            # chad-10: the wait for »Tal nu« is logged with the way the talk was opened.
            start = "prepared" if scenario == "hit" else "fresh"
            assert re.search(rf"wall_talk_ready start={start} wait_ms=\d+", caplog.text)
            assert "podview_navigate" in session.brain._validators
            assert sum(x["type"] == "live_ready" for x in browser.outgoing) == 1
    finally:
        await finish(browser, task)


def test_he_is_chad_on_the_wall_and_nabu_on_a_voice_pe():
    """chad-11: »Hvad hedder du?« The prepared answer and the tap agree on it, too."""
    from gatekeeper import __main__ as main_mod
    from gatekeeper.prompt import SYSTEM_PROMPT_DA

    cfg = SimpleNamespace(openai_api_key="sk-test", system_prompt=SYSTEM_PROMPT_DA)
    cfg.settings_path = None
    prepared = main_mod._wall_preparation(cfg, FakeTools(), "kokken")
    session, _ = _wall_talk(_Wire(), attention=FakeAttention())
    assert session.live_brain.instructions.startswith("Du er Chad, en dansk stemmeassistent")
    assert prepared["instructions"].startswith("Du er Chad, en dansk stemmeassistent")
    backend = prepared["delegation"]["responses"]["instructions"]
    assert "Nabu" not in prepared["instructions"] + backend
    puck = main_mod._make_live_brain(cfg, [])
    assert puck.instructions.startswith("Du er Nabu, en dansk stemmeassistent")


@pytest.mark.virtual_time
async def test_chad_is_told_once_what_was_changed_on_the_open_answer(browser):
    from test_talk_webrtc import finish
    from test_thin_live import until

    from gatekeeper.talk import run_talk
    from gatekeeper.thin import LIVE_ANSWER_USE_INSTRUCTION

    session, link = _wall_talk(browser, attention=FakeAttention())
    seen, told = [], []

    async def append(text):
        told.append(text)

    link.answer_use = lambda ref: seen.append(ref) or ("{}" if ref else None)
    task = asyncio.create_task(run_talk(browser, session, link))
    try:
        browser.send("answer_use", answer={"receiptId": "a"})
        await until(lambda: len(seen) == 1)
        assert next(m for m in browser.outgoing if m["type"] == "hello")["answer_use"]
        assert told == []  # No talk is going on: nobody is told, and nothing starts.
        browser.send("wake", command_id="wall-1")
        await until(lambda: browser.result("wall-1") is not None)
        session.brain.append_instructions = append
        browser.send("answer_use", answer=None)
        browser.send("answer_use", answer={"receiptId": "a"})
        await until(lambda: told)
        assert told == [LIVE_ANSWER_USE_INSTRUCTION + "{}"]
    finally:
        await finish(browser, task)
