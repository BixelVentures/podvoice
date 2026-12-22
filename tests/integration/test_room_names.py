"""The room's speaker name arrives by itself when Speakers starts last (server-2)."""

import httpx
import pytest

from gatekeeper import __main__ as main
from gatekeeper.config import Config, RoomMap
from gatekeeper.hub import StatusHub
from gatekeeper.live_audio import LiveAudioStreams
from gatekeeper.podconnect import AttentionClient

pytestmark = pytest.mark.virtual_time


async def test_late_speakers_gives_both_voice_surfaces_their_room_without_a_restart(monkeypatch):
    import asyncio

    monkeypatch.setattr(main, "_ROOM_NAMES", {})
    monkeypatch.setattr(main, "_host_ip_for", lambda host: "10.0.0.1")
    room = RoomMap(room="r0", voicepe_host="voice.local", voicepe_noise_psk="")
    cfg = Config("http://speakers", "", "", (room,), openai_api_key="test")
    speakers = {"up": False, "name": "Køkken HomePod"}

    async def wire(request):
        if not speakers["up"]:
            raise httpx.ConnectError("starting", request=request)
        if request.url.path == "/api/rooms":
            return httpx.Response(200, json=[{"id": "r0", "name": speakers["name"]}])
        return httpx.Response(200, json={"rooms": {}})

    def voice_pe_hears(brain):
        return brain.webrtc_configuration()["delegation"]["responses"]["instructions"]

    async with httpx.AsyncClient(
        base_url="http://speakers", transport=httpx.MockTransport(wire)
    ) as http:
        attention = AttentionClient("http://speakers", client=http)
        session = main._build_session(
            cfg, room, attention, None, StatusHub(),
            live_audio=LiveAudioStreams(), live_enabled=lambda: True,
        )  # fmt: skip
        assert "Køkken HomePod" not in voice_pe_hears(session.live_brain)
        probe = asyncio.create_task(main._health_probe(cfg, StatusHub(), attention))
        try:
            await asyncio.sleep(20)
            speakers["up"] = True
            await asyncio.sleep(10)
            assert main._room_context("r0")
            assert "name='Køkken HomePod'" in voice_pe_hears(session.live_brain)
            assert "Køkken HomePod" in session.live_brain.room_context
            speakers["up"] = False
            await asyncio.sleep(60)  # An outage never forgets the known name.
            assert "Køkken HomePod" in session.live_brain.room_context
            speakers.update(up=True, name="Køkkenalrum")
            await asyncio.sleep(40)
            assert "name='Køkkenalrum'" in voice_pe_hears(session.live_brain)
        finally:
            probe.cancel()
            await asyncio.gather(probe, return_exceptions=True)
