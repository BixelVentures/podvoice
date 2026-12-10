"""A12 (HA 2026.11): voice starts music through PodView's own podview_play_music tool.

Green 30 Nov: HA's MCP no longer offers HassMediaSearchAndPlay (it offers play_media and
search_media, which stay pending), so the model had no tool to start a named song,
artist or playlist and said »jeg kan ikke starte musikken lige nu«. PodView now declares
its own START tool whenever its music owner is attached, routed into the room START.
"""

from dataclasses import replace

import pytest
from integration.test_podview_idle_destination import destination_rig  # noqa: F401
from integration.test_podview_music_selection import rig as music_rig  # noqa: F401

from gatekeeper.execution_policy import ExecutionContext
from gatekeeper.tools import ToolRouter

CONTEXT = ExecutionContext("voice-session", "turn-1", "live")


def _tool(name):
    return {"name": name, "description": name, "inputSchema": {"type": "object"}}


# The music and home surface HA 2026.11's MCP offers (field log, Green 30 Nov).
HA_2026_11 = [
    "GetLiveContext",
    "GetDateTime",
    "HassTurnOn",
    "HassTurnOff",
    "HassLightSet",
    "HassMediaPause",
    "HassMediaUnpause",
    "HassMediaNext",
    "HassMediaPrevious",
    "HassSetVolume",
    "HassSetVolumeRelative",
    "play_media",
    "search_media",
]


def _expose(router, names):
    compiled = ToolRouter._compile_mcp_tools([_tool(name) for name in names])
    admitted, pending, _conflicts = ToolRouter._admit_mcp_tools(compiled)
    router._discovery = replace(
        router._discovery,
        mcp_tools=tuple(admitted),
        mcp_names=frozenset(tool["name"] for tool in admitted),
        pending_names=frozenset(pending),
        retry_state="ready",
        last_error=None,
    )
    return pending


@pytest.fixture
def voice(destination_rig):  # noqa: F811
    rig, bridge, *_ = destination_rig
    pending = _expose(rig.router, HA_2026_11)
    assert pending == {"play_media", "search_media"}
    return rig, bridge


def test_ha_2026_11_surface_gives_the_model_a_tool_for_every_music_wish(voice):
    rig, _bridge = voice
    names = {d["name"] for d in rig.router.declarations()}
    # »spil Taylor Swift« / »spil noget musik«
    assert "podview_play_music" in names
    # »sæt musikken på pause«, »næste nummer«, »skru op«
    assert {"HassMediaPause", "HassMediaNext", "HassSetVolumeRelative"} <= names
    # HA's own unreviewed media tools never reach the model.
    assert not {"play_media", "search_media", "HassMediaSearchAndPlay"} & names


def test_play_music_is_not_declared_without_podviews_music_owner():
    router = ToolRouter(None)
    assert "podview_play_music" not in {d["name"] for d in router.declarations()}


def test_radio_is_declared_beside_play_music_when_native_radio_exists(voice):
    rig, bridge = voice
    bridge.radio = type("Radio", (), {"native": object()})()
    names = {d["name"] for d in rig.router.declarations()}
    assert {"podview_play_music", "podview_radio"} <= names


async def test_artist_starts_on_this_rooms_chosen_speaker(voice):
    rig, bridge = voice
    result = await rig.router.dispatch(
        "podview_play_music", {"query": "Taylor Swift", "kind": "artist"}, execution_context=CONTEXT
    )
    assert result["ok"] is True, result
    assert result["data"]["path"] == "podview_room_start"
    assert bridge.controls.music.setup_track.await_args.args[:4] == (
        "account-alpha",
        "device-one",
        "r0",
        "42",
    )
    bridge.controls.music.execute_track.assert_awaited_once()


async def test_named_room_starts_there_and_only_there(voice):
    rig, bridge = voice
    result = await rig.router.dispatch(
        "podview_play_music",
        {"query": "rolig musik", "room": "soveværelset"},
        execution_context=CONTEXT,
    )
    assert result["ok"] is True, result
    assert result["data"]["room"] == "Soveværelse"
    assert bridge.controls.music.setup_track.await_args.args[2:4] == ("r1", "43")


async def test_without_a_podview_room_nothing_is_sent(voice):
    rig, bridge = voice
    bridge.controls.policy = None
    result = await rig.router.dispatch(
        "podview_play_music", {"query": "jazz"}, execution_context=CONTEXT
    )
    assert result["ok"] is False
    assert result["error_kind"] == "music_unavailable"
    assert result["retry_allowed"] is False
    bridge.controls.music.setup_track.assert_not_awaited()
    assert not any(call[1].endswith("/search_tracks") for call in rig.calls)


async def test_another_ha_media_player_is_refused_not_sent_to_ha(voice):
    rig, bridge = voice
    result = await rig.router.dispatch(
        "podview_play_music",
        {"query": "jazz", "room": "media_player.stuen"},
        execution_context=CONTEXT,
    )
    assert result["error_kind"] == "music_unavailable"
    assert "media_player.stuen" in result["error"]
    bridge.controls.music.setup_track.assert_not_awaited()
    assert not any("call_service" in str(call) for call in rig.calls)


async def test_unknown_room_is_a_clear_danish_refusal(voice):
    rig, bridge = voice
    result = await rig.router.dispatch(
        "podview_play_music", {"query": "jazz", "room": "Garagen"}, execution_context=CONTEXT
    )
    assert result["error_kind"] == "unknown_room"
    bridge.controls.music.execute_track.assert_not_awaited()


@pytest.mark.parametrize(
    "args", [{}, {"query": ""}, {"query": "x", "kind": "podcast"}, {"query": "x", "y": 1}]
)
async def test_bad_arguments_ask_for_the_music_and_send_nothing(voice, args):
    rig, bridge = voice
    result = await rig.router.dispatch("podview_play_music", args, execution_context=CONTEXT)
    assert result["error_kind"] == "bad_args"
    bridge.controls.music.setup_track.assert_not_awaited()


def test_stale_move_refusal_points_at_the_new_tool():
    from gatekeeper.tools import _NO_MUSIC_CARD

    assert "podview_play_music" in _NO_MUSIC_CARD and "HassMediaSearchAndPlay" not in _NO_MUSIC_CARD


def test_wall_talk_live_session_sends_the_music_tools_to_the_backend(voice, tmp_path):
    """Owner, 10 Dec 2026: »it says it has no function to play music«. The wall talk's
    actual Live configuration carries the start and radio tools and their routing rule."""
    from gatekeeper.__main__ import _make_live_brain
    from gatekeeper.config import from_options

    rig, bridge = voice
    bridge.radio = type("Radio", (), {"native": object()})()
    cfg = from_options({"openai_api_key": "synthetic-key"}, settings_path=tmp_path / "s.json")
    talk = _make_live_brain(cfg, rig.router.declarations(), input_rate=24000)
    backend = talk._configuration()["delegation"]["responses"]
    names = {tool["name"] for tool in backend["tools"]}
    assert {"podview_play_music", "podview_radio"} <= names
    assert "Start musik med podview_play_music" in backend["instructions"]
