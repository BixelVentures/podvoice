"""Whole conversations with Chad on the wall, from the long press to the next one (chad-13).

The production builder, the real Live adapter, the real function router and the real attention client,
against a fake browser, provider, Home Assistant and Speakers. Every word and answer arrives as the
provider sends it; nothing is set on the engine from outside. Not proof of the real provider or of sound.
"""

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from test_live_unfinished_answer import errors
from test_rooms_side_by_side import LAMPS
from test_rooms_side_by_side import home as home
from test_talk_webrtc import BrowserWire, finish
from test_thin_live import until
from test_thin_wake_without_ducking import ROOM, Speakers
from unit.test_openai_live import call, created, delegated, terminal

from gatekeeper import __main__ as main_mod
from gatekeeper.live_audio import LiveAudioStreams
from gatekeeper.podconnect import AttentionClient
from gatekeeper.prompt import SYSTEM_PROMPT_DA
from gatekeeper.reply import ReplyBus
from gatekeeper.talk import run_talk

pytestmark = pytest.mark.virtual_time
QUIET, SPEECH, SONG = 1e-8, 1e-2, 5e-5  # Mean power at the wall's microphone, or of his voice.
CONFIG = SimpleNamespace(
    openai_api_key="sk-test",
    heartbeat_ms=500,
    duck_level=6,
    idle_timeout_s=8.0,
    max_session_min=10,
    system_prompt=SYSTEM_PROMPT_DA,
    settings_path=Path("/nonexistent/settings.json"),
)
WINDOW = 4.0  # The wall's follow-up time after an answer.


class Chad:
    """One wall talk: a page of its own and an engine of its own, as each long press gives."""

    def __init__(self, room):
        self.wire = BrowserWire()
        self.session, self.link = main_mod._make_talk_session(
            CONFIG,
            self.wire.send_json,
            self.wire.send_bytes,
            room=ROOM,
            sessions={ROOM: room.owner},
            attention=room.attention,
            tools=room.router,
            reply_token="",
            read_live_alpha=lambda: True,
            live_audio=LiveAudioStreams(),
            audio_trace=None,
            history=None,
            speech=None,
            reply_bus=ReplyBus(),
            usage=None,
        )
        self.session.live_brain.client_factory = self.wire.sdk.factory
        self.loop = asyncio.get_running_loop()
        self.mic, self.voice = QUIET, 0.0
        self.turn, self.spoken_ms = 0, 0

    async def __aenter__(self):
        self.task = asyncio.create_task(run_talk(self.wire, self.session, self.link))
        self.wire.send("wake", command_id="wake")
        await until(lambda: self.wire.result("wake") is not None)
        assert self.wire.result("wake")["status"] == "accepted"
        self.reports = asyncio.create_task(self._report())
        return self

    async def __aexit__(self, *_):
        self.reports.cancel()
        await finish(self.wire, self.task)

    @property
    def open(self):
        return self.session._active

    async def _report(self):
        """What wall-talk.ts measures four times a second: the open microphone and his voice."""
        heard = said = 0.0
        for seq in range(1, 10**6):
            heard, said = heard + self.mic * 0.25, said + self.voice * 0.25
            if (peer := self.link._live_handshake) is None:
                return
            rows = {
                name: {
                    "status": "observed",
                    "stats_timestamp_ms": seq * 250,
                    "total_audio_energy": energy,
                    "total_samples_duration": seq * 0.25,
                    "source_generation": 1,
                    "audio_level": None,
                }
                for name, energy in (("input", heard), ("output", said))
            }
            self.wire.send(
                "live_activity",
                attempt_id=peer.attempt_id,
                provider_session_id=peer.provider_session_id,
                generation=peer.generation,
                observation_seq=seq,
                browser_monotonic_ms=seq * 250,
                render={"status": "unknown"},
                **rows,
            )
            await asyncio.sleep(0.25)

    async def provider(self, *events):
        for event in events:
            await self.wire.sdk.incoming.put(event)

    async def words(self, direction, text, power):
        for word in text.split():
            start, self.spoken_ms = self.spoken_ms, self.spoken_ms + 400
            setattr(self, "mic" if direction == "input" else "voice", power)
            await asyncio.sleep(0.4)
            await self.provider(
                {
                    "type": f"session.{direction}_transcript.delta",
                    "delta": f" {word}",
                    "start_ms": start,
                    "end_ms": self.spoken_ms,
                }
            )
        self.mic, self.voice = QUIET, 0.0

    async def ask(self, text, power=SPEECH):
        """Speak to him; he hands the question to the model behind him."""
        await self.words("input", text, power)
        self.turn += 1
        self.work = f"d{self.turn}"
        await self.provider(delegated(self.work, self.spoken_ms))

    async def uses(self, name, arguments, step="a"):
        """The model behind him asks for a function."""
        response = f"{self.work}-{step}"
        await self.provider(
            created(response, self.work),
            call(f"call-{response}", name, json.dumps(arguments), self.work),
            terminal(response, delegation=self.work),
        )

    @property
    def results(self):
        sent = self.wire.sdk.response.item.create.await_args_list
        return [json.loads(row.kwargs["item"]["output"]) for row in sent]

    async def result(self, number):
        await until(lambda: len(self.results) >= number)
        await until(lambda: self.wire.sdk.response.create.await_count >= number)
        return self.results[number - 1]

    @property
    def told(self):
        """What PodVoice itself told him to say."""
        rows = self.wire.sdk.session.instructions.append.await_args_list
        return [row.kwargs["content"] for row in rows]

    async def answers(self, text, step="b"):
        response = f"{self.work}-{step}"
        await self.provider(created(response, self.work), terminal(response, delegation=self.work))
        await self.words("output", text, SPEECH)

    async def ended(self):
        """Seconds from now until he ends the talk himself, everything put away."""
        started = self.loop.time()
        async with asyncio.timeout(900):
            while self.open:  # noqa: ASYNC110 - the engine owns the end
                await asyncio.sleep(0.05)
        took = self.loop.time() - started
        await until(lambda: not self.session._teardown_incomplete)
        assert self.link._live_handshake is None and not self.session._tool_tasks
        return took


class Room:
    def __init__(self, router, speakers, attention):
        self.router, self.speakers, self.attention = router, speakers, attention
        self.owner = object()

    def press(self):
        return Chad(self)

    @property
    def ducked(self):
        return self.speakers.holder() is not None


@pytest.fixture
async def room(home):
    speakers = Speakers()
    async with httpx.AsyncClient(
        base_url="http://speakers", transport=httpx.MockTransport(speakers)
    ) as http:
        yield Room(home.router, speakers, AttentionClient("http://speakers", client=http))


async def light_and_weather(room, home, chad):
    """Two questions, each with a function: a lamp, and a search that takes six seconds."""
    await until(lambda: room.ducked)
    before = len(home.commands)
    await chad.ask("Tænd lampen i køkkenet")
    await chad.uses("HassTurnOn", {"name": LAMPS[0]})
    assert (await chad.result(1))["ok"]
    await chad.answers("Lampen er tændt")
    assert chad.open and room.ducked
    home.search_s = 6
    await chad.ask("Og hvordan bliver vejret i morgen")
    await chad.uses("google_web_sogning", {"query": "vejret i morgen"})
    assert (await chad.result(2))["ok"]
    assert chad.open and room.ducked, "the talk ended while a function was still working"
    await chad.answers("Det bliver solskin hele dagen")
    assert home.commands[before:] == [LAMPS[0]]


async def test_a_whole_conversation_and_the_next_one_right_after(room, home):
    async with room.press() as first:
        await light_and_weather(room, home, first)
        assert WINDOW - 0.5 <= await first.ended() <= WINDOW + 0.5
        assert not room.ducked and not errors(first.wire) and not first.told
        async with room.press() as second:  # The first page is still there.
            await light_and_weather(room, home, second)
            assert not first.open and len(first.results) == 2
            await second.ended()
            assert not room.ducked and not errors(second.wire)


async def test_a_talk_stopped_in_the_middle_gives_the_next_one_its_music_and_voice(room, home):
    """Stopped with a function still working; the wall starts the next talk at the stop's receipt."""
    home.search_s = 6
    async with room.press() as first:
        await until(lambda: room.ducked)
        await first.ask("Hvordan bliver vejret i morgen")
        await first.uses("google_web_sogning", {"query": "vejret i morgen"})
        await asyncio.sleep(1)
        first.wire.send("stop", command_id="stop")
        await until(lambda: first.wire.result("stop") is not None)
        assert first.wire.result("stop")["status"] == "accepted" and not first.open
        async with room.press() as second:
            await light_and_weather(room, home, second)
            assert not first.results, "the stopped talk still answered"
            await second.ended()
            assert not room.ducked and not errors(first.wire) + errors(second.wire)


async def test_a_question_the_provider_never_takes_up_ends_honestly_and_the_next_talk_works(
    room, home
):
    async with room.press() as chad:
        await until(lambda: room.ducked)
        await chad.ask("Hvordan bliver vejret i morgen")
        assert await chad.ended() <= 16
        assert len(errors(chad.wire)) == 1 and not room.ducked
    async with room.press() as chad:
        await light_and_weather(room, home, chad)


async def test_a_song_behind_a_whole_talk_does_not_hold_it_open(room):
    """Words from a song in the room arrive as the provider sends them (owner, 22 Dec 2026)."""
    async with room.press() as chad:
        await until(lambda: room.ducked)
        await chad.ask("Hvordan bliver vejret i morgen")
        await chad.answers("Det bliver solskin")
        song = asyncio.create_task(chad.words("input", "la " * 400, SONG))
        assert await chad.ended() <= 30 + WINDOW + 1.5
        assert not room.ducked
        song.cancel()


async def test_a_slow_answer_is_waited_for(room):
    """The function is done, but the provider is slow to take up its result."""
    async with room.press() as chad:
        await until(lambda: room.ducked)
        await chad.ask("Hvordan bliver vejret i morgen")
        await chad.uses("google_web_sogning", {"query": "vejret i morgen"})
        await chad.result(1)
        await asyncio.sleep(20)
        assert chad.open and room.ducked, "the talk ended with the answer still on its way"
        await chad.answers("Det bliver solskin")
        assert await chad.ended() <= WINDOW + 0.5


async def test_a_lost_answer_is_told_and_the_talk_goes_on(room, home):
    async with room.press() as chad:
        await until(lambda: room.ducked)
        await chad.ask("Hvordan bliver vejret i morgen")
        await chad.provider(created("lost", chad.work))
        gone = chad.work
        await asyncio.sleep(20)
        assert chad.open and not chad.told
        # A question asked meanwhile waits behind it, but is not lost with it.
        await chad.ask("Tænd lampen")
        await chad.uses("HassTurnOn", {"name": LAMPS[0]})
        assert (await chad.result(1))["ok"]
        await chad.answers("Lampen er tændt")
        assert ["ikke færdigt" in told for told in chad.told] == [True]
        await chad.provider(terminal("lost", delegation=gone))  # It turns up after all.
        await chad.ended()
        assert home.commands == [LAMPS[0]] and not errors(chad.wire) and not room.ducked


@pytest.mark.parametrize("after_a_function", [False, True])
async def test_a_talk_whose_last_answer_is_lost_still_ends(room, home, after_a_function):
    async with room.press() as chad:
        await until(lambda: room.ducked)
        await chad.ask("Hvordan bliver vejret i morgen")
        if after_a_function:
            await chad.uses("google_web_sogning", {"query": "vejret i morgen"})
        else:
            await chad.provider(created("lost", chad.work))
        await asyncio.sleep(31)
        assert chad.open and chad.told
        # It turns up after all: what it asks for now is not done.
        await chad.uses("HassTurnOn", {"name": LAMPS[0]}, "late")
        assert await chad.ended() <= 14, "the music stayed down until the longest talk"
        assert not home.commands
        assert len(chad.told) == 1 and not errors(chad.wire) and not room.ducked
