"""Voice PE wakes whatever Speakers says about the room's volume (server-1).

Real Thin, Heartbeat and AttentionClient against the released Speakers' admission rules;
the device and the speaker are simulated.
"""

import asyncio
import json
import uuid

import httpx
import pytest
from test_thin_live import build, until

from gatekeeper.heartbeat import Heartbeat
from gatekeeper.podconnect import AttentionClient

pytestmark = pytest.mark.virtual_time

ROOM = "kitchen"


class Speakers:
    """One room's attention, as released Speakers admits, renews, expires and refuses it."""

    def __init__(self):
        self.process = str(uuid.uuid4())
        self.revision = 0
        self.session = None
        self.deadline = 0.0
        self.restoring = None  # The released session whose volume is still coming back.
        self.slow_restore = False
        self.down = None
        self.releases = []

    def holder(self):
        if self.session is not None and asyncio.get_running_loop().time() >= self.deadline:
            self.session = None
        return self.session

    def snapshot(self):
        held = self.holder() is not None
        return {
            "contract": "native_attention_v1",
            "active": held,
            "outcome": "pending" if held or self.restoring else "released",
            "challenge": {"process": self.process, "revision": str(self.revision)},
        }

    async def __call__(self, request):
        if self.down == "refused":
            raise httpx.ConnectError("speakers restarting", request=request)
        if request.method == "GET":
            return httpx.Response(200, json={"rooms": {ROOM: self.snapshot()}})
        body = json.loads(request.content)
        current = {"process": self.process, "revision": str(self.revision)}
        if request.url.path.endswith("/release"):
            self.releases.append(body["session"])
            if (
                body["session"] not in (self.holder(), self.restoring)
                or body["expected"] != current
            ):
                return httpx.Response(409, text="attention owner stale")
            if self.slow_restore:
                self.restoring = body["session"]
            self.session = None
            return httpx.Response(200, json=self.snapshot())
        if body["begin"] and body["session"] != self.holder():
            if self.holder() or self.restoring or body["expected"] != current:
                return httpx.Response(409, text="attention owner stale or restoration pending")
            self.revision += 1
            self.session = body["session"]
        elif body["session"] != self.holder():
            return httpx.Response(409, text="attention owner stale or restoration pending")
        self.deadline = asyncio.get_running_loop().time() + body["ttl_ms"] / 1000
        return httpx.Response(200, json=self.snapshot())


@pytest.fixture
async def voice_pe():
    speakers = Speakers()
    async with httpx.AsyncClient(
        base_url="http://speakers", transport=httpx.MockTransport(speakers)
    ) as http:
        session, _, _, _, link = build()
        session.attention = AttentionClient("http://speakers", client=http)
        session.heartbeat = Heartbeat(session.attention, period_ms=500, jitter_ms=0)
        wall = Heartbeat(session.attention, period_ms=500, jitter_ms=0)
        await session.start()
        try:
            yield session, link, speakers, wall
        finally:
            speakers.down = None
            await wall.stop()
            await session.aclose()


async def test_voice_pe_wakes_again_after_sharing_the_room_with_the_wall(voice_pe):
    session, link, speakers, wall = voice_pe
    wall.start(ROOM, 15, 4000)
    await until(lambda: wall._admitted)
    await session.wake()
    await asyncio.sleep(1)
    assert session._active and speakers.session == wall.lease["session"]
    await session.stop(reason="user")
    # The wall still holds the music: Voice PE owes nothing and is ready at once.
    assert not session._teardown_incomplete and link.wake_readiness != "fault"
    assert speakers.releases == [] and speakers.session == wall.lease["session"]
    await session.wake()
    assert session._active


async def test_voice_pe_gets_the_duck_when_the_wall_lets_go_mid_conversation(voice_pe):
    session, _, speakers, wall = voice_pe
    wall.start(ROOM, 15, 4000)
    await until(lambda: wall._admitted)
    await session.wake()
    await asyncio.sleep(1)
    await wall.pause(ROOM)
    wall.start(ROOM, 15, 4000)  # A second wall talk moved the room on in between.
    await wall._beat_once(wall._target)
    await wall.pause(ROOM)
    await asyncio.sleep(6)  # The refused BEGIN backs off to at most five seconds.
    assert session.heartbeat._admitted
    assert speakers.session == session.heartbeat.lease["session"]


@pytest.mark.parametrize("when", ["before", "during"])
async def test_voice_pe_wakes_every_time_while_speakers_is_down(voice_pe, when):
    session, link, speakers, _ = voice_pe
    if when == "before":
        speakers.down = "refused"
    for _ in range(3):
        await session.wake()
        await asyncio.sleep(1)
        assert session._active
        speakers.down = "refused"
        await session.stop(reason="user")
        assert not session._teardown_incomplete and link.wake_readiness != "fault"
        await asyncio.sleep(0.5)


async def test_slow_restore_settles_in_the_background_while_voice_pe_talks(voice_pe):
    session, link, speakers, _ = voice_pe
    await session.wake()
    await until(lambda: session.heartbeat._admitted)
    first = session.heartbeat.lease["session"]
    speakers.slow_restore = True  # Speakers accepted the release but is still turning up.
    await session.stop(reason="user")
    assert speakers.restoring == first
    assert not session._teardown_incomplete and link.wake_readiness != "fault"
    await session.wake()
    await asyncio.sleep(1)
    assert session._active
    speakers.slow_restore, speakers.restoring = False, None
    await until(lambda: session.heartbeat._admitted)
    assert session.heartbeat.lease["session"] != first
    # The old conversation's restore only ever names its own lease, and stops when answered.
    assert set(speakers.releases) == {first}
    asked = len(speakers.releases)
    await asyncio.sleep(120)
    assert len(speakers.releases) <= asked + 1 and session.heartbeat._admitted
