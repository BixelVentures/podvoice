"""Voice PE talks are not recorded unless the owner says so (his answer of 22 Dec 2026)."""

import asyncio
import json
import os
import time

import pytest
from test_main_settings_save_contract import _actual_main_app, _preferences

from gatekeeper import settings


async def talk(actual):
    """One physical talk with sound; the recordings that came out of it."""
    recorder, session = actual.traces[0], actual.sessions["kitchen"]
    before = set(recorder.path.glob("*.wav"))
    async with asyncio.timeout(20):
        await session.wake("physical")
        recording = recorder.owns(session.room, session._history_session)
        session.voicepe.feed([b"\x01\x00" * 320])
        await asyncio.sleep(0.1)
        await session.stop()
        assert await recorder.wait_pending(timeout_s=5)
    assert recording is bool(set(recorder.path.glob("*.wav")) - before)
    return recording


@pytest.fixture
def home(tmp_path, monkeypatch):
    """A home whose settings were saved by the version that recorded everything."""
    path, options = tmp_path / "settings.json", tmp_path / "options.json"
    options.write_text(json.dumps({"openai_api_key": "inert-settings-contract"}))
    monkeypatch.setenv("PODVOICE_SETTINGS", str(path))
    _preferences(path, True)
    saved = json.loads(path.read_text())
    saved.pop("record_talks", None)
    path.write_text(json.dumps(saved))
    return lambda name: _actual_main_app(monkeypatch, tmp_path / name, options)


async def test_no_talk_is_recorded_after_the_update_and_old_recordings_still_expire(home, tmp_path):
    audio = tmp_path / "boot" / "audio"
    audio.mkdir(parents=True)
    old, recent = time.time() - 25 * 3600, time.time() - 3600
    for name, at in (("old", old), ("recent", recent)):
        for file in (audio / f"{name}.json", audio / f"{name}-device.wav"):
            file.write_text("{}")
            os.utime(file, (at, at))
    async with home("boot") as actual:
        assert not await talk(actual)
        status = await (await actual.client.get("/api/audio-trace")).json()
        assert status["automatic"] is False and status["active"] is None
        # The talk's events are kept without its sound, as before.
        assert actual.traces[0].diagnostics()
        # Asking for the one next talk works as before, and is for that talk alone.
        armed = await actual.client.post("/api/audio-trace/arm", json={"room": "kitchen"})
        assert armed.status == 200
        assert await talk(actual)
        assert not await talk(actual)
    names = {file.name for file in audio.iterdir()}
    assert not names & {"old.json", "old-device.wav"}
    assert {"recent.json", "recent-device.wav"} <= names


async def test_his_own_later_choice_starts_at_once_and_survives_a_restart(home):
    async with home("one") as actual:
        assert (await (await actual.client.get("/api/settings")).json())["record_talks"] is False
        saved = await actual.client.post("/api/settings", json={"record_talks": True})
        assert (await saved.json())["settings"]["record_talks"] is True
        assert await talk(actual)
    async with home("two") as actual:
        assert await talk(actual)
        # Saving something else keeps the choice; taking it back stops at once.
        await actual.client.post("/api/settings", json={"idle_timeout_s": 5})
        assert await talk(actual)
        await actual.client.post("/api/settings", json={"record_talks": False})
        assert not await talk(actual)
    assert settings.load_settings()["record_talks"] is False
