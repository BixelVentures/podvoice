"""Chad reads the household's recipes in small pieces, from the catalogue the wall shows."""

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from gatekeeper import podview, voice_recipes
from gatekeeper.data_result import tool_result_size
from gatekeeper.podview import PodViewBridge
from gatekeeper.tools import ToolRouter

SEED = Path(podview.__file__).with_name("podview_recipes.json")


def read(recipes=None, **args):
    return voice_recipes.read(lambda: recipes or json.loads(SEED.read_bytes()), args)


def test_a_recipe_is_found_by_dish_or_ingredient():
    everything = read()["data"]
    assert everything["count"] == 8 == len(everything["recipes"])
    boller = read(query="burgerbollerne")["data"]["recipes"]
    assert [row["title"] for row in boller] == ["Burgerboller"]
    assert "Kylling i karry" in [row["title"] for row in read(query="kylling")["data"]["recipes"]]
    # No dish is called this, so the ingredients answer.
    assert read(query="blåbær")["data"]["count"] >= 1
    assert read(query="hummer")["error_kind"] == "no_results"
    assert "http" not in json.dumps(everything)  # The source link stays in the add-on.


def test_a_dish_said_in_other_words_can_be_chosen_from_the_familys_titles():
    missed = read(query="kyllingekarry")
    assert missed["error_kind"] == "no_results" and missed["retry_allowed"] is True
    assert "Kylling i karry" in [row["title"] for row in missed["recipes"]]
    assert "http" not in json.dumps(missed) and tool_result_size(missed) <= 2048
    many = [
        {"title": f"Ret {n} " + "x" * 90, "steps": ["Rør"], "source": {"url": f"u{n}"}}
        for n in range(60)
    ]
    assert tool_result_size(read(many, query="hummer")) <= 2048
    assert read(recipe="kyllingekarry")["retry_allowed"] is True


def test_ingredients_and_one_step_are_read_with_the_walls_own_timer():
    row = read(query="Kylling i karry")["data"]["recipes"][0]
    ingredients = read(recipe=row["id"])["data"]
    assert ingredients["steps"] == 7 and len(ingredients["ingredients"]) > 5
    step = read(recipe=row["id"], step=1)["data"]
    assert (step["step"], step["steps"], step["phase"]) == (1, 7, "Ris")
    burger = read(recipe="Burgerboller", step=2)["data"]
    assert burger["phase"] == "Hvile og hævning"
    assert burger["timer"]["name"] == "Hvile og hævning" and burger["timer"]["seconds"] > 60
    assert read(recipe=row["id"], step=99)["error_kind"] == "no_step"


@pytest.mark.parametrize(
    ("step", "minutes"),
    json.loads(
        Path(__file__).parents[1].joinpath("fixtures", "recipe_step_minutes.json").read_text()
    ),
)
def test_a_steps_time_is_read_exactly_as_the_wall_reads_it(step, minutes):
    recipe = {"title": "Ret", "steps": [step]}
    timer = voice_recipes.timer(recipe, 0)
    assert (timer and timer["seconds"] // 60) == minutes


def test_a_step_without_a_phase_names_its_timer_after_the_recipe():
    recipe = {
        "title": "Grød",
        "steps": ["Kog i 1½ time", "Lad den hvile 30\u201360 min.", "Hæv i 2 timer", "Spis"],
        "source": {"url": "https://example.test/groed"},
    }
    assert voice_recipes.timer(recipe, 1) == {"seconds": 1800, "name": "Grød, trin 2"}
    assert voice_recipes.timer(recipe, 2) == {"seconds": 7200, "name": "Grød, trin 3"}
    assert voice_recipes.timer(recipe, 3) is None


def test_every_result_stays_within_what_the_model_may_get_and_says_where_the_rest_is():
    recipes = [
        {
            "title": f"Ret {number} med et ganske langt dansk navn på række",
            "steps": ["ærø" * 600],
            "groups": [
                {"title": "Dej", "lines": [f"{line} g økologisk mel" for line in range(150)]}
            ],
            "source": {"url": f"https://example.test/{number}"},
        }
        for number in range(60)
    ]
    for args, key, total in (
        ({}, "recipes", 60),
        ({"recipe": voice_recipes.recipe_id(recipes[3])}, "ingredients", 150),
    ):
        seen, start = [], 0
        while True:
            result = read(recipes, **args, **{"from": start})
            assert result["ok"] and tool_result_size(result) <= 2048
            seen += result["data"][key]
            if "more_from" not in result["data"]:
                break
            start = result["data"]["more_from"]
        assert len(seen) == total
    step = read(recipes, recipe=voice_recipes.recipe_id(recipes[3]), step=1)
    assert tool_result_size(step) <= 2048 and step["data"]["more_from"] == 700


async def test_the_router_offers_and_reads_the_walls_catalogue(tmp_path):
    router = ToolRouter(None)
    assert "podview_recipes" not in {row["name"] for row in router.declarations()}
    PodViewBridge(
        {"kitchen": SimpleNamespace()}, router, recipe_catalog_path=tmp_path / "catalog.json"
    )
    assert "podview_recipes" in {row["name"] for row in router.declarations()}
    result = await router.dispatch("podview_recipes", {"query": "granola"})
    assert [row["title"] for row in result["data"]["recipes"]] == ["Chokoladegranola"]
    assert (await router.dispatch("podview_recipes", {"slet": True}))["error_kind"] == "bad_args"
    (tmp_path / "catalog.json").write_text("{")
    broken = await router.dispatch("podview_recipes", {})
    assert broken["error_kind"] == "recipes_unavailable"


def test_only_a_talk_with_the_tool_is_told_how_to_read_recipes():
    from gatekeeper.voice_panel import guidance

    assert guidance(["HassTurnOn"]) == ""
    text = guidance(["HassTurnOn", "podview_recipes"])
    assert "ét trin ad gangen" in text and "Sletning" in text
