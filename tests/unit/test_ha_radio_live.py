"""The radio's push: calm while nobody hears radio, prompt when somebody does (fart-4; no HA core)."""

import asyncio
import importlib.util
import sys
import types
from pathlib import Path
from types import SimpleNamespace as NS

import pytest

pytestmark = pytest.mark.virtual_time
PACKAGE = Path(__file__).resolve().parents[2] / "custom_components/podvoice"
OFF = {"ok": True, "available": True, "state": "stopped", "source_kind": "none"}
ON = {"ok": True, "available": True, "state": "playing", "source_kind": "radio"}
DOWN = {"ok": True, "available": False, "reason": "unreachable"}
NONE = {"ok": True, "available": False, "reason": "not_installed"}


@pytest.fixture
def module(monkeypatch):
    def plain(*_args, **_kwargs):
        return lambda function: function

    stubs = {
        "voluptuous": {"Required": str},
        "homeassistant": {},
        "homeassistant.components": {"websocket_api": NS(websocket_command=plain)},
        "homeassistant.const": {"EVENT_STATE_CHANGED": "state_changed"},
        "homeassistant.core": {"Event": object, "HomeAssistant": object, "callback": lambda f: f},
        "pv_radio": {"__path__": [str(PACKAGE)]},
        "pv_radio.music_bridge": {"Radio": None},
    }
    for name, values in stubs.items():
        stub = types.ModuleType(name)
        stub.__dict__.update(values)
        monkeypatch.setitem(sys.modules, name, stub)
    spec = importlib.util.spec_from_file_location("pv_radio.radio_live", PACKAGE / "radio_live.py")
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


class Rig:
    def __init__(self, module, state):
        self.state, self.reads, self.pushed = state, [], []

        def background(coroutine, _name):
            return asyncio.ensure_future(coroutine)

        def listen(_kind, listener):
            self.speaker = listener
            return lambda: None

        hass = NS(bus=NS(async_listen=listen), async_create_background_task=background)
        self.watch = module.RadioWatch(hass, self.read)

    async def read(self):
        self.reads.append(asyncio.get_running_loop().time())
        return self.state

    async def count(self, seconds):
        before = len(self.reads)
        await asyncio.sleep(seconds)
        return len(self.reads) - before


@pytest.mark.parametrize("state,most", [(OFF, 10), (NONE, 10), (ON, 60), (DOWN, 60)])
async def test_a_quiet_radio_is_asked_twice_a_minute_and_a_playing_one_every_5_s(
    module, state, most
):
    rig = Rig(module, state)
    remove = rig.watch.add(rig.pushed.append)
    try:
        await asyncio.sleep(0.1)
        assert most - 1 <= await rig.count(300) <= most
        assert rig.pushed == [state]
    finally:
        remove()


async def test_radio_started_from_another_device_is_shown_at_once(module):
    rig = Rig(module, OFF)
    remove = rig.watch.add(rig.pushed.append)
    try:
        await asyncio.sleep(3)
        rig.state = ON
        playing = NS(state="playing", attributes={"podconnect_source": "radio"})
        stopped = NS(state="idle", attributes={})
        rig.speaker(
            NS(data={"entity_id": "media_player.x", "old_state": stopped, "new_state": playing})
        )
        await asyncio.sleep(0.1)
        assert rig.pushed == [OFF, ON]
        # Another panel opens on a state that is about to be old: it is read again now.
        rig.state = OFF
        second = []
        remove_second = rig.watch.add(second.append)
        await asyncio.sleep(0.1)
        assert second == [ON, OFF]
        remove_second()
    finally:
        remove()
