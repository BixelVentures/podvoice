import asyncio
import json
import socket
from typing import ClassVar
from unittest.mock import AsyncMock, patch

import pytest

from gatekeeper.recipe_import import (
    ImportRejected,
    PublicResolver,
    extract_recipe,
    import_link,
    public_url,
)
from gatekeeper.recipe_submissions import (
    RECIPE_SHORTCUT_VERSION,
    RecipeStorageError,
    RecipeSubmissions,
)

URL = "https://example.test/recipe"
RECIPE = {
    "@type": "Recipe",
    "name": "Boller",
    "author": {"name": "Bageren"},
    "recipeIngredient": ["200 g mel", "1 æg"],
    "recipeInstructions": [
        {"@type": "HowToStep", "name": "Bland", "text": "<p>Bland mel og æg.</p>"},
        {"@type": "HowToStep", "text": "Bag 15 minutter ved 200 °C."},
    ],
    "image": ["/photo.jpg", "/photo.jpg"],
    "recipeYield": "4 stk.",
    "cookTime": "PT15M",
}


def html(recipe=RECIPE):
    return '<script type="application/ld+json">' + json.dumps({"@graph": [recipe]}) + "</script>"


def test_source_text_only_and_image_deduplication():
    value = extract_recipe(html(), URL)
    assert value["steps"] == ["Bland mel og æg.", "Bag 15 minutter ved 200 °C."]
    assert value["groups"][0]["lines"] == RECIPE["recipeIngredient"]
    assert value["images"] == ["https://example.test/photo.jpg"]
    assert value["cookingTime"] == "15 min."
    assert value["publisher"] == "Bageren"


@pytest.mark.parametrize(
    "recipe",
    [
        {"@type": "Article", "name": "Ingen opskrift"},
        {**RECIPE, "recipeInstructions": []},
        {**RECIPE, "recipeIngredient": [""]},
        {**RECIPE, "recipeInstructions": [{"@type": "HowToStep", "name": "No actual instruction"}]},
    ],
)
def test_incomplete_or_nonrecipe_never_invents_steps(recipe):
    with pytest.raises(ImportRejected):
        extract_recipe(html(recipe), URL)


def test_ambiguous_recipes_rejected_and_sections_keep_source_order():
    with pytest.raises(ImportRejected):
        extract_recipe(html() + html({**RECIPE, "name": "Anden opskrift"}), URL)
    recipe = {
        **RECIPE,
        "recipeInstructions": [
            {
                "@type": "HowToSection",
                "name": "Dej",
                "itemListElement": RECIPE["recipeInstructions"],
            }
        ],
    }
    assert extract_recipe(html(recipe), URL)["steps"] == extract_recipe(html(), URL)["steps"]


@pytest.mark.parametrize(
    "url",
    [
        "file:///etc/passwd",
        "http://127.0.0.1/x",
        "http://[::1]/",
        "http://169.254.169.254/",
        "http://10.0.0.1/",
        "https://localhost/",
        "https://home.local/",
        "https://user:pass@example.test/",
        "http://example.test:8098/",
    ],
)
def test_unsafe_initial_and_redirect_urls_rejected(url):
    with pytest.raises(ImportRejected):
        public_url(url)


@pytest.mark.asyncio
async def test_dns_mixed_public_private_is_rejected():
    with patch.object(
        asyncio.get_running_loop(),
        "getaddrinfo",
        new=AsyncMock(
            return_value=[
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.8.8", 443)),
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("192.168.0.1", 443)),
            ]
        ),
    ):
        with pytest.raises(ImportRejected):
            await PublicResolver().resolve("example.test", 443)


@pytest.mark.asyncio
async def test_automatic_save_receipt_dedup_restart_history(tmp_path):
    path = tmp_path / "catalog.json"
    store = RecipeSubmissions(path)
    with patch(
        "gatekeeper.recipe_import.fetch_html", new=AsyncMock(return_value=(html(), URL))
    ) as fetch:
        saved = await import_link(store, URL)
        assert saved["status"] == "saved" and saved["message"] == "Gemt: Boller"
        # Changed: sharing the same link again says so instead of repeating "Gemt".
        again = await import_link(store, URL)
        assert again["status"] == "duplicate" and again["message"] == "Findes allerede: Boller"
        assert fetch.await_count == 1
    reopened = RecipeSubmissions(path)
    assert reopened.phone_receipt(saved["id"]) == saved
    log = reopened.upload_history()[0]
    assert (
        log["status"] == "saved"
        and log["title"] == "Boller"
        and log["receivedAt"] <= log["updatedAt"]
    )
    state = json.loads(path.read_text())
    assert len(state["recipes"]) == 9
    assert state["recipes"][saved["id"]]["source"]["uploadedAt"] == log["receivedAt"]


@pytest.mark.asyncio
async def test_failure_retry_and_rejection_are_durable_and_never_published(tmp_path):
    store = RecipeSubmissions(tmp_path / "catalog.json")
    with patch("gatekeeper.recipe_import.fetch_html", new=AsyncMock(side_effect=TimeoutError)):
        failed = await import_link(store, URL)
    assert failed["status"] == "failed" and failed["message"]
    with patch(
        "gatekeeper.recipe_import.fetch_html",
        new=AsyncMock(return_value=(html({"@type": "Article"}), URL)),
    ):
        rejected = await import_link(store, URL)
    assert rejected["status"] == "rejected"
    with patch("gatekeeper.recipe_import.fetch_html", new=AsyncMock()) as fetch:
        assert await import_link(store, URL) == rejected
        fetch.assert_not_awaited()
    assert len(json.loads(store.path.read_text())["recipes"]) == 8
    assert RecipeSubmissions(store.path).upload_history()[0]["status"] == "rejected"


@pytest.mark.asyncio
async def test_inflight_duplicate_no_double_fetch_and_corrupt_store_preserved(tmp_path):
    store = RecipeSubmissions(tmp_path / "catalog.json")
    receipt = store.submit(URL)
    assert store.begin_import(receipt["id"])
    with patch("gatekeeper.recipe_import.fetch_html", new=AsyncMock()) as fetch:
        waiting = await import_link(store, URL)
        assert waiting["status"] == "importing" and waiting["message"]
        fetch.assert_not_awaited()
    store.path.write_text("bad")
    with pytest.raises(RecipeStorageError):
        await import_link(store, URL)
    assert store.path.read_text() == "bad"


@pytest.mark.asyncio
async def test_fetch_checks_redirect_before_connect_and_bounds_decompressed_body():
    from gatekeeper.recipe_import import MAX_HTML, fetch_html

    class Content:
        async def iter_chunked(self, size):
            yield b"x" * (MAX_HTML + 1)

    class Response:
        status = 302
        headers: ClassVar[dict] = {"Location": "http://127.0.0.1/private"}
        content_type = "text/html"
        charset = "utf-8"
        content = Content()

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

    class Session:
        calls: ClassVar[list] = []

        def __init__(self, **kwargs):
            self.kwargs = kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            await self.kwargs["connector"].close()

        def get(self, url, **kwargs):
            self.calls.append(url)
            assert kwargs["allow_redirects"] is False
            return Response()

    with patch("gatekeeper.recipe_import.ClientSession", Session):
        with pytest.raises(ImportRejected):
            await fetch_html(URL)
        assert Session.calls == [URL]
        # Changed: a very large page is read up to the limit instead of rejected.
        Response.status = 200
        page, _ = await fetch_html(URL)
        assert len(page) == MAX_HTML


@pytest.mark.asyncio
async def test_restarted_inflight_can_retry_after_lease_and_success_is_published(tmp_path):
    store = RecipeSubmissions(tmp_path / "catalog.json")
    receipt = store.submit(URL)
    store.begin_import(receipt["id"])
    state = json.loads(store.path.read_text())
    state["submissions"][receipt["id"]]["updatedAt"] = 0
    store.path.write_text(json.dumps(state))
    reopened = RecipeSubmissions(store.path)
    assert reopened.upload_history()[0]["status"] == "failed"
    with patch("gatekeeper.recipe_import.fetch_html", new=AsyncMock(return_value=(html(), URL))):
        assert (await import_link(reopened, URL))["status"] == "saved"


@pytest.mark.asyncio
async def test_phone_operation_returns_real_saved_message_and_history(tmp_path):
    from types import SimpleNamespace

    from multidict import CIMultiDict

    from gatekeeper.podview import (
        BRIDGE,
        _phone_recipes,
        _project_published_recipes,
        _recipe_operation,
    )

    store = RecipeSubmissions(tmp_path / "catalog.json")

    class Content:
        async def iter_chunked(self, _):
            yield json.dumps({"url": URL}).encode()

    request = SimpleNamespace(
        app={
            BRIDGE: SimpleNamespace(
                recipe_submissions=store, recipe_upload_token="x" * 32, recipe_shortcut_link=""
            )
        },
        remote="127.0.0.1",
        headers=CIMultiDict(
            {
                "Authorization": "Bearer " + "x" * 32,
                "X-PodView-Shortcut": str(RECIPE_SHORTCUT_VERSION),
            }
        ),
        method="POST",
        content_type="application/json",
        content=Content(),
    )
    with patch("gatekeeper.recipe_import.fetch_html", new=AsyncMock(return_value=(html(), URL))):
        response = await _phone_recipes(request)
    assert response.status == 200 and json.loads(response.text)["message"] == "Gemt: Boller"
    request.method = "GET"
    history = await _recipe_operation(request, "recipe-upload-history")
    assert json.loads(history.text)["uploads"][0]["status"] == "saved"
    projected = _project_published_recipes(json.loads(store.path.read_text())["recipes"])
    assert len(projected) == 9 and projected[-1]["source"]["uploadedAt"]
    request.headers = CIMultiDict()
    denied = await _phone_recipes(request)
    assert denied.status == 403 and json.loads(denied.text)["message"]


@pytest.mark.asyncio
async def test_request_and_storage_errors_always_have_phone_message(tmp_path):
    from types import SimpleNamespace

    from gatekeeper.podview import BRIDGE, _recipe_operation

    store = RecipeSubmissions(tmp_path / "catalog.json")

    class Content:
        async def iter_chunked(self, _):
            yield b"not json"

    request = SimpleNamespace(
        app={BRIDGE: SimpleNamespace(recipe_submissions=store)}, method="POST", content=Content()
    )
    response = await _recipe_operation(request, "recipe-submissions")
    assert response.status == 400 and json.loads(response.text)["message"]
    store.path.write_text("corrupt")
    request.method = "GET"
    response = await _recipe_operation(request, "recipe-upload-history")
    assert response.status == 503 and json.loads(response.text)["message"]


def test_recovery_lists_legacy_links_only_and_intake_routes_are_mounted(tmp_path):
    from aiohttp import web

    from gatekeeper.podview import mount

    store = RecipeSubmissions(tmp_path / "catalog.json")
    first = store.submit(URL)
    store.begin_import(first["id"])
    rejected = store.submit(URL + "/bad")
    store.import_failed(rejected["id"], "not_recipe", True)
    store.submit(URL + "/legacy")
    assert set(store.pending_urls()) == {URL, URL + "/legacy"}
    assert store.receipt(first["id"])["status"] == "received"
    app = web.Application()
    mount(app, {}, recipe_catalog_path=store.path)
    assert {"/internal/recipes/submissions", "/internal/recipes/status"} <= {
        route.resource.canonical for route in app.router.routes()
    }


@pytest.mark.parametrize(
    "instructions",
    [
        [
            RECIPE["recipeInstructions"][0],
            {"@type": "HowToSection", "name": "Missing", "itemListElement": []},
        ],
        [RECIPE["recipeInstructions"][0], []],
    ],
)
def test_partial_empty_instruction_sections_are_rejected(instructions):
    with pytest.raises(ImportRejected):
        extract_recipe(html({**RECIPE, "recipeInstructions": instructions}), URL)


@pytest.mark.asyncio
async def test_cancelled_request_leaves_retryable_durable_state(tmp_path):
    store = RecipeSubmissions(tmp_path / "catalog.json")
    with patch(
        "gatekeeper.recipe_import.fetch_html", new=AsyncMock(side_effect=asyncio.CancelledError)
    ):
        with pytest.raises(asyncio.CancelledError):
            await import_link(store, URL)
    # Changed: an interrupted import stays queued and is resumed after a restart.
    assert store.upload_history()[0]["status"] == "received"
    assert store.pending_urls() == [URL]
    with patch("gatekeeper.recipe_import.fetch_html", new=AsyncMock(return_value=(html(), URL))):
        assert (await import_link(store, URL))["status"] == "saved"


def test_multicast_is_not_a_public_http_target():
    for url in ["http://224.0.0.1/", "http://[ff02::1]/"]:
        with pytest.raises(ImportRejected):
            public_url(url)


def test_conflicting_json_keys_do_not_silently_override_source():
    duplicate = (
        '<script type="application/ld+json">'
        + json.dumps(RECIPE)[:-1]
        + ',"recipeInstructions":["Conflicting"]}</script>'
    )
    with pytest.raises(ImportRejected):
        extract_recipe(duplicate, URL)


@pytest.mark.asyncio
@pytest.mark.parametrize("encoding,charset", [("br", "utf-8"), ("identity", "not-a-real-codec")])
async def test_fetch_rejects_unbounded_encoding_and_bad_charset(encoding, charset):
    from gatekeeper.recipe_import import fetch_html

    class Response:
        status = 200
        content_type = "text/html"

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            return None

        @property
        def content(self):
            return self

        async def iter_chunked(self, _):
            yield html().encode()

    response = Response()
    response.headers = {"Content-Encoding": encoding}
    response.charset = charset

    class Session:
        def __init__(self, **kwargs):
            self.kwargs = kwargs
            # Changed: gzip/deflate are decoded by aiohttp; the read limit counts decoded bytes.
            assert kwargs["auto_decompress"] is True

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_):
            await self.kwargs["connector"].close()

        def get(self, url, **kwargs):
            assert kwargs["headers"]["Accept-Encoding"] == "gzip, deflate"
            return response

    with patch("gatekeeper.recipe_import.ClientSession", Session), pytest.raises(ImportRejected):
        await fetch_html(URL)


def test_source_comma_separated_categories_become_distinct_filters():
    value = extract_recipe(
        html({**RECIPE, "recipeCategory": " Desserter, Kager , Desserter "}), URL
    )
    assert value["categories"] == ["Desserter", "Kager"]
    listed = extract_recipe(html({**RECIPE, "recipeCategory": ["Desserter, Kager", "Kager"]}), URL)
    assert listed["categories"] == ["Desserter", "Kager"]


@pytest.mark.asyncio
async def test_recipe_journal_redacts_inputs_and_classifies_network_and_storage(tmp_path, caplog):
    import logging

    from gatekeeper.recipe_submissions import recipe_event, recipe_reference

    caplog.set_level(logging.INFO, logger="podvoice.recipes")
    store = RecipeSubmissions(tmp_path / "catalog.json")
    private_url = "https://example.test/secret-recipe?private=secret-token"
    with patch("gatekeeper.recipe_import.fetch_html", new=AsyncMock(side_effect=TimeoutError)):
        result = await import_link(store, private_url)
    reference = recipe_reference(result["id"])
    assert result["status"] == "failed"
    assert f"stage=submit outcome=received ref={reference}" in caplog.text
    assert f"stage=import outcome=started ref={reference}" in caplog.text
    assert (
        f"stage=import outcome=failed ref={reference} catalog=none count=0 reason=timeout"
        in caplog.text
    )
    assert "secret" not in caplog.text and "example.test" not in caplog.text
    store.path.write_text("corrupt")
    with pytest.raises(RecipeStorageError):
        await import_link(store, private_url)
    assert f"stage=storage outcome=failed ref={reference}" in caplog.text
    assert store.path.read_text() == "corrupt"
    # Corrupt stored values must never be interpolated into the journal.
    recipe_event("submit", {"injected": "secret"}, recipe_id="secret", reason="secret")
    assert "outcome=other ref=none" in caplog.text and "reason=other" in caplog.text
    assert "secret" not in caplog.text


@pytest.mark.asyncio
async def test_recipe_import_and_durable_receipt_survive_failing_log_handler(tmp_path):
    store = RecipeSubmissions(tmp_path / "catalog.json")
    with (
        patch("gatekeeper.recipe_submissions._LOG.info", side_effect=RuntimeError("log failed")),
        patch("gatekeeper.recipe_import.fetch_html", new=AsyncMock(return_value=(html(), URL))),
    ):
        saved = await import_link(store, URL)
        assert saved["status"] == "saved" and saved["message"] == "Gemt: Boller"
        assert (await import_link(store, URL))["message"] == "Findes allerede: Boller"
        reopened = RecipeSubmissions(store.path)
        assert reopened.phone_receipt(saved["id"]) == saved
        assert json.loads(store.path.read_text())["recipes"][saved["id"]]["title"] == "Boller"


MICRODATA = """
<div itemscope itemtype="https://schema.org/Recipe">
 <span itemprop="author" itemscope itemtype="https://schema.org/Person"><span itemprop="name">Bageren</span></span>
 <span itemprop="publisher" itemscope itemtype="https://schema.org/Organization"><span itemprop="name">Udgiver</span></span>
 <h1 itemprop="name">Boller</h1>
 <img itemprop="image" src="/photo.jpg" />
 <meta itemprop="cookTime" content="PT15M" />
 <ul><li itemprop="recipeIngredient">200 g mel</li><li itemprop="recipeIngredient">1 æg</li></ul>
 <div itemprop="recipeInstructions"><p>Bland <strong>mel</strong> og æg.</p><p>Bag 15 minutter.</p></div>
 <div itemscope itemtype="https://schema.org/Article"><span itemprop="name">Ikke opskrift</span><span itemprop="recipeIngredient">Annonceingrediens</span></div>
 <script>fake recipeIngredient</script><style>hidden recipe</style>
</div>"""


def test_microdata_uses_scoped_recipe_properties_and_order():
    result = extract_recipe(MICRODATA, URL)
    assert result["title"] == "Boller"
    assert result["publisher"] == "Bageren"
    assert result["groups"][0]["lines"] == ["200 g mel", "1 æg"]
    assert result["steps"] == ["Bland mel og æg.", "Bag 15 minutter."]
    assert result["image"] == "https://example.test/photo.jpg"
    assert result["cookingTime"] == "15 min."


def test_microdata_rejects_ads_inside_a_marked_instruction_without_dropping_text():
    source = MICRODATA.replace(
        "<p>Bag 15 minutter.</p>",
        '<p>Bag <span class="advertisement">30 minutter</span>.</p>',
    )
    with pytest.raises(ImportRejected, match="unreadable"):
        extract_recipe(source, URL)


@pytest.mark.parametrize(
    "source",
    [
        MICRODATA + MICRODATA,
        '<div class="advertisement">' + MICRODATA + "</div>",
        "<template>" + MICRODATA + "</template>",
        MICRODATA.replace(
            "<p>Bag 15 minutter.</p>",
            '<p itemscope itemtype="https://schema.org/Comment">Reklame</p>',
        ),
        MICRODATA.replace("<p>Bag 15 minutter.</p>", '<p itemref="outside">Bag 15 minutter.</p>'),
        MICRODATA.replace(
            'itemtype="https://schema.org/Recipe"',
            'itemtype="https://schema.org/Comment" itemtype="https://schema.org/Recipe"',
            1,
        ),
        MICRODATA.replace('src="/photo.jpg"', 'src="/first.jpg" src="/photo.jpg"'),
        MICRODATA.replace('itemtype="https://schema.org/Recipe"', "itemtype", 1),
        MICRODATA.replace("https://schema.org/Recipe", "https://other.schema.org/Recipe"),
        MICRODATA.replace("200 g mel", ""),
        MICRODATA.replace("<p>Bag 15 minutter.</p>", "<div>Ukendt blok</div>"),
        MICRODATA.replace(
            '<h1 itemprop="name">Boller</h1>',
            '<h1 itemprop="name">Boller</h1><h2 itemprop="name">Andre</h2>',
        ),
        MICRODATA.replace(
            'itemscope itemtype="https://schema.org/Recipe"',
            'itemscope itemref="outside" itemtype="https://schema.org/Recipe"',
        ),
        MICRODATA.replace("</div>", "", 1),
        '<script type="application/ld+json">{invalid</script>' + MICRODATA,
    ],
)
def test_microdata_ambiguous_or_unbounded_input_is_rejected(source):
    with pytest.raises(ImportRejected):
        extract_recipe(source, URL)


def test_microdata_does_not_override_invalid_or_valid_jsonld_recipe():
    bad = html({**RECIPE, "recipeInstructions": []})
    with pytest.raises(ImportRejected, match="incomplete"):
        extract_recipe(bad + MICRODATA, URL)
    assert extract_recipe(html() + MICRODATA, URL)["steps"] == extract_recipe(html(), URL)["steps"]
    assert (
        extract_recipe(html() + '<script type="application/ld+json">{invalid</script>', URL)[
            "title"
        ]
        == "Boller"
    )


@pytest.mark.asyncio
async def test_microdata_uses_existing_durable_import_and_phone_receipt(tmp_path):
    store = RecipeSubmissions(tmp_path / "catalog.json")
    with patch("gatekeeper.recipe_import.fetch_html", new=AsyncMock(return_value=(MICRODATA, URL))):
        saved = await import_link(store, URL)
    assert saved["status"] == "saved" and saved["message"] == "Gemt: Boller"
    assert store.phone_receipt(saved["id"]) == saved
    catalog = json.loads(store.path.read_text())["recipes"]
    assert catalog[saved["id"]]["steps"] == ["Bland mel og æg.", "Bag 15 minutter."]


@pytest.mark.parametrize(
    "body,expected",
    [
        ({"url": URL}, URL),
        ({"url": f"Se denne opskrift: {URL}"}, URL),
        ({"url": f"Boller\n{URL}\n"}, URL),
        ({"url": f"<{URL}>"}, URL),
        ({"url": f'"{URL}".'}, URL),
        ({"url": f"({URL})"}, URL),
        ({"url": f"{URL}?utm_source=ios&fbclid=x&id=7"}, f"{URL}?utm_source=ios&fbclid=x&id=7"),
        ({"url": f"{URL} og https://second.example/opskrift"}, URL),
        ({"url": "Boller", "text": f"Se her {URL}"}, URL),
        ({"title": f"Boller {URL}"}, URL),
        ({"url": "Boller uden link"}, None),
        ({"url": "ftp://example.com/opskrift"}, None),
        ({}, None),
    ],
)
def test_shared_text_yields_first_http_link(body, expected):
    from gatekeeper.recipe_submissions import _source_url, shared_recipe_url

    assert shared_recipe_url(body) == expected
    if expected and "utm_source" in expected:
        # Tracking parameters are still removed by the existing normalisation.
        assert "utm_source" not in _source_url(expected) and "id=7" in _source_url(expected)


@pytest.mark.asyncio
async def test_phone_share_text_with_link_is_saved_and_no_link_explains(tmp_path):
    from types import SimpleNamespace

    from multidict import CIMultiDict

    from gatekeeper.podview import BRIDGE, _phone_recipes

    store = RecipeSubmissions(tmp_path / "catalog.json")

    def request(body):
        class Content:
            async def iter_chunked(self, _):
                yield json.dumps(body).encode()

        return SimpleNamespace(
            app={
                BRIDGE: SimpleNamespace(
                    recipe_submissions=store, recipe_upload_token="x" * 32, recipe_shortcut_link=""
                )
            },
            remote="127.0.0.1",
            headers=CIMultiDict(
                {
                    "Authorization": "Bearer " + "x" * 32,
                    "X-PodView-Shortcut": str(RECIPE_SHORTCUT_VERSION),
                }
            ),
            method="POST",
            content_type="application/json",
            content=Content(),
        )

    with patch("gatekeeper.recipe_import.fetch_html", new=AsyncMock(return_value=(html(), URL))):
        saved = await _phone_recipes(request({"url": f"Se denne opskrift: {URL}"}))
    assert saved.status == 200 and json.loads(saved.text)["message"] == "Gemt: Boller"
    missing = await _phone_recipes(request({"url": "Boller", "text": "lækre boller"}))
    assert missing.status == 400
    # Changed with the versioned shortcut: a share with only text now says so concretely.
    assert json.loads(missing.text)["message"] == (
        "Delingen indeholdt kun tekst uden et link. Brug Kopiér link i appen, og del linket igen."
    )
    unknown = await _phone_recipes(request({"items": 3}))
    assert json.loads(unknown.text)["message"] == (
        "Der var intet link i det delte. Del opskriftens link igen."
    )


def test_share_without_link_logs_only_field_names_and_types(caplog):
    """O8: a Chrome share sent no link; the log shows the fields' shape, never values."""
    import logging

    from gatekeeper.podview import _recipe_field_shape

    body = {"text": "Hemmelig opskrift fra Mormor", "title": "Boller", "n": 3, "bad key!": "x"}
    shape = _recipe_field_shape(body)
    assert shape == "n=int text=str title=str other_keys=1"
    assert "Mormor" not in shape and "Boller" not in shape
    assert _recipe_field_shape({}) == "empty"
    with caplog.at_level(logging.INFO, logger="podvoice.podview"):
        logging.getLogger("podvoice.podview").info("recipe_submission_fields %s", shape)
    assert "Mormor" not in caplog.text


def test_restart_skips_incomplete_submissions_without_losing_other_imports(tmp_path):
    path = tmp_path / "catalog.json"
    store = RecipeSubmissions(path)
    receipt = store.submit(URL)
    store.begin_import(receipt["id"])
    state = json.loads(path.read_text())
    incomplete = {
        "pending": {"url": "https://example.test/incomplete"},
        "missing": {"id": "missing"},
        "mismatch": {"id": receipt["id"], "url": URL},
        "broken": None,
    }
    state["submissions"] = {**incomplete, **state["submissions"]}
    path.write_text(json.dumps(state))

    assert RecipeSubmissions(path).pending_urls() == [URL]
    saved = json.loads(path.read_text())["submissions"]
    assert saved[receipt["id"]]["status"] == "received"
    assert all(saved[key] == value for key, value in incomplete.items())


def row_recipe():
    return """
    <h1>Grøntsager</h1><h4>Ingredienser</h4>
    <p>Antal personer:</p><div id="opskrift" data-start-portioner="4">
      <div class="ingrediens-linje"><div class="antal-enhed"><span>200</span> g</div><div>ærter</div></div>
      <div class="opskrift-overskrift">Dressing</div>
      <div class="ingrediens-linje"><div><span>1</span> dl</div><div>olie</div></div>
    </div><h2>Fremgangsmåde</h2>
    <div class="opskrift-metode">
      <div class="trin"><div class="nummer">1</div><div class="beskrivelse"><p>Kog.</p></div></div>
      <div class="trin"><div class="nummer">2</div><div class="beskrivelse"><p>Vend i olie.</p></div></div>
    </div><footer><ul><li>Cookies</li></ul></footer><li>Nyhedsbrev</li>
    """


def test_scalable_recipe_groups_units_steps_and_no_cookie_or_signup_text():
    recipe = extract_recipe(row_recipe(), URL)
    assert recipe["groups"] == [
        {"title": "Ingredienser", "lines": ["200 g ærter"]},
        {"title": "Dressing", "lines": ["1 dl olie"]},
    ]
    assert recipe["steps"] == ["Kog.", "Vend i olie."]
    assert recipe["portions"] == "4"


@pytest.mark.asyncio
async def test_old_not_recipe_needs_a_new_submission_before_reparsing(tmp_path):
    store = RecipeSubmissions(tmp_path / "catalog.json")
    key = store.submit(URL)["id"]
    store.import_failed(key, "not_recipe", True)
    data = json.loads(store.path.read_text())
    data["submissions"][key]["rejection"].pop("parser", None)
    store.path.write_text(json.dumps(data))
    store = RecipeSubmissions(store.path)
    assert store.upload_history()[0]["status"] == "rejected"
    with patch(
        "gatekeeper.recipe_import.fetch_html", new=AsyncMock(return_value=(row_recipe(), URL))
    ) as fetch:
        assert (await import_link(store, URL))["status"] == "saved"
        assert (await import_link(store, URL))["status"] == "duplicate"
        fetch.assert_awaited_once()


def test_scale_widget_never_combines_recipes_or_skips_missing_steps():
    with pytest.raises(ImportRejected, match="ambiguous"):
        extract_recipe(row_recipe() * 2, URL)
    with pytest.raises(ImportRejected, match="incomplete"):
        extract_recipe(row_recipe().replace('class="beskrivelse"', 'class="missing"', 1), URL)


@pytest.mark.parametrize("field,limit", [("recipeIngredient", 400), ("recipeInstructions", 4000)])
def test_overlong_essential_recipe_data_never_returns_a_hidden_save(field, limit):
    with pytest.raises(ImportRejected, match="unreadable"):
        extract_recipe(html({**RECIPE, field: ["a" * (limit + 1)]}), URL)
