"""iPhone recipe upload, end to end in the add-on: share \u2192 code check \u2192 fetch a real HTTP page
\u2192 extract \u2192 store \u2192 the Danish message the shortcut shows, and the upload history.

Pages are served by a local aiohttp server; only the public-address check is relaxed so the
importer may fetch from 127.0.0.1. Everything else (redirects, gzip, limits, timeouts,
parsing, storage, duplicates) is the production code.
"""

from __future__ import annotations

import asyncio
import gzip
import importlib
import json
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import patch

import pytest
from aiohttp import ClientError, web
from aiohttp.resolver import DefaultResolver
from aiohttp.test_utils import TestServer
from multidict import CIMultiDict

from gatekeeper import recipe_import
from gatekeeper.podview import BRIDGE, _phone_recipes, _recipe_operation
from gatekeeper.recipe_import import import_link
from gatekeeper.recipe_submissions import (
    RECIPE_SHORTCUT_VERSION,
    RecipeSubmissions,
    recipe_match_key,
)

CODE = "u" * 40
# The add-on's 403 (a code that is not this PodVoice's); HA's own 401 says the code is missing or malformed.
WRONG_CODE = "Forkert uploadkode. Sæt genvejen op igen fra PodView: Opskrifter \u2192 +"
MISSING_CODE = "Uploadkoden mangler eller har forkerte tegn. Sæt genvejen op igen fra PodView: Opskrifter \u2192 +"
RECEIVED = "Modtaget \u2013 vises i PodView om lidt"


def jsonld(name="Boller", extra=""):
    recipe = {
        "@type": "Recipe",
        "name": name,
        "recipeIngredient": ["200 g mel", "1 æg"],
        "recipeInstructions": [{"@type": "HowToStep", "text": "Bland og bag 15 minutter."}],
    }
    return (
        f"<html><head>{extra}<script type='application/ld+json'>{json.dumps(recipe)}</script>"
        f"</head><body><h1>{name}</h1></body></html>"
    )


BLOG = """<html><head><title>Mormors rugbrød | Bloggen</title>
<meta property="og:title" content="Mormors rugbrød">
<meta property="og:image" content="/rugbroed.jpg"></head>
<body><nav><ul><li>Forside</li><li>Opskrifter</li></ul></nav>
<article><h1>Mormors rugbrød</h1><p>Et godt brød til frokost.</p>
<h2>Ingredienser</h2>
<h3>Surdej</h3><ul><li>100 g rugmel</li><li>1 dl vand</li></ul>
<h3>Dej</h3><ul><li>500 g rugkerner</li><li>1 tsk salt</li></ul>
<h2>Fremgangsmåde</h2>
<ol><li>Rør surdejen sammen og lad den stå natten over.</li>
<li>Bland det hele og bag i 2 timer ved 160 grader.</li></ol>
<h2>Kommentarer</h2><p>Lækkert!</p></article>
<footer><p>Kontakt</p></footer></body></html>"""

ARTICLE = "<html><head><title>Nyheder</title></head><body><h1>Ugens nyheder</h1><p>Tekst.</p></body></html>"
PAYWALL = (
    "<html><head><script type='application/ld+json'>"
    + json.dumps({"@type": "NewsArticle", "headline": "Opskrift", "isAccessibleForFree": False})
    + "</script></head><body><h1>Log ind for at læse</h1></body></html>"
)


@pytest.fixture
async def site(monkeypatch):
    """A recipe web site on 127.0.0.1; hits counts fetches per path."""
    hits: dict[str, int] = {}
    pages: dict[str, web.StreamResponse | str] = {}

    async def handler(request):
        hits[request.path] = hits.get(request.path, 0) + 1
        page = pages[request.path]
        if callable(page):
            return await page(request)
        return web.Response(text=page, content_type="text/html")

    app = web.Application()
    app.router.add_get("/{tail:.*}", handler)
    server = TestServer(app, host="127.0.0.1")
    await server.start_server()
    monkeypatch.setattr(recipe_import, "public_url", lambda url: url)
    monkeypatch.setattr(recipe_import, "PublicResolver", DefaultResolver)
    base = f"http://127.0.0.1:{server.port}"
    yield SimpleNamespace(base=base, pages=pages, hits=hits)
    await server.close()


@pytest.fixture
def store(tmp_path):
    return RecipeSubmissions(tmp_path / "catalog.json")


def phone(store, body, code=CODE, *, raw=None):
    """The request the HA integration relays from the iPhone shortcut."""

    class Content:
        async def iter_chunked(self, _):
            yield raw if raw is not None else json.dumps(body).encode()

    headers = CIMultiDict({"X-PodView-Shortcut": str(RECIPE_SHORTCUT_VERSION)})
    if code is not None:
        headers["Authorization"] = f"Bearer {code}"
    return SimpleNamespace(
        app={
            BRIDGE: SimpleNamespace(
                recipe_submissions=store, recipe_upload_token=CODE, recipe_shortcut_link=""
            )
        },
        remote="127.0.0.1",
        headers=headers,
        method="POST",
        content_type="application/json",
        content=Content(),
        query={},
    )


async def share(store, body, code=CODE):
    response = await _phone_recipes(phone(store, body, code))
    return response.status, json.loads(response.text)["message"]


def recipes(store):
    return json.loads(store.path.read_text())["recipes"]


def history(store):
    return store.upload_history()


async def settled():
    while recipe_import._RUNNING:
        await asyncio.gather(*recipe_import._RUNNING.values(), return_exceptions=True)


# Success


async def test_ordinary_recipe_page_with_jsonld_is_saved(site, store):
    site.pages["/boller"] = jsonld("Boller")
    assert await share(store, {"url": site.base + "/boller"}) == (200, "Gemt: Boller")
    assert len(recipes(store)) == 9
    assert history(store)[0]["status"] == "saved" and history(store)[0]["title"] == "Boller"


async def test_page_without_structured_data_uses_its_own_sections(site, store):
    site.pages["/rugbroed"] = BLOG
    assert await share(store, {"url": site.base + "/rugbroed"}) == (200, "Gemt: Mormors rugbrød")
    saved = next(r for r in recipes(store).values() if r["title"] == "Mormors rugbrød")
    assert saved["groups"] == [
        {"title": "Surdej", "lines": ["100 g rugmel", "1 dl vand"]},
        {"title": "Dej", "lines": ["500 g rugkerner", "1 tsk salt"]},
    ]
    assert saved["steps"] == [
        "Rør surdejen sammen og lad den stå natten over.",
        "Bland det hele og bag i 2 timer ved 160 grader.",
    ]
    assert saved["image"] == site.base + "/rugbroed.jpg"
    assert "Lækkert!" not in json.dumps(saved) and "Forside" not in json.dumps(saved)


async def test_paragraph_style_blog_recipe(site, store):
    site.pages["/kage"] = (
        "<html><body><h1>Citronkage</h1><p><strong>Ingredienser:</strong></p>"
        "<p>250 g smør<br>250 g sukker<br>4 æg</p><p><strong>Sådan gør du:</strong></p>"
        "<p>Pisk smør og sukker.</p><p>Bag kagen i 45 minutter.</p></body></html>"
    )
    assert await share(store, {"url": site.base + "/kage"}) == (200, "Gemt: Citronkage")
    saved = next(r for r in recipes(store).values() if r["title"] == "Citronkage")
    assert saved["groups"][0]["lines"] == ["250 g smør", "250 g sukker", "4 æg"]
    assert saved["steps"] == ["Pisk smør og sukker.", "Bag kagen i 45 minutter."]


async def test_gzip_page_is_decoded(site, store):
    async def gzipped(_):
        body = gzip.compress(jsonld("Gzipboller").encode())
        return web.Response(
            body=body, headers={"Content-Encoding": "gzip", "Content-Type": "text/html"}
        )

    site.pages["/gz"] = gzipped
    assert await share(store, {"url": site.base + "/gz"}) == (200, "Gemt: Gzipboller")


# What was shared


@pytest.mark.parametrize(
    "body",
    [
        {"text": "Se lige denne: {base}/midt fantastisk til weekenden"},
        {"url": "", "text": "Boller\n{base}/midt\nDelt fra Chrome"},
        {"url": ["{base}/midt", "https://example.com/anden"]},
        {"text": "{base}/midt og https://example.com/anden"},
    ],
)
async def test_shared_text_link_in_middle_or_several_links_takes_the_first(site, store, body):
    site.pages["/midt"] = jsonld("Midtboller")
    body = json.loads(json.dumps(body).replace("{base}", site.base))
    assert await share(store, body) == (200, "Gemt: Midtboller")
    assert "/anden" not in site.hits


async def test_shared_text_without_link_explains(store):
    status, message = await share(store, {"url": "", "text": "Bedste boller nogensinde"})
    assert status == 400 and "uden et link" in message
    status, message = await share(store, {})
    assert status == 400 and message == "Der kom intet med fra delingen. Del opskriftens link igen."


# Upload code


@pytest.mark.parametrize("code", ["forkert-kode", None, CODE + "x"])
async def test_wrong_or_missing_code_is_refused_with_the_way_to_fix_it(store, caplog, code):
    import logging

    with caplog.at_level(logging.INFO):
        status, message = await share(store, {"url": "https://example.com/x"}, code)
    assert (status, message) == (403, WRONG_CODE)
    assert not history(store)
    assert "forkert-kode" not in caplog.text and CODE not in caplog.text
    assert "stage=phone outcome=rejected" in caplog.text and "reason=denied" in caplog.text
    assert "stage=submit" not in caplog.text  # A refused upload never reaches the store.


# Pages that cannot be used


@pytest.mark.parametrize(
    "status,expected",
    [
        (403, "Siden afviste at blive hentet af PodView"),
        (401, "Siden afviste at blive hentet af PodView"),
        (404, "Siden findes ikke (fejl 404). Tjek linket"),
        (410, "Siden findes ikke (fejl 404). Tjek linket"),
        (402, "Siden kræver login eller abonnement"),
    ],
)
async def test_refused_or_missing_page(site, store, status, expected):
    async def refuse(_):
        return web.Response(status=status, text="nej", content_type="text/html")

    site.pages["/x"] = refuse
    assert await share(store, {"url": site.base + "/x"}) == (200, expected)
    assert history(store)[0]["message"] == expected and len(recipes(store)) == 8


async def test_paywall_and_page_without_recipe(site, store):
    site.pages["/paywall"] = PAYWALL
    site.pages["/nyheder"] = ARTICLE
    assert await share(store, {"url": site.base + "/paywall"}) == (
        200,
        "Siden kræver login eller abonnement",
    )
    assert await share(store, {"url": site.base + "/nyheder"}) == (
        200,
        "Ingen opskrift fundet på siden",
    )


async def test_server_error_and_timeout_are_retryable(site, store, monkeypatch):
    monkeypatch.setattr(recipe_import, "FETCH_SECONDS", 0.3)

    async def slow(_):
        await asyncio.sleep(2)
        return web.Response(text=jsonld("Sen"), content_type="text/html")

    async def broken(_):
        return web.Response(status=503, text="nede", content_type="text/html")

    site.pages["/slow"] = slow
    site.pages["/broken"] = broken
    assert await share(store, {"url": site.base + "/slow"}) == (
        200,
        "Siden svarede ikke i tide. Del linket igen for at prøve igen",
    )
    assert await share(store, {"url": site.base + "/broken"}) == (
        200,
        "Opskriften kunne ikke hentes. Del linket igen for at prøve igen",
    )
    site.pages["/broken"] = jsonld("Igen")
    assert await share(store, {"url": site.base + "/broken"}) == (200, "Gemt: Igen")


# Size and redirects


async def test_very_large_page_is_read_up_to_the_limit(site, store, monkeypatch):
    monkeypatch.setattr(recipe_import, "MAX_HTML", 256 * 1024)
    site.pages["/stor"] = jsonld("Storboller").replace(
        "</body>", "<p>" + "fyld " * 200_000 + "</p></body>"
    )
    assert await share(store, {"url": site.base + "/stor"}) == (200, "Gemt: Storboller")


async def test_redirects_are_followed_and_original_link_is_kept(site, store):
    for index in range(3):
        site.pages[f"/r{index}"] = _redirect(f"/r{index + 1}")
    site.pages["/r3"] = jsonld("Omdirigeret")
    assert await share(store, {"url": site.base + "/r0"}) == (200, "Gemt: Omdirigeret")
    saved = next(r for r in recipes(store).values() if r["title"] == "Omdirigeret")
    assert saved["source"]["url"] == site.base + "/r0"
    # The page it ended on is the same recipe.
    assert await share(store, {"url": site.base + "/r3"}) == (200, "Findes allerede: Omdirigeret")


async def test_redirect_loop_and_redirect_to_private_address(site, store, monkeypatch):
    site.pages["/a"] = _redirect("/b")
    site.pages["/b"] = _redirect("/a")
    assert await share(store, {"url": site.base + "/a"}) == (
        200,
        "Opskriften kunne ikke læses sikkert",
    )
    monkeypatch.setattr(recipe_import, "public_url", _public_except_metadata)
    site.pages["/c"] = _redirect("http://169.254.169.254/latest")
    assert await share(store, {"url": site.base + "/c"}) == (200, "Linket kan ikke hentes sikkert")


def _redirect(location):
    async def go(_):
        raise web.HTTPFound(location)

    return go


def _public_except_metadata(url):
    if "169.254." in url:
        raise recipe_import.ImportRejected("unsafe_url")
    return url


# Duplicates


async def test_same_link_again_says_it_already_exists(site, store):
    site.pages["/boller"] = jsonld("Boller")
    await share(store, {"url": site.base + "/boller"})
    assert await share(store, {"url": site.base + "/boller"}) == (200, "Findes allerede: Boller")
    assert site.hits["/boller"] == 1 and len(recipes(store)) == 9


@pytest.mark.parametrize(
    "variant",
    [
        "https://www.example.com/opskrift/boller/?utm_source=ios&utm_medium=share&fbclid=abc",
        "http://m.example.com/opskrift/boller",
        "https://example.com/opskrift/boller/amp/",
        "https://amp.example.com/opskrift/boller?amp=1&gclid=x",
        "https://www.google.com/amp/s/example.com/opskrift/boller",
        "https://example-com.cdn.ampproject.org/c/s/example.com/opskrift/boller",
        "https://example.com/opskrift/boller#ingredienser",
    ],
)
async def test_tracking_and_mobile_variants_are_the_same_recipe(store, variant):
    store.publish(
        {
            "title": "Boller",
            "publisher": "Bager",
            "categories": ["Bagværk"],
            "groups": [{"title": "Ingredienser", "lines": ["mel"]}],
            "steps": ["Bag"],
            "source": {"url": "https://example.com/opskrift/boller"},
        }
    )
    with patch("gatekeeper.recipe_import.fetch_html") as fetch:
        assert await share(store, {"url": variant}) == (200, "Findes allerede: Boller")
        fetch.assert_not_called()
    assert len(recipes(store)) == 9
    # A fragment is the same stored link; every other variant gets its own "Findes allerede" row.
    assert history(store)[0]["status"] == ("saved" if "#" in variant else "duplicate")


def test_match_key_keeps_what_identifies_a_recipe():
    assert recipe_match_key("https://example.com/r?id=7&utm_source=x") == "example.com/r?id=7"
    assert recipe_match_key("https://example.com/r?id=7") != recipe_match_key(
        "https://example.com/r?id=8"
    )
    assert recipe_match_key("https://example.com/boller") != recipe_match_key(
        "https://other.dk/boller"
    )


async def test_canonical_link_and_same_title_on_same_site_are_duplicates(site, store):
    site.pages["/opskrift/kanel"] = jsonld("Kanelsnegle")
    await share(store, {"url": site.base + "/opskrift/kanel"})
    # Another link whose page declares the saved page as its canonical address.
    site.pages["/print/123"] = jsonld(
        "Kanelsnegle (print)", f"<link rel='canonical' href='{site.base}/opskrift/kanel'>"
    )
    assert await share(store, {"url": site.base + "/print/123"}) == (
        200,
        "Findes allerede: Kanelsnegle",
    )
    # Same title on the same site under a new address.
    site.pages["/2024/kanelsnegle"] = jsonld("Kanelsnegle")
    assert await share(store, {"url": site.base + "/2024/kanelsnegle"}) == (
        200,
        "Findes allerede: Kanelsnegle",
    )
    assert len(recipes(store)) == 9
    assert [row["status"] for row in history(store)][:2] == ["duplicate", "duplicate"]


# Concurrency


async def test_concurrent_uploads_are_all_stored(site, store):
    for index in range(6):
        site.pages[f"/k{index}"] = jsonld(f"Kage {index}")
    results = await asyncio.gather(
        *(share(store, {"url": f"{site.base}/k{index}"}) for index in range(6))
    )
    assert sorted(results) == [(200, f"Gemt: Kage {index}") for index in range(6)]
    assert len(recipes(store)) == 14


async def test_same_link_shared_twice_at_once_is_fetched_once(site, store):
    async def slow(_):
        await asyncio.sleep(0.2)
        return web.Response(text=jsonld("Dobbelt"), content_type="text/html")

    site.pages["/dobbelt"] = slow
    first, second = await asyncio.gather(
        share(store, {"url": site.base + "/dobbelt"}), share(store, {"url": site.base + "/dobbelt"})
    )
    assert first == second == (200, "Gemt: Dobbelt")
    assert site.hits["/dobbelt"] == 1 and len(recipes(store)) == 9


# Slow pages, restarts


async def test_slow_import_answers_received_and_finishes_in_history(site, store, monkeypatch):
    monkeypatch.setattr("gatekeeper.podview.REPLY_SECONDS", 0.2)

    async def slow(_):
        await asyncio.sleep(0.6)
        return web.Response(text=jsonld("Langsom"), content_type="text/html")

    site.pages["/langsom"] = slow
    loop = asyncio.get_running_loop()
    started = loop.time()
    assert await share(store, {"url": site.base + "/langsom"}) == (202, RECEIVED)
    assert loop.time() - started < 0.5
    assert history(store)[0]["status"] == "importing"
    await settled()
    assert history(store)[0]["status"] == "saved"
    assert await share(store, {"url": site.base + "/langsom"}) == (200, "Findes allerede: Langsom")


async def test_ha_dropping_the_request_does_not_stop_the_import(site, store):
    async def slow(_):
        await asyncio.sleep(0.3)
        return web.Response(text=jsonld("Afbrudt"), content_type="text/html")

    site.pages["/afbrudt"] = slow
    with pytest.raises(TimeoutError):
        await asyncio.wait_for(share(store, {"url": site.base + "/afbrudt"}), 0.05)
    await settled()
    assert history(store)[0]["status"] == "saved"


async def test_addon_restart_mid_import_resumes_the_link(site, store, monkeypatch):
    monkeypatch.setattr("gatekeeper.podview.REPLY_SECONDS", 0.05)
    fetching = asyncio.Event()

    async def slow(_):
        fetching.set()
        await asyncio.sleep(5)
        return web.Response(text="", content_type="text/html")

    site.pages["/genstart"] = slow
    assert await share(store, {"url": site.base + "/genstart"}) == (202, RECEIVED)
    # The add-on shuts down while the page is being fetched (not at some earlier step by chance).
    await asyncio.wait_for(fetching.wait(), 5)
    for task in list(recipe_import._RUNNING.values()):
        task.cancel()
    await settled()
    assert history(store)[0]["status"] == "received", "a stopped import is queued again"
    site.pages["/genstart"] = jsonld("Genoptaget")
    restarted = RecipeSubmissions(store.path)
    for url in restarted.pending_urls():  # What the add-on does at start.
        await import_link(restarted, url)
    assert history(restarted)[0]["status"] == "saved"
    assert history(restarted)[0]["title"] == "Genoptaget"


@pytest.mark.parametrize("left", ["received", "importing"])
async def test_link_left_by_a_hard_stop_resumes_at_start(site, store, left):
    """The add-on can stop before the import began (received) or in the middle of it without its shutdown
    handler running (importing, e.g. power loss). Both resume at the next start, and nothing waits for the
    stopped import's 30 s lease."""
    url = site.base + "/afbrudt-" + left
    receipt = store.submit(url)
    if left == "importing":
        assert store.begin_import(receipt["id"])
    assert history(store)[0]["status"] == left
    site.pages["/afbrudt-" + left] = jsonld("Genoptaget")
    restarted = RecipeSubmissions(store.path)
    assert restarted.pending_urls() == [url]
    await import_link(restarted, url)
    assert history(restarted)[0]["status"] == "saved"
    assert site.hits["/afbrudt-" + left] == 1


async def test_history_endpoint_shows_each_outcome(site, store):
    site.pages["/ok"] = jsonld("Fin")
    site.pages["/nyheder"] = ARTICLE
    await share(store, {"url": site.base + "/ok"})
    await share(store, {"url": site.base + "/nyheder"})
    await share(store, {"url": site.base + "/ok/amp/?utm_source=x"})
    request = phone(store, {})
    request.method = "GET"
    rows = json.loads((await _recipe_operation(request, "recipe-upload-history")).text)["uploads"]
    # Uploads in the same millisecond have no defined order; compare the outcomes.
    assert sorted((row["status"], row["message"]) for row in rows) == sorted(
        [
            ("duplicate", "Findes allerede"),
            ("rejected", "Ingen opskrift fundet på siden"),
            ("saved", "Gemt"),
        ]
    )


# HA integration relay


def _ha_relay(monkeypatch, session):
    for name in [
        "homeassistant",
        "homeassistant.components",
        "homeassistant.components.http",
        "homeassistant.core",
        "homeassistant.helpers",
        "homeassistant.helpers.aiohttp_client",
    ]:
        monkeypatch.setitem(sys.modules, name, ModuleType(name))
    sys.modules["homeassistant.components.http"].HomeAssistantView = object
    sys.modules["homeassistant.core"].HomeAssistant = object
    sys.modules["homeassistant.helpers.aiohttp_client"].async_get_clientsession = lambda _: session
    # The wall's side of an upload has its own test (test_ha_recipe_setup.py).
    package = ModuleType("journey_podvoice")
    package.__path__ = [str(Path(__file__).parents[2] / "custom_components/podvoice")]
    monkeypatch.setitem(sys.modules, "journey_podvoice", package)
    phones = ModuleType("journey_podvoice.recipe_phones")
    phones.receipt_event = phones.recipe_phones = None
    monkeypatch.setitem(sys.modules, "journey_podvoice.recipe_phones", phones)
    monkeypatch.delitem(sys.modules, "journey_podvoice.recipe_upload", raising=False)
    return importlib.import_module("journey_podvoice.recipe_upload")


async def test_ha_without_code_and_while_podvoice_restarts(monkeypatch):
    class Restarting:
        def request(self, *args, **kwargs):
            raise ClientError("connection refused")

    module = _ha_relay(monkeypatch, Restarting())
    missing = SimpleNamespace(headers=CIMultiDict(), method="POST")
    response = await module._relay(None, missing, "submissions", body=b"{}")
    assert response.status == 401 and json.loads(response.text)["message"] == MISSING_CODE
    request = SimpleNamespace(headers=CIMultiDict(Authorization="Bearer " + CODE), method="POST")
    response = await module._relay(None, request, "submissions", body=b"{}")
    assert response.status == 503
    assert json.loads(response.text)["message"] == (
        "PodVoice svarer ikke lige nu \u2013 prøv igen om et minut"
    )


# The wall's »Tilføj opskrift« (Opskrifter → +): POST /view/api/recipes/add, relayed by podvoice.recipe_add.


def wall(store, body, *, remote="127.0.0.1", header="1", identity=None):
    """The request podvoice.recipe_add sends on loopback (no upload code)."""
    from gatekeeper.podview import _recipe_add

    class Content:
        async def iter_chunked(self, _):
            yield json.dumps(body).encode()

    headers = CIMultiDict()
    if header is not None:
        headers["X-PodView-Request"] = header
    if identity is not None:
        headers["X-Remote-User-Id"] = identity
    request = SimpleNamespace(
        app={
            BRIDGE: SimpleNamespace(
                recipe_submissions=store, recipe_upload_token=CODE, recipe_shortcut_link=""
            )
        },
        remote=remote,
        headers=headers,
        method="POST",
        content_type="application/json",
        content=Content(),
        query={},
    )
    return _recipe_add(request)


async def add(store, body, **request):
    response = await wall(store, body, **request)
    return response.status, json.loads(response.text)


async def test_wall_add_saves_a_link_without_the_upload_code(site, store):
    site.pages["/kanel"] = jsonld("Kanelsnegle")
    status, receipt = await add(store, {"url": site.base + "/kanel"})
    assert status == 200 and receipt["status"] == "saved" and receipt["title"] == "Kanelsnegle"
    assert history(store)[0]["status"] == "saved"


@pytest.mark.parametrize(
    "request_kwargs,error",
    [
        ({"remote": "192.168.1.20"}, "ingress_required"),
        ({"remote": "172.30.32.2", "identity": "a" * 32}, "recipes_denied"),
        ({"header": None}, "request_header_required"),
    ],
)
async def test_wall_add_is_loopback_only_with_the_panel_header(store, request_kwargs, error):
    status, body = await add(store, {"url": "https://example.com/x"}, **request_kwargs)
    assert status == 403 and body["error"] == error
    assert not history(store)


@pytest.mark.parametrize(
    "body",
    [{"url": "https://example.com/x", "extra": 1}, {"url": 3}, {"url": "x", "retry": "ja"}, []],
)
async def test_wall_add_takes_only_a_link_and_retry(store, body):
    status, answer = await add(store, body)
    assert status == 400 and answer["error"] == "invalid_recipe_submission"
    assert not history(store)


async def test_wall_add_and_a_phone_share_the_same_dedupe(site, store):
    site.pages["/boller"] = jsonld("Boller")
    assert await share(store, {"url": site.base + "/boller"}) == (200, "Gemt: Boller")
    status, receipt = await add(store, {"url": f"Se den her {site.base}/boller/?utm_source=x"})
    saved = next(r for r in recipes(store).values() if r["title"] == "Boller")
    assert status == 200 and receipt["status"] == "duplicate" and receipt["title"] == "Boller"
    # The existing recipe's own link, so the panel opens it.
    assert receipt["existing"] == saved["source"]["url"]
    assert site.hits["/boller"] == 1


async def test_wall_add_answers_202_while_the_page_is_fetched(site, store, monkeypatch):
    monkeypatch.setattr("gatekeeper.podview.REPLY_SECONDS", 0.2)

    async def slow(_):
        await asyncio.sleep(0.6)
        return web.Response(text=jsonld("Langsom"), content_type="text/html")

    site.pages["/langsom"] = slow
    status, receipt = await add(store, {"url": site.base + "/langsom"})
    assert status == 202 and receipt["status"] == "importing"
    await settled()
    rows = {row["id"]: row for row in history(store)}
    assert rows[receipt["id"]]["status"] == "saved"


async def test_reason_is_on_rejected_and_failed_receipts_and_rows(site, store, monkeypatch):
    async def gone(_):
        return web.Response(status=404, text="nej", content_type="text/html")

    async def broken(_):
        return web.Response(status=500, text="nej", content_type="text/html")

    site.pages["/gone"] = gone
    site.pages["/broken"] = broken
    _, rejected = await add(store, {"url": site.base + "/gone"})
    _, failed = await add(store, {"url": site.base + "/broken"})
    assert (rejected["status"], rejected["reason"]) == ("rejected", "not_found")
    assert (failed["status"], failed["reason"]) == ("failed", "unavailable")
    rows = {row["id"]: row for row in history(store)}
    assert rows[rejected["id"]]["reason"] == "not_found"
    assert rows[failed["id"]]["reason"] == "unavailable"
    # The phone's own texts are unchanged.
    assert rows[rejected["id"]]["message"] == "Siden findes ikke (fejl 404). Tjek linket"


async def test_retry_clears_a_page_rejection_and_imports_once_more(site, store):
    answers = {"status": 404}

    async def page(_):
        if answers["status"] == 404:
            return web.Response(status=404, text="nej", content_type="text/html")
        return web.Response(text=jsonld("Tilbage igen"), content_type="text/html")

    site.pages["/flyttet"] = page
    url = site.base + "/flyttet"
    _, first = await add(store, {"url": url})
    assert first["reason"] == "not_found"
    answers["status"] = 200
    # Without retry, and from a phone, the rejection stays: the page is not fetched again.
    _, again = await add(store, {"url": url})
    assert again["status"] == "rejected"
    assert await share(store, {"url": url}) == (200, "Siden findes ikke (fejl 404). Tjek linket")
    assert site.hits["/flyttet"] == 1
    # »Prøv igen« on the wall: one new import.
    _, retried = await add(store, {"url": url, "retry": True})
    assert retried["status"] == "saved" and retried["title"] == "Tilbage igen"
    assert site.hits["/flyttet"] == 2
    assert history(store)[0]["status"] == "saved" and "reason" not in history(store)[0]


@pytest.mark.parametrize("reason", ["blocked", "not_found", "paywall"])
def test_clear_rejection_clears_only_what_the_page_answered(store, reason):
    url = "https://example.com/x"
    store.submit(url)
    store.reject(url, reason)
    assert store.clear_rejection(url) is True
    receipt = store.submit(url)
    assert receipt["status"] == "received" and "reason" not in receipt
    assert store.clear_rejection(url) is False


@pytest.mark.parametrize(
    "reason", ["not_recipe", "incomplete", "ambiguous", "unreadable", "unsafe_url"]
)
def test_clear_rejection_leaves_a_page_that_is_no_recipe(store, reason):
    url = "https://example.com/x"
    store.submit(url)
    store.reject(url, reason)
    assert store.clear_rejection(url) is False
    receipt = store.submit(url)
    assert (receipt["status"], receipt["reason"]) == ("rejected", reason)
    assert store.clear_rejection("https://example.com/never-shared") is False


async def test_retry_on_a_page_without_a_recipe_changes_nothing(site, store):
    site.pages["/artikel"] = ARTICLE
    url = site.base + "/artikel"
    _, first = await add(store, {"url": url})
    assert first["reason"] == "not_recipe"
    _, retried = await add(store, {"url": url, "retry": True})
    assert retried == first
    assert site.hits["/artikel"] == 1


async def test_a_duplicate_row_names_the_existing_link(site, store):
    site.pages["/boller"] = jsonld("Boller")
    assert await share(store, {"url": site.base + "/boller"}) == (200, "Gemt: Boller")
    saved = next(r for r in recipes(store).values() if r["title"] == "Boller")
    # The page's AMP variant is another link to the same recipe: a duplicate row of its own.
    _, receipt = await add(store, {"url": site.base + "/boller/amp/"})
    assert receipt["status"] == "duplicate" and receipt["existing"] == saved["source"]["url"]
    row = history(store)[0]
    assert row["status"] == "duplicate" and row["existing"] == saved["source"]["url"]
    assert "reason" not in row


async def test_disconnect_between_durable_receipt_and_import_start(site, store, monkeypatch):
    site.pages["/received"] = jsonld("Modtaget")
    written, release = asyncio.Event(), asyncio.Event()
    real_thread = asyncio.to_thread

    async def hold_receipt(fn, *args, **kwargs):
        result = await real_thread(fn, *args, **kwargs)
        if fn == store.submit:
            written.set()
            await release.wait()
        return result

    monkeypatch.setattr(asyncio, "to_thread", hold_receipt)
    request = asyncio.create_task(share(store, {"url": site.base + "/received"}))
    await asyncio.wait_for(written.wait(), timeout=3)
    assert history(store)[0]["status"] == "received"
    request.cancel()
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await request
    await settled()
    assert history(store)[0]["status"] == "saved"
    assert site.hits["/received"] == 1
