"""The music stays faintly in the background during a talk (the owner's answer of 22 Dec 2026)."""

import asyncio
import json

import pytest
from test_main_settings_save_contract import _actual_main_app, _observed, _preferences

from gatekeeper import settings
from gatekeeper.web import TALK


@pytest.fixture
def home(tmp_path, monkeypatch):
    """A home whose settings were last saved by an earlier version, with this music level."""
    path, options = tmp_path / "settings.json", tmp_path / "options.json"
    options.write_text(json.dumps({"openai_api_key": "inert-settings-contract"}))
    monkeypatch.setenv("PODVOICE_SETTINGS", str(path))

    def boot(name, level=None):
        if level is not None:
            _preferences(path, True)
            saved = json.loads(path.read_text())
            saved.pop("duck_level_faint", None)
            path.write_text(json.dumps({**saved, "duck_level": level}))
        return _actual_main_app(monkeypatch, tmp_path / name, options)

    return boot


async def asked_of_speakers(actual):
    """The level a Voice PE talk asks Speakers for; the wall's long press uses the same one."""
    session = actual.sessions["kitchen"]
    async with asyncio.timeout(20):
        await session.wake("physical")
        await _observed(lambda: bool(actual.attention_levels), main_task=actual.task)
        await session.stop()
    levels = {level for room, level in actual.attention_levels if room == "kitchen"}

    async def nowhere(_payload):
        pass

    wall, _link = actual.app[TALK](nowhere, nowhere, room="kitchen")
    assert levels == {wall.duck_level}
    return levels.pop()


async def test_a_home_that_saved_the_old_silence_hears_faint_music_after_the_update(home):
    async with home("boot", 0) as actual:
        assert await asked_of_speakers(actual) == 6
        shown = await (await actual.client.get("/api/settings")).json()
        assert shown["duck_level"] == 6


async def test_a_level_he_chose_himself_is_kept(home):
    async with home("boot", 15) as actual:
        assert await asked_of_speakers(actual) == 15


async def test_silence_chosen_after_the_update_stays_silent(home):
    async with home("one", 0) as actual:
        # Saving something else does not bring the old silence back.
        await actual.client.post("/api/settings", json={"idle_timeout_s": 5})
        assert settings.load_settings()["duck_level"] == 6
        await actual.client.post("/api/settings", json={"duck_level": 0})
    async with home("two") as actual:
        assert await asked_of_speakers(actual) == 0
