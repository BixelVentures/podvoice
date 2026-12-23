"""»Chad, spil …« when the chosen Spotify profile is not the one the speaker is logged in as.

Control refuses the prepared start then (``profile_changed``), so every request failed. Such a start goes
through the wall's own start (media_player.play_media on the room's player), which logs in first. Once.
"""

import asyncio
from contextlib import asynccontextmanager

import pytest
from integration.test_podview_idle_destination import destination_rig  # noqa: F401
from integration.test_podview_music_selection import rig as music_rig  # noqa: F401
from integration.test_podview_play_music import CONTEXT

from gatekeeper import podview_room_player, voice_profile_start, voice_rooms

HOME, NORA = "account-alpha", "nora"


def profiles(playing, chosen=NORA, **changes):
    row = {"id": NORA, "home": False, "name": "Nora", "picture": None, "state": "ready"}
    return {
        "home": HOME,
        "chosen": chosen,
        "playing": playing,
        "phase": "next_start",
        "reason": None,
        "loan_until": None,
        "profiles": [{**row, "id": HOME, "home": True, "name": "Familien"}, {**row, **changes}],
    }


def failed(key=None, *, code="home_assistant_error", **placeholders):
    error = {"code": code, "message": "text that is never shown"}
    if key:
        error |= {
            "translation_domain": "podconnect",
            "translation_key": key,
            "translation_placeholders": placeholders,
        }
    return {"id": 1, "type": "result", "success": False, "error": error}


class Home:
    """Home Assistant's websocket: one connection per call, every command it was sent, one answer."""

    def __init__(self):
        self.sent, self.order, self.attribute = [], [], None
        self.answer = {"id": 1, "type": "result", "success": True, "result": {}}
        self.on_auth = lambda: None

    @asynccontextmanager
    async def connect(self):
        self._replies = [{"type": "auth_required"}]
        yield self

    async def send_json(self, message):
        if message["type"] == "auth":
            self.on_auth()
            self._replies.append({"type": "auth_ok"})
            return
        self.sent.append(message)
        self.order.append("start")
        self._replies.append(self.answer)

    async def receive_json(self):
        reply = self._replies.pop(0)
        if reply is None:
            await asyncio.Event().wait()
        if isinstance(reply, Exception):
            raise reply
        return reply


@pytest.fixture
def wall(destination_rig, monkeypatch):  # noqa: F811
    rig, bridge, *_ = destination_rig
    home = Home()

    async def entity(_bridge, account, native):
        assert account == HOME
        return f"media_player.{native}"

    async def state(_tools, entity_id):
        attributes = {} if home.attribute is None else {"podconnect_profiles": home.attribute}
        return {"entity_id": entity_id, "state": "idle", "attributes": attributes}

    async def lift(room):
        home.order.append(f"unduck {room}")

    monkeypatch.setattr(podview_room_player, "available", lambda _tools: True)
    monkeypatch.setattr(podview_room_player, "entity_id", entity)
    monkeypatch.setattr(podview_room_player, "_state", state)
    rig.router.home_event_connect = home.connect

    async def ask(**args):
        token = voice_rooms.MUSIC_START_UNDUCK.set(lift)
        try:
            return await rig.router.dispatch(
                "podview_play_music", {"query": "jazz", **args}, execution_context=CONTEXT
            )
        finally:
            voice_rooms.MUSIC_START_UNDUCK.reset(token)

    return ask, home, bridge


def untouched(bridge):
    bridge.controls.music.setup_track.assert_not_awaited()
    bridge.controls.music.execute_track.assert_not_awaited()
    assert ("music",) not in bridge.controls.busy


@pytest.mark.parametrize("playing", [HOME, None, "guest"])
async def test_the_chosen_profiles_music_starts_like_a_tap_on_the_wall(wall, playing):
    ask, home, bridge = wall
    home.attribute = profiles(playing)
    result = await ask()
    assert result["ok"] is True, result
    assert home.sent == [
        {
            "id": 1,
            "type": "call_service",
            "domain": "media_player",
            "service": "play_media",
            "target": {"entity_id": "media_player.r0"},
            "service_data": {
                "media_content_id": "spotify:track:" + "0" * 22,
                "media_content_type": "music",
                # A newer press that takes the start back is told, not passed off as a start.
                "extra": {"tell_withdrawn": True},
            },
        }
    ]
    # The speaker cannot change login while a conversation holds a room down.
    assert home.order == ["unduck kitchen", "start"]
    untouched(bridge)


def gives_way(chosen, playing, **after):
    """Nora's account is Standard by the family's choice; the home's first account is a person's."""
    value = profiles(playing, chosen=chosen) | {"gives_way": True} | after
    first, nora = value["profiles"]
    value["profiles"] = [nora | {"home": True}, first | {"home": False, "name": "Viggo"}]
    return value


@pytest.mark.parametrize(
    ("reason", "says"),
    [
        ("profile_plays_elsewhere", "Viggo hører musik et andet sted"),
        ("profile_unconfirmed", "Spotify svarede ikke på"),
        (None, None),
    ],
)
async def test_whoever_listens_elsewhere_gets_the_music_on_standard_and_is_told(wall, reason, says):
    ask, home, bridge = wall
    home.attribute = gives_way(HOME, HOME)
    over = gives_way(NORA, NORA, gives_way=False, phase="failed", reason=reason)
    home.on_auth = lambda: setattr(home, "attribute", over if reason else home.attribute)
    result = await ask()
    assert result["ok"] is True, result
    assert len(home.sent) == 1
    untouched(bridge)
    note = result["data"].get("note")
    if says is None:
        assert note is None
    else:
        assert says in note and "standardkontoen" in note


async def test_another_profile_is_never_called_standard(wall):
    """Standard's own login has ended too: the music plays on the first account, and that is what is said."""
    ask, home, _bridge = wall
    home.attribute = gives_way(NORA, NORA)
    home.attribute["chosen"] = "emil"
    over = gives_way(HOME, HOME, phase="failed", reason="profile_plays_elsewhere")
    home.on_auth = lambda: setattr(home, "attribute", over)
    result = await ask()
    assert result["ok"] is True, result
    assert "en anden Spotify-profil" in result["data"]["note"]
    assert "standardkontoen" not in result["data"]["note"]


async def test_standard_itself_starts_as_every_other_home(wall):
    ask, home, bridge = wall
    home.attribute = gives_way(NORA, NORA, gives_way=False)
    assert (await ask())["data"]["path"] == "podview_room_start"
    assert home.sent == []
    bridge.controls.music.execute_track.assert_awaited_once()


async def test_another_room_also_lets_go_of_this_one_first(wall):
    ask, home, bridge = wall
    home.attribute = profiles(HOME)
    result = await ask(room="soveværelset")
    assert result["ok"] is True, result
    assert home.sent[0]["target"] == {"entity_id": "media_player.r1"}
    assert home.order == ["unduck kitchen", "start"]
    untouched(bridge)


@pytest.mark.parametrize(
    "attribute",
    [
        None,
        "malformed",
        profiles(NORA),
        profiles(HOME, chosen=HOME),
        profiles(None, chosen=HOME, state="needs_update"),
    ],
    ids=["one-account", "malformed", "hers", "the-homes", "older-speaker"],
)
async def test_every_other_home_starts_exactly_as_before(wall, attribute):
    ask, home, bridge = wall
    home.attribute = attribute
    result = await ask()
    assert result["ok"] is True, result
    assert result["data"]["path"] == "podview_room_start"
    assert home.sent == []
    bridge.controls.music.setup_track.assert_awaited_once()
    bridge.controls.music.execute_track.assert_awaited_once()


async def test_a_room_that_may_not_start_music_may_not_with_a_profile_either(wall):
    ask, home, bridge = wall
    home.attribute = profiles(HOME)
    bridge.controls.policy["music"][1]["actions"] = ["move_existing_session"]
    assert (await ask(room="soveværelset"))["error_kind"] == "target_not_granted"
    assert home.sent == []


NOTHING = {"outcome": "nothing_happened"}


@pytest.mark.parametrize(
    ("answer", "says"),
    [
        (
            failed("profile_plays_elsewhere", name="Nora", **NOTHING),
            "Nora hører musik et andet sted",
        ),
        (
            # An older PodConnect's name for it.
            failed("profile_plays_elsewhere", name="Huset", **NOTHING),
            "Standardkontoen hører musik et andet sted",
        ),
        (failed("profile_unconfirmed", name="Nora", **NOTHING), "Spotify svarede ikke på"),
        (failed("profile_login_failed", **NOTHING), "kunne ikke skifte til den valgte"),
        # The family's own rules carry no outcome: they always mean that nothing happened.
        (
            failed("room_action_not_allowed", code="service_validation_error", room="Køkken"),
            "højttalerregler",
        ),
        (failed("other_account_playing", code="service_validation_error"), "anden Spotify-konto"),
        (failed("something_newer", **NOTHING), "kunne ikke startes"),
        (failed(code="not_found"), "kunne ikke startes"),
    ],
)
async def test_a_refusal_says_why_and_is_never_sent_again(wall, answer, says):
    ask, home, bridge = wall
    home.attribute, home.answer = profiles(HOME), answer
    result = await ask()
    assert (result["ok"], result["error_kind"]) == (False, "rejected")
    assert (result["possible_send"], result["retry_allowed"]) == (False, False)
    assert says in result["error"] and "Intet blev startet" in result["error"]
    assert "never shown" not in str(result)
    assert len(home.sent) == 1
    untouched(bridge)


@pytest.mark.parametrize("outcome", ["nothing_happened", "unknown"])
async def test_a_start_somebody_took_back_is_not_said_to_play(wall, outcome):
    """Pause, or another song, while the speaker logs in. Sent or not, that song is not what plays, and the room
    stays free (possible_send): a conversation that holds it again would stop the newer song's login."""
    ask, home, bridge = wall
    home.attribute, home.answer = profiles(HOME), failed("superseded", outcome=outcome)
    result = await ask()
    assert (result["ok"], result["error_kind"]) == (False, "stale")
    assert (result["possible_send"], result["retry_allowed"]) == (True, False)
    assert "Musikvalget blev ændret undervejs" in result["error"]
    assert "Intet" not in result["error"]
    assert len(home.sent) == 1
    untouched(bridge)


@pytest.mark.parametrize(
    "answer",
    [
        failed("profile_login_failed", outcome="unknown"),
        failed("no_answer", outcome="unknown"),
        failed(),
        failed(code="unknown_error"),
        {
            **failed(),
            "error": {
                "code": "home_assistant_error",
                "translation_domain": "homeassistant",
                "translation_key": "child_service_not_found",
            },
        },
        ConnectionResetError(),
        {"type": "surprise"},
        None,  # No answer at all within the wait.
    ],
    ids=[
        "login",
        "start",
        "no-key",
        "ha-crash",
        "another-integration",
        "closed",
        "malformed",
        "silence",
    ],
)
async def test_an_unproven_start_is_said_to_be_unproven_and_never_sent_again(
    wall, answer, monkeypatch
):
    ask, home, bridge = wall
    monkeypatch.setattr(voice_profile_start, "BUDGET_S", 0.05)
    home.attribute, home.answer = profiles(HOME), answer
    result = await ask()
    assert (result["error_kind"], result["possible_send"]) == ("unknown_outcome", True)
    assert result["retry_allowed"] is False
    assert len(home.sent) == 1
    untouched(bridge)


async def test_a_conversation_that_ended_meanwhile_starts_nothing(wall):
    ask, home, bridge = wall
    home.attribute = profiles(HOME)
    home.on_auth = lambda: setattr(bridge.controls, "policy", dict(bridge.controls.policy))
    result = await ask()
    assert (result["error_kind"], result["possible_send"]) == ("stale", False)
    assert home.sent == []


@pytest.mark.parametrize(
    ("code", "says"),
    [
        ("profile_changed", "Spotify-profilen blev skiftet imens"),
        ("profile_plays_elsewhere", "hører musik et andet sted"),
        ("profile_unconfirmed", "Spotify svarede ikke på"),
    ],
)
async def test_the_prepared_start_says_why_the_profile_stopped_it(wall, code, says):
    ask, home, bridge = wall
    home.attribute = profiles(NORA)
    bridge.controls.music.execute_track.return_value = {"outcome": "rejected", "error_kind": code}
    result = await ask()
    assert (result["error_kind"], result["possible_send"]) == ("rejected", False)
    assert says in result["error"] and "Intet blev startet" in result["error"]
    assert home.sent == []
    bridge.controls.music.execute_track.assert_awaited_once()
