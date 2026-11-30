"""Svar cards for voice actions: music that started and home devices that changed.

The card comes from the accepted tool result alone; failures, unknown tools and
spoken-only turns publish nothing. The rows pass the panel's own owner validator.
"""

import json
import subprocess
import time
from pathlib import Path

import pytest

from gatekeeper.podview_action_cards import action_card
from gatekeeper.podview_receipts import VisualReceiptOwner, validated_archive_display

COVER = "https://i.scdn.co/image/" + "a" * 40


def offer(store, tool_name, result, call_id="call"):
    return store.offer(
        object(),
        room_id="kitchen",
        session_id="session",
        session_epoch=1,
        turn_id="turn",
        provider_generation=1,
        task_id="task",
        input_revision=2,
        call_id=call_id,
        tool_name=tool_name,
        result=result,
        current=lambda: True,
    )


def music_result(artwork=True):
    data = {
        "room": "Soveværelse",
        "title": "Anti-Hero",
        "artist": "Taylor Swift",
        "kind": "track",
        "account_id": "account-alpha",
        "path": "podview_room_start",
        "physical_result_verified": False,
    }
    if artwork:
        data["artwork"] = {"kind": "album_cover", "provider": "spotify", "url": COVER}
    return {"ok": True, "data": data}


def ha_result(*success):
    return {
        "ok": True,
        "data": {
            "speech": {},
            "response_type": "action_done",
            "data": {"targets": [], "success": list(success), "failed": []},
        },
    }


KITCHEN = {"name": "Køkken", "type": "area", "id": "kitchen"}
PENDLER = {"name": "Pendler", "type": "entity", "id": "light.pendler"}
BORDLYS = {"name": "Bordlys", "type": "entity", "id": "light.bordlys"}


def test_started_music_is_a_now_playing_card_with_its_album_cover():
    store = VisualReceiptOwner()
    assert offer(store, "podview_play_music", music_result())
    [item] = store.snapshot("kitchen")["items"]
    assert item["family"] == "sourced-image" and item["displaySuggested"] is True
    assert item["provenance"] == {"kind": "tool_result"}
    image = item["content"]["image"]
    assert image["url"] == COVER and image["kind"] == "album_cover" and image["credit"] == "Spotify"
    assert image["caption"] == "Anti-Hero · Taylor Swift · Soveværelse"
    assert item["content"]["summary"] == "Spiller nu: Anti-Hero"
    assert image["sourceId"] == item["content"]["sources"][0]["id"]
    # The saved history admits it, and its source can be opened without a crash.
    assert store.history("kitchen", store._rooms["kitchen"]["key"][0])["items"]
    assert store.source("kitchen", item["receiptId"])["facts"] == []


def test_started_music_without_a_cover_is_a_fact_card_of_title_artist_room():
    card = action_card("podview_play_music", music_result(artwork=False))
    assert card["family"] == "fact-card"
    assert [(f["label"], f["value"]) for f in card["facts"]] == [
        ("Nummer", "Anti-Hero"),
        ("Kunstner", "Taylor Swift"),
        ("Rum", "Soveværelse"),
    ]


def test_ha_media_start_through_podview_gets_the_same_card_but_generic_ha_does_not():
    assert action_card("HassMediaSearchAndPlay", music_result())["family"] == "sourced-image"
    generic = {"ok": True, "data": {"title": "Anti-Hero"}}
    assert action_card("HassMediaSearchAndPlay", generic) is None


def test_lights_turned_on_are_a_home_card_with_device_state_and_room():
    store = VisualReceiptOwner()
    assert offer(store, "HassTurnOn", ha_result(KITCHEN, PENDLER, BORDLYS))
    [item] = store.snapshot("kitchen")["items"]
    assert item["family"] == "fact-card" and item["displaySuggested"] is True
    assert item["provenance"] == {"kind": "home_result"}
    [fact] = item["content"]["facts"]
    assert fact["id"] == "home:light"
    assert (fact["label"], fact["value"], fact["detail"]) == (
        "Lys · Køkken",
        "Tændt",
        "Pendler og Bordlys",
    )
    assert item["content"]["summary"] == "Lys tændt"
    history = store.history("kitchen", store._rooms["kitchen"]["key"][0])
    assert history["items"][0]["provenance"] == {"kind": "home_result"}


@pytest.mark.parametrize(
    ("tool", "success", "domain", "state"),
    [
        ("HassTurnOff", [PENDLER], "light", "Slukket"),
        (
            "HassVacuumStart",
            [{"name": "Robi", "type": "entity", "id": "vacuum.robi"}],
            "robot",
            "Startet",
        ),
        ("HassClimateSetTemperature", [KITCHEN], "climate", "Indstillet"),
        (
            "HassTurnOn",
            [{"name": "Kaffe", "type": "entity", "id": "switch.kaffe"}],
            "device",
            "Tændt",
        ),
    ],
)
def test_each_home_action_names_its_domain_and_new_state(tool, success, domain, state):
    card = action_card(tool, ha_result(*success))
    assert card["facts"][0]["id"] == f"home:{domain}"
    assert card["facts"][0]["value"] == state


def test_a_timer_started_by_voice_is_a_home_card():
    card = action_card("podvoice_start_timer", {"ok": True, "id": "t1", "label": "Pasta"})
    assert card["facts"][0] == {
        "id": "home:timer",
        "label": "Timer",
        "value": "Startet",
        "detail": "Pasta",
    }


def test_room_batch_result_names_the_lights_it_changed():
    batch = {
        "ok": True,
        "summary": "Handlingen blev udført på 2 enheder.",
        "data": {
            "results": [
                {"target": "Pendler", "result": ha_result(PENDLER)},
                {"target": "Bordlys", "result": ha_result(BORDLYS)},
            ]
        },
    }
    card = action_card("HassTurnOn", batch)
    assert card["facts"][0]["id"] == "home:light"
    assert card["facts"][0]["detail"] == "Pendler og Bordlys"


@pytest.mark.parametrize(
    ("tool", "result"),
    [
        ("HassTurnOn", {"ok": False, "error_kind": "tool_error", "error": "nope"}),
        ("podview_play_music", {"ok": False, "error_kind": "unknown_outcome"}),
        ("HassTurnOn", {"ok": True, "summary": "Done"}),  # nothing says what changed
        ("GetDateTime", {"ok": True, "data": {"time": "12:00"}}),  # chit-chat/read: no card
        ("HassTurnOn", ha_result({"name": "<b>x</b>", "type": "entity", "id": "light.x"})),
    ],
)
def test_failed_unknown_and_spoken_only_turns_publish_no_card(tool, result):
    store = VisualReceiptOwner()
    offer(store, tool, result)
    assert store.snapshot("kitchen")["items"] == []


def test_archived_home_card_is_a_valid_closed_display():
    store = VisualReceiptOwner()
    offer(store, "HassTurnOn", ha_result(KITCHEN, PENDLER))
    [item] = store.snapshot("kitchen")["items"]
    display = {
        "receiptId": item["receiptId"],
        "family": item["family"],
        "title": "Svar fra PodVoice",
        "observedAt": item["observedAt"],
        "content": item["content"],
        "provenance": {"kind": "home_result"},
    }
    assert validated_archive_display(display) == display


@pytest.mark.parametrize(
    ("tool", "result"),
    [("podview_play_music", music_result()), ("HassTurnOn", ha_result(KITCHEN, PENDLER))],
)
def test_published_rows_pass_the_panels_owner_validator(tool, result):
    store = VisualReceiptOwner()
    offer(store, tool, result)
    live = store.snapshot("kitchen")
    snapshot = {
        "roomId": "kitchen",
        "voice": {"sessionId": "session", "active": True},
        "capabilities": {"answerRead": True},
        "answers": {
            "revision": live["revision"],
            "sessionId": "session",
            "turnId": "turn",
            "taskId": "task",
            "inputRevision": 2,
        },
    }
    path = Path(__file__).parents[2] / "podview/src/lib/answers/owner.ts"
    script = f"""import {{ownedAnswers}} from {json.dumps(path.as_uri())};
let input='';for await(const chunk of process.stdin) input+=chunk;
const {{live,snapshot,now}}=JSON.parse(input);
const [answer]=ownedAnswers(live,snapshot,0,now).items;
process.stdout.write(JSON.stringify({{kind: answer.kind, provenance: answer.provenance}}));"""
    completed = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        input=json.dumps({"live": live, "snapshot": snapshot, "now": time.time() * 1000}),
        text=True,
        capture_output=True,
        timeout=10,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    admitted = json.loads(completed.stdout)
    assert admitted["kind"] == live["items"][0]["family"]
    assert admitted["provenance"] == live["items"][0]["provenance"]
