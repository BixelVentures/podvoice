"""»Vis mig …« opens the one thing meant, and Chad says only what the wall confirmed."""

from datetime import date, datetime
from types import SimpleNamespace

import pytest

from gatekeeper import voice_views
from gatekeeper.talk import NAVIGATION_DECLARATION

URL = "https://example.test/"
RECIPES = [
    {"title": title, "steps": ["Rør", "Hæv i 1½ time", "Bag"], "source": {"url": URL + title}}
    for title in ("Burgerboller", "Teboller", "Granola")
]


class Bridge:
    recipe_catalog = staticmethod(lambda: RECIPES)

    def __init__(self):
        async def areas(message):
            assert message == {"type": "config/area_registry/list"}
            return [
                {"area_id": "stuen", "name": "Stue"},
                {"area_id": "koek", "name": "Køkkenalrum"},
            ]

        items = [
            {"title": "Boligrente i december", "receiptId": "a" * 32},
            {"title": "Boligrente i november", "receiptId": "b" * 32},
        ]
        self.sessions = {"kitchen": object()}
        self.tools = SimpleNamespace(
            _device_control=SimpleNamespace(_ws_read=areas),
            podview_receipts=SimpleNamespace(history=lambda room, owner: {"items": items}),
        )


async def look(**args):
    assert voice_views.valid(args)
    return await voice_views.resolve(Bridge(), "kitchen", args)


@pytest.fixture(autouse=True)
def tuesday(monkeypatch):
    class Now(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2026, 12, 22, 16, tzinfo=tz)

    monkeypatch.setattr(voice_views, "datetime", Now)
    assert Now.now().date() == date(2026, 12, 22)


async def test_words_become_the_ids_the_wall_uses():
    assert (await look(destination="recipes", item="granolaen", step="2")).wire == {
        "item": URL + "Granola",
        "step": 2,
    }
    assert (await look(destination="recipes", step="next")).wire == {"step": "next"}
    assert (await look(destination="tasks", item="torsdag")).wire == {"item": "2026-12-24"}
    assert (await look(destination="lights", item="køkkenet")).wire == {"item": "koek"}
    assert (await look(destination="answers", item="boligrente")).wire == {"item": "a" * 32}
    assert (await look(destination="weather")).wire == {}


async def test_what_the_wall_cannot_show_is_refused_before_anything_is_sent():
    several = await look(destination="recipes", item="boller")
    assert [row["title"] for row in several["recipes"]] == ["Burgerboller", "Teboller"]
    assert (await look(destination="recipes", item="Granola", step="9"))["error_kind"] == "no_step"
    unheard = await look(destination="recipes", item="mysli")
    assert [row["title"] for row in unheard["recipes"]] == ["Burgerboller", "Teboller", "Granola"]
    assert unheard["retry_allowed"] is True and several["retry_allowed"] is False
    assert "denne uge" in (await look(destination="tasks", item="mandag"))["error"]
    assert (await look(destination="lights", item="garagen"))["rooms"] == ["Køkkenalrum", "Stue"]
    assert (await look(destination="answers", item="fodbold"))["error_kind"] == "unknown_item"


@pytest.mark.parametrize(
    "args",
    [
        {},
        {"destination": "weather", "item": "x"},
        {"destination": "tasks", "step": "next"},
        {"destination": "recipes", "step": "0"},
        {"destination": "recipes", "step": 2},
        {"destination": "recipes", "url": "x"},
        {"destination": 3},
    ],
)
def test_an_invalid_wish_is_refused(args):
    assert voice_views.valid(args) is False


async def test_only_what_the_wall_confirms_is_told():
    view = await look(destination="recipes", item="granola", step="2")
    item = URL + "Granola"
    step = await voice_views.shown(Bridge(), view, {"status": "opened", "item": item, "step": 2})
    assert (step["step"], step["text"], step["timer"]["seconds"]) == (2, "Hæv i 1½ time", 5400)
    # A wall that knows only pages opens Opskrifter and names no item.
    assert "ikke" in (await voice_views.shown(Bridge(), view, {"status": "opened"}))["note"]
    other = {"status": "opened", "item": item, "state": "other_recipe"}
    assert "En anden opskrift" in (await voice_views.shown(Bridge(), view, other))["note"]
    done = {"status": "opened", "item": item, "state": "finished"}
    assert "Alle" in (await voice_views.shown(Bridge(), view, done))["note"]
    unproven = {"status": "opened", "item": item, "step": 7}
    assert "ikke bekræftet" in (await voice_views.shown(Bridge(), view, unproven))["note"]


def test_the_tool_offers_exactly_what_the_wall_can_open():
    properties = NAVIGATION_DECLARATION["parameters"]["properties"]
    assert set(properties) == {"destination", "item", "step"}
    assert set(properties["destination"]["enum"]) >= voice_views.ITEM_VIEWS
