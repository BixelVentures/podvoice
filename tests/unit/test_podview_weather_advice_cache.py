"""The AI weather advice's cache rules (podview_weather_advice_cache.py), one test per rule, and the HTTP answer
that serves the cached text at once (owner 30 Nov: »husk cache for ai vejr besked … med best practice regler«)."""

import asyncio
import copy
import json
from datetime import UTC, datetime
from types import SimpleNamespace

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from gatekeeper import podview_weather, podview_weather_brief
from gatekeeper.podview import BRIDGE
from gatekeeper.podview_weather_advice import WeatherAdviceOwner
from gatekeeper.podview_weather_advice_cache import (
    MAX_CALLS_PER_DAY,
    WeatherAdviceCache,
    bucket,
    day_part,
)
from gatekeeper.podview_weather_advice_http import weather_advice_http

POST = {"X-PodView-Request": "1"}
# 30 Nov 2026 14:00 in Copenhagen (UTC+1): the day part »dag« (10-17).
AFTERNOON = datetime(2026, 11, 30, 13, 0, tzinfo=UTC).timestamp()


def stamp(seconds):
    return datetime.fromtimestamp(seconds, UTC).isoformat()


def weather(now, *, temperature=5, condition="cloudy", rain=0.0, wind=4, place="Mårslet"):
    return {
        "status": "observed",
        "data": {
            "source": "Met.no",
            "location": place,
            "retrievedAt": stamp(now - 1),
            "stateUpdatedAt": stamp(now - 2),
            "units": {"temperature": "°C", "precipitation": "mm", "windSpeed": "m/s"},
            "current": {"temperature": temperature, "condition": condition},
            "forecastType": "hourly",
            "forecast": [
                {
                    "datetime": stamp(now + 3600 * hour),
                    "temperature": temperature,
                    "condition": condition,
                    "precipitation": rain,
                    "wind_speed": wind,
                }
                for hour in (1, 2, 3)
            ],
            "observationScope": {"entityId": "weather.home", "ownerEpoch": "a" * 64},
        },
    }


class Clock:
    def __init__(self, now):
        self.now = now

    def __call__(self):
        return self.now


def test_day_parts_follow_copenhagen_time():
    assert day_part(datetime(2026, 11, 30, 4, 0, tzinfo=UTC).timestamp())[1] == "nat"
    assert day_part(datetime(2026, 11, 30, 6, 0, tzinfo=UTC).timestamp())[1] == "morgen"
    day, part, until = day_part(AFTERNOON)
    assert (day, part) == ("2026-11-30", "dag")
    assert until == datetime(2026, 11, 30, 16, 0, tzinfo=UTC).timestamp()
    evening = day_part(datetime(2026, 11, 30, 20, 0, tzinfo=UTC).timestamp())
    assert (
        evening[1] == "aften"
        and evening[2] == datetime(2026, 11, 30, 23, 0, tzinfo=UTC).timestamp()
    )


def test_the_bucket_is_precipitation_warning_and_temperature():
    dry = bucket(weather(AFTERNOON), AFTERNOON)
    assert dry is not None
    assert (dry["place"], dry["part"], dry["wet"], dry["warning"], dry["temperature"]) == (
        "Mårslet",
        "dag",
        False,
        False,
        5,
    )
    assert bucket(weather(AFTERNOON, rain=0.4), AFTERNOON)["wet"] is True
    assert bucket(weather(AFTERNOON, condition="rainy"), AFTERNOON)["wet"] is True
    assert bucket(weather(AFTERNOON, wind=16), AFTERNOON)["warning"] is True
    assert bucket(weather(AFTERNOON, condition="lightning"), AFTERNOON)["warning"] is True
    fahrenheit = weather(AFTERNOON, temperature=41)
    fahrenheit["data"]["units"]["temperature"] = "°F"
    assert bucket(fahrenheit, AFTERNOON)["temperature"] == 5
    assert bucket({"status": "observed", "data": {}}, AFTERNOON) is None


def test_one_text_per_bucket_and_new_only_when_the_bucket_moves():
    clock = Clock(AFTERNOON)
    cache = WeatherAdviceCache(None, clock=clock)
    first = bucket(weather(AFTERNOON), AFTERNOON)
    cache.started("a" * 32, first)
    cache.ready("a" * 32, "Tag en trøje med.")
    # A new forecast in the same bucket (2 °C warmer, still dry, no warning) reuses the text.
    assert cache.lookup(bucket(weather(AFTERNOON + 600, temperature=7), AFTERNOON + 600))[
        "summary"
    ] == ("Tag en trøje med.")
    # 3 °C or more, precipitation, a warning or the next day part each ask for a new one.
    assert cache.lookup(bucket(weather(AFTERNOON, temperature=8), AFTERNOON)) is None
    assert cache.lookup(bucket(weather(AFTERNOON, temperature=2), AFTERNOON)) is None
    assert cache.lookup(bucket(weather(AFTERNOON, rain=1.0), AFTERNOON)) is None
    assert cache.lookup(bucket(weather(AFTERNOON, wind=18), AFTERNOON)) is None
    evening = AFTERNOON + 4 * 3600
    assert cache.lookup(bucket(weather(evening), evening)) is None
    assert cache.lookup(bucket(weather(AFTERNOON, place="Aarhus"), AFTERNOON)) is None


def test_the_day_has_a_hard_cap_of_model_calls():
    clock = Clock(AFTERNOON)
    cache = WeatherAdviceCache(None, clock=clock)
    wanted = bucket(weather(AFTERNOON), AFTERNOON)
    for index in range(MAX_CALLS_PER_DAY):
        assert cache.may_call()
        cache.started(f"{index:032x}", wanted)
    assert MAX_CALLS_PER_DAY == 12
    assert not cache.may_call()
    clock.now = AFTERNOON + 24 * 3600
    assert cache.may_call(), "a new Copenhagen day starts a new count"


def test_a_restart_reads_the_texts_and_the_count(tmp_path):
    path = tmp_path / "podview-weather-advice-cache.json"
    clock = Clock(AFTERNOON)

    async def write():
        cache = WeatherAdviceCache(path, clock=clock)
        wanted = bucket(weather(AFTERNOON), AFTERNOON)
        cache.started("b" * 32, wanted)
        cache.ready("b" * 32, "Paraplyen kan blive hjemme.")
        await cache.flush()

    asyncio.run(write())
    stored = json.loads(path.read_text(encoding="utf-8"))
    assert stored["calls"] == {"day": "2026-11-30", "count": 1}
    again = WeatherAdviceCache(path, clock=clock)
    assert (
        again.lookup(bucket(weather(AFTERNOON), AFTERNOON))["summary"]
        == "Paraplyen kan blive hjemme."
    )
    assert again.calls["count"] == 1
    # A day later the text is gone (24 h); a broken file is an empty cache, never a crash.
    assert WeatherAdviceCache(path, clock=Clock(AFTERNOON + 25 * 3600)).entries == []
    path.write_text("{not json", encoding="utf-8")
    assert WeatherAdviceCache(path, clock=clock).entries == []


def test_the_last_text_stands_only_the_same_day_while_a_new_one_is_made():
    # Owner, 2 Dec: yesterday's note stood when Vejr opened. A text from an earlier day is never carried.
    clock = Clock(AFTERNOON)  # 14.00 in Copenhagen
    cache = WeatherAdviceCache(None, clock=clock)
    cache.started("c" * 32, bucket(weather(AFTERNOON), AFTERNOON))
    cache.ready("c" * 32, "Tag en trøje med.")
    clock.now = AFTERNOON + 9 * 3600  # 23.00, the same day
    assert cache.last("Mårslet")["summary"] == "Tag en trøje med."
    clock.now = AFTERNOON + 11 * 3600  # 01.00, the next day
    assert cache.last("Mårslet") is None
    assert cache.last("Aarhus") is None


# The HTTP answer with the cache (the panel's podvoice.weather_advice).


class Provider:
    available = True

    def __init__(self, text="Tag jakken med i dag."):
        self.calls = 0
        self.gate = asyncio.Event()
        self.text = text

    async def generate(self, value, *, current):
        self.calls += 1
        await self.gate.wait()
        return {"summary": self.text, "evidenceFactIds": ["current:temperature"]}


class Tools:
    def __init__(self, provider, cache, weather_read):
        self.weather = weather_read
        self.podview_weather_advice_cache = cache
        self.podview_weather_advice = WeatherAdviceOwner(
            provider,
            boot_id="boot",
            source_is_current=podview_weather.observation_is_current,
            source_token=podview_weather_brief.token,
            on_ready=cache.ready,
        )

    def podview_weather_available(self):
        return True

    def podview_weather_binding(self):
        return ("owner", 1)

    async def podview_weather_read(self):
        return copy.deepcopy(self.weather)


async def client_for(tools):
    app = web.Application()
    app[BRIDGE] = SimpleNamespace(tools=tools, boot_id="boot", sessions={"kokken": object()})
    app.router.add_get("/view/api/weather-advice", weather_advice_http, allow_head=False)
    app.router.add_post("/view/api/weather-advice", weather_advice_http)
    client = TestClient(TestServer(app, host="127.0.0.1"))
    await client.start_server()
    return client


async def start(client):
    response = await client.post("/view/api/weather-advice", json={}, headers=POST)
    assert response.status == 200
    return await response.json()


async def test_a_cached_text_is_answered_at_once_after_a_restart(tmp_path):
    import time

    now = time.time()
    path = tmp_path / "podview-weather-advice-cache.json"
    provider = Provider()
    tools = Tools(provider, WeatherAdviceCache(path), weather(now))
    client = await client_for(tools)
    try:
        assert (await start(client))["status"] == "pending"
        provider.gate.set()
        await asyncio.sleep(0.05)
        ready = await start(client)
        assert ready["status"] == "ready" and ready["summary"] == "Tag jakken med i dag."
        assert ready["validUntil"] == bucket(weather(now), now)["until"]
        await tools.podview_weather_advice_cache.flush()
    finally:
        await tools.podview_weather_advice.close()
        await client.close()
    # The add-on restarts: a new owner and a new cache from the same file; a new forecast in the same bucket.
    second = Provider()
    restarted = Tools(second, WeatherAdviceCache(path), weather(now + 60, temperature=6))
    client = await client_for(restarted)
    try:
        body = await start(client)
        assert body["status"] == "ready" and body["summary"] == "Tag jakken med i dag."
        await asyncio.sleep(0)
        assert second.calls == 0, "a restart reads the text; no model call"
    finally:
        await restarted.podview_weather_advice.close()
        await client.close()


async def test_a_new_bucket_keeps_the_last_text_while_it_is_made():
    import time

    now = time.time()
    provider = Provider()
    cache = WeatherAdviceCache(None)
    tools = Tools(provider, cache, weather(now))
    client = await client_for(tools)
    try:
        await start(client)
        provider.gate.set()
        await asyncio.sleep(0.05)
        # Rain arrives: a new bucket. The answer keeps the last text until the new one is ready.
        tools.weather = weather(now + 1, rain=2.0)
        client.server.app[BRIDGE]._advice_weather = None  # The add-on reads the new forecast.
        provider.gate = asyncio.Event()
        provider.text = "Tag regntøjet med."
        body = await start(client)
        assert body["status"] == "pending" and body["summary"] == "Tag jakken med i dag."
        assert body["validUntil"] > now
        provider.gate.set()
        await asyncio.sleep(0.05)
        ready = await start(client)
        assert ready["status"] == "ready" and ready["summary"] == "Tag regntøjet med."
        assert provider.calls == 2
    finally:
        await tools.podview_weather_advice.close()
        await client.close()


async def test_past_the_cap_nothing_starts():
    import time

    now = time.time()
    provider = Provider()
    cache = WeatherAdviceCache(None)
    cache.calls = {"day": day_part(now)[0], "count": MAX_CALLS_PER_DAY}
    tools = Tools(provider, cache, weather(now))
    client = await client_for(tools)
    try:
        body = await start(client)
        assert body == {"ok": True, "status": "unavailable", "summary": None, "validUntil": None}
        await asyncio.sleep(0)
        assert provider.calls == 0
    finally:
        await tools.podview_weather_advice.close()
        await client.close()
