"""Chad on the wall starts, reads and stops the very timers PodView shows (chad-1)."""

import asyncio
import json
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from fakes.fake_attention import FakeAttention
from test_ha_timer_flow import _native_v2_adapter
from test_talk_webrtc import finish
from test_thin import FakeTools
from test_thin_live import until
from test_wall_talk import _wall_talk
from test_wall_talk import browser as browser
from unit.test_ha_timer_bridge import CoreTimers, TimerBridge
from unit.test_openai_live import call, created, delegated, terminal

from gatekeeper.execution_policy import ExecutionContext
from gatekeeper.ha_timers import WALL_TIMERS
from gatekeeper.live_instant import LiveTickets
from gatekeeper.talk import run_talk
from gatekeeper.tools import ToolRouter

ALL = {
    "podvoice_start_timer",
    "podvoice_timer_status",
    "podvoice_cancel_timer",
    "podvoice_adjust_timer",
}


@pytest.fixture
async def home():
    """The production router over HTTP against HA's real bridge: the wall's endpoint and a Voice PE."""
    async with _native_v2_adapter() as (*_, metadata, _):
        services = [{"domain": "podvoice", "services": metadata}]
    home = SimpleNamespace(manager=CoreTimers(), commands=[])

    def restart():
        home.bridge = TimerBridge(
            home.manager,
            {"talk": "wall-device", "kokken": "puck-device"},
            {
                "talk": {"kind": "talk", "identity": "talk"},
                "kokken": {"kind": "voice_pe", "identity": "02:00:00:00:00:01"},
            },
        )

    async def transport(request):
        args = json.loads(request.content)
        if "timer_status" in request.url.path:
            body = home.bridge.snapshot(args["endpoint"])
        else:
            home.commands.append(args)
            body = home.bridge.command(**args)
        return httpx.Response(200, json={"service_response": body})

    restart()
    async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
        home.tools = ToolRouter(None, client=client, supervisor_token="fixture")
        home.tools.timers.discover(services)
        home.tools.wall_timers.discover(services)
        home.restart = restart
        yield home


async def say(home, tool, call_id, **args):
    return await home.tools.dispatch(
        tool,
        args,
        timer_endpoint=WALL_TIMERS,
        completed_call_id=call_id,
        execution_context=ExecutionContext("wall-talk", "turn", "live"),
        execution_guard=lambda: True,
    )


async def test_chad_starts_reads_adjusts_and_stops_the_timer_podview_shows(home):
    await home.tools.prepare_wall_timers()
    assert {item["name"] for item in home.tools.timer_declarations(WALL_TIMERS)} == ALL
    made = await say(home, "podvoice_start_timer", "one", seconds=600, name="pasta")
    assert made["ok"]
    # The same endpoint, and so the same card, bell and controls, as a timer set by hand.
    shown = home.bridge.snapshot("talk")["timers"]
    assert [(row["id"], row["name"], row["seconds_left"]) for row in shown] == [
        (made["id"], "pasta", 600)
    ]
    assert home.bridge.snapshot("kokken")["timers"] == []
    status = await say(home, "podvoice_timer_status", "two")
    assert status["timers"][0]["seconds_left"] == 600
    longer = await say(
        home, "podvoice_adjust_timer", "three", timer_id=made["id"], delta_seconds=60
    )
    assert longer["ok"] and longer["seconds_left"] == 660
    assert (await say(home, "podvoice_cancel_timer", "four", timer_id=made["id"]))["ok"]
    assert home.bridge.snapshot("talk")["timers"] == []
    assert home.manager.starts == 1


async def test_one_alarm_podviews_bell_rings_and_chad_stops_it(home):
    await home.tools.prepare_wall_timers()
    made = await say(home, "podvoice_start_timer", "one", seconds=5)
    home.manager.finish(made["id"])
    # Chad himself never claims an alarm, however long it rings.
    await say(home, "podvoice_timer_status", "two")
    assert {command["action"] for command in home.commands} == {"start"}
    bell = home.bridge.command(
        endpoint="talk", epoch=home.bridge.epoch, request_id="bell", action="claim_alert",
        timer_id=made["id"], alert_id="a", sink_id="panel:ipad",
    )  # fmt: skip
    assert bell["ok"]
    stopped = await say(home, "podvoice_cancel_timer", "three", timer_id=made["id"])
    assert stopped["ok"] and stopped["state"] == "acknowledged"
    assert home.bridge.snapshot("talk")["finished"] == []  # PodView's bell goes with the row.


async def test_the_tool_list_is_the_same_whatever_timers_run_and_after_a_restart(home):
    def listed():
        return json.dumps(home.tools.timer_declarations(WALL_TIMERS), sort_keys=True)

    assert home.tools.timer_declarations(WALL_TIMERS) == []  # Never promised before HA confirms it.
    await home.tools.prepare_wall_timers()
    prepared = listed()
    made = await say(home, "podvoice_start_timer", "one", seconds=600)
    assert listed() == prepared
    home.manager.finish(made["id"])
    await say(home, "podvoice_cancel_timer", "two", timer_id=made["id"])
    assert listed() == prepared
    home.bridge.close()
    home.manager = CoreTimers()
    home.restart()  # Home Assistant restarted: a new epoch, and the first timer still just works.
    await home.tools.prepare_wall_timers()
    assert listed() == prepared
    assert (await say(home, "podvoice_start_timer", "one", seconds=60))["ok"]


async def test_a_home_without_the_walls_endpoint_offers_no_timers(home):
    home.bridge.devices.pop("talk")
    await home.tools.prepare_wall_timers()
    assert home.tools.timer_declarations(WALL_TIMERS) == []


class Router(FakeTools):
    """The wall's usual fake tools, with the production timer path."""

    def __init__(self, router):
        super().__init__()
        self.router, self.timers = router, router.timers
        self.timer_declarations = router.timer_declarations
        self.prepare_wall_timers = router.prepare_wall_timers

    async def dispatch(self, name, args, **kwargs):
        return await self.router.dispatch(name, args, **kwargs)

    def declaration_hashes(self, declarations):
        return {d["name"]: self.router._schema_sha256_for_declarations([d]) for d in declarations}


@pytest.mark.parametrize("prepared", [True, False])
async def test_set_a_timer_for_ten_minutes_from_the_wall(home, browser, monkeypatch, prepared):
    from gatekeeper import __main__ as main

    tools = Router(home.tools)
    monkeypatch.setattr("test_wall_talk.FakeTools", lambda: tools)
    tickets = LiveTickets()
    monkeypatch.setattr(tickets, "_create", AsyncMock(return_value=("v=0\r\nx", time.time() + 900)))
    offer, claim = "v=0\r\noffer", {}
    if prepared:
        await tools.prepare_wall_timers()
        config = main._wall_preparation(SimpleNamespace(), tools, "kokken")
        ticket = await tickets.prepare("kokken", "a" * 64, "test", config, offer)
        claim = {"instant_token": ticket["token"], "instant_owner": "a" * 64}
        # Someone sets a timer by hand between the preparation and the tap.
        home.bridge.command(
            endpoint="talk", epoch=home.bridge.epoch, request_id="tap", action="start", seconds=30
        )
    browser.offer_enabled = False
    session, link = _wall_talk(browser, attention=FakeAttention())
    session.live_brain.instant_wall = (tickets, "kokken")
    task = asyncio.create_task(run_talk(browser, session, link))
    try:
        browser.send("wake", command_id="tap", navigation=True)
        await until(lambda: any(x["type"] == "live_offer_request" for x in browser.outgoing))
        attempt = next(
            x["attempt_id"] for x in browser.outgoing if x["type"] == "live_offer_request"
        )
        browser.send("live_offer", attempt_id=attempt, microphone=True, sdp=offer, **claim)
        if prepared:  # The prepared answer is used, not thrown away.
            await until(lambda: any(x["type"] == "live_instant" for x in browser.outgoing))
            await browser.sdk.incoming.put(
                {"type": "session.started", "session": {"id": "session_live"}, "event_id": "evt"}
            )
            browser.send(
                "live_instant_started",
                attempt_id=attempt, provider_session_id="session_live", event_id="evt",
            )  # fmt: skip
        await until(lambda: browser.result("tap") is not None)
        assert browser.result("tap")["status"] == "accepted"
        assert browser.sdk.client.live.create.await_count == int(not prepared)
        before = len(home.bridge.snapshot("talk")["timers"])
        for event in (
            delegated("d1"),
            created(),
            call(name="podvoice_start_timer", arguments='{"seconds":600,"name":"pasta"}'),
            terminal(),
        ):
            await browser.sdk.incoming.put(event)
        await until(lambda: len(home.bridge.snapshot("talk")["timers"]) > before)
        row = home.bridge.snapshot("talk")["timers"][-1]
        assert (row["name"], row["seconds_left"]) == ("pasta", 600)
    finally:
        await finish(browser, task)
    assert len(home.bridge.snapshot("talk")["timers"]) == before + 1  # It outlives the talk.
