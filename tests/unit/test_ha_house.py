"""»Husets plan« (custom_components/podvoice/house.py): what a plan file must be before it is kept.

The house here is made up. The family's own plan is never in the repository.
"""

from __future__ import annotations

import copy
import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "podvoice_house_under_test", ROOT / "custom_components/podvoice/house.py"
)
house = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(house)

PLAN = {
    "schema_version": 1,
    "storeys": [
        {
            "name": "Dækket",
            "outline": [[0, 0], [300, 0], [300, 200], [0, 200]],
            "rooms": [
                {"name": "Styrehus", "outline": [[0, 0], [100, 0], [100, 200], [0, 200]]},
                {
                    "name": "Kahyt <b>2</b>",
                    "outline": [[100, 0], [300, 0], [300, 200], [100, 200]],
                    "label": [200, 90.5],
                },
            ],
            "stairs": [[[100, 0], [150, 0], [150, 60], [100, 60]]],
            "openings": [],
        }
    ],
}


def read(change=None):
    plan = copy.deepcopy(PLAN)
    if change:
        change(plan)
    return house.read_plan(json.dumps(plan).encode())


def refused(raw: bytes) -> str:
    with pytest.raises(house.PlanError) as error:
        house.read_plan(raw)
    # The reason is one of the form's own errors, never anything from the file.
    assert str(error.value) == error.value.code
    return error.value.code


def refused_after(change) -> str:
    plan = copy.deepcopy(PLAN)
    change(plan)
    return refused(json.dumps(plan).encode())


def test_a_plan_is_kept_as_it_was_written():
    assert read() == PLAN
    # Stairs and openings may be left out.
    assert read(lambda plan: plan["storeys"][0].pop("openings"))["storeys"][0]["openings"] == []


def test_the_car_s_place_is_kept_and_may_be_left_out():
    car = {"at": [350, 90.5], "angle": 90, "length": 40}
    assert read(lambda plan: plan.update(car=car))["car"] == car
    assert "car" not in read()


@pytest.mark.parametrize(
    "change",
    [
        {"at": [1]},
        {"at": "her"},
        {"angle": 361},
        {"angle": "90"},
        {"length": 0},
        {"length": -4},
        {"length": True},
        {"plate": "AB 12 345"},
    ],
)
def test_a_car_s_place_that_is_none(change):
    car = {"at": [350, 90], "angle": 90, "length": 40} | change
    assert refused_after(lambda plan: plan.update(car=car)) == "house_invalid"
    assert refused_after(lambda plan: plan.update(car=[])) == "house_invalid"


def test_a_file_that_is_no_plan():
    for raw in (b"", b"hej", b"\xff\xfe", b"[]", b"null", b'{"rooms": []}', b"[" * 5000):
        assert refused(raw) == "house_unreadable", raw[:20]


def test_a_file_that_is_too_large():
    assert refused(b" " * (house.MAX_BYTES + 1)) == "house_too_large"


def test_a_newer_plan():
    assert refused_after(lambda plan: plan.update(schema_version=2)) == "house_version"
    for version in (True, "1", 0, 1.5, None):
        found = refused_after(lambda plan, version=version: plan.update(schema_version=version))
        assert found == "house_unreadable", version


@pytest.mark.parametrize(
    "point",
    [["1", 2], [1], [1, 2, 3], [True, 2], [None, 0], [1e999, 0], [10**400, 0], [1e7, 0], "ab"],
)
def test_a_corner_that_is_not_two_ordinary_numbers(point):
    def change(plan):
        plan["storeys"][0]["rooms"][0]["outline"][1] = point

    assert refused_after(change) == "house_invalid"


def test_not_a_number_is_no_number():
    raw = json.dumps(PLAN).replace("90.5", "NaN").encode()
    assert refused(raw) == "house_invalid"


def storey(plan):
    return plan["storeys"][0]


@pytest.mark.parametrize(
    "change",
    [
        lambda plan: plan.update(storeys=[]),
        lambda plan: plan.update(storeys=[storey(plan)] * (house.MAX_STOREYS + 1)),
        lambda plan: plan.update(owner="nogen"),
        lambda plan: storey(plan).update(lamps=[]),
        lambda plan: storey(plan).update(rooms=[]),
        lambda plan: storey(plan).update(rooms=storey(plan)["rooms"] * house.MAX_ROOMS),
        lambda plan: storey(plan).pop("outline"),
        lambda plan: storey(plan)["rooms"][0].update(lamp="light.loft"),
        lambda plan: storey(plan)["rooms"][0].update(name=""),
        lambda plan: storey(plan)["rooms"][0].update(name="  "),
        lambda plan: storey(plan)["rooms"][0].update(name="a\nb"),
        lambda plan: storey(plan)["rooms"][0].update(name=7),
        lambda plan: storey(plan)["rooms"][0].update(name="x" * (house.MAX_NAME + 1)),
        lambda plan: storey(plan)["rooms"][0].update(outline=[[0, 0], [1, 1]]),
        lambda plan: storey(plan)["rooms"][0].update(
            outline=[[n, n * n] for n in range(house.MAX_POINTS + 1)]
        ),
        # A room without any floor, and the same corner twice.
        lambda plan: storey(plan)["rooms"][0].update(outline=[[0, 0], [5, 5], [9, 9]]),
        lambda plan: storey(plan)["rooms"][0].update(outline=[[0, 0], [0, 0], [9, 0], [9, 9]]),
        lambda plan: storey(plan).update(stairs=[[0, 0]]),
        lambda plan: storey(plan).update(openings={}),
    ],
)
def test_a_plan_with_something_wrong_in_it(change):
    assert refused_after(change) == "house_invalid"


def test_every_refusal_is_told_in_plain_danish():
    texts = json.loads(
        (ROOT / "custom_components/podvoice/translations/da.json").read_text(encoding="utf-8")
    )["options"]["error"]
    english = json.loads(
        (ROOT / "custom_components/podvoice/strings.json").read_text(encoding="utf-8")
    )["options"]["error"]
    for code in house.ERRORS:
        assert texts[code]
        assert english[code]
