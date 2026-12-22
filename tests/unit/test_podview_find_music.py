"""Find musik's AI picks in the add-on: synthetic provider only, honest reasons, one call per context."""

import ast
import json
from datetime import date
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from gatekeeper import podview_feeling, podview_mood
from gatekeeper.podview import BRIDGE
from gatekeeper.podview_enrichment import MODEL, RequestAllowance
from gatekeeper.podview_find_music import (
    FindMusicPlanner,
    _model_body,
    compose,
    configured_planner,
    facts_for,
    find_music_picks_http,
    honest_title,
    parse_request,
)
from gatekeeper.podview_mood import MoodSelector
from gatekeeper.provider_budget import ProviderBudgetCoordinator

ROOT = Path(__file__).resolve().parents[2]
REQUEST = {
    "date": "2026-11-19",  # a Thursday
    "hour": 19,
    "weather": {"condition": "rainy", "temperature": 6.4},
    "artists": ["Bon Iver", "Phoebe Bridgers"],
}
SPOTIFY_REMOVED = (
    "recommendations",
    "featured-playlists",
    "featured_playlists",
    "new-releases",
    "new_releases",
    "categories",
    "related-artists",
    "related_artists",
)


def model_answer(shelves):
    output = {row["slot"]: {k: v for k, v in row.items() if k != "slot"} for row in shelves}
    return httpx.Response(
        200,
        json={
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [{"type": "output_text", "text": json.dumps(output)}],
                }
            ],
        },
    )


SHELVES = [
    {
        "slot": "moment",
        "title": "Regnvejr og torsdag aften",
        "basis": ["weather", "weekday", "day_part"],
        "queries": ["rainy evening jazz", "  cozy   acoustic ", "x" * 200],
    },
    {
        "slot": "artist",
        "title": "Ignored for artists",
        "basis": [],
        "queries": ["indie folk"],
    },
    # A dishonest title (it is not summer, not Monday) falls back to the slot's own title.
    {
        "slot": "daypart",
        "title": "Sommer mandag morgen",
        "basis": ["weather"],
        "queries": ["dinner"],
    },
    {"slot": "season", "title": "Op mod jul", "basis": ["season"], "queries": ["christmas"]},
]


@pytest.fixture(autouse=True)
def plans_file(tmp_path, monkeypatch):
    """The add-on's kept plans: a file of the test's own, never /data."""
    path = tmp_path / "find-music-plans.json"
    monkeypatch.setenv("PODVOICE_FIND_MUSIC_PLANS", str(path))
    return path


def selector(client, tmp_path, requests=3):
    return MoodSelector(
        client,
        "inert-key",
        MODEL,
        allowance=RequestAllowance.prepare(tmp_path / "mood", requests, purpose="mood"),
        budget=ProviderBudgetCoordinator(),
    )


async def test_one_model_call_per_context_with_honest_titles_and_reasons(tmp_path):
    sent = []

    def receive(request):
        assert request.url == "https://api.openai.com/v1/responses"
        body = json.loads(request.content)
        facts = json.loads(body["input"][1]["content"])
        sent.append(facts)
        assert body["store"] is False and "tools" not in body
        return model_answer(SHELVES)

    async with httpx.AsyncClient(transport=httpx.MockTransport(receive)) as client:
        planner = configured_planner(selector(client, tmp_path))
        assert planner is not None
        first = await planner.plan(parse_request(REQUEST))
        again = await planner.plan(parse_request(REQUEST))
    assert first == again and len(sent) == 1
    # The model sees only coarse facts: no Spotify data, account or room.
    assert set(sent[0]) == {
        "weekday",
        "dayPart",
        "hour",
        "date",
        "season",
        "daysToChristmas",
        "weather",
        "topArtists",
        "slots",
    }
    assert sent[0]["weekday"] == "torsdag" and sent[0]["dayPart"] == "evening"
    assert sent[0]["weather"] == {"condition": "rainy", "temperature": 6}
    assert sent[0]["slots"] == ["moment", "artist", "daypart", "season"]
    assert first["ok"] is True and first["schema"] == "podview.find_music_picks.v1"
    shelves = {shelf["slot"]: shelf for shelf in first["shelves"]}
    assert [shelf["slot"] for shelf in first["shelves"]] == [
        "moment",
        "daypart",
        "artist",
        "season",
    ]
    assert shelves["moment"] == {
        "slot": "moment",
        "title": "Regnvejr og torsdag aften",
        "why": "Fordi det regner og det er torsdag aften.",
        # The short line under Find musik's first shelf, from the same cited facts.
        "line": "Regnvejr og torsdag aften",
        # Normalized, bounded queries; an over-long one is dropped; the day part's own Stemning query closes them,
        # so the shelf has 8-10 playlists.
        "queries": ["rainy evening jazz", "cozy acoustic", "evening jazz"],
    }
    assert shelves["artist"]["title"] == "Fordi I hører Bon Iver"
    assert shelves["artist"]["why"] == "Fordi I hører meget Bon Iver."
    assert shelves["daypart"]["title"] == "Til aftenen"
    assert shelves["daypart"]["why"] == "Fordi det regner og det er aften."
    assert shelves["season"] == {
        "slot": "season",
        "title": "Op mod jul",
        "why": "Fordi der er 35 dage til jul.",
        "line": "35 dage til jul",
        "queries": ["christmas"],
    }


def test_the_moments_ideas_are_up_to_five_distinct_then_the_day_parts_own():
    facts = facts_for(date(2026, 11, 30), 14, {"condition": "sunny", "temperature": 3}, [])
    rows = [
        {
            "slot": "moment",
            "title": "Solskin og mandag eftermiddag",
            "basis": ["weather", "weekday", "day_part"],
            "queries": [
                "Indie",
                "sunny indie",
                "SUNNY INDIE",
                "acoustic pop",
                "nordic folk",
                "dream pop",
            ],
        }
    ]
    [moment] = compose(facts, rows)
    # The day part's own theme (afternoon: indie) is one of the model's already: not twice, case-blind.
    # Hjem shows the first three ideas: the near-copies (»sunny indie«, more pop) wait behind the different ones.
    assert moment["queries"] == ["Indie", "acoustic pop", "nordic folk", "sunny indie", "dream pop"]
    assert moment["line"] == "Solskin og mandag eftermiddag"


def test_near_copies_of_one_idea_wait_behind_the_different_ideas():
    facts = facts_for(date(2026, 11, 19), 15, {"condition": "cloudy", "temperature": 6}, [])
    row = {"slot": "moment", "title": "Hygge i gråvejret", "basis": ["weather"]}
    asked = ["rainy jazz", "rainy day jazz", "jazz for rainy days", "dansk pop", "nordic folk"]
    [moment] = compose(facts, [{**row, "queries": asked}])
    assert moment["queries"] == [
        "rainy jazz",
        "dansk pop",
        "nordic folk",
        "indie",
        "rainy day jazz",
        "jazz for rainy days",
    ]
    assert moment["title"] == "Hygge i gråvejret"
    # The same title on a sunny day would be untrue: the page shows its own headline instead.
    sunny = facts_for(date(2026, 11, 19), 15, {"condition": "sunny", "temperature": 6}, [])
    [moment] = compose(sunny, [{**row, "queries": asked}])
    assert moment["title"] == "Til torsdag eftermiddag"


def test_the_longest_facts_still_fit_the_bounded_request():
    facts = facts_for(
        date(2026, 12, 23),
        23,
        {"condition": "lightning-rainy", "temperature": -10},
        ["å" * 128] * 5,
    )
    assert _model_body(facts, ["moment", "artist", "daypart", "season"])


async def test_a_failed_plan_is_not_asked_again_and_no_allowance_means_no_call(tmp_path):
    hits = []

    def broken(request):
        hits.append(request)
        return httpx.Response(500)

    async with httpx.AsyncClient(transport=httpx.MockTransport(broken)) as client:
        planner = FindMusicPlanner(selector(client, tmp_path))
        assert await planner.plan(parse_request(REQUEST)) == {"ok": False, "error": "ai_failed"}
        assert await planner.plan(parse_request(REQUEST)) == {"ok": False, "error": "ai_failed"}
        assert len(hits) == 1
        spent = FindMusicPlanner(selector(client, tmp_path))
        spent.shared.allowance = RequestAllowance(0)
        assert await spent.plan(parse_request(REQUEST)) == {"ok": False, "error": "ai_unavailable"}
        assert len(hits) == 1
    assert configured_planner(None) is None
    assert configured_planner(SimpleNamespace(model=MODEL, allowance=RequestAllowance(1))) is None


@pytest.mark.parametrize(
    "shelves",
    [
        [{"slot": "invented", "title": "x", "basis": [], "queries": ["jazz"]}],
        [{"slot": "moment", "title": "x", "basis": ["mood"], "queries": ["jazz"]}],
        [{"slot": "moment", "title": "x", "basis": [], "queries": []}],
        [{"slot": "moment", "title": "x", "basis": [], "queries": ["jazz"], "uri": "spotify:x"}],
    ],
)
async def test_model_output_outside_the_closed_shape_is_no_plan(tmp_path, shelves):
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: model_answer(shelves))
    ) as client:
        planner = FindMusicPlanner(selector(client, tmp_path))
        assert await planner.plan(parse_request(REQUEST)) == {"ok": False, "error": "ai_failed"}


@pytest.mark.parametrize(
    "change",
    [
        {"hour": 24},
        {"hour": True},
        {"date": "19-11-2026"},
        {"artists": ["a"] * 6},
        {"weather": {"condition": "rainy"}},
        {"weather": {"condition": "rainy", "temperature": float("nan")}},
        {"extra": 1},
    ],
)
def test_the_request_is_closed(change):
    with pytest.raises(ValueError):
        parse_request({**REQUEST, **change})


def test_unknown_weather_is_no_fact_and_titles_must_be_true():
    request = parse_request(
        {**REQUEST, "weather": {"condition": "exceptional", "temperature": None}}
    )
    assert request["weather"] is None
    facts = facts_for(date(2026, 7, 4), 9, {"condition": "sunny", "temperature": 24}, [])
    assert "daysToChristmas" not in facts and facts["season"] == "sommer"
    assert honest_title("moment", "Solskin til lørdag morgen", facts) == "Solskin til lørdag morgen"
    assert honest_title("moment", "Regnvejr til lørdag morgen", facts) == "Til lørdag morgen"
    assert honest_title("moment", "Fredag aften", facts) == "Til lørdag morgen"


async def picks_client(tools):
    app = web.Application()
    app[BRIDGE] = SimpleNamespace(tools=tools)
    app.router.add_post("/view/api/find-music/picks", find_music_picks_http)
    client = TestClient(TestServer(app, host="127.0.0.1"))
    await client.start_server()
    return client


async def test_the_endpoint_answers_home_assistant_on_loopback_only(tmp_path):
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: model_answer(SHELVES))
    ) as provider:
        tools = SimpleNamespace(podview_mood_selector=selector(provider, tmp_path))
        client = await picks_client(tools)
        try:
            headers = {"X-PodView-Request": "1"}
            response = await client.post(
                "/view/api/find-music/picks", json=REQUEST, headers=headers
            )
            body = await response.json()
            assert response.status == 200 and body["ok"] is True and len(body["shelves"]) == 4
            refused = await client.post("/view/api/find-music/picks", json=REQUEST)
            assert refused.status == 403
            ingress = await client.post(
                "/view/api/find-music/picks",
                json=REQUEST,
                headers={**headers, "X-Remote-User-Id": "a" * 32},
            )
            assert ingress.status == 403
            invalid = await client.post(
                "/view/api/find-music/picks", json={**REQUEST, "room": "x"}, headers=headers
            )
            assert invalid.status == 400
        finally:
            await client.close()


async def test_without_the_mood_selector_the_endpoint_says_ai_unavailable():
    client = await picks_client(SimpleNamespace(podview_mood_selector=None))
    try:
        response = await client.post(
            "/view/api/find-music/picks", json=REQUEST, headers={"X-PodView-Request": "1"}
        )
        assert await response.json() == {"ok": False, "error": "ai_unavailable"}
    finally:
        await client.close()


def _integration_constant(name):
    tree = ast.parse((ROOT / "custom_components/podvoice/find_music.py").read_text())
    for node in tree.body:
        targets = [node.target] if isinstance(node, ast.AnnAssign) else getattr(node, "targets", [])
        if any(getattr(target, "id", None) == name for target in targets):
            return ast.literal_eval(node.value)
    raise AssertionError(name)


def test_the_panel_moods_are_the_addons_own_themes():
    themes = _integration_constant("THEMES")
    for group, owner in (("mood", podview_mood.THEMES), ("feeling", podview_feeling.THEMES)):
        assert themes[group] == {key: (row["title"], row["query"]) for key, row in owner.items()}
    assert _integration_constant("GROUP_LABELS") == {"mood": "Stemning", "feeling": "Humør"}


def test_the_integration_searches_at_most_ten_rows_and_never_a_removed_endpoint():
    assert _integration_constant("SEARCH_LIMIT") == 10
    source = (ROOT / "custom_components/podvoice/find_music.py").read_text()
    tree = ast.parse(source)
    tree.body = tree.body[1:]  # The module docstring names the removed endpoints it avoids.
    code = ast.unparse(tree)
    services = {
        node.value
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.Constant)
        and node.value in {"search_tracks", "search_playlists", "top_artists", "top_tracks"}
    }
    assert services == {"search_tracks", "search_playlists", "top_artists"}
    for removed in SPOTIFY_REMOVED:
        assert removed not in code
    addon = (ROOT / "podvoice/gatekeeper/podview_find_music.py").read_text()
    for removed in SPOTIFY_REMOVED:
        assert removed not in addon


async def test_an_unavailable_plan_says_which_limit_is_spent_or_that_the_provider_paused(tmp_path):
    from datetime import datetime
    from zoneinfo import ZoneInfo

    from gatekeeper.podview_mood_budget import OngoingAllowance, OngoingPolicy

    zone = ZoneInfo("Europe/Copenhagen")
    clock = SimpleNamespace(now=datetime(2026, 11, 10, 9, tzinfo=zone).timestamp())
    path, policy = tmp_path / "podview-mood-budget.json", OngoingPolicy(2, 3, "TEST-ONLY")
    assert OngoingAllowance.provision(path, policy, clock=lambda: clock.now)
    allowance = OngoingAllowance.open(path, policy, clock=lambda: clock.now)
    hits = []

    def refuse(request):
        hits.append(request)
        return httpx.Response(429)

    async with httpx.AsyncClient(transport=httpx.MockTransport(refuse)) as client:
        shared = MoodSelector(
            client, "inert-key", MODEL, allowance=allowance, budget=ProviderBudgetCoordinator()
        )
        planner = FindMusicPlanner(shared)
        assert allowance.reserve() and allowance.reserve()
        # Two of today's two are used: today's are spent, new ones come tomorrow.
        assert await planner.plan(parse_request(REQUEST)) == {
            "ok": False,
            "error": "ai_spent_today",
        }
        clock.now = datetime(2026, 11, 11, 9, tzinfo=zone).timestamp()
        assert allowance.reserve()
        # Three of the month's three are used: the month's are spent although today has room.
        assert await planner.plan(parse_request(REQUEST)) == {
            "ok": False,
            "error": "ai_spent_month",
        }
        clock.now = datetime(2026, 12, 1, 9, tzinfo=zone).timestamp()
        # A new month: the provider refuses (429), so the selector pauses for half an hour, never for good.
        assert await planner.plan(parse_request(REQUEST)) == {"ok": False, "error": "ai_failed"}
        assert len(hits) == 1 and shared._disabled
        # The day part's attempt was made: it is not asked again this day part.
        assert await planner.plan(parse_request(REQUEST)) == {"ok": False, "error": "ai_failed"}
        assert len(hits) == 1
        shared._paused_until = 0.0
        assert not shared._disabled and shared.available


async def test_each_profile_has_its_own_plan_for_the_day_part(tmp_path, plans_file):
    sent = []

    def receive(request):
        sent.append(request)
        return model_answer(SHELVES)

    async with httpx.AsyncClient(transport=httpx.MockTransport(receive)) as client:
        planner = configured_planner(selector(client, tmp_path))
        await planner.plan(parse_request({**REQUEST, "account": "a" * 26}))
        await planner.plan(parse_request({**REQUEST, "account": "b" * 26}))
        assert len(sent) == 2, "Emil got the plan made from Nora's artists"
        await planner.plan(parse_request({**REQUEST, "account": "a" * 26}))
        assert len(sent) == 2
        assert "a" * 26 not in str([request.content for request in sent]), "the key left the house"
    for wrong in ("", "x" * 65, 7, None, "a|b"):
        with pytest.raises(ValueError):
            parse_request({**REQUEST, "account": wrong})


async def test_one_plan_per_day_part_kept_across_a_restart_and_composed_with_todays_facts(
    tmp_path, plans_file
):
    sent = []

    def receive(request):
        sent.append(request)
        return model_answer(SHELVES)

    async with httpx.AsyncClient(transport=httpx.MockTransport(receive)) as client:
        shared = selector(client, tmp_path)
        planner = configured_planner(shared)
        first = await planner.plan(parse_request(REQUEST))
        # Later the same evening the rain stopped: no new call, and no reason says it rains.
        dry = await planner.plan(
            parse_request(
                {**REQUEST, "hour": 21, "weather": {"condition": "cloudy", "temperature": 5}}
            )
        )
        assert len(sent) == 1 and first["ok"] and dry["ok"]
        assert not any("regner" in shelf["why"] for shelf in dry["shelves"])
        # The add-on restarts: the evening's plan is read from disk, no call.
        restarted = configured_planner(shared)
        again = await restarted.plan(parse_request(REQUEST))
        assert again == first and len(sent) == 1
        assert restarted.ledger["calls"] == 1 and restarted.ledger["monthCalls"] == 1
        # Night (00-05) is a new day part: one more call.
        await restarted.plan(parse_request({**REQUEST, "hour": 2}))
        assert len(sent) == 2
    assert json.loads(plans_file.read_text())["ledger"]["calls"] == 2


async def test_never_more_than_four_model_calls_a_day(tmp_path):
    sent = []

    def receive(request):
        sent.append(request)
        return httpx.Response(500)

    async with httpx.AsyncClient(transport=httpx.MockTransport(receive)) as client:
        planner = FindMusicPlanner(
            selector(client, tmp_path, requests=50), path=tmp_path / "plans.json"
        )
        for hour in (2, 2, 9, 9, 13, 13, 19, 19, 23):
            assert (await planner.plan(parse_request({**REQUEST, "hour": hour})))["ok"] is False
        assert len(sent) == 4
        # A ledger already at four (whatever asked): no call at all.
        planner.state["plans"].clear()
        assert await planner.plan(parse_request(REQUEST)) == {
            "ok": False,
            "error": "ai_spent_today",
        }
        assert len(sent) == 4


async def test_the_ledger_is_logged_once_a_day(tmp_path, caplog):
    import logging

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: model_answer(SHELVES))
    ) as client:
        planner = FindMusicPlanner(selector(client, tmp_path), path=tmp_path / "plans.json")
        with caplog.at_level(logging.INFO, logger="gatekeeper.podview_find_music"):
            await planner.plan(parse_request(REQUEST))
            await planner.plan(parse_request({**REQUEST, "hour": 2}))
            assert not [r for r in caplog.records if "ledger" in r.getMessage()]
            await planner.plan(parse_request({**REQUEST, "date": "2026-11-20"}))
            await planner.plan(parse_request({**REQUEST, "date": "2026-11-20", "hour": 2}))
    lines = [r.getMessage() for r in caplog.records if "ledger" in r.getMessage()]
    assert lines == ["Find musik AI ledger: 2026-11-19 had 2 of 4 model calls; 2 this month"]


async def test_old_null_plan_recovers_after_restart_without_resetting_quota(tmp_path):
    path = tmp_path / "saved.json"
    old = FindMusicPlanner._empty()
    old["ledger"].update(day=REQUEST["date"], calls=2, month="2026-11", monthCalls=7)
    old["plans"][REQUEST["date"] + "|evening"] = {"rows": None}
    path.write_text(json.dumps(old))
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: model_answer(SHELVES))
    ) as client:
        planner = FindMusicPlanner(selector(client, tmp_path), path=path)
        assert (await planner.plan(parse_request(REQUEST)))["ok"]
        assert planner.ledger["calls"] == 3 and planner.ledger["monthCalls"] == 8
        assert planner.calls == 1


async def test_incomplete_200_is_diagnosed_and_one_recovery_is_shared(tmp_path, caplog):
    import asyncio

    sent = []

    def answer(request):
        sent.append(request)
        if len(sent) == 1:
            return httpx.Response(
                200,
                json={
                    "status": "incomplete",
                    "incomplete_details": {"reason": "max_output_tokens"},
                    "output": [{"type": "message", "content": [{"text": "PRIVATE"}]}],
                },
            )
        return model_answer(SHELVES)

    clock = [1000]
    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as client:
        shared = selector(client, tmp_path)

        def new():
            return FindMusicPlanner(shared, path=tmp_path / "saved.json", clock=lambda: clock[0])

        planner = new()
        request = parse_request(REQUEST)
        assert (await planner.plan(request))["error"] == "ai_failed"
        assert "output_limit" in caplog.text and "PRIVATE" not in caplog.text
        planner = new()
        clock[0] += 60
        assert (await planner.plan(request))["error"] == "ai_failed"
        assert len(sent) == 1
        clock[0] += 600
        results = await asyncio.gather(planner.plan(request), planner.plan(request))
        assert all(r["ok"] for r in results)
        assert len(sent) == planner.ledger["calls"] == 2


def test_response_has_exactly_one_key_per_requested_theme():
    from gatekeeper.podview_find_music import _model_body

    slots = ["moment", "season", "daypart"]
    body = json.loads(_model_body({}, slots))
    schema = body["text"]["format"]["schema"]
    assert schema["required"] == slots
    assert set(schema["properties"]) == set(slots)
    assert not schema["additionalProperties"]


def test_long_artist_and_changed_weather_do_not_remove_the_top_row():
    facts = facts_for(date(2026, 12, 19), 13, None, ["a" * 128])
    rows = [{**SHELVES[0], "basis": ["weather"]}, *SHELVES[1:]]
    shelves = compose(facts, rows)
    assert [s["slot"] for s in shelves] == ["moment", "daypart", "artist", "season"]
    assert shelves[0]["line"] == "Eftermiddag"
    assert all(len(s["title"]) <= 48 and len(s["line"]) <= 80 for s in shelves)


async def test_second_failure_stays_bounded_across_restart(tmp_path):
    sent = []

    def broken(request):
        sent.append(request)
        return httpx.Response(500)

    async with httpx.AsyncClient(transport=httpx.MockTransport(broken)) as client:
        shared = selector(client, tmp_path)
        for tick in (1000, 1700, 2400):
            planner = FindMusicPlanner(
                shared, path=tmp_path / "saved.json", clock=lambda at=tick: at
            )
            assert (await planner.plan(parse_request(REQUEST)))["error"] == "ai_failed"
        assert len(sent) == 2
