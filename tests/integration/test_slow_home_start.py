"""PodVoice is there at once although Home Assistant answers late (server-6)."""

import asyncio
import json

import pytest
from test_main_settings_save_contract import _actual_main_app, _observed, _preferences

from gatekeeper import __main__ as main
from gatekeeper.talk import TalkUnavailable
from gatekeeper.tools import ToolRouter
from gatekeeper.web import TALK


@pytest.fixture
def boot(tmp_path, monkeypatch):
    path, options = tmp_path / "settings.json", tmp_path / "options.json"
    _preferences(path, True)
    options.write_text(json.dumps({"openai_api_key": "inert-settings-contract"}))
    monkeypatch.setenv("PODVOICE_SETTINGS", str(path))
    return lambda: _actual_main_app(monkeypatch, tmp_path / "boot", options)


async def nowhere(_payload):
    pass


async def test_the_app_is_ready_and_chad_says_he_is_starting_until_home_assistant_answers(
    boot, monkeypatch
):
    asked, answers, apps = asyncio.Event(), asyncio.Event(), []
    probe, create = ToolRouter.probe, main.create_app

    async def late(self):
        asked.set()
        await answers.wait()
        return await probe(self)

    def keep(hub, sessions, **kwargs):
        app = create(hub, sessions, **kwargs)
        apps.append((app, sessions))
        return app

    monkeypatch.setattr(ToolRouter, "probe", late)
    monkeypatch.setattr(main, "create_app", keep)
    running = boot()
    opening = asyncio.create_task(running.__aenter__())
    try:
        await _observed(lambda: asked.is_set() and bool(apps), main_task=opening)
        app, sessions = apps[0]
        with pytest.raises(TalkUnavailable) as refused:
            app[TALK](nowhere, nowhere, room="kitchen")
        assert refused.value.code == "starting"
        assert str(refused.value) == "PodVoice starter. Vent et øjeblik"
        # A Voice PE hears nobody before Chad knows the home's functions.
        assert not sessions["kitchen"].voicepe.started
    finally:
        answers.set()
        await opening
        try:
            session, _link = app[TALK](nowhere, nowhere, room="kitchen")
            names = {row["name"] for row in session.live_brain.tool_declarations}
        finally:
            await running.__aexit__(None, None, None)
    assert "GetLiveContext" in names


async def test_a_fault_in_opening_the_rooms_ends_podvoice_so_it_is_started_again(boot, monkeypatch):
    async def broken(_self):
        raise RuntimeError("rooms cannot open")

    monkeypatch.setattr(ToolRouter, "start", broken)
    with pytest.raises(RuntimeError, match="rooms cannot open"):
        async with boot():
            pass
