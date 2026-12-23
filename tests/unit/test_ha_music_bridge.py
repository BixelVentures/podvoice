"""The panel's music bridge: queue, room moves and radio against fake PodConnect services (no HA core)."""

import asyncio
import importlib.util
import json
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest


class HomeAssistantError(Exception):
    pass


def _load():
    """The module with only the HA names it imports stubbed (unit tests run without HA core)."""

    def schema_part(*args, **kwargs):
        return repr((args, kwargs))

    voluptuous = {
        name: schema_part
        for name in ("All", "Match", "Schema", "Required", "Optional", "In", "Length", "Range")
    }
    voluptuous["Invalid"] = type("Invalid", (Exception,), {})
    stubs = {
        "voluptuous": voluptuous,
        "homeassistant": {},
        "homeassistant.config_entries": {"ConfigEntry": object},
        "homeassistant.core": {
            "HomeAssistant": object,
            "ServiceCall": object,
            "State": object,
            "SupportsResponse": SimpleNamespace(ONLY="only"),
            "callback": lambda function: function,
        },
        "homeassistant.exceptions": {
            "HomeAssistantError": HomeAssistantError,
            "Unauthorized": PermissionError,
        },
        "homeassistant.helpers": {"entity_registry": SimpleNamespace(async_get=None)},
    }
    saved = {name: sys.modules.get(name) for name in stubs}
    for name, values in stubs.items():
        stub = types.ModuleType(name)
        stub.__dict__.update(values)
        sys.modules[name] = stub
    try:
        source = Path(__file__).resolve().parents[2] / "custom_components/podvoice/music_bridge.py"
        spec = importlib.util.spec_from_file_location("podvoice_ha_music_bridge", source)
        loaded = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = loaded
        spec.loader.exec_module(loaded)
        return loaded
    finally:
        for name, previous in saved.items():
            if previous is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = previous


module = _load()

ENTRY = "entry1"
OPTION = "a" * 24
OTHER_OPTION = "b" * 24
URI = "spotify:track:" + "A" * 22
OTHER_URI = "spotify:track:" + "B" * 22


class Registry:
    def __init__(self, entries):
        self.entities = {entry.entity_id: entry for entry in entries}

    def async_get(self, entity_id):
        return self.entities.get(entity_id)


def registry_entry(entity_id, room, platform="podconnect"):
    return SimpleNamespace(
        entity_id=entity_id,
        domain="media_player",
        platform=platform,
        disabled_by=None,
        config_entry_id=ENTRY,
        unique_id=f"{ENTRY}_room_{room}",
    )


class Hass:
    def __init__(self, services, states):
        self.services = SimpleNamespace(has_service=self.has_service, async_call=self.call)
        self.handlers = services
        self.calls = []
        self.state_rows = states
        self.states = SimpleNamespace(get=lambda entity_id: self.state_rows.get(entity_id))
        self.config_entries = SimpleNamespace(async_entries=lambda domain: [])

    def has_service(self, domain, service):
        return domain == "podconnect" and service in self.handlers

    async def call(self, domain, service, data, blocking=True, return_response=False):
        self.calls.append((service, data))
        answer = self.handlers[service]
        if isinstance(answer, Exception):
            raise answer
        reply = answer(data) if callable(answer) else answer
        return await reply if asyncio.iscoroutine(reply) else reply


def state(entity_id, value="playing", **attributes):
    return SimpleNamespace(entity_id=entity_id, state=value, attributes=attributes)


def queue_value(items=None, actions=("play_queue_occurrence",)):
    return {
        "ok": True,
        "config_entry_id": ENTRY,
        "owner_epoch": "epoch",
        "poll_sequence": 4,
        "next_command_sequence": 9,
        "native": {"session_id": "s"},
        "route": {"r": 1},
        "queue": {
            "observation_id": "c" * 32,
            "session_id": "s",
            "queue_revision": 2,
            "expires_in_ms": 5000,
        },
        "actions": list(actions),
        "truncated": False,
        "items": items
        if items is not None
        else [
            {
                "option_id": OPTION,
                "index": 0,
                "uri": URI,
                "name": "Holocene",
                "artist": "Bon Iver",
                "artwork": "https://i.scdn.co/image/x",
            },
            {
                "option_id": OTHER_OPTION,
                "index": 1,
                "uri": OTHER_URI,
                "name": "Re: Stacks",
                "artist": "Bon Iver",
                "artwork": None,
            },
        ],
    }


SNAPSHOT = {
    "output": {
        "status": "observed",
        "binding": {
            "target_id": "engine",
            "native_room_id": "kitchen",
            "homepod_id": "hp1",
            "binding_id": "x",
        },
    }
}


@pytest.fixture
def setup(monkeypatch):
    # Every test starts without known song names, and the bridge's short re-reads do not wait.
    monkeypatch.setattr(module, "_NAMES", {})
    monkeypatch.setattr(module, "_NAME_WAIT", 0)

    def make(handlers=None, states=None):
        registry = Registry(
            [
                registry_entry("media_player.kokken", "kitchen"),
                registry_entry("media_player.stue", "living"),
            ]
        )
        monkeypatch.setattr(module.er, "async_get", lambda hass: registry)
        defaults = {
            "get_playback_snapshot": SNAPSHOT,
            "get_room_queue_controls": queue_value(),
            "prepare_room_queue": lambda data: {
                "ok": True,
                "prepare_id": "d" * 32,
                "request_id": data["request_id"],
            },
            "control_room_queue": {"ok": True, "outcome": "accepted"},
            "move_playback": {"kind": "configured_alias"},
        }
        rows = states or {
            "media_player.kokken": state(
                "media_player.kokken", podconnect_source="spotify", podconnect_account="own"
            ),
            "media_player.stue": state("media_player.stue", "idle"),
        }
        return Hass({**defaults, **(handlers or {})}, rows)

    return make


async def test_queue_reads_the_rooms_native_queue(setup):
    hass = setup()
    result = await module.music_queue(hass, "media_player.kokken")
    assert result["status"] == "ready"
    assert result["selectable"] is True
    assert [row["title"] for row in result["items"]] == ["Holocene", "Re: Stacks"]
    assert result["items"][0] == {
        "id": OPTION,
        "title": "Holocene",
        "artist": "Bon Iver",
        "artwork": "https://i.scdn.co/image/x",
        "uri": URI,
        "order": 1,
    }
    service, data = hass.calls[-1]
    assert service == "get_room_queue_controls"
    assert data == {
        "config_entry_id": ENTRY,
        "kind": "spotify_device",
        "target_id": "engine",
        "room_id": "kitchen",
        "homepod_id": "hp1",
        # A single song's start: Spotify's autoplay is what comes next (Speakers refuses the read without it).
        "autoplay_preview": True,
    }


LIST = "spotify:playlist:" + "F" * 22


async def test_the_queue_says_where_its_songs_come_from_without_asking_for_a_name(setup):
    items = [
        {**row, "origin": origin}
        for row, origin in zip(queue_value()["items"], ("queued", "context"), strict=True)
    ]
    value = {**queue_value(items), "context": {"uri": LIST, "type": "playlist"}}
    hass = setup({"get_room_queue_controls": value})
    result = await module.music_queue(hass, "media_player.kokken")
    assert [row["origin"] for row in result["items"]] == ["queued", "context"]
    assert result["context"] == {"uri": LIST, "kind": "playlist"}
    assert "get_context" not in [name for name, _ in hass.calls]


@pytest.mark.parametrize(
    "context", [None, "x", {}, {"uri": LIST, "type": "album"}, {"uri": URI, "type": "track"}]
)
async def test_an_origin_or_a_list_that_is_not_known_is_left_out(setup, context):
    items = [{**row, "origin": "smart"} for row in queue_value()["items"]]
    hass = setup({"get_room_queue_controls": {**queue_value(items), "context": context}})
    result = await module.music_queue(hass, "media_player.kokken")
    assert result["status"] == "ready"
    assert "context" not in result
    assert all("origin" not in row for row in result["items"])


async def test_queue_while_spotify_picks_the_autoplay_songs_is_pending(setup):
    pending = {**queue_value(items=[], actions=()), "autoplay": {"kind": "pending"}}
    hass = setup(handlers={"get_room_queue_controls": pending})
    result = await module.music_queue(hass, "media_player.kokken")
    assert result == {"ok": True, "status": "pending", "items": [], "selectable": False}
    assert "pending" in module.TRANSIENT


async def test_queue_is_honest_about_why_there_is_none(setup):
    other = setup(
        states={"media_player.kokken": state("media_player.kokken", podconnect_account="other")}
    )
    assert (await module.music_queue(other, "media_player.kokken"))["status"] == "other_account"
    assert other.calls == []
    radio = setup(
        states={"media_player.kokken": state("media_player.kokken", podconnect_source="radio")}
    )
    assert (await module.music_queue(radio, "media_player.kokken"))["status"] == "radio"
    idle = setup()
    assert (await module.music_queue(idle, "media_player.stue"))["status"] == "idle"
    elsewhere = setup(states={"media_player.stue": state("media_player.stue")})
    assert (await module.music_queue(elsewhere, "media_player.stue"))["status"] == "elsewhere"
    failing = setup(handlers={"get_playback_snapshot": HomeAssistantError("down")})
    assert (await module.music_queue(failing, "media_player.kokken"))["status"] == "unavailable"
    assert (await module.music_queue(setup(), "media_player.unknown"))["status"] == "not_podconnect"


RATE_LIMITED = {"ok": False, "error_kind": "rate_limited"}
SPEAKERS_BINDING = {
    "ok": True,
    "schema": "podconnect.room_queue_binding.v1",
    "config_entry_id": ENTRY,
    "target_id": "engine",
    "native_room_id": "kitchen",
    "homepod_id": "hp1",
    "source": "podconnect_speakers",
}


async def test_while_spotify_rate_limits_the_queue_comes_from_speakers(setup):
    # Green 29 Nov 08:53: Retry-After 8395 s, and the Kø page said »Køen kunne ikke hentes« all morning.
    hass = setup(
        handlers={"get_playback_snapshot": RATE_LIMITED, "get_room_queue_binding": SPEAKERS_BINDING}
    )
    result = await module.music_queue(hass, "media_player.kokken")
    assert result["status"] == "ready"
    assert [row["title"] for row in result["items"]] == ["Holocene", "Re: Stacks"]
    assert "wait" not in result
    assert [service for service, _ in hass.calls] == [
        "get_playback_snapshot",
        "get_room_queue_binding",
        "get_room_queue_controls",
    ]
    assert hass.calls[-1][1]["target_id"] == "engine"
    # A tap works the same way: the room's own queue jumps, prepared and committed once.
    hass.calls.clear()
    assert (await module.music_queue_play(hass, "media_player.kokken", OTHER_OPTION, OTHER_URI))[
        "ok"
    ]
    assert [service for service, _ in hass.calls].count("control_room_queue") == 1


async def test_while_rate_limited_without_a_speakers_queue_the_panel_is_told_to_wait(setup):
    for binding in (
        {"ok": False, "error_kind": "not_playing"},
        {**SPEAKERS_BINDING, "native_room_id": "living"},
    ):
        hass = setup(
            handlers={"get_playback_snapshot": RATE_LIMITED, "get_room_queue_binding": binding}
        )
        result = await module.music_queue(hass, "media_player.kokken")
        assert result["status"] in ("unobserved", "elsewhere")
        assert result["wait"] == "rate_limited"
        assert result["items"] == []


async def test_an_older_podconnect_without_the_speakers_binding_stays_unobserved(setup):
    hass = setup(handlers={"get_playback_snapshot": {"output": {"status": "unobserved"}}})
    result = await module.music_queue(hass, "media_player.kokken")
    assert result == {"ok": True, "status": "unobserved", "items": [], "selectable": False}
    assert [service for service, _ in hass.calls] == ["get_playback_snapshot"]


def enqueue_handlers():
    value = queue_value(items=[], actions=["enqueue_track"])
    value["native"].update(room_id="kitchen", target_id="engine", homepod_id="hp1")
    value["target"] = {"kind": "spotify_device", "target_id": "engine"}
    value["queue"]["queue_revision"] = 0

    def prepare(data):
        return {
            "ok": True,
            "prepare_id": "d" * 32,
            "queue": data["args"],
            **{
                k: data[k]
                for k in (
                    "config_entry_id",
                    "owner_epoch",
                    "request_id",
                    "command_sequence",
                    "native",
                    "route",
                )
            },
        }

    receipt = {
        "ok": True,
        "outcome": "accepted",
        "accepted_native": True,
        "config_entry_id": ENTRY,
        "owner_epoch": "epoch",
        "command_sequence": 9,
        "request_id": "epoch:9",
        "action": "enqueue_track",
        "target": value["target"],
    }
    return {
        "get_room_queue_controls": value,
        "prepare_room_queue": prepare,
        "control_room_queue": receipt,
    }


async def test_queue_add_commits_a_track_once_to_the_current_queue_without_playing(setup):
    hass = setup(handlers=enqueue_handlers())
    assert await module.music_queue_add(hass, "media_player.kokken", URI) == {
        "ok": True,
        "outcome": "confirmed",
    }
    assert [name for name, _ in hass.calls] == [
        "get_playback_snapshot",
        "get_room_queue_controls",
        "prepare_room_queue",
        "control_room_queue",
    ]
    _, read, prepare, commit = (data for _, data in hass.calls)
    assert read["queue_edit"] is True and "autoplay_preview" not in read
    assert prepare["action"] == "enqueue_track"
    assert prepare["room_id"] == "kitchen"
    assert prepare["args"] == {
        "observation_id": "c" * 32,
        "session_id": "s",
        "queue_revision": 0,
        "track_uri": URI,
    }
    assert commit == {**prepare, "prepare_id": "d" * 32}


@pytest.mark.parametrize(
    "uri", [None, "spotify:album:" + "A" * 22, URI + "\n", URI[:-1], "http://example.org"]
)
async def test_queue_add_refuses_non_tracks(setup, uri):
    hass = setup()
    assert (await module.music_queue_add(hass, "media_player.kokken", uri))["outcome"] == "rejected"
    assert hass.calls == []


@pytest.mark.parametrize(
    ("status", "source", "account"),
    [
        ("idle", "spotify", "own"),
        ("playing", "radio", "own"),
        ("playing", None, "own"),
        ("playing", "spotify", "other"),
        ("playing", "spotify", "unknown"),
    ],
)
async def test_queue_add_requires_our_active_spotify_room(setup, status, source, account):
    speaker = "media_player.kokken"
    hass = setup(
        states={
            speaker: state(speaker, status, podconnect_source=source, podconnect_account=account)
        }
    )
    assert (await module.music_queue_add(hass, speaker, URI))["outcome"] == "rejected"
    assert hass.calls == []


@pytest.mark.parametrize("status", ["paused", "buffering"])
async def test_queue_add_requires_playback_before_read_and_commit(setup, status):
    speaker = "media_player.kokken"
    hass = setup(handlers=enqueue_handlers())
    hass.state_rows[speaker].state = status
    assert (await module.music_queue_add(hass, speaker, URI))["outcome"] == "rejected"
    assert hass.calls == []

    hass.state_rows[speaker].state = "playing"
    prepare = hass.handlers["prepare_room_queue"]

    def interrupted(data):
        hass.state_rows[speaker].state = status
        return prepare(data)

    hass.handlers["prepare_room_queue"] = interrupted
    assert (await module.music_queue_add(hass, speaker, URI))["outcome"] == "rejected"
    assert [name for name, _ in hass.calls] == [
        "get_playback_snapshot",
        "get_room_queue_controls",
        "prepare_room_queue",
    ]


@pytest.mark.parametrize(
    "failure", ["room", "account", "session", "target", "revision", "prepare", "changed"]
)
async def test_queue_add_rejects_mismatched_or_lost_session_before_commit(setup, quick, failure):
    handlers = enqueue_handlers()
    value = handlers["get_room_queue_controls"]
    if failure == "room":
        value["native"]["room_id"] = "living"
    elif failure == "account":
        value["config_entry_id"] = "different"
    elif failure == "session":
        value["native"]["session_id"] = "different"
    elif failure == "target":
        value["native"]["target_id"] = "different"
    elif failure == "revision":
        value["queue"]["queue_revision"] = -1
    else:
        prepare = handlers["prepare_room_queue"]

        def changed(data):
            prepared = prepare(data)
            if failure == "prepare":
                prepared["queue"] = {**data["args"], "track_uri": OTHER_URI}
            else:
                hass.state_rows["media_player.kokken"].attributes["podconnect_account"] = "other"
            return prepared

        handlers["prepare_room_queue"] = changed
    hass = setup(handlers=handlers)
    assert (await module.music_queue_add(hass, "media_player.kokken", URI))["outcome"] == "rejected"
    assert "control_room_queue" not in dict(hass.calls)


@pytest.mark.parametrize(
    "answer", [TimeoutError(), None, {"accepted_native": False}, {"request_id": "another"}]
)
async def test_queue_add_requires_a_matching_native_receipt_and_never_replays(setup, answer):
    handlers = enqueue_handlers()
    receipt = handlers["control_room_queue"]
    handlers["control_room_queue"] = {**receipt, **answer} if isinstance(answer, dict) else answer
    hass = setup(handlers=handlers)
    assert await module.music_queue_add(hass, "media_player.kokken", URI) == {
        "ok": False,
        "outcome": "unknown",
    }
    assert [name for name, _ in hass.calls].count("control_room_queue") == 1


async def test_queue_add_reports_a_native_refusal_without_retrying(setup):
    handlers = enqueue_handlers()
    handlers["control_room_queue"].update(ok=False, outcome="rejected", accepted_native=False)
    hass = setup(handlers=handlers)
    assert await module.music_queue_add(hass, "media_player.kokken", URI) == {
        "ok": False,
        "outcome": "rejected",
    }
    assert [name for name, _ in hass.calls].count("control_room_queue") == 1


async def test_queue_play_reads_again_then_prepares_and_commits_once(setup):
    hass = setup()
    result = await module.music_queue_play(hass, "media_player.kokken", OTHER_OPTION, OTHER_URI)
    assert result == {"ok": True, "outcome": "accepted"}
    services = [service for service, _ in hass.calls]
    assert services == [
        "get_playback_snapshot",
        "get_room_queue_controls",
        "prepare_room_queue",
        "control_room_queue",
    ]
    commit = hass.calls[-1][1]
    assert commit["prepare_id"] == "d" * 32
    assert commit["request_id"] == "epoch:9"
    assert commit["args"]["occurrence_id"] == OTHER_OPTION
    assert (
        commit["room_id"] == "kitchen"
        and commit["homepod_id"] == "hp1"
        and commit["target_id"] == "engine"
    )


@pytest.fixture
def quick(monkeypatch):
    monkeypatch.setattr(module, "_CHOICE_RETRY", 0.01)
    monkeypatch.setattr(module, "_CHOICE_BUDGET", 0.2)
    monkeypatch.setattr(module, "_ADD_BUDGET", 0.2, raising=False)


QUEUE_SERVICES = {
    "get_playback_snapshot",
    "get_room_queue_controls",
    "prepare_room_queue",
    "control_room_queue",
}


async def test_queue_play_reads_and_prepares_again_until_podconnect_offers_the_jump(setup, quick):
    # Green 29 Nov: a tap right after a poll found PodConnect's offer not ready (no action yet). Nothing was sent,
    # so the choice is read and prepared again; it is committed exactly once.
    reads = []

    def controls(data):
        reads.append(data)
        return queue_value(actions=() if len(reads) < 3 else ("play_queue_occurrence",))

    hass = setup(handlers={"get_room_queue_controls": controls})
    result = await module.music_queue_play(hass, "media_player.kokken", OTHER_OPTION, OTHER_URI)
    assert result == {"ok": True, "outcome": "accepted"}
    services = [service for service, _ in hass.calls]
    assert services.count("get_room_queue_controls") == 3
    assert services.count("prepare_room_queue") == 1
    assert services.count("control_room_queue") == 1


async def test_queue_play_never_commits_after_the_room_was_paused_meanwhile(setup, quick):
    # Green check 29 Nov 11:17: a queue tap's first preparation was refused while the room was paused at the same
    # moment; the choice was prepared again and committed after the pause, so the music started again by itself.
    # The pause is the newer wish: a playing room that stops playing ends the choice, nothing is sent.
    hass = None

    def refused_while_paused(data):
        hass.state_rows["media_player.kokken"] = state(
            "media_player.kokken", "paused", podconnect_source="spotify", podconnect_account="own"
        )
        return {"ok": False}

    hass = setup(handlers={"prepare_room_queue": refused_while_paused})
    result = await module.music_queue_play(hass, "media_player.kokken", OTHER_OPTION, OTHER_URI)
    assert result == {"ok": False, "outcome": "rejected", "reason": "paused"}
    services = [service for service, _ in hass.calls]
    assert services.count("prepare_room_queue") == 1
    assert "control_room_queue" not in services


async def test_queue_play_gives_up_honestly_and_never_starts_anything_else(setup, quick):
    hass = setup(handlers={"get_room_queue_controls": queue_value(actions=())})
    result = await module.music_queue_play(hass, "media_player.kokken", OPTION, URI)
    assert result == {"ok": False, "outcome": "rejected", "reason": "read_only"}
    # Only the room's own queue is ever asked: never a new start with the queue's songs (no play_media, no
    # Web API list start, which makes a spotify:webapi: context Speakers cannot follow).
    assert {service for service, _ in hass.calls} <= QUEUE_SERVICES
    assert "control_room_queue" not in [service for service, _ in hass.calls]


async def test_queue_play_failed_preparation_is_prepared_again_never_committed_twice(setup, quick):
    prepared = []

    def prepare(data):
        prepared.append(data)
        if len(prepared) == 1:
            return {"ok": False, "error_kind": "room_queue_unavailable"}
        return {"ok": True, "prepare_id": "d" * 32, "request_id": data["request_id"]}

    hass = setup(handlers={"prepare_room_queue": prepare})
    result = await module.music_queue_play(hass, "media_player.kokken", OPTION, URI)
    assert result == {"ok": True, "outcome": "accepted"}
    assert len(prepared) == 2
    assert [service for service, _ in hass.calls].count("control_room_queue") == 1


async def test_queue_play_finds_the_same_song_when_its_occurrence_was_renumbered(setup):
    # Autoplay's preview rows get new occurrence ids per read: the song shown once is still the choice.
    fresh = queue_value()
    fresh["items"][1] = {**fresh["items"][1], "option_id": "e" * 24}
    hass = setup(handlers={"get_room_queue_controls": fresh})
    result = await module.music_queue_play(hass, "media_player.kokken", OTHER_OPTION, OTHER_URI)
    assert result == {"ok": True, "outcome": "accepted"}
    assert hass.calls[-1][1]["args"]["occurrence_id"] == "e" * 24


async def test_queue_play_chooses_nothing_when_the_row_changed(setup):
    hass = setup()
    result = await module.music_queue_play(hass, "media_player.kokken", OPTION, OTHER_URI)
    assert result == {"ok": False, "outcome": "rejected", "reason": "queue_changed"}
    assert "prepare_room_queue" not in [service for service, _ in hass.calls]


async def test_queue_play_after_the_send_is_unknown_never_resent(setup):
    hass = setup(handlers={"control_room_queue": HomeAssistantError("lost")})
    result = await module.music_queue_play(hass, "media_player.kokken", OPTION, URI)
    assert result == {"ok": False, "outcome": "unknown"}
    assert [service for service, _ in hass.calls].count("control_room_queue") == 1


KITCHEN = "media_player.kokken"


def offers_only_after(committed, waits):
    """PodConnect after a jump: its queue is read-only for `waits` reads, then it offers the next jump."""
    reads = {"left": 0}

    def controls(data):
        if committed:
            reads["left"] += 1
        return queue_value(actions=() if 0 < reads["left"] <= waits else ("play_queue_occurrence",))

    return controls


async def test_a_second_choice_right_after_a_jump_is_made_when_podconnect_offers_it(setup, quick):
    # Owner, 23 Dec: number 8, then at once the new number 2. PodConnect offers no jump right after a jump.
    committed = []

    def commit(data):
        committed.append(data["args"]["occurrence_id"])
        return {"ok": True, "outcome": "accepted"}

    hass = setup(
        handlers={
            "control_room_queue": commit,
            "get_room_queue_controls": offers_only_after(committed, 4),
        }
    )
    assert (await module.music_queue_play(hass, KITCHEN, OPTION, URI))["ok"]
    assert (await module.music_queue_play(hass, KITCHEN, OTHER_OPTION, OTHER_URI))["ok"]
    assert committed == [OPTION, OTHER_OPTION]


async def test_the_newest_choice_wins_over_one_that_still_waits_for_its_offer(setup, quick):
    committed, ready = [], []

    def commit(data):
        committed.append(data["args"]["occurrence_id"])
        return {"ok": True, "outcome": "accepted"}

    hass = setup(
        handlers={
            "control_room_queue": commit,
            "get_room_queue_controls": lambda data: queue_value(
                actions=("play_queue_occurrence",) if ready else ()
            ),
        }
    )
    first = asyncio.create_task(module.music_queue_play(hass, KITCHEN, OPTION, URI))
    await asyncio.sleep(0.03)
    second = asyncio.create_task(module.music_queue_play(hass, KITCHEN, OTHER_OPTION, OTHER_URI))
    await asyncio.sleep(0.03)
    ready.append(True)
    assert await first == {"ok": False, "outcome": "rejected", "reason": "superseded"}
    assert await second == {"ok": True, "outcome": "accepted"}
    assert committed == [OTHER_OPTION]


@pytest.mark.parametrize(
    "service",
    ["media_previous_track", "media_next_track", "media_pause", "play_media", "media_stop"],
)
@pytest.mark.parametrize("target", [KITCHEN, [KITCHEN]])
async def test_a_choice_still_waiting_is_dropped_by_a_newer_player_command(
    setup, quick, service, target
):
    ready = []
    hass = setup(
        handlers={
            "get_room_queue_controls": lambda data: queue_value(
                actions=("play_queue_occurrence",) if ready else ()
            )
        }
    )
    choice = asyncio.create_task(module.music_queue_play(hass, KITCHEN, OPTION, URI))
    await asyncio.sleep(0.03)
    module.follow_commands(
        hass,
        {"domain": "media_player", "service": service, "service_data": {"entity_id": target}},
    )
    ready.append(True)
    assert (await choice)["reason"] == "superseded"
    assert "control_room_queue" not in [name for name, _ in hass.calls]


async def test_commands_that_choose_nothing_or_another_room_leave_the_choice_alone(setup, quick):
    ready = []
    hass = setup(
        handlers={
            "get_room_queue_controls": lambda data: queue_value(
                actions=("play_queue_occurrence",) if ready else ()
            )
        }
    )
    choice = asyncio.create_task(module.music_queue_play(hass, KITCHEN, OPTION, URI))
    await asyncio.sleep(0.03)
    for domain, service, entity_id in (
        ("media_player", "volume_set", KITCHEN),
        ("media_player", "media_next_track", "media_player.stue"),
        ("light", "turn_off", KITCHEN),
        ("media_player", "media_pause", None),
    ):
        module.follow_commands(
            hass,
            {"domain": domain, "service": service, "service_data": {"entity_id": entity_id}},
        )
    ready.append(True)
    assert (await choice)["ok"]


async def test_a_screens_queue_read_never_comes_between_a_choice_and_its_commit(setup, quick):
    # PodConnect keeps one read for the whole house: any other read makes a choice not yet prepared invalid.
    latest = []

    async def controls(data):
        await asyncio.sleep(0.005)
        latest.append(f"{len(latest):032x}")
        value = queue_value()
        value["queue"]["observation_id"] = latest[-1]
        return value

    async def prepare(data):
        await asyncio.sleep(0.005)
        if data["args"]["observation_id"] != latest[-1]:
            return {"ok": False, "error_kind": "room_queue_unavailable"}
        return {"ok": True, "prepare_id": "d" * 32, "request_id": data["request_id"]}

    hass = setup(handlers={"get_room_queue_controls": controls, "prepare_room_queue": prepare})
    walls = [asyncio.create_task(module.music_queue(hass, KITCHEN)) for _ in range(6)]
    choice = await module.music_queue_play(hass, KITCHEN, OPTION, URI)
    assert choice == {"ok": True, "outcome": "accepted"}
    assert [name for name, _ in hass.calls].count("prepare_room_queue") == 1
    assert {(await wall)["status"] for wall in walls} == {"ready"}


def twice(*names):
    """A queue with the same song twice (URI) and other songs between, its occurrences named `names`."""
    uris = [URI, OTHER_URI, URI, "spotify:track:" + "C" * 22]
    return queue_value(
        items=[
            {"option_id": name * 24, "index": index, "uri": uri, "name": f"Sang {index}"}
            for index, (name, uri) in enumerate(zip(names, uris, strict=True))
        ]
    )


@pytest.mark.parametrize(
    ("following", "chosen"),
    [("spotify:track:" + "C" * 22, "3"), (OTHER_URI, "1"), (None, "1")],
)
async def test_the_same_song_twice_is_told_apart_by_the_song_after_it(setup, following, chosen):
    # The occurrences were named anew since the wall read them (a jump or a skip does that).
    hass = setup(handlers={"get_room_queue_controls": twice("1", "2", "3", "4")})
    result = await module.music_queue_play(hass, KITCHEN, "f" * 24, URI, following)
    assert result == {"ok": True, "outcome": "accepted"}
    assert hass.calls[-1][1]["args"]["occurrence_id"] == chosen * 24


async def test_a_row_pressed_right_after_pause_starts_the_music_again(setup, quick):
    # The pause lands after the tap on the row: the row is the newer press.
    def room(value):
        return state(KITCHEN, value, podconnect_source="spotify", podconnect_account="own")

    def controls(data):
        if [name for name, _ in hass.calls].count("get_room_queue_controls") == 1:
            hass.state_rows[KITCHEN] = room("paused")
        plays = hass.state_rows[KITCHEN].state == "playing"
        return queue_value(actions=("play_queue_occurrence",) if plays else ())

    resumed = []
    hass = setup(handlers={"get_room_queue_controls": controls})
    podconnect_call = hass.services.async_call

    async def services(domain, service, data, **options):
        if domain != "media_player":
            return await podconnect_call(domain, service, data, **options)
        resumed.append((service, data["entity_id"]))
        hass.state_rows[KITCHEN] = room("playing")
        return None

    hass.services.async_call = services
    module.follow_commands(
        hass,
        {
            "domain": "media_player",
            "service": "media_pause",
            "service_data": {"entity_id": [KITCHEN]},
        },
    )
    assert (await module.music_queue_play(hass, KITCHEN, OPTION, URI))["ok"]
    assert resumed == [("media_play", KITCHEN)]


async def test_a_choice_podconnect_never_sent_is_made_again_and_a_superseded_one_is_not(
    setup, quick
):
    receipts = [
        {"ok": False, "outcome": "rejected", "error_kind": "room_queue_not_sent"},
        {"ok": True, "outcome": "accepted"},
        {"ok": False, "outcome": "rejected", "error_kind": "room_queue_superseded"},
    ]
    hass = setup(handlers={"control_room_queue": lambda data: receipts.pop(0)})
    assert await module.music_queue_play(hass, KITCHEN, OPTION, URI) == {
        "ok": True,
        "outcome": "accepted",
    }
    assert await module.music_queue_play(hass, KITCHEN, OPTION, URI) == {
        "ok": False,
        "outcome": "rejected",
        "reason": "superseded",
    }
    assert receipts == []


async def test_a_row_waits_out_a_start_that_is_logging_in_and_is_sent_once_it_is_taken(
    setup, quick
):
    # Somebody's earlier start is logging in: PodConnect sends no row meanwhile (`room_queue_not_sent`, time after time).
    refused = {"ok": False, "outcome": "rejected", "error_kind": "room_queue_not_sent"}
    receipts = [refused, refused, refused, {"ok": True, "outcome": "accepted"}]
    hass = setup(handlers={"control_room_queue": lambda data: receipts.pop(0)})
    assert (await module.music_queue_play(hass, KITCHEN, OPTION, URI))["ok"]
    names = [name for name, _ in hass.calls]
    # Every new try is a new choice on a new read; the one that was taken is the last.
    assert receipts == []
    assert names.count("get_room_queue_controls") == names.count("prepare_room_queue") == 4


async def test_a_start_that_is_newer_than_the_row_ends_it_while_it_is_tried_again(setup, quick):
    def commit(data):
        module.follow_commands(
            hass,
            {
                "domain": "media_player",
                "service": "play_media",
                "service_data": {"entity_id": KITCHEN},
            },
        )
        return {"ok": False, "outcome": "rejected", "error_kind": "room_queue_not_sent"}

    hass = setup(handlers={"control_room_queue": commit})
    result = await module.music_queue_play(hass, KITCHEN, OPTION, URI)
    assert result == {"ok": False, "outcome": "rejected", "reason": "superseded"}
    assert [name for name, _ in hass.calls].count("control_room_queue") == 1


@pytest.mark.parametrize("named", [True, False])
async def test_the_row_that_still_plays_is_chosen_again_when_a_skip_takes_it_away(
    setup, quick, monkeypatch, named
):
    # Previous, and 0.1 s later the song that still plays: the row is the newer press, so it plays in the end.
    monkeypatch.setattr(module, "_SKIP_LANDS", 0.1, raising=False)
    now = "spotify:track:" + "D" * 22
    reads = []

    def controls(data):
        reads.append(1)
        if len(reads) < 3:
            return {**queue_value(), **({"playing": "e" * 24} if named else {})}
        hass.state_rows[KITCHEN].attributes["media_content_id"] = URI
        return queue_value(items=[{"option_id": "e" * 24, "index": 0, "uri": now, "name": "Nu"}])

    hass = setup(handlers={"get_room_queue_controls": controls})
    hass.state_rows[KITCHEN].attributes["media_content_id"] = now
    module.follow_commands(
        hass,
        {
            "domain": "media_player",
            "service": "media_previous_track",
            "service_data": {"entity_id": KITCHEN},
        },
    )
    assert (await module.music_queue_play(hass, KITCHEN, "e" * 24, now))["ok"]
    assert hass.calls[-1][0] == "control_room_queue"
    assert hass.calls[-1][1]["args"]["occurrence_id"] == "e" * 24


async def test_the_row_that_still_plays_is_answered_when_the_skip_changed_nothing(
    setup, quick, monkeypatch
):
    # Previous a while into a song starts it over: the song that plays is still the one that was asked for.
    monkeypatch.setattr(module, "_SKIP_LANDS", 0.05, raising=False)
    hass = setup(handlers={"get_room_queue_controls": {**queue_value(), "playing": "e" * 24}})
    module.follow_commands(
        hass,
        {
            "domain": "media_player",
            "service": "media_previous_track",
            "service_data": {"entity_id": KITCHEN},
        },
    )
    assert (await module.music_queue_play(hass, KITCHEN, "e" * 24, URI))["ok"]
    assert "control_room_queue" not in [name for name, _ in hass.calls]


async def test_many_screens_reading_at_once_share_the_read_that_waits(setup):
    async def controls(data):
        await asyncio.sleep(0.005)
        return queue_value()

    hass = setup(handlers={"get_room_queue_controls": controls})
    answers = await asyncio.gather(*(module.music_queue(hass, KITCHEN) for _ in range(8)))
    assert {answer["status"] for answer in answers} == {"ready"}
    assert [name for name, _ in hass.calls].count("get_room_queue_controls") <= 2


async def test_the_occurrence_that_plays_now_needs_nothing_sent(setup):
    # The same song stands further down too: the tapped occurrence is the one that plays, not that one.
    plays = {**queue_value(), "playing": "e" * 24}
    hass = setup(handlers={"get_room_queue_controls": plays})
    assert await module.music_queue_play(hass, KITCHEN, "e" * 24, URI) == {
        "ok": True,
        "outcome": "accepted",
    }
    assert "prepare_room_queue" not in [name for name, _ in hass.calls]


async def test_the_occurrence_that_is_paused_now_is_resumed_and_nothing_is_jumped(setup, quick):
    # The wall still shows the row, but its song is the current one by now, and the room is paused.
    plays = {**queue_value(actions=()), "playing": "e" * 24}
    hass = setup(handlers={"get_room_queue_controls": plays})
    hass.state_rows[KITCHEN] = state(
        KITCHEN, "paused", podconnect_source="spotify", podconnect_account="own"
    )
    podconnect_call, resumed = hass.services.async_call, []

    async def services(domain, service, data, **options):
        if domain != "media_player":
            return await podconnect_call(domain, service, data, **options)
        resumed.append((service, data["entity_id"]))
        hass.state_rows[KITCHEN] = state(
            KITCHEN, podconnect_source="spotify", podconnect_account="own"
        )
        return None

    hass.services.async_call = services
    assert (await module.music_queue_play(hass, KITCHEN, "e" * 24, URI))["ok"]
    assert resumed == [("media_play", KITCHEN)]
    assert "control_room_queue" not in [name for name, _ in hass.calls]


async def test_a_song_is_never_added_after_the_wall_has_stopped_waiting(setup, quick):
    handlers = enqueue_handlers()
    prepare = handlers["prepare_room_queue"]

    async def slow(data):
        await asyncio.sleep(0.25)
        return prepare(data)

    hass = setup(handlers={**handlers, "prepare_room_queue": slow})
    assert (await module.music_queue_add(hass, KITCHEN, URI))["outcome"] == "rejected"
    assert "control_room_queue" not in [name for name, _ in hass.calls]


async def test_a_second_tap_while_a_song_is_being_added_is_the_same_wish(setup):
    handlers = enqueue_handlers()
    receipt = handlers["control_room_queue"]

    async def slow(data):
        await asyncio.sleep(0.02)
        return receipt

    hass = setup(handlers={**handlers, "control_room_queue": slow})
    taps = [asyncio.create_task(module.music_queue_add(hass, KITCHEN, URI)) for _ in range(2)]
    assert [(await tap)["ok"] for tap in taps] == [True, True]
    assert [name for name, _ in hass.calls].count("control_room_queue") == 1


@pytest.mark.parametrize("wants", ["play", "add"])
async def test_a_choice_does_not_wait_for_a_queue_read_that_hangs(setup, monkeypatch, wants):
    # Any room's read: PodConnect has one queue desk for the whole house. The read starts over after the choice.
    monkeypatch.setattr(module, "_READ_YIELDS", 0.02, raising=False)
    handlers, reads = enqueue_handlers(), []
    value = handlers["get_room_queue_controls"]
    value["actions"] = [*value["actions"], "play_queue_occurrence"]
    value["items"] = queue_value()["items"]

    async def controls(data):
        reads.append(1)
        if len(reads) == 1:
            await asyncio.sleep(60)
        return value

    hass = setup(handlers={**handlers, "get_room_queue_controls": controls})
    wall = asyncio.create_task(module.music_queue(hass, KITCHEN))
    await asyncio.sleep(0.01)
    asked = (
        module.music_queue_play(hass, KITCHEN, OPTION, URI)
        if wants == "play"
        else module.music_queue_add(hass, KITCHEN, URI)
    )
    assert (await asyncio.wait_for(asked, 1))["ok"]
    assert [name for name, _ in hass.calls].count("control_room_queue") == 1
    assert (await asyncio.wait_for(wall, 3))["status"] == "ready"


async def test_a_row_the_last_jump_passed_over_can_be_chosen_while_podconnect_offers_it(setup):
    passed = {**queue_value(), "passed": ["e" * 24]}
    hass = setup(handlers={"get_room_queue_controls": passed})
    gone = "spotify:track:" + "D" * 22
    assert (await module.music_queue_play(hass, KITCHEN, "e" * 24, gone))["ok"]
    assert hass.calls[-1][1]["args"]["occurrence_id"] == "e" * 24
    assert (await module.music_queue_play(hass, KITCHEN, "f" * 24, gone))[
        "reason"
    ] == "queue_changed"


async def test_the_songs_heard_before_are_told_newest_last_and_can_be_chosen(setup):
    # The newest is the last one, also when PodConnect tells more than the wall draws.
    row = queue_value()["items"][0]
    heard = [{**row, "option_id": f"{n:024x}", "name": f"Hørt {n}"} for n in range(22)]
    hass = setup(handlers={"get_room_queue_controls": {**queue_value(), "played": heard}})
    told = (await module.music_queue(hass, KITCHEN))["played"]
    assert [song["id"] for song in told] == [f"{n:024x}" for n in range(2, 22)]
    assert (await module.music_queue_play(hass, KITCHEN, f"{21:024x}", row["uri"]))["ok"]
    assert hass.calls[-1][1]["args"]["occurrence_id"] == f"{21:024x}"


async def test_none_heard_yet_is_not_the_same_as_a_podconnect_that_does_not_tell(setup):
    hass = setup(handlers={"get_room_queue_controls": {**queue_value(), "played": []}})
    assert (await module.music_queue(hass, KITCHEN))["played"] == []
    hass = setup(handlers={"get_room_queue_controls": queue_value()})
    assert "played" not in await module.music_queue(hass, KITCHEN)


async def test_a_short_idle_between_two_songs_does_not_end_the_choice(setup, quick):
    # The song pressed before this one begins: the room is idle for a moment. Nobody paused it.
    def room(value):
        return state(KITCHEN, value, podconnect_source="spotify", podconnect_account="own")

    reads = []

    def controls(data):
        reads.append(1)
        if len(reads) > 1:
            return queue_value()
        rows = hass.state_rows
        rows[KITCHEN] = room("idle")
        asyncio.get_running_loop().call_later(0.01, rows.__setitem__, KITCHEN, room("playing"))
        return queue_value(actions=())

    hass = setup(handlers={"get_room_queue_controls": controls})
    assert (await module.music_queue_play(hass, KITCHEN, OTHER_OPTION, OTHER_URI))["ok"]


@pytest.mark.parametrize("pressed", [True, False])
async def test_queue_add_waits_for_the_offer_only_right_after_a_press(setup, quick, pressed):
    handlers, reads = enqueue_handlers(), []
    value = handlers["get_room_queue_controls"]

    def controls(data):
        reads.append(1)
        return value if len(reads) > 2 else {**value, "actions": []}

    hass = setup(handlers={**handlers, "get_room_queue_controls": controls})
    if pressed:
        module.follow_commands(
            hass,
            {
                "domain": "media_player",
                "service": "media_next_track",
                "service_data": {"entity_id": KITCHEN},
            },
        )
    assert (await module.music_queue_add(hass, KITCHEN, URI))["ok"] is pressed
    assert len(reads) == (3 if pressed else 1)


async def test_queue_add_prepares_again_when_nothing_was_sent_and_commits_once(setup, quick):
    handlers = enqueue_handlers()
    prepare, prepares = handlers["prepare_room_queue"], []

    def refused_first(data):
        prepares.append(data)
        if len(prepares) == 1:
            return {"ok": False, "error_kind": "room_queue_unavailable"}
        return prepare(data)

    hass = setup(handlers={**handlers, "prepare_room_queue": refused_first})
    assert (await module.music_queue_add(hass, KITCHEN, URI))["ok"]
    assert [name for name, _ in hass.calls].count("control_room_queue") == 1


async def test_a_double_tap_whose_first_tap_already_plays_is_not_a_refusal(setup):
    plays = "spotify:track:" + "D" * 22
    hass = setup(
        states={
            KITCHEN: state(
                KITCHEN,
                podconnect_source="spotify",
                podconnect_account="own",
                media_content_id=plays,
            )
        }
    )
    assert await module.music_queue_play(hass, KITCHEN, "f" * 24, plays) == {
        "ok": True,
        "outcome": "accepted",
    }
    assert "prepare_room_queue" not in [name for name, _ in hass.calls]


async def test_queue_play_refuses_another_account(setup):
    hass = setup(
        states={"media_player.kokken": state("media_player.kokken", podconnect_account="other")}
    )
    result = await module.music_queue_play(hass, "media_player.kokken", OPTION, URI)
    assert result["reason"] == "other_account"
    assert hass.calls == []


async def test_move_uses_podconnects_room_alias(setup):
    hass = setup()
    result = await module.music_move(hass, "media_player.kokken", "media_player.stue")
    assert result == {"ok": True, "outcome": "accepted"}
    assert hass.calls == [
        (
            "move_playback",
            {"config_entry_id": ENTRY, "kind": "configured_alias", "target_id": "living"},
        )
    ]


async def test_move_never_moves_another_accounts_music_and_failures_are_unknown(setup):
    other = setup(
        states={"media_player.kokken": state("media_player.kokken", podconnect_account="other")}
    )
    assert (await module.music_move(other, "media_player.kokken", "media_player.stue"))[
        "reason"
    ] == "other_account"
    assert other.calls == []
    same = setup()
    assert (await module.music_move(same, "media_player.kokken", "media_player.kokken"))[
        "reason"
    ] == "same_room"
    failing = setup(handlers={"move_playback": HomeAssistantError("half way")})
    assert await module.music_move(failing, "media_player.kokken", "media_player.stue") == {
        "ok": False,
        "outcome": "unknown",
    }


def podconnect_error(key, outcome=None, domain="podconnect"):
    """An error as PodConnect raises it (custom_components/podconnect/reasons.py); its text is never shown."""
    error = HomeAssistantError("Køkken: timed out")
    error.translation_domain, error.translation_key = domain, key
    error.translation_placeholders = {"room": "Køkken", **({"outcome": outcome} if outcome else {})}
    return error


UNKNOWN = {"ok": False, "outcome": "unknown"}
# What PodConnect raised, and what the wall is told: a refusal only when PodConnect says that nothing happened.
TOLD = [
    (podconnect_error("spotify_paused", "nothing_happened"), "spotify_paused"),
    (podconnect_error("speaker_unreachable", "nothing_happened"), "speaker_unreachable"),
    (podconnect_error("spotify_login_needed", "nothing_happened"), "spotify_login_needed"),
    (podconnect_error("profile_plays_elsewhere", "nothing_happened"), "profile_plays_elsewhere"),
    (podconnect_error("room_action_not_allowed"), "room_action_not_allowed"),
    (podconnect_error("speaker_unreachable", "unknown"), None),
    (podconnect_error("no_answer", "unknown"), None),
    (podconnect_error("no_answer", "nothing_happened"), None),
    (podconnect_error("spotify_paused"), None),
    (podconnect_error("Et rum i huset", "nothing_happened"), None),
    (podconnect_error("spotify_paused", "nothing_happened", domain="other"), None),
]


@pytest.mark.parametrize(("error", "reason"), TOLD)
async def test_a_move_carries_podconnects_own_code_and_an_unknown_outcome_stays_unknown(
    setup, error, reason
):
    hass = setup(handlers={"move_playback": error})
    result = await module.music_move(hass, "media_player.kokken", "media_player.stue")
    assert result == ({"ok": False, "outcome": "rejected", "reason": reason} if reason else UNKNOWN)
    assert [service for service, _ in hass.calls].count("move_playback") == 1


@pytest.mark.parametrize(("error", "reason"), TOLD)
async def test_a_sent_queue_row_carries_podconnects_own_code_and_is_never_sent_again(
    setup, error, reason
):
    hass = setup(handlers={"control_room_queue": error})
    result = await module.music_queue_play(hass, "media_player.kokken", OPTION, URI)
    assert result == ({"ok": False, "outcome": "rejected", "reason": reason} if reason else UNKNOWN)
    assert [service for service, _ in hass.calls].count("control_room_queue") == 1


@pytest.mark.parametrize(("error", "reason"), TOLD)
async def test_a_queue_row_that_could_not_be_prepared_says_why_and_sent_nothing(
    setup, quick, error, reason
):
    hass = setup(handlers={"prepare_room_queue": error})
    result = await module.music_queue_play(hass, "media_player.kokken", OPTION, URI)
    assert result == {"ok": False, "outcome": "rejected", "reason": reason or "unavailable"}
    services = [service for service, _ in hass.calls]
    # Preparing has no effect, so it is tried again as before; a no that waiting cannot change is an answer at once.
    at_once = ("room_action_not_allowed", "spotify_login_needed", "profile_plays_elsewhere")
    assert (services.count("prepare_room_queue") > 1) == (reason not in at_once)
    assert "control_room_queue" not in services


@pytest.mark.parametrize(
    ("error", "told"),
    [
        (
            podconnect_error("speaker_unreachable", "nothing_happened"),
            {"ok": False, "outcome": "rejected", "reason": "speaker_unreachable"},
        ),
        (podconnect_error("no_answer", "unknown"), UNKNOWN),
    ],
)
async def test_a_resume_that_fails_carries_podconnects_own_code(setup, quick, error, told):
    hass = setup(
        handlers={"get_room_queue_controls": queue_value(actions=()), "media_play": error},
        states=_paused_rows(),
    )
    assert await module.music_queue_play(hass, "media_player.kokken", OPTION, URI) == told
    assert [service for service, _ in hass.calls].count("media_play") == 1


async def test_a_refusal_for_a_lost_login_names_the_account_and_nothing_else(setup):
    error = podconnect_error("spotify_login_needed", "nothing_happened")
    error.translation_placeholders["account"] = "Nora"
    hass = setup(handlers={"move_playback": error})
    result = await module.music_move(hass, "media_player.kokken", "media_player.stue")
    told = {"ok": False, "outcome": "rejected", "reason": "spotify_login_needed", "login": "Nora"}
    assert result == told


class Response:
    def __init__(self, status, body):
        self.status = status
        raw = json.dumps(body).encode()
        self.content = SimpleNamespace(read=self._read(raw))

    @staticmethod
    def _read(raw):
        async def read(limit):
            return raw[:limit]

        return read

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False


class Session:
    def __init__(self, state, action=None):
        self.state = state
        self.action = action
        self.requests = []

    def request(self, method, url, json=None, headers=None, allow_redirects=True):
        self.requests.append((method, url, json, headers))
        if method == "GET":
            return Response(200, self.state)
        if isinstance(self.action, Exception):
            raise self.action
        return Response(
            200,
            {
                "schema": "podconnect.radio-action.v1",
                "action_id": json["action_id"],
                "status": self.action or "accepted",
                "retry_allowed": False,
            },
        )


RADIO = {
    "schema": "podconnect.radio.v1",
    "enabled": True,
    "blocked_reasons": [],
    # Speakers lists P3 first; the bridge shows the catalogue's order, P1 first (owner, 25 Nov).
    "stations": [
        {"id": station, "name": name}
        for station, name in sorted(module.STATIONS, key=lambda row: row[0] != "p3")
    ],
    "targets": [
        {
            "id": "kitchen",
            "name": "Køkken",
            "availability": "available",
            "selectable": True,
            "default": True,
        },
        {
            "id": "living",
            "name": "Stue",
            "availability": "available",
            "selectable": True,
            "default": False,
        },
    ],
    "capabilities": ["start", "stop", "move", "volume"],
    "actions": ["start"],
    "state": "idle",
    "station_id": "",
    "target_id": "",
    "generation": 3,
    "revision": 7,
    "process_id": "p",
    "owner_generation": 1,
    "source_kind": "none",
    "volume_percent": None,
}


async def endpoint(hass):
    return "http://speakers:8080", "secret"


async def test_radio_state_names_each_targets_ha_player(setup):
    hass = setup()
    radio = module.Radio(hass, endpoint=endpoint, session=Session(RADIO))
    result = await radio.state()
    assert result["available"] is True
    assert [station["name"] for station in result["stations"]] == [
        "P1",
        "P3",
        "P4 Østjylland",
        "P6 Beat",
        "P8 Jazz",
    ]
    assert result["targets"][0]["entity_id"] == "media_player.kokken"
    assert result["targets"][1]["entity_id"] == "media_player.stue"
    assert result["station_id"] is None and result["actions"] == ["start"]
    assert radio.session.requests[0][3]["X-PodConnect-Token"] == "secret"


async def test_radio_start_sends_once_with_the_read_revision(setup):
    session = Session(RADIO)
    radio = module.Radio(setup(), endpoint=endpoint, session=session)
    assert await radio.act("start", "p3", "kitchen", None) == {"ok": True, "outcome": "accepted"}
    method, url, body, _ = session.requests[-1]
    assert (method, url) == ("POST", "http://speakers:8080/api/radio/action")
    assert body["station_id"] == "p3" and body["target_id"] == "kitchen"
    assert body["expected_revision"] == 7 and body["expected_generation"] == 3


async def test_radio_refuses_what_speakers_does_not_offer_and_unknown_after_send(setup):
    session = Session(RADIO)
    radio = module.Radio(setup(), endpoint=endpoint, session=session)
    assert (await radio.act("stop", None, None, None))["outcome"] == "rejected"
    assert all(method == "GET" for method, *_ in session.requests)
    lost = module.Radio(setup(), endpoint=endpoint, session=Session(RADIO, action=TimeoutError()))
    assert await lost.act("start", "p1", "living", None) == {"ok": False, "outcome": "unknown"}


async def test_radio_unreachable_or_unconfigured_is_said_so(setup):
    async def missing(hass):
        raise module.RadioUnavailable("not_configured")

    radio = module.Radio(setup(), endpoint=missing, session=Session(RADIO))
    assert await radio.state() == {"ok": True, "available": False, "reason": "not_configured"}
    hass = setup()
    with pytest.raises(module.RadioUnavailable):
        await module.radio_endpoint(hass)


# ---- Speaker rooms and Find musik shelves ---------------------------------------------------------------------


def rooms_hass(monkeypatch, targets, entries):
    hass = Hass({"get_targets_with_room_context": {"targets": targets}}, {})
    hass.config_entries = SimpleNamespace(
        async_entries=lambda domain: (
            [SimpleNamespace(entry_id=ENTRY)] if domain == "podconnect" else []
        )
    )
    monkeypatch.setattr(module.er, "async_get", lambda _hass: Registry(entries))
    return hass


async def test_speaker_rooms_come_from_podconnect_room_rules(monkeypatch):
    targets = [
        {
            "kind": "configured_alias",
            "target_id": "kokken",
            "ha_area": {"id": "kokken", "name": "Køkkenalrum"},
        },
        {"kind": "configured_alias", "target_id": "viggo"},
        {"kind": "observed_output", "target_id": "123", "ha_area": {"id": "x", "name": "X"}},
    ]
    entries = [
        registry_entry("media_player.kokkenalrum_homepod", "kokken"),
        registry_entry("media_player.viggos_homepod_2", "viggo"),
    ]
    hass = rooms_hass(monkeypatch, targets, entries)
    result = await module.speaker_rooms(hass)
    assert result == {
        "ok": True,
        "speakers": [
            {
                "entity_id": "media_player.kokkenalrum_homepod",
                "area_id": "kokken",
                "area_name": "Køkkenalrum",
            }
        ],
        "errors": [],
    }
    assert hass.calls == [("get_targets_with_room_context", {"config_entry_id": ENTRY})]


async def test_speaker_rooms_does_not_cache_a_failed_alias_read_as_empty(monkeypatch):
    # PodConnect can list devices and outputs when the native player has no Spotify session.
    hass = rooms_hass(monkeypatch, [{"kind": "observed_output", "target_id": "x"}], [])
    response = hass.handlers["get_targets_with_room_context"]
    response["errors"] = {"configured_alias": "unavailable"}
    assert await module.speaker_rooms(hass) == {
        "ok": False,
        "speakers": [],
        "errors": ["podconnect_unavailable"],
    }
    response["errors"] = {}
    assert await module.speaker_rooms(hass) == {"ok": True, "speakers": [], "errors": []}
    response["errors"] = {"configured_alias": "not_configured"}
    assert await module.speaker_rooms(hass) == {"ok": True, "speakers": [], "errors": []}


async def test_speaker_rooms_uses_valid_aliases_despite_unrelated_errors(monkeypatch):
    targets = [{"kind": "configured_alias", "target_id": "k", "ha_area": {"id": "k", "name": "K"}}]
    hass = rooms_hass(monkeypatch, targets, [registry_entry("media_player.homepod", "k")])
    response = hass.handlers["get_targets_with_room_context"]
    response["errors"] = {"spotify_device": "unavailable", "observed_output": "unavailable"}
    assert await module.speaker_rooms(hass) == {
        "ok": True,
        "speakers": [{"entity_id": "media_player.homepod", "area_id": "k", "area_name": "K"}],
        "errors": [],
    }
    response["errors"] = ["invalid"]
    assert await module.speaker_rooms(hass) == {
        "ok": False,
        "speakers": [],
        "errors": ["unreadable"],
    }


async def test_speaker_rooms_unreachable_podconnect_is_reported_not_guessed(monkeypatch):
    hass = rooms_hass(monkeypatch, [], [])
    hass.handlers["get_targets_with_room_context"] = HomeAssistantError("down")
    result = await module.speaker_rooms(hass)
    assert result == {"ok": False, "speakers": [], "errors": ["podconnect_unavailable"]}


def profile_rooms(monkeypatch, *others):
    """The home that answers for its rooms, beside other PodConnect entries that have none."""
    targets = [{"kind": "configured_alias", "target_id": "k", "ha_area": {"id": "k", "name": "K"}}]
    hass = rooms_hass(monkeypatch, targets, [registry_entry("media_player.homepod", "k")])
    answer = hass.handlers["get_targets_with_room_context"]

    def only_the_home(data):
        if data["config_entry_id"] != ENTRY:
            raise HomeAssistantError("not active")
        return answer

    hass.handlers["get_targets_with_room_context"] = only_the_home
    entries = [SimpleNamespace(entry_id=ENTRY, data={}, disabled_by=None), *others]
    hass.config_entries = SimpleNamespace(async_entries=lambda domain: entries)
    return hass


@pytest.mark.parametrize(
    "other",
    [
        SimpleNamespace(entry_id="p", data={"home_entry_id": ENTRY}, disabled_by=None),
        SimpleNamespace(entry_id="d", data={}, disabled_by="user"),
    ],
    ids=["a family member's profile", "a disabled account"],
)
async def test_an_account_without_rooms_does_not_take_the_homes_speakers_away(monkeypatch, other):
    result = await module.speaker_rooms(profile_rooms(monkeypatch, other))
    assert result["ok"] is True and result["errors"] == []
    assert [row["entity_id"] for row in result["speakers"]] == ["media_player.homepod"]


async def test_a_failing_second_home_is_still_reported(monkeypatch):
    broken = SimpleNamespace(entry_id="b", data={}, disabled_by=None)
    result = await module.speaker_rooms(profile_rooms(monkeypatch, broken))
    assert (result["ok"], result["errors"]) == (False, ["podconnect_unavailable"])


async def test_music_shelf_keeps_only_valid_tracks_and_https_artwork():
    hass = Hass(
        {
            "top_tracks": {
                "tracks": [
                    {
                        "name": "Holocene",
                        "artist": "Bon Iver",
                        "uri": URI,
                        "artwork": {"url": "https://a/b"},
                    },
                    {"name": "Bad", "uri": "spotify:album:x"},
                    {"name": "Plain", "uri": OTHER_URI, "artwork": "http://insecure"},
                ]
            }
        },
        {},
    )
    result = await module.music_shelf(hass, "top_tracks")
    assert result["ok"] is True
    assert [row["uri"] for row in result["tracks"]] == [URI, OTHER_URI]
    assert result["tracks"][0]["artwork"] == "https://a/b"
    assert result["tracks"][1]["artwork"] is None
    assert hass.calls == [("top_tracks", {})]


async def test_music_shelf_while_spotify_asks_us_to_wait_keeps_the_last_rows_marked():
    rows = {"tracks": [{"name": "Holocene", "artist": "Bon Iver", "uri": URI}]}
    hass = Hass({"top_tracks": rows}, {})
    hass.data = {}
    first = await module.music_shelf(hass, "top_tracks")
    assert first["ok"] is True
    hass.handlers["top_tracks"] = HomeAssistantError(
        "Spotify rate limited top_tracks; try again later"
    )
    later = await module.music_shelf(hass, "top_tracks")
    assert later == {"ok": True, "tracks": first["tracks"], "stale": "rate_limited"}
    never = await module.music_shelf(hass, "recently_played")
    assert never == {"ok": False, "error": "podconnect_unavailable", "tracks": []}
    hass.handlers["recently_played"] = HomeAssistantError("Spotify rate limited recently_played")
    assert (await module.music_shelf(hass, "recently_played"))["error"] == "rate_limited"


async def test_a_kept_shelf_belongs_to_the_profile_it_was_read_for():
    account = SimpleNamespace(
        entry_id=ENTRY,
        data={},
        disabled_by=None,
        runtime_data=SimpleNamespace(active=True, account_key="nora"),
    )
    hass = Hass({"top_tracks": {"tracks": [{"name": "Noras", "artist": "A", "uri": URI}]}}, {})
    hass.data = {}
    hass.config_entries = SimpleNamespace(async_entries=lambda domain: [account])
    assert (await module.music_shelf(hass, "top_tracks"))["ok"] is True
    hass.handlers["top_tracks"] = HomeAssistantError("Spotify rate limited top_tracks")
    account.runtime_data = SimpleNamespace(active=True, account_key="emil")
    assert (await module.music_shelf(hass, "top_tracks"))["error"] == "rate_limited"
    account.runtime_data = SimpleNamespace(active=True, account_key="nora")
    assert (await module.music_shelf(hass, "top_tracks"))["tracks"][0]["name"] == "Noras"


def _paused_rows():
    return {
        "media_player.kokken": state(
            "media_player.kokken", "paused", podconnect_source="spotify", podconnect_account="own"
        ),
        "media_player.stue": state("media_player.stue", "idle"),
    }


async def test_paused_queue_is_shown_read_only(setup):
    # Green 30 Nov 09:18: paused (OwnTone stopped) PodConnect shows the engine's queue without a route or a jump.
    read_only = {**queue_value(actions=()), "route": None}
    hass = setup(handlers={"get_room_queue_controls": read_only}, states=_paused_rows())
    result = await module.music_queue(hass, "media_player.kokken")
    assert result["status"] == "ready"
    assert [row["title"] for row in result["items"]] == ["Holocene", "Re: Stacks"]
    assert result["selectable"] is False


async def test_a_tap_while_paused_resumes_once_then_jumps_to_the_row(setup, quick):
    hass = None
    resumed = []

    def controls(data):
        # Read-only while paused; the jump is offered once the resumed session plays.
        return queue_value(actions=("play_queue_occurrence",) if resumed else ())

    def media_play(data):
        resumed.append(data)
        hass.state_rows["media_player.kokken"] = state(
            "media_player.kokken", "playing", podconnect_source="spotify", podconnect_account="own"
        )

    hass = setup(
        handlers={"get_room_queue_controls": controls, "media_play": media_play},
        states=_paused_rows(),
    )
    result = await module.music_queue_play(hass, "media_player.kokken", OTHER_OPTION, OTHER_URI)
    assert result == {"ok": True, "outcome": "accepted"}
    services = [service for service, _ in hass.calls]
    assert resumed == [{"entity_id": "media_player.kokken"}]
    assert services.index("media_play") < services.index("prepare_room_queue")
    assert services.count("control_room_queue") == 1
    assert "play_media" not in services


async def test_a_tap_while_paused_whose_resume_fails_says_so_and_sends_nothing(setup, quick):
    hass = setup(
        handlers={
            "get_room_queue_controls": queue_value(actions=()),
            "media_play": HomeAssistantError("resume failed"),
        },
        states=_paused_rows(),
    )
    result = await module.music_queue_play(hass, "media_player.kokken", OTHER_OPTION, OTHER_URI)
    assert result == {"ok": False, "outcome": "rejected", "reason": "resume_failed"}
    services = [service for service, _ in hass.calls]
    assert services.count("media_play") == 1
    assert "prepare_room_queue" not in services


def _unnamed(value):
    return {
        **value,
        "items": [
            {**row, "name": "Nummer i køen", "artist": "", "metadata_known": False}
            for row in value["items"]
        ],
    }


async def test_a_song_without_a_name_has_no_title_never_the_placeholder(setup):
    hass = setup(handlers={"get_room_queue_controls": _unnamed(queue_value())})
    result = await module.music_queue(hass, "media_player.kokken")
    assert [row["title"] for row in result["items"]] == ["", ""]
    # Read again at most twice for the names, then answered as it is.
    assert [service for service, _ in hass.calls].count(
        "get_room_queue_controls"
    ) == 1 + module._NAME_READS


async def test_the_queue_is_read_again_until_its_first_rows_have_names(setup):
    # Green check 30 Nov: the engine names the queue a moment after its first read; the wall shows the names at once.
    reads = []

    def controls(data):
        reads.append(data)
        return queue_value() if len(reads) > 1 else _unnamed(queue_value())

    hass = setup(handlers={"get_room_queue_controls": controls})
    result = await module.music_queue(hass, "media_player.kokken")
    assert [row["title"] for row in result["items"]] == ["Holocene", "Re: Stacks"]
    assert len(reads) == 2


async def test_a_song_once_named_keeps_its_name_when_a_later_read_has_none(setup):
    # The engine forgets its looked-up names after 30 s, and Spotify's Web API may be rate limited: the wall never
    # loses a name it had (owner, 30 Nov 14:26: rows 2 to 21 »Nummer i køen«).
    hass = setup()
    assert [
        r["title"] for r in (await module.music_queue(hass, "media_player.kokken"))["items"]
    ] == [
        "Holocene",
        "Re: Stacks",
    ]
    later = setup(handlers={"get_room_queue_controls": _unnamed(queue_value())})
    result = await module.music_queue(later, "media_player.kokken")
    assert [r["title"] for r in result["items"]] == ["Holocene", "Re: Stacks"]
    assert [r["artist"] for r in result["items"]] == ["Bon Iver", "Bon Iver"]
    # Named at once: no extra reads.
    assert [service for service, _ in later.calls].count("get_room_queue_controls") == 1


async def test_a_single_songs_autoplay_is_waited_for_briefly_before_answering(setup):
    reads = []
    pending = {**queue_value(items=[], actions=()), "autoplay": {"kind": "pending"}}

    def controls(data):
        reads.append(data)
        return pending if len(reads) == 1 else queue_value()

    hass = setup(handlers={"get_room_queue_controls": controls})
    result = await module.music_queue(hass, "media_player.kokken")
    assert result["status"] == "ready"
    assert len(reads) == 2


class Locked(Session):
    """Speakers with a token that the add-on's options hold."""

    def __init__(self, token):
        super().__init__(RADIO)
        self.token = token

    def request(self, method, url, json=None, headers=None, allow_redirects=True):
        answer = super().request(method, url, json, headers, allow_redirects)
        return answer if headers["X-PodConnect-Token"] == self.token else Response(401, {})


async def test_the_token_is_looked_up_once_and_again_when_speakers_refuses_it(setup):
    """fart-4: the Supervisor was asked for every add-on every 5 s, day and night."""
    session, asked = Locked("one"), []

    async def look_up(hass):
        asked.append(session.token)
        return "http://speakers:8080", session.token

    radio = module.Radio(setup(), endpoint=look_up, session=session)
    for _ in range(5):
        assert (await radio.state())["available"] is True
    assert asked == ["one"]
    session.token = "two"
    assert (await radio.act("start", "p3", "kitchen", None))["ok"]
    assert asked == ["one", "two"]
    assert [method for method, *_ in session.requests].count("POST") == 1


async def test_a_token_that_is_never_accepted_is_said_so_and_a_refused_start_is_not_repeated(setup):
    session = Locked("right")

    async def wrong(hass):
        return "http://speakers:8080", "wrong"

    radio = module.Radio(setup(), endpoint=wrong, session=session)
    assert (await radio.state())["reason"] == "unauthorized"
    assert len(session.requests) == 1
    # The token changes between the read and the start: one start was sent, none more.
    session.token = "wrong"
    read = radio.read

    async def then_changed():
        raw = await read()
        session.token = "right"
        return raw

    radio.read = then_changed
    assert await radio.act("start", "p3", "kitchen", None) == {"ok": False, "outcome": "unknown"}
    assert [method for method, *_ in session.requests].count("POST") == 1
