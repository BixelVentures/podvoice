"""Chad could not start: the wall hears why, in words the user can act on (chad-6)."""

import asyncio
from types import SimpleNamespace

import httpx
import openai
import pytest
from aiohttp.test_utils import TestClient, TestServer
from fakes.fake_attention import FakeAttention
from test_talk_webrtc import finish
from test_thin_live import until
from test_wall_talk import ROOMS, _wall_talk
from test_wall_talk import browser as browser

from gatekeeper import constants as C
from gatekeeper.hub import StatusHub
from gatekeeper.talk import run_talk
from gatekeeper.thin import _provider_failure
from gatekeeper.web import create_app

REQUEST = httpx.Request("POST", "https://provider.invalid/v1/live")


def refused(kind, status, code):
    body = {"message": "private provider text", "code": code}
    return kind(
        f"Error code: {status}", response=httpx.Response(status, request=REQUEST), body=body
    )


NO_CREDIT = refused(openai.RateLimitError, 429, "insufficient_quota")
BAD_KEY = refused(openai.AuthenticationError, 401, "invalid_api_key")
SERVER_DOWN = refused(openai.InternalServerError, 503, None)
UNREACHABLE = openai.APIConnectionError(request=REQUEST)
TOO_MANY = refused(openai.RateLimitError, 429, "rate_limit_exceeded")


@pytest.mark.virtual_time
@pytest.mark.parametrize(
    ("error", "code", "text"),
    [
        (NO_CREDIT, "no_credit", "Saldoen hos OpenAI er brugt."),
        (BAD_KEY, "invalid_key", "Nøglen til OpenAI blev afvist. Ret den i PodVoice."),
        (SERVER_DOWN, "provider_down", "Taletjenesten er nede lige nu. Prøv om lidt."),
        (UNREACHABLE, "provider_down", "Taletjenesten er nede lige nu. Prøv om lidt."),
        (TimeoutError(), "provider_down", "Taletjenesten er nede lige nu. Prøv om lidt."),
    ],
)
async def test_the_wall_hears_why_the_provider_refused_before_the_talk_is_called_off(
    browser, error, code, text
):
    browser.sdk.client.live.create.side_effect = error
    session, link = _wall_talk(browser, attention=FakeAttention())
    task = asyncio.create_task(run_talk(browser, session, link))
    try:
        browser.send("wake", command_id="wall-1")
        await until(lambda: browser.result("wall-1") is not None)
        kinds = [event["type"] for event in browser.outgoing]
        said = next(event for event in browser.outgoing if event["type"] == "error")
        assert (said["code"], said["error"]) == (code, text)
        assert "private provider text" not in str(browser.outgoing)
        # PodView leaves the talk at the first refusal it gets: the reason must be that one.
        assert kinds.index("error") < kinds.index("command_result")
    finally:
        await finish(browser, task)


async def test_a_home_without_a_key_is_told_to_add_it():
    from gatekeeper import __main__ as main

    def make(send_json, send_bytes, model=None, voice=None, room=None):
        return main._make_talk_session(
            SimpleNamespace(openai_api_key=""), send_json, send_bytes, room=room,
            sessions=ROOMS, attention=FakeAttention(), tools=None, reply_token="",
            read_live_alpha=lambda: True, live_audio=None, audio_trace=None, history=None,
            speech=None, reply_bus=None, usage=None,
        )  # fmt: skip

    app = create_app(StatusHub(), dict(ROOMS), make_talk=make)
    async with TestClient(TestServer(app)) as client:
        ws = await client.ws_connect("/api/talk?room=kokken")
        message = await ws.receive_json()
        assert message["code"] == "missing_key"
        assert message["error"] == "Nøglen til OpenAI mangler. Tilføj den i PodVoice."


def test_a_busy_provider_is_not_called_down_and_an_unknown_fault_is_not_given_a_cause():
    assert _provider_failure(TOO_MANY)[0] == "capacity"
    assert _provider_failure(ConnectionError("live_socket_without_finalization"))[0] == "connection"
    # A Voice PE says the matching line it already has in its cache.
    assert C.ERROR_PHRASES["credit"] == C.ERROR_PHRASES["key"] == C.FALLBACK_ACCOUNT


@pytest.mark.virtual_time
async def test_credit_that_runs_out_during_a_talk_is_named(browser):
    session, link = _wall_talk(browser, attention=FakeAttention())
    task = asyncio.create_task(run_talk(browser, session, link))
    try:
        browser.send("wake", command_id="wall-1")
        await until(lambda: browser.result("wall-1") is not None)
        await browser.sdk.incoming.put(
            {"type": "error", "event_id": "e", "error": {"code": "insufficient_quota"}}
        )
        await until(lambda: any(event["type"] == "error" for event in browser.outgoing))
        said = next(event for event in browser.outgoing if event["type"] == "error")
        assert said["code"] == "no_credit"
    finally:
        await finish(browser, task)
