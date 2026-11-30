"""podvoice.recipes_snapshot: the panel's read of the add-on's recipe catalog, against an inert add-on."""

import asyncio
import importlib.util
import logging
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest
from aiohttp import ClientSession, web
from aiohttp.test_utils import TestServer

SOURCE = Path(__file__).resolve().parents[2] / "custom_components/podvoice/recipes_bridge.py"
CATALOG = {
    "recipes": [
        {
            "title": "Burgerboller",
            "steps": ["Ælt dejen.", "Lad den hæve."],
            "source": {"url": "https://example.org/burgerboller", "files": []},
        }
    ]
}


CODE = "u" * 40
UPLOAD = {
    "id": "a" * 64,
    "url": "https://example.org/boller",
    "title": "Boller",
    "status": "saved",
    "message": "Gemt",
    "receivedAt": 1700000000000,
    "updatedAt": 1700000001000,
}
UPLOADS = {
    "uploads": [{**UPLOAD, "private": "x"}, {"id": "b" * 64, "status": 3, "receivedAt": True}, 7],
    "shortcut": {"version": 2, "uploadCode": CODE, "outdated": {"seenAt": 1, "version": 1}},
}


class Unauthorized(Exception):
    def __init__(self, context=None):
        super().__init__("unauthorized")
        self.context = context


def load(monkeypatch):
    def add(name, **values):
        stub = types.ModuleType(name)
        stub.__dict__.update(values)
        monkeypatch.setitem(sys.modules, name, stub)

    class Schema:
        def __init__(self, schema, extra=None):
            self.schema = schema

    add(
        "voluptuous",
        Schema=Schema,
        PREVENT_EXTRA=0,
        Required=lambda key: key,
        All=lambda *validators: validators,
        Length=lambda **bounds: bounds,
    )
    add("homeassistant")
    add("homeassistant.config_entries", ConfigEntry=object)
    add(
        "homeassistant.core",
        HomeAssistant=object,
        ServiceCall=object,
        ServiceResponse=dict,
        SupportsResponse=SimpleNamespace(ONLY="only"),
    )
    add("homeassistant.exceptions", Unauthorized=Unauthorized)
    add("homeassistant.helpers")
    add("homeassistant.helpers.aiohttp_client", async_get_clientsession=None)

    class NoURLAvailableError(Exception):
        pass

    def get_url(hass, **options):
        assert options == {"prefer_external": True, "allow_cloud": True}
        if not hass.url:
            raise NoURLAvailableError
        return hass.url

    add("homeassistant.helpers.network", NoURLAvailableError=NoURLAvailableError, get_url=get_url)
    spec = importlib.util.spec_from_file_location("podvoice_recipes_bridge_under_test", SOURCE)
    bridge = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bridge)
    return bridge


class Services:
    def __init__(self):
        self.registered = {}

    def async_register(self, domain, name, handler, *, schema, supports_response):
        assert domain == "podvoice"
        assert supports_response == "only"
        self.registered[name] = (handler, schema)


@pytest.fixture
async def rig(monkeypatch):
    bridge = load(monkeypatch)
    seen = []
    answer = {"status": 200, "body": CATALOG, "delay": 0}

    async def recipes(request):
        seen.append((request.path, dict(request.query), dict(request.headers)))
        await asyncio.sleep(answer["delay"])
        if isinstance(answer["body"], str):
            return web.Response(
                text=answer["body"], status=answer["status"], content_type="text/html"
            )
        return web.json_response(answer["body"], status=answer["status"])

    app = web.Application()
    app.router.add_get("/view/api/recipes", recipes)
    uploads = {"status": 200, "body": UPLOADS}

    async def recipe_uploads(request):
        seen.append((request.path, dict(request.query), dict(request.headers)))
        return web.json_response(uploads["body"], status=uploads["status"])

    app.router.add_get("/view/api/recipe-uploads", recipe_uploads)
    deleted = {"status": 200, "body": {"ok": True}}

    async def recipe_delete(request):
        seen.append((request.path, await request.json(), dict(request.headers)))
        if isinstance(deleted["body"], str):
            return web.Response(
                text=deleted["body"], status=deleted["status"], content_type="text/html"
            )
        return web.json_response(deleted["body"], status=deleted["status"])

    app.router.add_post("/view/api/recipes/delete", recipe_delete)
    async with TestServer(app, host="127.0.0.1") as server, ClientSession() as session:
        monkeypatch.setattr(bridge, "ADDON_RECIPES", str(server.make_url("/view/api/recipes")))
        monkeypatch.setattr(
            bridge, "ADDON_UPLOADS", str(server.make_url("/view/api/recipe-uploads"))
        )
        monkeypatch.setattr(
            bridge, "ADDON_DELETE", str(server.make_url("/view/api/recipes/delete"))
        )
        monkeypatch.setattr(bridge, "async_get_clientsession", lambda hass: session)
        users = {
            "viewer": SimpleNamespace(is_active=True, is_admin=False),
            "admin": SimpleNamespace(is_active=True, is_admin=True),
            "gone": SimpleNamespace(is_active=False, is_admin=True),
        }

        async def get_user(user_id):
            return users.get(user_id)

        hass = SimpleNamespace(
            services=Services(),
            auth=SimpleNamespace(async_get_user=get_user),
            url="https://hjem.example.org/",
        )
        names = await bridge.async_setup_services(hass, SimpleNamespace())
        yield SimpleNamespace(
            bridge=bridge,
            hass=hass,
            seen=seen,
            answer=answer,
            uploads=uploads,
            deleted=deleted,
            names=names,
            server=server,
        )


def call(user_id):
    return SimpleNamespace(context=SimpleNamespace(user_id=user_id), data={})


async def test_registers_the_response_only_services(rig):
    assert rig.names == ["recipes_snapshot", "recipe_uploads", "recipe_delete"]
    assert set(rig.hass.services.registered) == {
        "recipes_snapshot",
        "recipe_uploads",
        "recipe_delete",
    }


async def test_reads_the_catalog_through_the_addon_once_without_credentials(rig):
    handler, _ = rig.hass.services.registered["recipes_snapshot"]
    assert await handler(call("viewer")) == {"ok": True, **CATALOG}
    assert len(rig.seen) == 1
    path, query, headers = rig.seen[0]
    assert (path, query) == ("/view/api/recipes", {})
    lowered = {name.lower() for name in headers}
    assert not lowered & {"authorization", "x-remote-user-id", "x-podview-request", "cookie"}


@pytest.mark.parametrize("user_id", [None, "unknown", "gone"])
async def test_only_an_active_signed_in_user_reads_recipes(rig, user_id):
    handler, _ = rig.hass.services.registered["recipes_snapshot"]
    with pytest.raises(Unauthorized):
        await handler(call(user_id))
    assert rig.seen == []


@pytest.mark.parametrize(
    ("status", "body", "error"),
    [
        (503, {"ok": False, "error": "recipes_unavailable"}, "recipes_unavailable"),
        (403, {"ok": False, "error": "recipes_denied"}, "addon_refused"),
        (500, {"ok": False, "error": "boom"}, "addon_unavailable"),
        (502, "<html>Bad gateway</html>", "addon_unavailable"),
        (200, {**CATALOG, "extra": 1}, "unreadable"),
        (200, {"recipes": {"a": 1}}, "unreadable"),
        (200, {"recipes": [1]}, "unreadable"),
        (200, [1, 2], "unreadable"),
        (200, [{"recipes": []}], "unreadable"),
    ],
)
async def test_every_refusal_is_a_closed_honest_code(rig, status, body, error):
    rig.answer.update(status=status, body=body)
    assert await rig.bridge.read_recipes(rig.hass) == {"ok": False, "error": error}


async def test_an_oversized_catalog_is_not_read_to_the_end(rig, monkeypatch):
    monkeypatch.setattr(rig.bridge, "MAX_BYTES", 64)
    assert await rig.bridge.read_recipes(rig.hass) == {"ok": False, "error": "unreadable"}


async def test_a_slow_addon_is_unavailable_within_the_deadline(rig, monkeypatch):
    monkeypatch.setattr(rig.bridge, "TIMEOUT_S", 0.2)
    rig.answer["delay"] = 2
    started = asyncio.get_running_loop().time()
    assert await rig.bridge.read_recipes(rig.hass) == {"ok": False, "error": "addon_unavailable"}
    assert asyncio.get_running_loop().time() - started < 1.5


async def test_a_stopped_addon_is_unavailable_and_no_recipe_is_logged(rig, monkeypatch, caplog):
    url = str(rig.server.make_url("/view/api/recipes"))
    await rig.server.close()
    monkeypatch.setattr(rig.bridge, "ADDON_RECIPES", url)
    handler, _ = rig.hass.services.registered["recipes_snapshot"]
    with caplog.at_level(logging.DEBUG):
        assert await handler(call("viewer")) == {"ok": False, "error": "addon_unavailable"}
    assert "Burgerboller" not in caplog.text


async def test_uploads_the_history_for_a_viewer_and_the_upload_code_for_an_administrator(rig):
    handler, _ = rig.hass.services.registered["recipe_uploads"]
    viewer = await handler(call("viewer"))
    assert viewer == {
        "ok": True,
        "uploads": [UPLOAD, {"id": "b" * 64}],
        "shortcut": {
            "version": 2,
            "outdated": True,
            "address": "https://hjem.example.org/api/podvoice/recipe-submissions",
            "uploadCodeSet": True,
            "uploadCode": None,
        },
    }
    assert (await handler(call("admin")))["shortcut"]["uploadCode"] == CODE
    path, query, headers = rig.seen[0]
    assert (path, query) == ("/view/api/recipe-uploads", {})
    assert not {name.lower() for name in headers} & {"authorization", "x-remote-user-id", "cookie"}


@pytest.mark.parametrize("user_id", [None, "unknown", "gone"])
async def test_only_an_active_signed_in_user_reads_the_uploads(rig, user_id):
    handler, _ = rig.hass.services.registered["recipe_uploads"]
    with pytest.raises(Unauthorized):
        await handler(call(user_id))


async def test_uploads_without_a_url_or_journal_or_code_say_so(rig):
    rig.hass.url = None
    rig.uploads["body"] = {
        "uploads": None,
        "shortcut": {"version": 2, "uploadCode": None, "outdated": None},
    }
    result = await rig.bridge.read_uploads(rig.hass, admin=True)
    assert result == {
        "ok": True,
        "uploads": None,
        "shortcut": {
            "version": 2,
            "outdated": False,
            "address": None,
            "uploadCodeSet": False,
            "uploadCode": None,
        },
    }


@pytest.mark.parametrize(
    ("status", "body", "error"),
    [
        (503, {"ok": False}, "addon_unavailable"),
        (403, {"ok": False, "error": "recipes_denied"}, "addon_refused"),
        (200, {"uploads": []}, "unreadable"),
        (200, [1], "unreadable"),
    ],
)
async def test_uploads_refusals_are_closed_codes(rig, status, body, error):
    rig.uploads.update(status=status, body=body)
    assert await rig.bridge.read_uploads(rig.hass, admin=False) == {"ok": False, "error": error}


URL = "https://example.org/burgerboller"


def delete_call(user_id, url=URL):
    return SimpleNamespace(context=SimpleNamespace(user_id=user_id), data={"url": url})


async def test_deletes_one_recipe_through_the_addon_once_with_the_panel_header(rig):
    handler, _ = rig.hass.services.registered["recipe_delete"]
    assert await handler(delete_call("viewer")) == {"ok": True}
    assert len(rig.seen) == 1
    path, body, headers = rig.seen[0]
    assert (path, body) == ("/view/api/recipes/delete", {"url": URL})
    lowered = {name.lower(): value for name, value in headers.items()}
    assert lowered["x-podview-request"] == "1"
    assert not set(lowered) & {"authorization", "x-remote-user-id", "cookie"}


@pytest.mark.parametrize("user_id", [None, "unknown", "gone"])
async def test_only_an_active_signed_in_user_deletes_a_recipe(rig, user_id):
    handler, _ = rig.hass.services.registered["recipe_delete"]
    with pytest.raises(Unauthorized):
        await handler(delete_call(user_id))
    assert rig.seen == []


@pytest.mark.parametrize(
    ("status", "body", "error"),
    [
        (404, {"ok": False, "error": "recipe_not_found"}, "recipe_not_found"),
        (503, {"ok": False, "error": "recipes_unavailable"}, "recipes_unavailable"),
        (403, {"ok": False, "error": "recipes_denied"}, "addon_refused"),
        (400, {"ok": False, "error": "invalid_request"}, "addon_refused"),
        (500, {"ok": False, "error": "boom"}, "addon_unavailable"),
        (502, "<html>Bad gateway</html>", "addon_unavailable"),
        (200, {"ok": True, "extra": 1}, "addon_refused"),
        (200, [1], "addon_refused"),
    ],
)
async def test_every_delete_refusal_is_a_closed_honest_code(rig, status, body, error):
    rig.deleted.update(status=status, body=body)
    assert await rig.bridge.delete_recipe(rig.hass, URL) == {"ok": False, "error": error}


async def test_a_stopped_addon_deletes_nothing_and_logs_no_link(rig, monkeypatch, caplog):
    url = str(rig.server.make_url("/view/api/recipes/delete"))
    await rig.server.close()
    monkeypatch.setattr(rig.bridge, "ADDON_DELETE", url)
    handler, _ = rig.hass.services.registered["recipe_delete"]
    with caplog.at_level(logging.DEBUG):
        assert await handler(delete_call("viewer")) == {"ok": False, "error": "addon_unavailable"}
    assert "burgerboller" not in caplog.text
