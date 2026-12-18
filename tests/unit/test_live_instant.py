"""Instant Connect is an optional transport preparation, never a second conversation."""

import time
from unittest.mock import AsyncMock

import pytest

from gatekeeper.live_instant import LiveTickets

OFFER = "v=0\r\noffer"
ANSWER = "v=0\r\nanswer"
CONFIG = {"model": "gpt-live-1.2", "instructions": "test"}
OWNER = "a" * 64


async def test_ticket_has_one_owner_one_config_and_one_use(monkeypatch):
    tickets = LiveTickets()
    create = AsyncMock(return_value=(ANSWER, time.time() + 900))
    monkeypatch.setattr(tickets, "_create", create)
    result = await tickets.prepare("kitchen", OWNER, "test", CONFIG, OFFER)
    assert set(result) == {"token", "ttl_s"} and 0 < result["ttl_s"] <= 600
    args = ("kitchen", OWNER, "test", CONFIG, OFFER)
    token = result["token"]
    for i, bad in enumerate(("other", "b" * 64, "other", {"changed": True}, OFFER + "new")):
        assert tickets.take(token, *args[:i], bad, *args[i + 1 :]) is None
    assert tickets.take(token, *args) == ANSWER
    assert tickets.take(token, *args) is None
    with pytest.raises(ValueError):
        await tickets.prepare(*args)
    assert create.await_count == 1


async def test_tickets_expire_and_do_not_store_history_or_start_sessions(monkeypatch):
    tickets = LiveTickets()
    create = AsyncMock(return_value=(ANSWER, time.time() + 8))
    monkeypatch.setattr(tickets, "_create", create)
    with pytest.raises(ValueError):
        await tickets.prepare("room", OWNER, "test", dict(CONFIG, input=[{}]), OFFER)
    create.assert_not_awaited()
    with pytest.raises(ValueError):
        await tickets.prepare("room", OWNER, "test", CONFIG, OFFER)
    assert not tickets.pending


async def test_official_sdk_prepares_only_a_connection_without_audio(monkeypatch):
    import json

    import httpx
    from openai import AsyncOpenAI

    async def offline(request):
        assert request.url.path == "/v1/live/connections"
        assert json.loads(request.content) == {
            "session": CONFIG,
            "transport": {"type": "webrtc", "sdp": OFFER},
        }
        return httpx.Response(
            201,
            json={
                "id": "not-a-session",
                "expires_at": int(time.time()) + 600,
                "transport": {"type": "webrtc", "sdp": ANSWER},
            },
        )

    def factory(**kwargs):
        return AsyncOpenAI(
            **kwargs, http_client=httpx.AsyncClient(transport=httpx.MockTransport(offline))
        )

    monkeypatch.setattr("gatekeeper.openai_live.prepare_live_sdk", AsyncMock(return_value=factory))
    tickets = LiveTickets()
    args = ("room", OWNER, "test", CONFIG, OFFER)
    result = await tickets.prepare(*args)
    assert tickets.take(result["token"], *args) == ANSWER
