"""»Slå mikrofon fra« all the way: the wall's socket, Home Assistant's relay, the add-on's socket, the engine."""

import asyncio
import json
import logging
from contextlib import asynccontextmanager
from dataclasses import replace
from types import SimpleNamespace

import aiohttp
import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from fakes.fake_attention import FakeAttention
from test_talk_webrtc import WebRTCSDK
from test_thin_live import until
from test_wall_talk import _wall_talk
from test_wall_talk import browser as browser
from unit.test_ha_wall_talk import HASS
from unit.test_ha_wall_talk import wall as wall

from gatekeeper import thin
from gatekeeper.hub import StatusHub
from gatekeeper.web import create_app

# Which of the engine's two ends closed the talk decides these tests, never how long it took.
PAUSED, UNMUTED = "wall_talk_pause_ended", "wall_talk_idle"


@pytest.fixture
async def home(wall, browser, monkeypatch, caplog):
    """The wall signed in to a Home Assistant whose relay reaches a real add-on server."""
    caplog.set_level(logging.INFO, logger="podvoice.thin")
    monkeypatch.setattr(thin, "WALL_TALK_PAUSE_S", 0.3)  # The minute, shortened for real sockets.
    home = SimpleNamespace(browser=browser, sessions=[], answer_delay=0.0, log=caplog)

    def make_talk(send_json, send_bytes, model=None, voice=None, room=None):
        wire = SimpleNamespace(send_json=send_json, send_bytes=send_bytes, sdk=browser.sdk)
        session, link = _wall_talk(wire, attention=FakeAttention())
        # The provider's own limit in production; the shared fixture's 0.2 s is for in-memory wires.
        session.live_brain.timeout_s = 15
        home.sessions.append(session)
        return session, link

    addon = TestServer(create_app(StatusHub(), {"kokken": object()}, make_talk=make_talk))
    await addon.start_server()
    monkeypatch.setattr(wall.module, "ADDON", str(addon.make_url("")).rstrip("/"))
    relay = web.Application()
    relay[HASS] = SimpleNamespace(data={"podvoice": SimpleNamespace(devices={"kokken": "d"})})
    relay.router.add_get("/talk", wall.module.WallTalkView().get)
    async with aiohttp.ClientSession() as http, TestClient(TestServer(relay)) as panel:
        monkeypatch.setattr(wall.module, "async_get_clientsession", lambda _hass: http)
        home.panel = panel
        yield home
    await addon.close()


@asynccontextmanager
async def talk(home, *first):
    """One long press. ``first`` goes out before the engine has said hello."""
    home.browser.sdk = WebRTCSDK()
    wire = type(home.browser)()
    wire.sdk = home.browser.sdk
    socket = await home.panel.ws_connect("/talk?room=kokken")
    answers = []

    def send(kind, **data):
        answers.append(asyncio.create_task(socket.send_str(json.dumps({"type": kind, **data}))))

    wire.send = send
    for message in first:
        await socket.send_json(message)

    async def listen():
        async for message in socket:
            data = json.loads(message.data)
            if data["type"] == "live_answer":
                await asyncio.sleep(home.answer_delay)
            await wire.send_json(data)

    listening = asyncio.create_task(listen())
    try:
        await until(lambda: any(event["type"] == "hello" for event in wire.outgoing))
        await socket.send_json({"type": "wake", "command_id": "press"})
        await until(lambda: wire.result("press") is not None)
        assert wire.result("press")["status"] == "accepted"
        yield socket, home.sessions[-1]
    finally:
        await socket.close()
        await asyncio.gather(listening, *answers, return_exceptions=True)


async def ended_by(home, session):
    """Why the engine closed a talk nobody spoke in."""
    await until(lambda: not session._active)
    said = [end for end in (PAUSED, UNMUTED) if end in home.log.text]
    home.log.clear()
    return said


def short_window(session):
    session.voice_window_knobs = replace(
        session.voice_window_knobs, followup_window_s=0.3, question_window_s=0.3
    )


def mute(muted=True):
    return {"type": "mic_muted", "muted": muted}


async def test_mute_during_the_talk_is_a_pause(home):
    async with talk(home) as (socket, session):
        await socket.send_json(mute())
        assert await ended_by(home, session) == [PAUSED]


async def test_unmute_lets_the_talk_end_as_usual(home, monkeypatch):
    monkeypatch.setattr(thin, "WALL_TALK_PAUSE_S", 60)
    async with talk(home, mute()) as (socket, session):
        short_window(session)
        await socket.send_json(mute(False))
        assert await ended_by(home, session) == [UNMUTED]


@pytest.mark.parametrize("answer_delay", [0.0, 0.5])
async def test_mute_pressed_before_the_talk_is_ready_is_a_pause_too(home, answer_delay):
    """Also on a slow wall: an early mute never makes the engine refuse the talk."""
    home.answer_delay = answer_delay
    async with talk(home, mute()) as (_, session):
        assert await ended_by(home, session) == [PAUSED]


async def test_a_new_socket_starts_unmuted_unless_the_wall_says_otherwise(home):
    async with talk(home, mute()) as (_, session):
        assert await ended_by(home, session) == [PAUSED]
    async with talk(home) as (_, session):  # The connection was lost: a fresh talk, microphone on.
        short_window(session)
        assert await ended_by(home, session) == [UNMUTED]
    async with talk(home, mute()) as (_, session):  # Reconnected while still muted: said again.
        assert await ended_by(home, session) == [PAUSED]
