"""The iPhone shortcut's setup page (custom_components/podvoice/recipe_setup.py), against stubbed HA modules."""

import importlib
import re
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest
from aiohttp import ClientSession, web
from aiohttp.test_utils import TestServer

PACKAGE = Path(__file__).resolve().parents[2] / "custom_components/podvoice"
CODE = "u" * 40
ADDRESS = "https://hjem.example.org/api/podvoice/recipe-submissions"
DIGEST = "0123456789ab"


class Unauthorized(Exception):
    pass


def load(monkeypatch):
    def add(name, **values):
        stub = types.ModuleType(name)
        stub.__dict__.update(values)
        monkeypatch.setitem(sys.modules, name, stub)
        return stub

    class Schema:
        def __init__(self, schema, extra=None):
            self.schema = schema

    add(
        "voluptuous",
        Schema=Schema,
        PREVENT_EXTRA=0,
        Required=lambda key, **_: key,
        Optional=lambda key, **_: key,
        All=lambda *validators: validators,
        Length=lambda **bounds: bounds,
        Any=lambda *values: values,
        In=lambda values: values,
        Coerce=lambda kind: kind,
        Range=lambda **bounds: bounds,
        Match=lambda pattern: pattern,
        Invalid=ValueError,
    )

    def websocket_command(schema):
        def wrap(func):
            func.ws_type = schema["type"]
            return func

        return wrap

    def require_admin(func):
        def with_admin(hass, connection, msg):
            if connection.user is None or not connection.user.is_admin:
                raise Unauthorized
            return func(hass, connection, msg)

        with_admin.__dict__.update(func.__dict__)
        with_admin.admin_only = True
        return with_admin

    registered = []
    add("homeassistant")
    add("homeassistant.components")
    add(
        "homeassistant.components.websocket_api",
        websocket_command=websocket_command,
        require_admin=require_admin,
        async_register_command=lambda hass, command: registered.append(command),
    )
    sys.modules["homeassistant.components"].websocket_api = sys.modules[
        "homeassistant.components.websocket_api"
    ]
    add("homeassistant.components.http", HomeAssistantView=object)
    add("homeassistant.config_entries", ConfigEntry=object)
    add(
        "homeassistant.core",
        HomeAssistant=object,
        ServiceCall=object,
        ServiceResponse=dict,
        SupportsResponse=SimpleNamespace(ONLY="only"),
        callback=lambda func: func,
    )
    add("homeassistant.exceptions", Unauthorized=Unauthorized)
    add("homeassistant.helpers")
    add("homeassistant.helpers.aiohttp_client", async_get_clientsession=None)
    add("homeassistant.util")
    add("homeassistant.util.dt", utcnow=lambda: None)
    sys.modules["homeassistant.util"].dt = sys.modules["homeassistant.util.dt"]
    package = types.ModuleType("podvoice_setup_under_test")
    package.__path__ = [str(PACKAGE)]
    monkeypatch.setitem(sys.modules, "podvoice_setup_under_test", package)
    for name in ("recipe_setup", "recipes_bridge", "panel_ws"):
        monkeypatch.delitem(sys.modules, f"podvoice_setup_under_test.{name}", raising=False)
    module = importlib.import_module("podvoice_setup_under_test.recipe_setup")
    return module, registered


class Connection:
    def __init__(self, admin):
        self.user = SimpleNamespace(is_active=True, is_admin=admin)
        self.results = []

    def send_result(self, msg_id, result):
        self.results.append((msg_id, result))


@pytest.fixture
async def rig(monkeypatch):
    setup, registered = load(monkeypatch)
    clock = {"now": 1000.0}
    monkeypatch.setattr(setup, "monotonic", lambda: clock["now"])
    shortcut = {"ok": True, "uploads": [], "shortcut": {"address": ADDRESS, "uploadCode": CODE}}
    reads = []

    async def read_uploads(hass, *, admin):
        reads.append(admin)
        return shortcut["value"] if "value" in shortcut else shortcut

    monkeypatch.setattr(setup, "read_uploads", read_uploads)
    views = []
    hass = SimpleNamespace(data={}, http=SimpleNamespace(register_view=views.append))
    setup.panel_health(hass).set_expected_bundle(DIGEST)
    assert await setup.async_setup_services(hass, None) == []
    assert await setup.async_setup_services(hass, None) == []
    assert len(views) == 1 and len(registered) == 1
    view = views[0]

    async def page(request):
        return await view.get(request, request.match_info["token"])

    app = web.Application()
    app.router.add_get(view.url, page)
    async with TestServer(app, host="127.0.0.1") as server, ClientSession() as session:

        async def get(path):
            async with session.get(server.make_url(path), allow_redirects=False) as response:
                return response.status, dict(response.headers), await response.text()

        def mint(admin=True):
            connection = Connection(admin)
            registered[0](hass, connection, {"id": 7, "type": "podvoice/recipe_setup_link"})
            return connection.results[0][1]

        yield SimpleNamespace(
            setup=setup,
            hass=hass,
            view=view,
            get=get,
            mint=mint,
            clock=clock,
            shortcut=shortcut,
            reads=reads,
            command=registered[0],
        )


def assert_headers(headers):
    assert headers["Cache-Control"] == "no-store"
    assert headers["Referrer-Policy"] == "no-referrer"
    assert "noindex" in headers["X-Robots-Tag"]
    assert headers["Content-Type"].startswith("text/html")
    assert "default-src 'none'" in headers["Content-Security-Policy"]


def no_secrets(text):
    assert CODE not in text
    assert "hjem.example.org" not in text


async def test_the_page_is_open_without_login_and_answers_only_a_token(rig):
    assert rig.view.requires_auth is False
    assert rig.view.url == "/api/podvoice/recipe_setup/{token}"
    assert rig.command.ws_type == "podvoice/recipe_setup_link"


async def test_only_an_administrator_mints_a_link(rig):
    with pytest.raises(Unauthorized):
        rig.mint(admin=False)
    assert rig.setup.setup_tokens(rig.hass).live_count() == 0
    reply = rig.mint()
    assert reply["expires_in"] == 600
    token = reply["path"].rsplit("/", 1)[1]
    assert reply["path"] == f"/api/podvoice/recipe_setup/{token}"
    assert re.fullmatch(r"[A-Za-z0-9_-]{32}", token)
    assert rig.mint()["path"] != reply["path"]


async def test_a_live_link_gives_the_shortcut_the_address_and_the_code(rig):
    path = rig.mint()["path"]
    status, headers, text = await rig.get(path)
    assert status == 200
    assert_headers(headers)
    assert (
        f'href="/podvoice_static/frontend/{DIGEST}/assets/opskrifter-til-podview.shortcut"' in text
    )
    assert "Tilføj genvej" in text
    assert 'data-copy="hjem.example.org" data-copies="address"' in text
    assert f'data-copy="{CODE}" data-copies="code"' in text
    assert "Kopiér adresse" in text and "Kopiér kode" in text and "Kopieret" in text
    assert 'lang="da"' in text
    # Self-contained: nothing is loaded from anywhere else.
    assert not re.search(r"""(src|href)=["']https?:""", text)
    nonce = re.search(r"'nonce-([^']+)'", headers["Content-Security-Policy"]).group(1)
    assert f'<script nonce="{nonce}">' in text
    # The code is read as an administrator reads it, when the page opens.
    assert rig.reads == [True]


async def test_the_address_falls_back_to_the_host_the_phone_used(rig):
    rig.shortcut["shortcut"] = {"address": None, "uploadCode": CODE}
    status, _, text = await rig.get(rig.mint()["path"])
    assert status == 200
    assert re.search(r'data-copy="127\.0\.0\.1:\d+" data-copies="address"', text)


async def test_an_unknown_or_malformed_token_is_a_404_page_without_secrets(rig):
    rig.mint()
    for path in ("/api/podvoice/recipe_setup/" + "A" * 32, "/api/podvoice/recipe_setup/x"):
        status, headers, text = await rig.get(path)
        assert status == 404
        assert_headers(headers)
        assert "Linket er udløbet. Scan koden på væggen igen." in text
        no_secrets(text)
    assert rig.reads == []


async def test_an_expired_token_is_a_410_page_without_secrets(rig):
    path = rig.mint()["path"]
    rig.clock["now"] += 601
    status, headers, text = await rig.get(path)
    assert status == 410
    assert_headers(headers)
    assert "Linket er udløbet. Scan koden på væggen igen." in text
    no_secrets(text)
    assert rig.reads == []


async def test_at_most_a_few_links_live(rig):
    paths = [rig.mint()["path"] for _ in range(8)]
    assert rig.setup.setup_tokens(rig.hass).live_count() == rig.setup.MAX_TOKENS
    assert (await rig.get(paths[0]))[0] == 404
    assert (await rig.get(paths[-1]))[0] == 200


async def test_the_addon_down_or_no_code_says_so_without_secrets(rig):
    path = rig.mint()["path"]
    rig.shortcut["value"] = {"ok": False, "error": "addon_unavailable"}
    status, _, text = await rig.get(path)
    assert status == 503 and "PodVoice svarer ikke lige nu" in text
    no_secrets(text)
    rig.shortcut["value"] = {"ok": True, "shortcut": {"address": ADDRESS, "uploadCode": None}}
    status, _, text = await rig.get(path)
    assert status == 503 and "Uploadkoden er ikke sat i PodVoice." in text
    no_secrets(text)


async def test_nothing_is_logged(rig, caplog):
    caplog.set_level("DEBUG")
    path = rig.mint()["path"]
    await rig.get(path)
    rig.clock["now"] += 601
    await rig.get(path)
    token = path.rsplit("/", 1)[1]
    # The test server's own access log aside (Home Assistant keeps its access log off).
    ours = " ".join(r.getMessage() for r in caplog.records if r.name != "aiohttp.access")
    assert token not in ours and CODE not in ours and "hjem.example.org" not in ours


def test_the_static_path_is_the_panels():
    panel = (PACKAGE / "panel.py").read_text()
    assert 'URL_BASE = "/podvoice_static/frontend"' in panel
    vite = (PACKAGE.parents[1] / "podview/vite.panel.config.ts").read_text()
    assert "copy('assets/opskrifter-til-podview.shortcut')" in vite
