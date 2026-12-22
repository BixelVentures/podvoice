"""The lamps of a room turn on together (server-4), and one slow call never holds up another room (server-5)."""

import asyncio
import json

import httpx
import pytest

from gatekeeper import constants as C
from gatekeeper.mcp_client import PROTOCOL_VERSION, HomeAssistantMCP
from gatekeeper.tools import ToolRouter

pytestmark = pytest.mark.virtual_time
LAMPS = [f"light.lampe_{number}" for number in range(8)]


class Home:
    """Home Assistant over HTTP: 150 ms per lamp, and a search that takes as long as it is told to."""

    def __init__(self):
        self.commands, self.now, self.most = [], 0, 0
        self.lamp_s, self.search_s = 0.15, 0.0
        self.read_timeout = False
        self.lists = 0

    async def handle(self, request):
        path = request.url.path
        if path.endswith("/services"):
            return httpx.Response(200, json=[])
        if path.endswith("/states"):
            rows = [{"entity_id": lamp, "state": "off", "attributes": {}} for lamp in LAMPS]
            return httpx.Response(200, json=rows)
        if path.endswith("/template"):
            return httpx.Response(200, json=LAMPS)
        body = json.loads(request.content)
        method = body["method"]
        if method == "notifications/initialized":
            return httpx.Response(202)
        if method == "initialize":
            result = {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "synthetic-ha", "version": "1"},
            }
        elif method == "tools/list":
            self.lists += 1
            names = ("HassTurnOn", "GetLiveContext", "google_web_sogning")
            schema = {"type": "object"}
            result = {
                "tools": [{"name": n, "description": n, "inputSchema": schema} for n in names]
            }
        else:
            name = body["params"]["name"]
            if name == "HassTurnOn":
                self.commands.append(body["params"]["arguments"]["name"])
                self.now += 1
                self.most = max(self.most, self.now)
                await asyncio.sleep(self.lamp_s)
                self.now -= 1
            elif name == "google_web_sogning":
                await asyncio.sleep(self.search_s)
                if self.read_timeout:
                    raise httpx.ReadTimeout("no answer yet", request=request)
            result = {"content": [{"type": "text", "text": "ok"}]}
        return httpx.Response(200, json={"jsonrpc": "2.0", "id": body["id"], "result": result})


@pytest.fixture
async def home():
    home = Home()
    async with httpx.AsyncClient(transport=httpx.MockTransport(home.handle)) as client:
        mcp = HomeAssistantMCP("http://synthetic-ha/api/mcp/assist", "test", client)
        home.router = ToolRouter(mcp, supervisor_token="test", client=client)
        await home.router.start()
        assert {"HassTurnOn", "google_web_sogning"} <= home.names()
        yield home


Home.names = lambda self: {item["name"] for item in self.router.declarations()}
ROOM = {"area": "Stuen", "domain": ["light"]}


async def timed(coroutine):
    started = asyncio.get_running_loop().time()
    return await coroutine, asyncio.get_running_loop().time() - started


async def test_the_lamps_of_a_room_turn_on_together_each_with_one_command(home):
    result, took = await timed(home.router.dispatch("HassTurnOn", ROOM))
    assert result["ok"] and len(result["data"]["results"]) == 8
    assert sorted(home.commands) == LAMPS  # One each, nothing twice.
    assert home.most == 4
    assert took < 0.4, "eight lamps at 150 ms each came on one after the other"


async def test_lamps_past_the_deadline_are_told_apart_and_nothing_is_sent_again(home):
    home.lamp_s = 60
    result, took = await timed(home.router.dispatch("HassTurnOn", ROOM))
    assert took == pytest.approx(C.TOOL_TIMEOUT_S, abs=0.5)
    kinds = [item["result"]["error_kind"] for item in result["data"]["results"]]
    assert kinds == ["timeout"] * 4 + ["not_sent"] * 4
    await asyncio.sleep(30)
    assert home.commands == LAMPS[:4]


async def test_a_slow_search_in_one_room_does_not_delay_the_light_in_another(home):
    home.search_s = 6
    search = asyncio.create_task(home.router.dispatch("google_web_sogning", {"query": "vejret"}))
    await asyncio.sleep(0.1)
    # Even with a refresh of the function list waiting for the search to end.
    refresh = asyncio.create_task(home.router._refresh(force=True))
    await asyncio.sleep(0)
    result, took = await timed(home.router.dispatch("HassTurnOn", {"name": LAMPS[0]}))
    assert result["ok"] and took < 0.5
    assert home.lists == 1, "the function list was replaced in the middle of a call"
    assert (await search)["ok"]
    await refresh
    assert home.lists == 2


@pytest.mark.parametrize("read_timeout", [False, True])
async def test_a_call_that_never_answers_leaves_the_functions_for_everyone_else(home, read_timeout):
    home.search_s, home.read_timeout = (8 if read_timeout else 60), read_timeout
    before = home.names()
    assert (await home.router.dispatch("google_web_sogning", {"query": "vejret"}))["ok"] is False
    assert home.names() == before, "one slow call took every function away"
    assert (await home.router.dispatch("HassTurnOn", {"name": LAMPS[0]}))["ok"]
    # Home Assistant itself is asked soon, and answers for the whole list.
    assert home.router._recovery_wakeup.is_set() and home.router.next_probe_delay() <= 1
    assert await home.router.probe()
    assert home.router.discovery_status()["retry_attempt"] == 0
