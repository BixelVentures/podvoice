"""The wall learns that PodVoice is starting, not gone, while nothing answers yet (chad-6; no HA core)."""

import importlib.util
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest
from aiohttp import ClientConnectionError, web
from aiohttp.test_utils import TestClient, TestServer

SOURCE = Path(__file__).resolve().parents[2] / "custom_components/podvoice/wall_talk.py"
HASS = web.AppKey("hass", object)


@pytest.fixture
def wall(monkeypatch):
    def passthrough(*_args, **_kwargs):
        return lambda function: function

    home = SimpleNamespace(addons=[], supervisor=True)

    class Addons:
        async def list(self):
            return home.addons

    def get_supervisor_client(_hass):
        if not home.supervisor:
            raise KeyError("hassio")
        return SimpleNamespace(addons=Addons())

    class Session:
        async def ws_connect(self, *_args, **_kwargs):
            raise ClientConnectionError

    stubs = {
        "voluptuous": dict.fromkeys(("All", "Length", "Required"), lambda *a, **k: repr((a, k))),
        "homeassistant": {},
        "homeassistant.components": {
            "websocket_api": SimpleNamespace(
                websocket_command=passthrough, async_response=lambda function: function
            )
        },
        "homeassistant.components.http": {"KEY_HASS": HASS, "HomeAssistantView": object},
        "homeassistant.components.http.const": {"KEY_HASS_USER": "hass_user"},
        "homeassistant.components.hassio": {},
        "homeassistant.components.hassio.handler": {"get_supervisor_client": get_supervisor_client},
        "homeassistant.core": {"HomeAssistant": object},
        "homeassistant.helpers": {},
        "homeassistant.helpers.aiohttp_client": {"async_get_clientsession": lambda _: Session()},
    }
    for name, values in stubs.items():
        module = types.ModuleType(name)
        module.__dict__.update(values)
        monkeypatch.setitem(sys.modules, name, module)
    spec = importlib.util.spec_from_file_location("podvoice_ha_wall_talk", SOURCE)
    home.module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(home.module)
    return home


@pytest.mark.parametrize(
    ("slug", "state", "said"),
    [
        ("a1b2c3_podvoice", "started", "starting"),
        ("local_podvoice", SimpleNamespace(value="startup"), "starting"),
        ("a1b2c3_podvoice", "stopped", ""),
        ("a1b2c3_podvoice", "error", ""),
        ("a1b2c3_podconnect", "started", ""),
        (None, "", ""),
    ],
)
async def test_the_wall_is_told_whether_podvoice_is_starting(wall, slug, state, said):
    if slug is None:
        wall.supervisor = False
    wall.addons = [SimpleNamespace(slug=slug, state=state)]
    app = web.Application()
    app[HASS] = SimpleNamespace(data={"podvoice": SimpleNamespace(devices={"stue": "d"})})
    app.router.add_get("/talk", wall.module.WallTalkView().get)
    async with TestClient(TestServer(app)) as client:
        socket = await client.ws_connect("/talk?room=stue")
        message = await socket.receive()
        assert (socket.close_code, message.extra or "") == (4503, said)
