"""The versioned iPhone shortcut "Gem i PodView" and what the server accepts from it."""

from __future__ import annotations

import json
import logging
import plistlib
import re
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from multidict import CIMultiDict

from gatekeeper.config import load_config
from gatekeeper.podview import BRIDGE, _phone_recipes
from gatekeeper.recipe_submissions import (
    RECIPE_SHORTCUT_VERSION,
    RecipeSubmissions,
    shared_recipe_problem,
    shared_recipe_url,
    shortcut_version,
)

ROOT = Path(__file__).resolve().parents[2]
TEMPLATE = ROOT / "podvoice/shortcuts/gem-i-podview.plist"
URL = "https://example.com/opskrift/boller"
TOKEN = "s3cret-upload-code-" + "x" * 20
CURRENT = RECIPE_SHORTCUT_VERSION
LINK = "https://www.icloud.com/shortcuts/" + "0a" * 16
NOTICE = " · Ny version af genvejen \u2013 hent den i PodView"


def _fields(param: dict) -> dict:
    items = param["Value"]["WFDictionaryFieldValueItems"]
    return {item["WFKey"]["Value"]["string"]: item for item in items}


def _actions(kind: str) -> list[dict]:
    return [
        a["WFWorkflowActionParameters"]
        for a in plistlib.loads(TEMPLATE.read_bytes())["WFWorkflowActions"]
        if a["WFWorkflowActionIdentifier"] == f"is.workflow.actions.{kind}"
    ]


def _source(token: dict, position: str = "{0, 1}") -> str:
    return token["Value"]["attachmentsByRange"][position]["OutputUUID"]


def test_the_template_holds_no_secret_no_address_and_asks_nothing():
    """It is shared by one public iCloud link, so it must be the same for every home."""
    assert RECIPE_SHORTCUT_VERSION == 4
    template = plistlib.loads(TEMPLATE.read_bytes())
    assert template["WFWorkflowImportQuestions"] == []
    raw = TEMPLATE.read_text()
    assert "nabu.casa" not in raw and ".local" not in raw and "example" not in raw
    assert set(re.findall(r'https?://[^<"\s]+', raw)) == {
        "http://www.apple.com/DTDs/PropertyList-1.0.dtd"
    }
    assert {
        "WFURLContentItem",
        "WFSafariWebPageContentItem",
        "WFStringContentItem",
        "WFRichTextContentItem",
    } <= set(template["WFWorkflowInputContentItemClasses"])
    assert "ActionExtension" in template["WFWorkflowTypes"]
    actions = template["WFWorkflowActions"]
    # Every variable reference points at an action that ran before it.
    seen: set[str] = set()
    for action in actions:
        assert set(_output_uuids(action)) <= seen
        seen.add(action["WFWorkflowActionParameters"].get("UUID"))
    # Every If has its End If.
    groups: dict[str, list[int]] = {}
    for step in _actions("conditional"):
        groups.setdefault(step["GroupingIdentifier"], []).append(step["WFControlFlowMode"])
    assert all(modes in ([0, 2], [0, 1, 2]) for modes in groups.values())
    # The last action gives nothing on: x-success would otherwise carry the output (the code) in an address.
    assert actions[-1]["WFWorkflowActionIdentifier"] == "is.workflow.actions.nothing"


def test_a_setup_link_connects_and_keeps_the_answer_in_the_shortcuts_file():
    connect, _ = _actions("downloadurl")
    first_if = _actions("conditional")[0]
    # The path is the one the setup page starts the shortcut with (recipe_setup.py).
    source = (ROOT / "custom_components/podvoice/recipe_setup.py").read_text()
    path = re.search(r'^PATH = "(.+)"$', source, re.M).group(1)
    assert first_if["WFConditionalActionString"] == path + "/"
    assert first_if["WFInput"]["Variable"]["Value"]["OutputUUID"] == _source(connect["WFURL"])
    assert connect["WFHTTPMethod"] == "POST"
    assert set(_fields(connect["WFJSONValues"])) == {"phone", "shortcut"}
    save, read = _actions("documentpicker.save")[0], _actions("documentpicker.open")[0]
    assert save["WFFileDestinationPath"] == read["WFGetFilePath"]
    assert save["WFAskWhereToSave"] is False and save["WFSaveFileOverwrite"] is True
    assert read["WFShowFilePicker"] is False and read["WFFileErrorIfNotFound"] is False


def test_a_shared_page_is_sent_with_the_kept_address_and_code():
    _, send = _actions("downloadurl")
    values = {step["UUID"]: step["WFDictionaryKey"] for step in _actions("getvalueforkey")}
    assert values[_source(send["WFURL"])] == "address"
    headers, body = _fields(send["WFHTTPHeaders"]), _fields(send["WFJSONValues"])
    authorization = headers["Authorization"]["WFValue"]
    assert authorization["Value"]["string"] == "Bearer \ufffc"
    assert values[_source(authorization, "{7, 1}")] == "code"
    assert set(body) == {"url", "text", "shortcut"}
    for field in (headers["X-PodView-Shortcut"], body["shortcut"]):
        assert field["WFValue"]["Value"]["string"] == str(RECIPE_SHORTCUT_VERSION)
    # Not connected yet: told in plain words, before any request.
    texts = [step["Text"]["Value"]["string"] for step in _actions("showresult")]
    assert (
        "Genvejen er ikke forbundet. Scan koden i PodView: Opskrifter \u2192 + \u2192 Opsæt iPhone."
        in texts
    )
    # A saved recipe is a notification: nothing to dismiss.
    assert len(_actions("notification")) == 1


def _output_uuids(value):
    if isinstance(value, dict):
        if "OutputUUID" in value:
            yield value["OutputUUID"]
        for item in value.values():
            yield from _output_uuids(item)
    elif isinstance(value, list):
        for item in value:
            yield from _output_uuids(item)


@pytest.mark.parametrize(
    "body,expected",
    [
        ({"urls": [URL, "https://second.example/x"]}, URL),
        ({"urls": ["Boller", URL]}, URL),
        ({"webpage": {"url": URL, "title": "Boller"}}, URL),
        ({"page": {"URL": URL}}, URL),
        ({"page": URL}, URL),
        ({"urls": [{"url": URL}]}, URL),
        ({"url": "", "text": f"Boller {URL}", "shortcut": 1}, URL),
        ({"url": {"href": URL}}, URL),
        ({"urls": []}, None),
        ({"webpage": {"title": "Boller"}}, None),
    ],
)
def test_share_shapes_yield_the_link(body, expected):
    assert shared_recipe_url(body) == expected


def test_no_link_messages_are_concrete():
    assert shared_recipe_problem({"title": "Boller"}, outdated=True) == (
        "Delingen indeholdt kun sidens titel. Opdatér genvejen i PodView."
    )
    assert shared_recipe_problem({"url": "", "text": "Boller", "shortcut": 1}, outdated=False) == (
        "Delingen indeholdt kun tekst uden et link. Brug Kopiér link i appen, og del linket igen."
    )
    assert shared_recipe_problem({"url": "", "text": "", "shortcut": 1}, outdated=False) == (
        "Der kom intet med fra delingen. Del opskriftens link igen."
    )


@pytest.mark.parametrize(
    "header,body,expected",
    [
        ("1", {}, 1),
        (None, {"shortcut": 2}, 2),
        (None, {"shortcut": "3"}, 3),
        ("x", {"shortcut": True}, None),
        (None, {}, None),
    ],
)
def test_shortcut_version(header, body, expected):
    assert shortcut_version(header, body) == expected


def _request(bridge, body, version=None):
    class Content:
        async def iter_chunked(self, _):
            yield json.dumps(body).encode()

    headers = CIMultiDict(Authorization="Bearer " + TOKEN)
    if version is not None:
        headers["X-PodView-Shortcut"] = version
    return SimpleNamespace(
        app={BRIDGE: bridge},
        remote="127.0.0.1",
        headers=headers,
        method="POST",
        content_type="application/json",
        content=Content(),
    )


def _html():
    recipe = {
        "@context": "https://schema.org",
        "@type": "Recipe",
        "name": "Boller",
        "recipeIngredient": ["500 g mel"],
        "recipeInstructions": ["Bag dem."],
    }
    return f'<script type="application/ld+json">{json.dumps(recipe)}</script>'


@pytest.mark.parametrize(
    "option,expected",
    [
        (LINK, LINK),
        (f"  {LINK}/  ", LINK),
        (f"{LINK}?locale=da", LINK),
        ("", ""),
        (None, ""),
        ("https://example.com/shortcuts/0a0a0a0a", ""),
        ("javascript:alert(1)", ""),
    ],
)
def test_the_shared_shortcuts_link_is_an_option_and_only_apples_page(tmp_path, option, expected):
    options = tmp_path / "options.json"
    options.write_text(json.dumps({"recipe_shortcut_link": option}))
    with patch("gatekeeper.settings.load_settings", return_value={}):
        assert load_config(options).recipe_shortcut_link == expected


@pytest.mark.asyncio
async def test_old_shortcut_is_told_without_logging_the_code(tmp_path, caplog):
    bridge = SimpleNamespace(
        recipe_submissions=RecipeSubmissions(tmp_path / "catalog.json"),
        recipe_upload_token=TOKEN,
        recipe_shortcut_link=LINK,
    )
    caplog.set_level(logging.DEBUG)
    fetch = AsyncMock(return_value=(_html(), URL))
    with patch("gatekeeper.recipe_import.fetch_html", new=fetch):
        current = await _phone_recipes(
            _request(bridge, {"url": URL, "shortcut": CURRENT}, str(CURRENT))
        )
        assert json.loads(current.text)["message"] == "Gemt: Boller"

        legacy = await _phone_recipes(_request(bridge, {"url": URL}))
    assert json.loads(legacy.text)["message"] == "Findes allerede: Boller" + NOTICE

    title_only = await _phone_recipes(_request(bridge, {"title": "Boller"}, "0"))
    assert title_only.status == 400
    assert json.loads(title_only.text)["message"] == (
        "Delingen indeholdt kun sidens titel. Opdatér genvejen i PodView."
    )

    empty = await _phone_recipes(_request(bridge, {}))
    assert json.loads(empty.text)["message"] == (
        "Der kom intet med fra delingen. Del opskriftens link igen." + NOTICE
    )
    # Until the new shortcut is shared there is none to fetch: an old iPhone hears only of its recipe.
    bridge.recipe_shortcut_link = ""
    quiet = await _phone_recipes(_request(bridge, {"title": "Boller"}, "3"))
    assert "genvejen" not in json.loads(quiet.text)["message"]
    assert bridge.recipe_shortcut_outdated is None
    assert TOKEN not in caplog.text and "Boller" not in caplog.text
    assert "recipe_shortcut version=none outdated=True" in caplog.text
