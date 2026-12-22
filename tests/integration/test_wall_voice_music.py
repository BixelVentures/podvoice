"""The wall's own conversation (Chad) may use radio and "move the music", as the room's Voice PE may.

The talk is built by the production builder for a configured room; it is not one of the add-on's rooms."""

from types import SimpleNamespace

import pytest
from fakes.fake_attention import FakeAttention
from integration.test_podview_radio import rig as radio_rig  # noqa: F401 - fixture
from integration.test_podview_radio import voice_args
from integration.test_podview_voice_move import Rig as MoveRig

from gatekeeper import __main__ as main_mod
from gatekeeper.execution_policy import ExecutionContext
from gatekeeper.reply import ReplyBus

WALL = ExecutionContext("talk:77", "live:1:response-one", "live")


def wall_talk(monkeypatch, router, sessions):
    async def silent(*_):
        return None

    monkeypatch.setattr(
        main_mod,
        "_make_live_brain",
        lambda *_, **__: SimpleNamespace(input_sequence=0, _connection_generation=1),
    )
    session, _ = main_mod._make_talk_session(
        SimpleNamespace(
            openai_api_key="sk-test",
            heartbeat_ms=20,
            duck_level=0.2,
            idle_timeout_s=8.0,
            max_session_min=10,
            system_prompt="",
        ),
        silent,
        silent,
        room="kitchen",
        sessions=sessions,
        attention=FakeAttention(),
        tools=router,
        reply_token="",
        read_live_alpha=lambda: True,
        live_audio=None,
        audio_trace=None,
        history=None,
        speech=None,
        reply_bus=ReplyBus(),
        usage=None,
    )
    session._active, session._history_session, session._epoch = True, WALL.session_id, 1.0
    session._live_input_revision = 1
    return session


async def radio(router, args, context=WALL):
    return await router.dispatch(
        "podview_radio", args, execution_context=context, execution_guard=lambda: True
    )


async def test_chad_on_the_wall_starts_the_radio(radio_rig, monkeypatch):  # noqa: F811
    bridge = radio_rig.bridge
    session = wall_talk(monkeypatch, bridge.tools, bridge.sessions)
    offered = await radio(
        bridge.tools, voice_args("offer", action="start", stationId="p3", targetId="speaker-a")
    )
    assert offered["ok"], offered
    started = await radio(
        bridge.tools,
        voice_args("execute", taskId=offered["taskId"], optionId=offered["optionId"]),
    )
    assert started["status"] == "accepted", started
    # A conversation that ended, or that the wall never opened, controls nothing.
    unknown = ExecutionContext("talk:78", WALL.turn_id, "live")
    assert not (await radio(bridge.tools, voice_args("read"), unknown))["ok"]
    session._active = False
    assert not (await radio(bridge.tools, voice_args("read")))["ok"]


@pytest.mark.asyncio
async def test_chad_on_the_wall_is_offered_the_rooms_the_music_can_move_to(monkeypatch):
    rig = MoveRig()
    session = wall_talk(monkeypatch, rig.router, rig.bridge.sessions)
    args = {"purpose": "move_existing_session"}
    offered = await rig.router.dispatch("podview_music_options", args, execution_context=WALL)
    assert offered["ok"], offered
    assert [row["label"] for row in offered["data"]["options"]] == ["Flyt til Kontor"]
    choice = {
        **args,
        "taskId": offered["data"]["taskId"],
        "revision": 1,
        "optionId": offered["data"]["options"][0]["id"],
    }
    pending = await rig.router.dispatch(
        "podview_music_select_option", choice, execution_context=WALL
    )
    assert pending["needs_confirmation"], pending
    approval = rig.router.execution_policy.confirm_live(
        pending["approval"]["challenge_id"],
        confirmation_context=ExecutionContext(WALL.session_id, "live:1:yes", "live"),
        expected_arguments_sha256=pending["arguments_sha256"],
    )
    moved = await rig.router.dispatch(
        approval.action,
        approval.args,
        execution_context=approval.context,
        approval_token=approval.token,
    )
    assert moved["ok"] and len(rig.moves()) == 1, moved
    # The room's Voice PE was replaced: the old talk no longer speaks for the room.
    rig.bridge.sessions["kitchen"] = object()
    assert session._presentation_owner is not rig.bridge.sessions["kitchen"]
    late = await rig.router.dispatch("podview_music_options", args, execution_context=WALL)
    assert not late["ok"]
    await rig.client.aclose()
