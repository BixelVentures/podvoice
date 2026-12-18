"""The wall's long-press conversation relay (wall_talk.py) in a real HA: a signed path, a non-admin user, a fake add-on engine.

The panel opens ``/api/podvoice/wall_talk?room=<room>`` on a path HA signed for it; HA checks the signature, the
integration checks the room and relays frames both ways to the add-on's ``/api/talk?room=<room>``.
"""

import asyncio
import hashlib
import json
import unittest
from unittest.mock import patch

import ha_fixture as fixture
import test_podview_panel_ws as ws_fixture
from aiohttp import ClientSession, WSMsgType, web
from aiohttp.test_utils import TestServer
from custom_components.podvoice import wall_talk

ROOM = fixture.ROOM
REPLY = b"RIFF" + b"\x00" * 40 + b"\x01\x02" * 64


class FakeEngine:
    """The add-on's talk engine as the relay sees it: one socket per talk, replies by token."""

    def __init__(self) -> None:
        self.rooms: list[str] = []
        self.received: list[object] = []
        self.sockets: list[web.WebSocketResponse] = []
        self.closed = asyncio.Event()
        self.reply_queries: list[dict] = []
        self.prepared: list[dict] = []
        self.prepared_reply = {"token": "p" * 43, "ttl_s": 90, "private": "server-only"}
        self.prepared_status = 200
        app = web.Application()
        app.router.add_post("/api/talk/prepare", self.prepare)
        app.router.add_get("/api/talk", self.talk)
        app.router.add_get("/reply/live/{stream}.wav", self.reply)
        self.server = TestServer(app, host="127.0.0.1")

    async def prepare(self, request):
        if request.headers.get("X-PodVoice-Reader") != "live-prepare":
            raise web.HTTPForbidden()
        self.prepared.append(await request.json())
        return web.json_response(self.prepared_reply, status=self.prepared_status)

    async def talk(self, request):
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        self.rooms.append(request.query.get("room", ""))
        self.sockets.append(ws)
        await ws.send_json({"type": "hello", "protocol": 2, "rate": 24000})
        async for message in ws:
            self.received.append(
                message.data if message.type != WSMsgType.TEXT else json.loads(message.data)
            )
        self.closed.set()
        return ws

    async def reply(self, request):
        self.reply_queries.append(dict(request.query))
        return web.Response(body=REPLY, content_type="audio/wav")


class WallTalkTests(unittest.IsolatedAsyncioTestCase):
    connect = ws_fixture.PanelWebsocketTests.connect
    send = ws_fixture.PanelWebsocketTests.send
    receive = ws_fixture.PanelWebsocketTests.receive
    call = ws_fixture.PanelWebsocketTests.call
    panel_config = ws_fixture.PanelWebsocketTests.panel_config

    async def asyncSetUp(self):
        await ws_fixture.PanelWebsocketTests.asyncSetUp(self)
        self.engine = FakeEngine()
        await self.engine.server.start_server()
        self.addAsyncCleanup(self.engine.server.close)
        # HA's own client session resolves through mDNS, which a sandbox without a network refuses.
        session = ClientSession()
        self.addAsyncCleanup(session.close)
        patcher = patch.object(wall_talk, "async_get_clientsession", return_value=session)
        patcher.start()
        self.addCleanup(patcher.stop)
        patcher = patch.object(wall_talk, "ADDON", str(self.engine.server.make_url("")).rstrip("/"))
        patcher.start()
        self.addCleanup(patcher.stop)

    async def signed(self, path):
        reply = await self.call(type="auth/sign_path", path=path, expires=30)
        self.assertTrue(reply["success"], reply)
        return reply["result"]["path"]

    async def open_talk(self, room=ROOM):
        path = await self.signed(f"/api/podvoice/wall_talk?room={room}")
        socket = await self.client.ws_connect(path)
        self.addAsyncCleanup(socket.close)
        return socket

    async def next_json(self, socket):
        async with asyncio.timeout(3):
            message = await socket.receive()
        self.assertEqual(message.type, WSMsgType.TEXT, message)
        return json.loads(message.data)

    async def until(self, condition):
        for _ in range(300):
            if condition():
                return
            await asyncio.sleep(0.01)
        self.fail("condition not met within 3 s")

    async def closed_with(self, socket):
        async with asyncio.timeout(3):
            while True:
                message = await socket.receive()
                if message.type in (WSMsgType.CLOSE, WSMsgType.CLOSED, WSMsgType.CLOSING):
                    return socket.close_code

    async def test_an_unsigned_or_anonymous_request_is_refused(self):
        response = await self.client.get(f"/api/podvoice/wall_talk?room={ROOM}")
        self.assertEqual(response.status, 401)
        response = await self.client.get("/api/podvoice/wall_talk/reply/" + "a" * 32)
        self.assertEqual(response.status, 401)
        self.assertEqual(self.engine.rooms, [])

    async def test_a_signed_talk_relays_both_ways_for_the_room(self):
        socket = await self.open_talk()
        self.assertEqual((await self.next_json(socket))["type"], "hello")
        self.assertEqual(self.engine.rooms, [ROOM])
        await socket.send_json({"type": "wake"})
        await socket.send_bytes(b"\x00\x01" * 480)
        # Only the panel client's own message types pass; typed text never reaches the engine from the wall.
        await socket.send_json({"type": "text", "text": "skjult"})
        await socket.send_json({"type": "media", "announcing": True, "playback_id": "p1"})
        await self.until(lambda: len(self.engine.received) >= 3)
        self.assertEqual(
            self.engine.received,
            [
                {"type": "wake"},
                b"\x00\x01" * 480,
                {"type": "media", "announcing": True, "playback_id": "p1"},
            ],
        )
        engine = self.engine.sockets[0]
        await engine.send_json({"type": "state", "state": "LISTENING"})
        self.assertEqual((await self.next_json(socket))["state"], "LISTENING")
        await engine.send_bytes(b"\x07" * 480)
        async with asyncio.timeout(3):
            clip = await socket.receive()
        self.assertEqual((clip.type, clip.data), (WSMsgType.BINARY, b"\x07" * 480))

    async def test_only_the_wall_acknowledgement_passes_back_to_the_engine(self):
        socket = await self.open_talk()
        hello = await self.next_json(socket)
        self.assertIs(hello["wall_navigation"], True)
        request = {"type": "navigate", "request_id": "a" * 32, "destination": "weather"}
        await self.engine.sockets[0].send_json(request)
        self.assertEqual(await self.next_json(socket), request)
        await socket.send_json(request)  # Only the engine can ask the wall to move.
        receipt = {**request, "type": "navigate_result", "status": "opened"}
        await socket.send_json(receipt)
        await self.until(lambda: bool(self.engine.received))
        self.assertEqual(self.engine.received, [receipt])

    async def test_a_reply_is_fetched_once_through_ha_without_the_add_on_token(self):
        socket = await self.open_talk()
        await self.next_json(socket)
        engine = self.engine.sockets[0]
        await engine.send_json(
            {"type": "play", "url": "reply/live/abc_DEF-1.wav?t=secret-token", "playback_id": "p1"}
        )
        play = await self.next_json(socket)
        self.assertEqual(play["playback_id"], "p1")
        self.assertTrue(play["url"].startswith("/api/podvoice/wall_talk/reply/"))
        self.assertNotIn("secret", json.dumps(play))
        response = await self.client.get(await self.signed(play["url"]))
        self.assertEqual(response.status, 200)
        self.assertEqual(response.headers["Content-Type"], "audio/wav")
        self.assertEqual(await response.read(), REPLY)
        self.assertEqual(self.engine.reply_queries, [{"t": "secret-token"}])
        again = await self.client.get(await self.signed(play["url"]))
        self.assertEqual(again.status, 404)
        # A url that is not one of the add-on's replies is never fetched.
        await engine.send_json(
            {"type": "play", "url": "http://elsewhere/x.wav", "playback_id": "p2"}
        )
        self.assertIsNone((await self.next_json(socket))["url"])

    async def test_an_unknown_room_is_refused_before_the_engine(self):
        socket = await self.open_talk("ukendt-rum")
        self.assertEqual(await self.closed_with(socket), wall_talk.CLOSE_UNKNOWN_ROOM)
        self.assertEqual(self.engine.rooms, [])

    async def test_an_oversized_frame_closes_both_sides(self):
        socket = await self.open_talk()
        await self.next_json(socket)
        await socket.send_bytes(b"\x00" * (wall_talk.MAX_PANEL_FRAME + 1))
        self.assertEqual(await self.closed_with(socket), 1009)
        await self.until(self.engine.closed.is_set)

    async def test_prepared_offer_and_activation_are_bound_to_the_same_authenticated_user(self):
        sdp = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"
        reply = await self.call(type="podvoice/prepare_live", room=ROOM, sdp=sdp)
        self.assertTrue(reply["success"], reply)
        self.assertEqual(reply["result"], {"token": "p" * 43, "ttl_s": 90})
        owner = hashlib.sha256(self.viewer.id.encode()).hexdigest()
        self.assertEqual(self.engine.prepared, [{"sdp": sdp, "room": ROOM, "owner": owner}])
        self.assertEqual(self.engine.rooms, [])

        socket = await self.open_talk()
        await self.next_json(socket)
        offer = {"type": "live_offer", "instant_token": reply["result"]["token"], "attempt_id": "a"}
        started = {
            "type": "live_instant_started",
            "attempt_id": "a",
            "provider_session_id": "s1",
            "event_id": "e1",
        }
        plain = {"type": "live_offer", "sdp": sdp}
        for frame in (offer, started, plain, {**plain, "instant_token": "invalid"}):
            await socket.send_json({**frame, "instant_owner": "forged"})
        await self.until(lambda: len(self.engine.received) >= 4)
        self.assertEqual(
            self.engine.received, [{**offer, "instant_owner": owner}, started, plain, plain]
        )

    async def test_prepare_live_rejects_bad_offers_without_contacting_addon(self):
        request = {"type": "podvoice/prepare_live", "room": ROOM, "sdp": "v=0\r\nm=audio 9\r\n"}
        for change in (
            {"owner": "forged"},
            {"room": "other-room"},
            {"sdp": "not-an-offer"},
            {"sdp": "v=0\r\n" + "a" * wall_talk.MAX_PANEL_OFFER},
        ):
            reply = await self.call(**{**request, **change})
            self.assertFalse(reply["success"])
        self.assertEqual(self.engine.prepared, [])

    async def test_prepare_live_failure_does_not_break_standard_talk(self):
        request = {"type": "podvoice/prepare_live", "room": ROOM, "sdp": "v=0\r\nm=audio 9\r\n"}
        for status, body in (
            (503, {"error": "server-only"}),
            (200, {"token": "server-only", "ttl_s": 90}),
            (200, {"token": "p" * 43, "ttl_s": 601}),
            (200, {"token": "p" * 43, "ttl_s": True}),
            (200, {"token": "p" * 43, "ttl_s": 90, "extra": "x" * 5000}),
        ):
            self.engine.prepared_status = status
            self.engine.prepared_reply = body
            reply = await self.call(**request)
            self.assertFalse(reply["success"])
            self.assertNotIn("server-only", json.dumps(reply))
        socket = await self.open_talk()
        self.assertEqual((await self.next_json(socket))["type"], "hello")

    async def test_the_live_webrtc_handshake_crosses_the_relay(self):
        # Under Live the wall speaks the Talk tab's WebRTC signalling; a whole SDP offer is larger than any other text.
        socket = await self.open_talk()
        await self.next_json(socket)
        engine = self.engine.sockets[0]
        await engine.send_json(
            {"type": "live_offer_request", "attempt_id": "a1", "connection_id": "c"}
        )
        self.assertEqual((await self.next_json(socket))["type"], "live_offer_request")
        offer = {
            "type": "live_offer",
            "attempt_id": "a1",
            "sdp": "v=0\r\n" + "a=candidate:x\r\n" * 600,
            "microphone": True,
        }
        self.assertGreater(len(json.dumps(offer)), wall_talk.MAX_PANEL_TEXT)
        identity = {"attempt_id": "a1", "provider_session_id": "s1", "generation": 1}
        reports = [
            {"type": "live_started", "event": {"type": "session.started", "session": {"id": "s1"}}},
            {"type": "live_activity", "observation_seq": 1},
            {"type": "live_held", "rotation_token": "r", "capture_held": True},
            {"type": "live_resumed", "rotation_token": "r", "capture_ready": True},
            {"type": "live_stopped", "tracks_stopped": True, "peer_closed": True},
            {"type": "live_fault"},
        ]
        await socket.send_json(offer)
        for report in reports:
            await socket.send_json({**report, **identity})
        await self.until(lambda: len(self.engine.received) >= 1 + len(reports))
        self.assertEqual(
            self.engine.received, [offer, *({**report, **identity} for report in reports)]
        )

    async def test_any_other_large_text_still_closes_both_sides(self):
        socket = await self.open_talk()
        await self.next_json(socket)
        await socket.send_str(
            json.dumps({"type": "media", "pad": "x" * (wall_talk.MAX_PANEL_TEXT + 1)})
        )
        self.assertEqual(await self.closed_with(socket), 1009)
        await self.until(self.engine.closed.is_set)

    async def test_the_panel_leaving_closes_the_engine_socket(self):
        socket = await self.open_talk()
        await self.next_json(socket)
        await socket.close()
        await self.until(self.engine.closed.is_set)

    async def test_the_engine_ending_closes_the_panel_socket(self):
        socket = await self.open_talk()
        await self.next_json(socket)
        await self.engine.sockets[0].close()
        self.assertEqual(await self.closed_with(socket), 1000)

    async def test_a_new_talk_replaces_the_old_one(self):
        first = await self.open_talk()
        await self.next_json(first)
        second = await self.open_talk()
        self.assertEqual(await self.closed_with(first), wall_talk.CLOSE_REPLACED)
        self.assertEqual((await self.next_json(second))["type"], "hello")
        await self.until(lambda: len(self.engine.sockets) == 2 and self.engine.sockets[0].closed)

    async def test_a_stopped_add_on_is_said_with_a_closed_code(self):
        await self.engine.server.close()
        socket = await self.open_talk()
        self.assertEqual(await self.closed_with(socket), wall_talk.CLOSE_UNAVAILABLE)


if __name__ == "__main__":
    unittest.main()
