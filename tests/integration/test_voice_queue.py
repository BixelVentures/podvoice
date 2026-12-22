"""Chad reads the room's queue, adds a song and jumps in it through the wall's own services."""

import pytest
from integration.test_podview_idle_destination import destination_rig  # noqa: F401
from integration.test_podview_music_selection import rig as music_rig  # noqa: F401

from gatekeeper import podview_room_player, voice_queue, voice_rooms
from gatekeeper.data_result import tool_result_size
from gatekeeper.integration_rules import MUSIC_SERVICES, ServiceError

TRACK = "spotify:track:" + "a" * 22


def song(number, title, artist="Ukendt"):
    return {
        "id": f"{number:08x}" + "0" * 16,
        "title": title,
        "artist": artist,
        "artwork": None,
        "uri": TRACK[:-1] + "bcdefgh"[number % 7],
        "order": number + 1,
    }


@pytest.fixture
def room(destination_rig, monkeypatch):  # noqa: F811
    rig, *_ = destination_rig
    router = rig.router
    calls, lifted = [], []
    items = [
        song(0, "Go Out", "Blur"),
        song(1, "Parklife", "Blur"),
        song(2, "Alright", "Supergrass"),
    ]
    answers = {"music_queue": {"ok": True, "status": "ready", "items": items}}

    async def call(service, data):
        calls.append((service, data))
        answer = answers[service]
        answer = answer.pop(0) if isinstance(answer, list) else answer
        if isinstance(answer, Exception):
            raise answer
        return answer

    async def entity(_bridge, account, native):
        return f"media_player.{native}"

    async def read(kind, account, query):
        assert (kind, account) == ("search", "account-alpha")
        rows = [{"name": "Girls & Boys", "artist": "Blur", "uri": TRACK}] if query != "xx" else []
        return {"ok": True, "data": {"tracks": rows}}

    async def lift(name):
        lifted.append(name)

    router.integration_rules.services = MUSIC_SERVICES
    monkeypatch.setattr(router.integration_rules, "call", call)
    monkeypatch.setattr(podview_room_player, "entity_id", entity)
    monkeypatch.setattr(podview_room_player, "available", lambda _tools: True)
    monkeypatch.setattr(router, "podview_read", read)

    async def ask(**args):
        token = voice_rooms.MUSIC_START_UNDUCK.set(lift)
        try:
            return await router.dispatch("podview_queue", args)
        finally:
            voice_rooms.MUSIC_START_UNDUCK.reset(token)

    return ask, calls, answers, lifted, router


async def test_the_queue_is_read_by_name_without_links(room):
    ask, calls, answers, lifted, router = room
    assert "podview_queue" in {row["name"] for row in router.declarations()}
    result = await ask(op="read")
    assert result["data"]["count"] == 3
    assert result["data"]["next"][0] == {"id": "00000000", "title": "Go Out", "artist": "Blur"}
    assert "spotify:" not in str(result) and tool_result_size(result) <= 2048
    assert calls == [("music_queue", {"entity_id": "media_player.r0"})] and lifted == []
    answers["music_queue"] = {"ok": True, "status": "radio", "items": []}
    assert "Radioen" in (await ask(op="read"))["error"]


async def test_a_song_is_added_once_in_the_named_room(room):
    ask, calls, answers, lifted, router = room
    known = (await router._podview_music_owner.voice_music_start_target("?", lambda: True))["known"]
    answers["music_queue_add"] = {"ok": True, "outcome": "confirmed"}
    result = await ask(op="add", query="girls and boys", room=known[-1])
    assert result["ok"] is True, (result, known)
    assert result["data"]["added"] == {"title": "Girls & Boys", "artist": "Blur"}
    assert calls == [("music_queue_add", {"entity_id": "media_player.r1", "uri": TRACK})]
    assert lifted == []  # Another room than the one the talk holds down.
    assert (await ask(op="add", query="xx"))["error_kind"] == "no_results"
    assert (await ask(op="add"))["error_kind"] == "missing_detail"
    assert (await ask(op="add", query="girls", room="Månen"))["ok"] is False
    assert len(calls) == 1


async def test_jumping_plays_the_one_named_song(room):
    ask, calls, answers, lifted, _router = room
    answers["music_queue_play"] = {"ok": True, "outcome": "accepted"}
    result = await ask(op="play", item="Alright")
    assert result["data"]["playing"]["title"] == "Alright"
    service, data = calls[-1]
    assert service == "music_queue_play" and data["option_id"] == "00000002" + "0" * 16
    assert lifted == ["kitchen"]
    assert (await ask(op="play", item="blur"))["error_kind"] == "ambiguous"
    missed = await ask(op="play", item="Vågn op")
    assert (missed["error_kind"], missed["retry_allowed"]) == ("unknown_song", True)
    assert len(missed["next"]) == 3
    assert [name for name, _ in calls].count("music_queue_play") == 1


async def test_a_proven_refusal_under_the_held_sound_is_asked_once_more_after_release(room):
    ask, calls, answers, lifted, _router = room
    held = {"ok": False, "outcome": "rejected", "reason": "not_prepared"}
    answers["music_queue_add"] = [held, {"ok": True, "outcome": "confirmed"}]
    assert (await ask(op="add", query="girls"))["ok"] is True
    assert len(calls) == 2 and lifted == ["kitchen"]
    answers["music_queue_add"] = [held, held]
    refused = await ask(op="add", query="girls")
    assert (refused["error_kind"], refused["possible_send"]) == ("queue_refused", False)
    answers["music_queue_add"] = [{"ok": False, "outcome": "rejected", "reason": "no_session"}]
    assert "Spotify" in (await ask(op="add", query="girls"))["error"]


@pytest.mark.parametrize("answer", [ServiceError("lost"), {"ok": False, "outcome": "unknown"}, {}])
async def test_an_unproven_change_is_unknown_and_never_sent_again(room, answer):
    ask, calls, answers, _lifted, _router = room
    answers["music_queue_add"] = answer
    result = await ask(op="add", query="girls")
    assert (result["error_kind"], result["possible_send"]) == ("unknown_outcome", True)
    assert len(calls) == 1


async def test_a_talk_that_ends_during_the_read_changes_nothing(room):
    _ask, calls, _answers, _lifted, router = room
    result = await voice_queue.run(
        router._podview_music_owner, {"op": "play", "item": "Alright"}, lambda: False
    )
    assert result["error_kind"] == "stale" and [name for name, _ in calls] == ["music_queue"]
