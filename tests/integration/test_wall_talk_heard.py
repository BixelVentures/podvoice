"""The wall talk's end: nobody is cut off mid-sentence, and a muted microphone is a pause (chad-4, chad-5)."""

import asyncio
from contextlib import asynccontextmanager

import pytest
from fakes.fake_attention import FakeAttention
from test_talk_webrtc import finish
from test_thin_live import until
from test_wall_talk import _wall_talk
from test_wall_talk import browser as browser

from gatekeeper.openai_live import LiveTranscript
from gatekeeper.talk import run_talk

pytestmark = pytest.mark.virtual_time
WINDOW = 4.0  # The wall's follow-up window after an answer.
SPEECH, ROOM_NOISE = 1e-2, 1e-6  # Mean power: about -20 and -60 dBFS.
FAINT_MUSIC = 5e-5  # About -43 dBFS: a HomePod at 6 % across the room.


class Wall:
    def __init__(self, wire, session, link):
        self.wire, self.session, self.link = wire, session, link
        self.seq, self.energy = 0, 0.0
        self.loop = asyncio.get_running_loop()
        self.answered = self.loop.time()

    async def hear(self, seconds, power):
        """What wall-talk.ts reports four times a second from the open microphone."""
        handshake = self.link._live_handshake
        for _ in range(round(seconds * 4)):
            if not self.session._active:
                return
            self.seq += 1
            self.energy += power * 0.25
            self.wire.send(
                "live_activity",
                attempt_id=handshake.attempt_id,
                provider_session_id=handshake.provider_session_id,
                generation=handshake.generation,
                observation_seq=self.seq,
                browser_monotonic_ms=self.seq * 250,
                input={
                    "status": "observed",
                    "stats_timestamp_ms": self.seq * 250,
                    "total_audio_energy": self.energy,
                    "total_samples_duration": self.seq * 0.25,
                    "source_generation": 1,
                    "audio_level": None,
                },
                output={"status": "unknown"},
                render={"status": "unknown"},
            )
            await asyncio.sleep(0.25)

    async def words(self, seconds, power):
        """One recognised word a second, at the given sound level."""
        for _ in range(seconds):
            if not self.session._active:
                return
            generation = self.session.brain._connection_generation
            await self.session._on_live_event(
                LiveTranscript("input", "la", self.seq * 250, self.seq * 250 + 200, generation)
            )
            await self.hear(1, power)

    async def closed_after(self):
        await until(lambda: not self.session._active)
        return self.loop.time() - self.answered


@asynccontextmanager
async def answered(wire):
    """A wall talk whose answer has just ended."""
    session, link = _wall_talk(wire, attention=FakeAttention())
    task = asyncio.create_task(run_talk(wire, session, link))
    try:
        wire.send("wake", command_id="wall-1")
        await until(lambda: wire.result("wall-1") is not None)
        session._live_output_tail = "Det er solskin i morgen."
        yield Wall(wire, session, link)
    finally:
        await finish(wire, task)


async def test_a_question_begun_just_before_the_end_is_heard_out(browser):
    async with answered(browser) as wall:
        await wall.hear(3.2, ROOM_NOISE)
        await wall.hear(2.5, SPEECH)  # No word has come back from the provider yet.
        assert wall.session._active, "Chad closed while someone was speaking to him"
        wall.session._live_last_turn_at = wall.loop.time()  # The first words arrive.
        await wall.hear(3.5, ROOM_NOISE)
        assert wall.session._active


async def test_a_quiet_room_still_ends_after_the_short_window(browser):
    async with answered(browser) as wall:
        await wall.hear(6, ROOM_NOISE)
        assert WINDOW - 0.1 <= await wall.closed_after() <= WINDOW + 0.6


async def test_a_loud_fan_or_music_never_holds_the_talk_open(browser):
    async with answered(browser) as wall:
        await wall.hear(30, SPEECH)
        assert await wall.closed_after() <= WINDOW + 5.6


async def test_a_muted_microphone_pauses_the_talk_for_a_minute(browser):
    async with answered(browser) as wall:
        await asyncio.sleep(2)
        browser.send("mic_muted", muted=True)
        await asyncio.sleep(55)
        assert wall.session._active, "mute promised a pause but ended the talk"
        browser.send("mic_muted", muted=True)  # A repeat never extends it.
        assert 61 <= await wall.closed_after() <= 63


async def test_unmuting_gives_the_whole_window_to_speak_in(browser):
    async with answered(browser) as wall:
        browser.send("mic_muted", muted=True)
        await asyncio.sleep(30)
        browser.send("mic_muted", muted=False)
        await asyncio.sleep(WINDOW - 0.5)
        assert wall.session._active
        assert 33.5 <= await wall.closed_after() <= 35


@pytest.mark.parametrize("power", [FAINT_MUSIC, SPEECH])
async def test_music_behind_the_talk_does_not_hold_it_open(browser, power):
    """Owner, 22 Dec 2026: music plays at 6 % during a talk. The louder case is one beside the wall."""
    async with answered(browser) as wall:
        await wall.hear(30, power)
        assert await wall.closed_after() <= WINDOW + (0.6 if power is FAINT_MUSIC else 5.6)


async def test_song_words_heard_faintly_end_like_a_television_beside_the_puck(browser):
    async with answered(browser) as wall:
        await wall.words(90, FAINT_MUSIC)
        assert await wall.closed_after() <= 30 + WINDOW + 1.5


async def test_a_quiet_voice_still_has_time_and_a_clear_one_is_never_cut(browser):
    async with answered(browser) as wall:
        await wall.words(20, FAINT_MUSIC)  # Speaking softly, far from the wall.
        assert wall.session._active
        await wall.words(60, SPEECH)
        assert wall.session._active


async def test_a_slow_start_never_eats_the_time_to_ask_in(browser):
    """»Tal nu« after a slow connection still gives the whole first window."""
    session, link = _wall_talk(browser, attention=FakeAttention())
    browser.started_enabled = False
    task = asyncio.create_task(run_talk(browser, session, link))
    try:
        browser.send("wake", command_id="wall-1")
        await until(lambda: any(event["type"] == "live_answer" for event in browser.outgoing))
        await asyncio.sleep(6)
        browser.primary_started(
            next(event for event in browser.outgoing if event["type"] == "live_answer")
        )
        await until(lambda: browser.result("wall-1") is not None)
        assert browser.result("wall-1")["status"] == "accepted"
        wall = Wall(browser, session, link)
        assert await wall.closed_after() >= 7.9
    finally:
        await finish(browser, task)
