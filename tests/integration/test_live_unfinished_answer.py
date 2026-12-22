"""An answer that is cut short or fails is told, and the conversation goes on (chad-7)."""

import asyncio
from contextlib import asynccontextmanager

import pytest
from fakes.fake_attention import FakeAttention
from test_talk_webrtc import finish
from test_thin_live import until
from test_wall_talk import _wall_talk
from test_wall_talk import browser as browser
from unit.test_openai_live import call, created, delegated, envelope, terminal

from gatekeeper.talk import run_talk

pytestmark = pytest.mark.virtual_time


@asynccontextmanager
async def talk(wire):
    told = []

    async def append(**kwargs):
        told.append(kwargs["content"])
        await wire.sdk.incoming.put(
            {"type": "session.instructions.appended", "client_event_id": kwargs["event_id"]}
        )

    wire.sdk.session.instructions.append.side_effect = append
    session, link = _wall_talk(wire, attention=FakeAttention())
    task = asyncio.create_task(run_talk(wire, session, link))
    try:
        wire.send("wake", command_id="wall-1")
        await until(lambda: wire.result("wall-1") is not None)
        assert wire.result("wall-1")["status"] == "accepted"
        yield session, told
    finally:
        await finish(wire, task)


async def receive(wire, *events):
    for event in events:
        await wire.sdk.incoming.put(event)


def errors(wire):
    return [event for event in wire.outgoing if event["type"] == "error"]


async def test_a_too_long_answer_is_told_as_far_as_it_came_and_the_talk_stays_open(browser):
    cut = envelope(
        "response.output_item.done",
        "d1",
        item={
            "type": "message",
            "role": "assistant",
            "status": "incomplete",
            "content": [{"type": "output_text", "text": "Mandag: suppe. Tirsdag: pas"}],
        },
    )
    async with talk(browser) as (session, told):
        await receive(browser, delegated("d1"), created(), cut, terminal(status="incomplete"))
        await until(lambda: bool(told))
        assert "Mandag: suppe. Tirsdag: pas" in told[0] and "resten" in told[0]
        assert session._active and not errors(browser)
        # The next question is answered as usual.
        await receive(
            browser, delegated("d2"), created("r2", "d2"), terminal("r2", delegation="d2")
        )
        await until(lambda: not session.brain._responses)
        assert session._active and len(told) == 1


async def test_a_failed_answer_is_told_honestly_and_its_actions_are_never_sent(browser):
    async with talk(browser) as (session, told):
        await receive(browser, delegated("d1"), created(), call(), terminal(status="failed"))
        await until(lambda: bool(told))
        assert "ikke færdigt" in told[0] and "Påstå ikke" in told[0]
        assert session._active and not errors(browser)
        assert not session._tool_tasks and not session.brain._batches


async def test_an_answer_that_failed_for_lack_of_credit_ends_the_talk_with_that_reason(browser):
    event = terminal(status="failed")
    event["event"]["response"]["status_details"] = {"error": {"code": "insufficient_quota"}}
    async with talk(browser) as (session, told):
        await receive(browser, delegated("d1"), created(), event)
        await until(lambda: not session._active)
        assert errors(browser)[0]["code"] == "no_credit" and not told


async def test_the_talk_ends_when_the_connection_itself_is_gone(browser):
    async with talk(browser) as (session, _told):
        browser.sdk.session.instructions.append.side_effect = ConnectionError
        await receive(browser, delegated("d1"), created(), terminal(status="failed"))
        await until(lambda: not session._active)
        assert errors(browser)
