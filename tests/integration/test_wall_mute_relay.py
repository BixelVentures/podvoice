"""»Slå mikrofon fra« all the way: the wall's socket, Home Assistant's relay, the add-on's socket, the engine."""

import asyncio
import json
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

PAUSE, WINDOW = 1.5, 0.3  # A minute and the follow-up window, shortened for real sockets.


@pytest.fixture
async def home(wall, browser, monkeypatch):
    """The wall signed in to a Home Assistant whose relay reaches a real add-on server."""
    monkeypatch.setattr(thin, "WALL_TALK_PAUSE_S", PAUSE)
    sessions = []

    def make_talk(send_json, send_bytes, model=None, voice=None, room=None):
        wire = SimpleNamespace(send_json=send_json, send_bytes=send_bytes, sdk=browser.sdk)
        session, link = _wall_talk(wire, attention=FakeAttention())
        session.voice_window_knobs = replace(
            session.voice_window_knobs, followup_window_s=WINDOW, question_window_s=WINDOW
        )
        sessions.append(session)
        return session, link

    addon = TestServer(create_app(StatusHub(), {"kokken": object()}, make_talk=make_talk))
    await addon.start_server()
    monkeypatch.setattr(wall.module, "ADDON", str(addon.make_url("")).rstrip("/"))
    relay = web.Application()
    relay[HASS] = SimpleNamespace(data={"podvoice": SimpleNamespace(devices={"kokken": "d"})})
    relay.router.add_get("/talk", wall.module.WallTalkView().get)
    async with aiohttp.ClientSession() as http, TestClient(TestServer(relay)) as panel:
        monkeypatch.setattr(wall.module, "async_get_clientsession", lambda _hass: http)
        yield SimpleNamespace(panel=panel, sessions=sessions, browser=browser)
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
            await wire.send_json(json.loads(message.data))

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


async def lasts(session):
    """How long the talk stays open with nobody speaking."""
    loop = asyncio.get_running_loop()
    began = loop.time()
    await until(lambda: not session._active)
    return loop.time() - began


def mute(muted=True):
    return {"type": "mic_muted", "muted": muted}


async def test_mute_during_the_talk_holds_it_and_unmute_lets_it_end_as_usual(home):
    async with talk(home) as (socket, session):
        await socket.send_json(mute())
        await asyncio.sleep(PAUSE * 0.7)
        assert session._active, "the pause did not reach the engine"
        await socket.send_json(mute(False))
        assert await lasts(session) < PAUSE


async def test_mute_pressed_before_the_talk_is_ready_is_a_pause_too(home):
    async with talk(home, mute()) as (_, session):
        assert PAUSE - 0.3 <= await lasts(session) <= PAUSE + 1


async def test_a_new_socket_starts_unmuted_unless_the_wall_says_otherwise(home):
    async with talk(home, mute()) as (_, session):
        await asyncio.sleep(WINDOW * 2)
        assert session._active
    async with talk(home) as (_, session):  # The connection was lost: a fresh talk, microphone on.
        assert await lasts(session) < PAUSE - 0.3
    async with talk(home, mute()) as (_, session):  # Reconnected while still muted: said again.
        assert PAUSE - 0.3 <= await lasts(session) <= PAUSE + 1
