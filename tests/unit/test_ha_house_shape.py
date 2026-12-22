"""From the robot's pixels to a drawable home (custom_components/podvoice/house_shape.py)."""

import importlib
import sys
import types
from pathlib import Path

import pytest
from fakes import robot_map as fake
from fakes.robot_map import BEDROOM, HALL, KITCHEN, LIVING, TOILET

PACKAGE = Path(__file__).parents[2] / "custom_components/podvoice"


def _load(name):
    if "pv_cc" not in sys.modules:
        package = types.ModuleType("pv_cc")
        package.__path__ = [str(PACKAGE)]
        sys.modules["pv_cc"] = package
    return importlib.import_module(f"pv_cc.{name}")


shape = _load("house_shape")
ROUGH = {"fray": 6, "specks": 60}


def drawn(home):
    return shape.draw(shape.read_scan(fake.raw_map(home)))


def rooms(result):
    return {room["segment"]: room["polygon"] for room in result["rooms"]}


def box(polygon):
    xs, ys = [p[0] for p in polygon], [p[1] for p in polygon]
    return min(xs), min(ys), max(xs), max(ys)


def area(polygon):
    pairs = zip(polygon, [*polygon[1:], polygon[0]], strict=True)
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in pairs)) / 2


def opening(result, *pair):
    return [item["line"] for item in result["openings"] if set(item["rooms"]) == set(pair)]


def near(actual, wanted, slack=15):
    return all(abs(a - b) <= slack for a, b in zip(actual, wanted, strict=True))


def test_two_rooms_share_one_wall_line_and_the_door_stands_in_it():
    result = drawn(fake.ground_floor())
    found = rooms(result)
    assert set(found) == {KITCHEN, LIVING, HALL, TOILET}
    assert near(box(found[KITCHEN]), (-500, -400, -105, 5))
    assert near(box(found[LIVING]), (-105, -400, 420, 5))
    # One line, not two walls a gap apart.
    assert box(found[KITCHEN])[2] == box(found[LIVING])[0]
    [door] = opening(result, KITCHEN, LIVING)
    assert door[0][0] == door[1][0] == box(found[LIVING])[0]
    assert near(sorted(point[1] for point in door), (-250, -170))


@pytest.mark.parametrize("skew", [0, 4, -7.5, 30])
def test_a_skewed_and_frayed_scan_still_gives_square_rooms(skew):
    result = drawn(fake.ground_floor(skew=skew, **ROUGH))
    found = rooms(result)
    assert set(found) == {KITCHEN, LIVING, HALL, TOILET}
    for polygon in found.values():
        assert len(polygon) == 4
        for a, b in zip(polygon, [*polygon[1:], polygon[0]], strict=True):
            assert (a[0] == b[0]) != (a[1] == b[1])
    assert area(found[LIVING]) == pytest.approx(525 * 405, rel=0.08)
    assert area(found[TOILET]) == pytest.approx(105 * 145, rel=0.25)
    pairs = {frozenset(item["rooms"]) for item in result["openings"]}
    assert pairs == {
        frozenset(pair)
        for pair in ((KITCHEN, LIVING), (KITCHEN, HALL), (LIVING, HALL), (HALL, TOILET))
    }


def test_furniture_is_not_a_hole_in_the_floor():
    for room in drawn(fake.ground_floor(**ROUGH))["rooms"]:
        assert "holes" not in room


def test_rays_through_a_window_are_not_part_of_the_room():
    home = fake.ground_floor(rays=[(LIVING, 415, -300, -20, 300), (KITCHEN, -300, -400, -100, 250)])
    found = rooms(drawn(home))
    assert near(box(found[LIVING]), (-105, -400, 420, 5))
    assert near(box(found[KITCHEN]), (-500, -400, -105, 5))


def test_an_open_plan_is_open_along_the_whole_border_and_keeps_its_l():
    result = drawn(fake.open_plan(**ROUGH))
    found = rooms(result)
    assert len(found[LIVING]) == 6
    assert len(found[KITCHEN]) == 4
    [line] = opening(result, LIVING, KITCHEN)
    assert near(sorted(point[1] for point in line), (-300, 0))


def test_a_large_void_inside_one_room_stays_a_hole():
    home = fake.Home(
        rooms={
            HALL: [
                (-400, -300, -100, 300),
                (150, -300, 400, 300),
                (-100, -300, 150, -150),
                (-100, 150, 150, 300),
            ]
        }
    )
    [room] = drawn(home)["rooms"]
    [hole] = room["holes"]
    assert near(box(hole), (-100, -150, 150, 150))


def test_a_new_scan_of_the_same_home_is_the_same_drawing():
    first = drawn(fake.ground_floor(**ROUGH))
    for seed in range(2, 6):
        scan = shape.read_scan(fake.raw_map(fake.ground_floor(seed=seed, **ROUGH)))
        assert shape.draw(scan, first) is first


def test_a_cupboard_in_a_corner_or_a_gap_too_narrow_for_a_door_does_not_redraw_the_home():
    first = drawn(fake.ground_floor())
    moved = fake.ground_floor()
    moved.furniture.append((320, -400, 420, -330))
    moved.doors.append((LIVING, (350, 0, 405, 10)))
    assert shape.draw(shape.read_scan(fake.raw_map(moved)), first) is first


def test_a_rebuilt_room_or_a_new_door_is_a_new_drawing():
    first = drawn(fake.ground_floor())
    wider = fake.ground_floor()
    wider.rooms[LIVING] = [(-100, -400, 520, 0)]
    assert shape.draw(shape.read_scan(fake.raw_map(wider)), first) != first
    door = fake.ground_floor()
    door.doors.append((LIVING, (360, 0, 440, 10)))
    changed = shape.draw(shape.read_scan(fake.raw_map(door)), first)
    assert len(opening(changed, LIVING, TOILET)) == 1


def test_a_door_that_was_closed_during_the_scan_does_not_disappear():
    first = drawn(fake.ground_floor())
    closed = fake.ground_floor()
    del closed.doors[0]
    assert shape.draw(shape.read_scan(fake.raw_map(closed)), first) is first


def test_a_place_follows_the_drawing_when_the_scan_is_straightened():
    home = fake.ground_floor(skew=12)
    result = drawn(home)
    x, y = fake.millimetres(-300, -300, 12)
    assert near(shape.place(x, y, result["turn"]), (-300, -300), 6)


@pytest.mark.parametrize(
    "broken",
    [
        b"",
        b"rr",
        b"\x00" * 64,
        fake.raw_map(fake.upstairs())[:200],
        fake.raw_map(fake.upstairs())[:-20_500],
    ],
)
def test_bytes_that_are_not_a_whole_map_are_refused(broken):
    with pytest.raises(ValueError):
        shape.read_scan(broken)


def test_the_robots_removed_areas_are_not_floor():
    home = fake.upstairs()
    size = fake.HALF * 2
    picture = fake.pixels(home)
    removed = {index for index, value in enumerate(picture) if value >> 3 == HALL}
    scan = shape.read_scan(fake.raw_map(home), removed)
    assert scan.width == scan.height == size
    assert {room["segment"] for room in shape.draw(scan)["rooms"]} == {BEDROOM}


def test_a_map_without_rooms_draws_nothing():
    scan = shape.read_scan(fake.raw_map(fake.upstairs(), picture=bytes((fake.HALF * 2) ** 2)))
    assert shape.draw(scan)["rooms"] == []
