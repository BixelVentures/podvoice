"""The iPhone's way into Opskrifter: the setup page (recipe_setup.py), the connected phones (recipe_phones.py) and
what an upload tells the wall (recipe_upload.py), against stubbed HA modules."""

import asyncio
import importlib
import json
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
SIGNED = b"AEA1" + bytes(range(256))
FILE = "/genvej/Gem%20i%20PodView.shortcut"
EXPIRED = "Koden er udløbet. Scan den på væggen igen."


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
        async_response=lambda func: func,
        event_message=lambda msg_id, event: {"id": msg_id, "event": event},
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
    add("homeassistant.exceptions", Unauthorized=Unauthorized, HomeAssistantError=Exception)
    add("homeassistant.helpers")
    saved = {}

    class Store:
        def __init__(self, hass, version, key, *, private):
            assert private is True

        async def async_load(self):
            return saved.get("value")

        async def async_save(self, value):
            saved["value"] = json.loads(json.dumps(value))

    add("homeassistant.helpers.storage", Store=Store)
    add("homeassistant.helpers.aiohttp_client", async_get_clientsession=None)
    add("homeassistant.util")
    add("homeassistant.util.dt", utcnow=lambda: None)
    sys.modules["homeassistant.util"].dt = sys.modules["homeassistant.util.dt"]
    package = types.ModuleType("podvoice_setup_under_test")
    package.__path__ = [str(PACKAGE)]
    monkeypatch.setitem(sys.modules, "podvoice_setup_under_test", package)
    for name in ("recipe_setup", "recipe_phones", "recipe_upload", "recipes_bridge", "panel_ws"):
        monkeypatch.delitem(sys.modules, f"podvoice_setup_under_test.{name}", raising=False)
    module = importlib.import_module("podvoice_setup_under_test.recipe_setup")
    return module, registered, saved


class Connection:
    def __init__(self, admin):
        self.user = SimpleNamespace(is_active=True, is_admin=admin)
        self.results = []
        self.errors = []
        self.events = []
        self.subscriptions = {}

    def send_result(self, msg_id, result=None):
        self.results.append((msg_id, result))

    def send_error(self, msg_id, code, message):
        self.errors.append(code)

    def send_message(self, message):
        self.events.append(message["event"])


@pytest.fixture
async def rig(monkeypatch, tmp_path):
    setup, registered, saved = load(monkeypatch)
    monkeypatch.setattr(setup, "SHORTCUT_FILE", tmp_path / "gem-i-podview.shortcut")
    setup.SHORTCUT_FILE.write_bytes(SIGNED)
    phones = sys.modules["podvoice_setup_under_test.recipe_phones"]
    clock = {"now": 1000.0}
    monkeypatch.setattr(setup, "monotonic", lambda: clock["now"])
    shortcut = {"address": ADDRESS, "uploadCode": CODE}
    addon = {"ok": True, "uploads": [], "shortcut": shortcut}
    reads = []

    async def read_uploads(hass, *, admin):
        reads.append(admin)
        return dict(addon)

    monkeypatch.setattr(setup, "read_uploads", read_uploads)
    monkeypatch.setattr(phones, "read_uploads", read_uploads)
    views = []

    async def executor(func):
        return func()

    hass = SimpleNamespace(
        data={},
        http=SimpleNamespace(register_view=views.append),
        async_add_executor_job=executor,
    )
    setup.panel_health(hass).set_expected_bundle(DIGEST)
    for module in (setup, phones):
        assert await module.async_setup_services(hass, None) == []
        assert await module.async_setup_services(hass, None) == []
    assert len(views) == 4 and len(registered) == 2
    commands = {command.ws_type: command for command in registered}

    app = web.Application()
    for view in views:
        assert view.requires_auth is False
        for method in ("get", "post"):
            if handler := getattr(view, method, None):

                async def handle(request, handler=handler):
                    return await handler(request, **request.match_info)

                app.router.add_route(method, view.url, handle)
    async with TestServer(app, host="127.0.0.1") as server, ClientSession() as session:

        async def get(path):
            async with session.get(server.make_url(path), allow_redirects=False) as response:
                return response.status, dict(response.headers), await response.text()

        async def connect(path, body='{"phone": "Mors iPhone", "shortcut": "4"}'):
            async with session.post(server.make_url(path), data=body) as response:
                return response.status, await response.json()

        def mint(admin=True):
            connection = Connection(admin)
            message = {"id": 7, "type": "podvoice/recipe_setup_link"}
            commands["podvoice/recipe_setup_link"](hass, connection, message)
            return connection.results[0][1] if connection.results else connection.errors[0]

        async def scan(path):
            status, headers, _ = await get(path)
            assert status == 303
            return headers["Location"]

        async def wall():
            connection = Connection(False)
            await commands["podvoice/recipe_phones_subscribe"](hass, connection, {"id": 3})
            return connection

        yield SimpleNamespace(
            setup=setup,
            hass=hass,
            session=session,
            url=server.make_url,
            get=get,
            connect=connect,
            mint=mint,
            scan=scan,
            wall=wall,
            clock=clock,
            addon=addon,
            reads=reads,
            saved=saved,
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


async def test_only_an_administrator_mints_a_link(rig):
    with pytest.raises(Unauthorized):
        rig.mint(admin=False)
    assert rig.setup.setup_tokens(rig.hass).live_count() == 0
    reply = rig.mint()
    assert reply["expires_in"] == 600
    token = reply["path"].rsplit("/", 1)[1]
    assert reply["path"] == f"/api/podvoice/g/{token}"
    assert re.fullmatch(r"[A-Za-z0-9_-]{22}", token)
    assert rig.mint()["path"] != reply["path"]


async def test_a_build_without_the_signed_shortcut_says_so(rig):
    visit = await rig.scan(rig.mint()["path"])
    key = importlib.import_module("podvoice_setup_under_test.recipes_bridge").SHORTCUT_KEY
    assert rig.hass.data[key] == SIGNED
    # An unsigned file (a plist) is no shortcut to an iPhone; nor is none at all.
    rig.setup.SHORTCUT_FILE.write_bytes(b"bplist00")
    assert rig.setup.signed_shortcut() is None
    rig.setup.SHORTCUT_FILE.unlink()
    await rig.setup.async_setup_services(rig.hass, None)
    assert rig.hass.data[key] is None
    for path in (visit, visit + FILE):
        status, _, text = await rig.get(path)
        assert status == 503 and "Genvejen er ikke klar endnu." in text
        assert "Hent genvejen" not in text


async def test_the_shortcut_is_downloaded_under_its_own_name(rig):
    """Genveje names the shortcut after the file, and »Forbind« starts it by that name."""
    visit = await rig.scan(rig.mint()["path"])
    # Safari asks for it more than once.
    for _ in range(2):
        async with rig.session.get(rig.url(visit + FILE)) as response:
            assert response.status == 200 and await response.read() == SIGNED
            assert response.content_disposition.type == "attachment"
            assert response.content_disposition.filename == "Gem i PodView.shortcut"
            assert response.headers["Content-Type"] == "application/octet-stream"
            assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert (await rig.get(visit[:-22] + "A" * 22 + FILE))[0] == 410
    assert (await rig.get(visit + "/genvej/andet.shortcut"))[0] == 404
    rig.clock["now"] += 601
    status, _, text = await rig.get(visit + FILE)
    assert status == 410 and EXPIRED in text


async def test_the_page_gives_the_shortcut_and_never_the_address_or_the_code(rig):
    path = rig.mint()["path"]
    visit = await rig.scan(path)
    assert visit.startswith(path + "/") and await rig.scan(path) != visit
    status, headers, text = await rig.get(visit)
    assert status == 200
    assert_headers(headers)
    no_secrets(text)
    assert 'data-step="get"' in text and f'href="{visit}{FILE}"' in text
    assert 'download="Gem i PodView.shortcut"' in text
    assert "Hent genvejen" in text and "Forbind" in text and 'data-name="Gem i PodView"' in text
    # Nothing is linked or loaded from anywhere else.
    assert re.findall(r"""(?:src|href)=["'](https?:[^"']+)""", text) == []
    nonce = re.search(r"script-src 'nonce-([^']+)'", headers["Content-Security-Policy"]).group(1)
    assert f'<script nonce="{nonce}">' in text
    assert rig.reads == []


async def test_the_shortcut_fetches_the_address_and_the_code(rig):
    wall = await rig.wall()
    assert wall.results == [(3, None)] and wall.events == [{"event": "phones", "phones": []}]
    visit = await rig.scan(rig.mint()["path"])
    assert wall.events[1:] == [{"event": "scanned"}]
    assert (await rig.get(visit + "/state"))[2] == '{"connected": false}'
    status, answer = await rig.connect(visit)
    assert status == 200 and json.loads(answer["keep"]) == {"address": ADDRESS, "code": CODE}
    assert wall.events[2:] == [{"event": "connected", "phones": ["Mors iPhone"]}]
    assert (await rig.get(visit + "/state"))[2] == '{"connected": true}'
    status, _, text = await rig.get(visit)
    assert status == 200 and 'data-step="done"' in text
    no_secrets(text)
    # Stored: the phone's name and a fingerprint, never the code.
    assert [phone["name"] for phone in rig.saved["value"]["phones"]] == ["Mors iPhone"]
    assert CODE not in json.dumps(rig.saved)


async def test_the_first_connected_iphone_closes_the_code(rig):
    path = rig.mint()["path"]
    mine, other = await rig.scan(path), await rig.scan(path)
    assert (await rig.connect(mine))[0] == 200
    status, headers, text = await rig.get(path)
    assert status == 410 and EXPIRED in text
    assert_headers(headers)
    # One already on the page may finish; each may only ask a few times.
    for expected in (200, 200, 200, 410):
        status, answer = await rig.connect(other)
        assert status == expected
    assert answer == {"message": EXPIRED}


async def test_the_address_falls_back_to_the_host_the_phone_used(rig):
    rig.addon["shortcut"] = {"address": None, "uploadCode": CODE}
    _, answer = await rig.connect(await rig.scan(rig.mint()["path"]))
    address = json.loads(answer["keep"])["address"]
    assert re.fullmatch(r"http://127\.0\.0\.1:\d+/api/podvoice/recipe-submissions", address)


async def test_an_unknown_or_expired_code_gives_nothing(rig):
    path = rig.mint()["path"]
    visit = await rig.scan(path)
    for unknown in ("/api/podvoice/g/" + "A" * 22, "/api/podvoice/g/x"):
        status, headers, text = await rig.get(unknown)
        assert status == 404 and EXPIRED in text
        assert_headers(headers)
    assert (await rig.connect(path + "/" + "A" * 22))[0] == 410
    rig.clock["now"] += 601
    for expired in (path, visit):
        status, headers, text = await rig.get(expired)
        assert status == 410 and EXPIRED in text
        assert_headers(headers)
        no_secrets(text)
    assert await rig.connect(visit) == (410, {"message": EXPIRED})
    assert rig.reads == []


async def test_at_most_a_few_links_and_visits_live(rig):
    paths = [rig.mint()["path"] for _ in range(8)]
    assert rig.setup.setup_tokens(rig.hass).live_count() == rig.setup.MAX_TOKENS
    assert (await rig.get(paths[0]))[0] == 404
    for _ in range(rig.setup.MAX_VISITS):
        await rig.scan(paths[-1])
    assert (await rig.get(paths[-1]))[0] == 410


async def test_the_addon_down_or_no_code_says_so_and_may_be_tried_again(rig):
    visit = await rig.scan(rig.mint()["path"])
    rig.addon.update(ok=False)
    status, answer = await rig.connect(visit)
    assert status == 503 and "PodVoice svarer ikke lige nu" in answer["message"]
    rig.addon.update(ok=True, shortcut={"address": ADDRESS, "uploadCode": None})
    status, answer = await rig.connect(visit)
    assert status == 503 and answer == {"message": "Uploadkoden er ikke sat i PodVoice."}
    rig.addon.update(shortcut={"address": ADDRESS, "uploadCode": CODE})
    assert (await rig.connect(visit, "ikke json"))[0] == 200
    assert (await rig.wall()).events == [{"event": "phones", "phones": ["iPhone"]}]


async def test_a_changed_code_empties_the_list_of_phones(rig):
    await rig.connect(await rig.scan(rig.mint()["path"]))
    rig.addon["shortcut"] = {"address": ADDRESS, "uploadCode": "n" * 40}
    assert (await rig.wall()).events == [{"event": "phones", "phones": []}]
    await rig.connect(await rig.scan(rig.mint()["path"]), '{"phone": "<b>Fars</b>\\n iPhone"}')
    assert [phone["name"] for phone in rig.saved["value"]["phones"]] == ["b Fars /b iPhone"]


async def test_an_upload_is_told_to_the_wall(rig, monkeypatch):
    upload = importlib.import_module("podvoice_setup_under_test.recipe_upload")
    receipt = {"id": "a" * 64, "status": "saved", "message": "Gemt: Boller", "title": "Boller"}
    answer = {"status": 200, "payload": receipt}

    async def relay(hass, request, endpoint, *, params=None, body=None):
        return web.json_response(answer["payload"], status=answer["status"])

    monkeypatch.setattr(upload, "_relay", relay)
    view = upload.RecipeSubmissionView(rig.hass)
    app = web.Application()
    app.router.add_post(view.url, view.post)
    async with TestServer(app, host="127.0.0.1") as server, ClientSession() as session:

        async def send(code):
            wall = await rig.wall()
            headers = {"Authorization": f"Bearer {code}"}
            url = server.make_url(view.url)
            async with session.post(url, json={"url": "https://x.dk"}, headers=headers) as response:
                await response.read()
            wall.subscriptions[3]()
            return wall.events[1:]

        came = {"event": "receipt", "id": "a" * 64}
        # Also from an iPhone set up before this version, which is not known by name.
        assert await send(CODE) == [came]
        answer.update(status=202, payload={**receipt, "status": "received"})
        assert await send(CODE) == [came]
        # What brings no recipe is the iPhone's own message; a stranger's request says nothing.
        for status, state in ((200, "duplicate"), (422, "rejected"), (403, None), (503, None)):
            answer.update(status=status, payload={**receipt, "status": state})
            assert await send(CODE) == []


async def test_nothing_is_logged(rig, caplog):
    caplog.set_level("DEBUG")
    path = rig.mint()["path"]
    visit = await rig.scan(path)
    await rig.get(visit)
    await rig.connect(visit)
    await asyncio.sleep(0)
    # The test server's own access log aside (Home Assistant keeps its access log off).
    ours = " ".join(r.getMessage() for r in caplog.records if r.name != "aiohttp.access")
    for secret in (*path.rsplit("/", 1)[1:], visit.rsplit("/", 1)[1], CODE, "Mors iPhone"):
        assert secret not in ours


def test_the_typeface_is_the_panels_own():
    panel = (PACKAGE / "panel.py").read_text()
    assert 'URL_BASE = "/podvoice_static/frontend"' in panel
    font = "assets/fonts/schibsted-grotesk-latin-wght-normal.woff2"
    assert (PACKAGE / "frontend" / font).is_file()
    assert f'FONT_ASSET = "{font}"' in (PACKAGE / "recipe_setup.py").read_text()
