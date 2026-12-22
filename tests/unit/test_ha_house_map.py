"""podvoice.house_map: the robot's cached maps as a drawable home, from inert HA-shaped fakes.

The cache is shaped as HA 2026.12.2 and python-roborock 7.26.1 keep it; the pixels are real V1 map bytes.
tests/ha_framework/test_house_map_sdk.py reads the same home through the real parser and the real service."""

import asyncio
import importlib
import json
import logging
import sys
import types
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace as NS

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


house = _load("house_map")
cleaning = _load("robot_cleaning")
control = _load("robot_control")
shape = _load("house_shape")

MAPPING = {
    "area_mapping": {
        "kitchen": ["0_16"],
        "living": ["0_17"],
        "toilet": ["0_19"],
        "bedroom": ["1_20"],
        "stale": ["0_18", "0_99"],
    },
    "last_seen_segments": [
        {"id": item, "group": "x"} for item in ("0_16", "0_17", "0_18", "0_19", "1_20", "1_18")
    ],
}
AREAS = {
    "kitchen": "Køkken",
    "living": "Stue",
    "toilet": "Toilet",
    "bedroom": "Soveværelse",
    "stale": "Gang",
}


class Store:
    def __init__(self, data=None):
        self.data, self.saves = data, 0

    async def async_load(self):
        return self.data

    async def async_save(self, data):
        self.data, self.saves = json.loads(json.dumps(data)), self.saves + 1


def content(home, **places):
    """What python-roborock parses: the raw bytes, and each room's outer pixels in millimetres."""
    raw = fake.raw_map(home, **places)
    boxes = shape.room_boxes(shape.read_scan(raw)).items()
    corner = fake.CENTRE - fake.HALF

    def point(name):
        if places.get(name, (0, 0)) is None:
            return None
        x, y = fake.millimetres(*places.get(name, (0, 0)), home.skew)
        return NS(x=x, y=y, a=0)

    data = NS(
        rooms={
            segment: NS(
                x0=(x0 + corner) * 50,
                y0=(y0 + corner) * 50,
                x1=(x1 + corner) * 50,
                y1=(y1 + corner) * 50,
            )
            for segment, (x0, y0, x1, y1) in boxes
        },
        charger=point("dock"),
        vacuum_position=point("robot"),
        vacuum_room=None,
        additional_parameters={},
        image=NS(
            dimensions=NS(
                left=fake.CENTRE - fake.HALF,
                top=fake.CENTRE - fake.HALF,
                width=fake.HALF * 2,
                height=fake.HALF * 2,
            )
        ),
    )
    return NS(raw_api_response=raw, map_data=data, image_content=None)


class Robot:
    """One Qrevo with two stored maps, the ground floor active and just fetched."""

    def __init__(self, monkeypatch):
        self.now = datetime.now(UTC)
        self.row = NS(
            entity_id="vacuum.qrevo",
            unique_id="duid_slug",
            platform="roborock",
            config_entry_id="rr",
            device_id="robot",
            disabled_by=None,
            options={"vacuum": MAPPING},
        )
        ground = content(fake.ground_floor(), dock=(-480, -40), robot=(60, -120))
        ground.map_data.vacuum_room = LIVING
        self.live = NS(raw_api_response=ground.raw_api_response)
        info = {
            0: NS(
                name="Stueplan", rooms_map={HALL: NS(raw_name="Entré"), LIVING: NS(raw_name="Room")}
            ),
            1: NS(name="1. sal", rooms_map={}),
        }
        self.home = NS(
            home_map_content={0: ground, 1: content(fake.upstairs(), robot=None)},
            home_map_info=info,
        )
        self.maps = NS(
            current_map=0,
            current_map_info=NS(map_flag=0),
            map_info=[
                NS(map_flag=0, name="Stueplan", add_time=1_757_636_125),
                NS(map_flag=1, name="1. sal", add_time=None),
            ],
        )
        self.api = NS(
            home=self.home,
            maps=self.maps,
            map_content=self.live,
            status=NS(in_cleaning=0, current_map=0),
        )
        self.coordinator = NS(
            duid_slug="duid_slug",
            properties_api=self.api,
            last_home_update=self.now - timedelta(seconds=40),
            last_update_success=True,
        )
        self.entry = NS(
            domain="roborock", state=NS(value="loaded"), runtime_data={"one": self.coordinator}
        )
        self.jobs = 0
        self.hass = NS(
            config_entries=NS(async_get_entry=lambda _id: self.entry),
            states=NS(get=lambda _id: NS(state="docked")),
            async_add_executor_job=self.off_loop,
        )
        self.robots = [{"entity": self.row, "device": NS(id="robot"), "fields": {}, "controls": {}}]
        self.areas = dict(AREAS)
        areas = NS(
            async_get_area=lambda key: (
                NS(id=key, name=self.areas[key]) if key in self.areas else None
            )
        )
        monkeypatch.setattr(control, "discover", lambda _hass: self.robots)
        monkeypatch.setattr(cleaning, "_registries", lambda _hass: (areas, None))
        self.store = Store()
        self.reader = house.HouseMap(self.hass, self.store)

    async def off_loop(self, job, *args):
        self.jobs += 1
        return await asyncio.to_thread(job, *args)

    def read(self):
        return asyncio.run(self.reader.read())

    def scan(self, home, flag=0, fetched=0, **places):
        """The robot delivered a new map ``fetched`` seconds ago."""
        fresh = content(home, **places)
        self.home.home_map_content[flag] = fresh
        self.live.raw_api_response = fresh.raw_api_response
        self.coordinator.last_home_update = datetime.now(UTC) - timedelta(seconds=fetched)


@pytest.fixture
def robot(monkeypatch):
    return Robot(monkeypatch)


def named(entry):
    return {room["id"]: (room["areaId"], room["name"]) for room in entry["rooms"]}


def test_both_storeys_come_with_the_homes_own_rooms(robot):
    result = robot.read()
    assert (result["schema"], result["status"]) == ("podvoice.house_map.v1", "ok")
    ground, above = result["maps"]
    assert (ground["mapId"], ground["name"], ground["active"]) == (0, "Stueplan", True)
    assert (above["mapId"], above["name"], above["active"]) == (1, "1. sal", False)
    assert named(ground) == {
        "0_16": ("kitchen", "Køkken"),
        "0_17": ("living", "Stue"),
        # A partly stale area is never guessed; the robot's own name stands in.
        "0_18": (None, "Entré"),
        "0_19": ("toilet", "Toilet"),
    }
    assert named(above) == {"1_18": (None, None), "1_20": ("bedroom", "Soveværelse")}
    assert {frozenset(item["rooms"]) for item in ground["openings"]} == {
        frozenset(pair)
        for pair in (("0_16", "0_17"), ("0_16", "0_18"), ("0_17", "0_18"), ("0_18", "0_19"))
    }
    assert ground["revision"] != above["revision"]


def test_dock_and_robot_stand_on_the_drawing_with_their_age(robot):
    ground, above = robot.read()["maps"]
    assert ground["dock"] == {"x": -480, "y": -40}
    place = ground["robot"]
    assert (place["x"], place["y"], place["roomId"], place["state"]) == (60, -120, "0_17", "docked")
    assert 39 <= place["ageSeconds"] <= 45
    assert place["observedAt"] == robot.coordinator.last_home_update.timestamp()
    assert ground["ageSeconds"] == place["ageSeconds"]
    assert ground["savedAt"] == 1_757_636_125
    # The robot is not on a floor it was last seen on some other day.
    assert above["robot"] is None
    assert above["observedAt"] is None and above["ageSeconds"] is None and above["savedAt"] is None


def test_an_old_map_still_gives_the_shape_but_no_robot(robot):
    # After a restart the maps come from disk; nothing has been fetched yet.
    robot.live.raw_api_response = None
    robot.coordinator.last_update_success = False
    ground, _above = robot.read()["maps"]
    assert ground["status"] == "ok" and len(ground["rooms"]) == 4
    assert ground["robot"] is None and ground["observedAt"] is None
    assert ground["dock"] == {"x": -480, "y": -40}


def test_the_robot_does_not_blink_away_while_the_library_reads_its_cache_again(robot):
    # Every update parses all maps anew from the cache before it fetches (HomeTrait.discover_home): same bytes,
    # another object.
    robot.home.home_map_content[0] = content(
        fake.ground_floor(), dock=(-480, -40), robot=(60, -120)
    )
    assert robot.read()["maps"][0]["robot"] is not None


def test_an_update_that_fetched_nothing_does_not_make_the_robot_younger(robot):
    # HomeTrait.refresh returns early without the current map's info; HA stamps last_home_update all the same.
    robot.maps.current_map_info = None
    ground = robot.read()["maps"][0]
    assert ground["robot"] is None and ground["ageSeconds"] is None


def test_the_other_storey_keeps_the_age_of_its_last_visit(robot):
    robot.read()
    robot.api.maps.current_map = robot.api.status.current_map = 1
    robot.scan(fake.upstairs(), flag=1)
    ground, above = robot.read()["maps"]
    assert not ground["active"] and ground["robot"] is None
    assert ground["ageSeconds"] >= 39
    assert above["active"] and above["ageSeconds"] <= 2


def test_a_new_cleaning_does_not_move_a_wall_or_the_dock(robot):
    first = robot.read()["maps"][0]
    robot.scan(fake.ground_floor(fray=6, specks=80, seed=7), dock=(-474, -45))
    second = robot.read()["maps"][0]
    for key in ("revision", "rooms", "openings", "dock"):
        assert second[key] == first[key]
    wider = fake.ground_floor()
    wider.rooms[LIVING] = [(-100, -400, 520, 0)]
    robot.scan(wider)
    assert robot.read()["maps"][0]["revision"] != first["revision"]


def test_the_drawing_survives_a_restart(robot):
    first = robot.read()["maps"]
    assert robot.store.saves == 1
    robot.scan(fake.ground_floor(fray=6, seed=3))
    robot.reader = house.HouseMap(robot.hass, robot.store)
    again = robot.read()["maps"]
    assert [item["revision"] for item in again] == [item["revision"] for item in first]
    # A saved file nobody can read is not an error, only a new drawing.
    robot.store.data = {"maps": {"duid_slug:0": {"drawing": 3}, "x": None}}
    robot.reader = house.HouseMap(robot.hass, robot.store)
    assert robot.read()["status"] == "ok"


def test_the_pixels_are_read_once_and_never_on_the_loop(robot):
    robot.read()
    assert robot.jobs == 2
    robot.read()
    assert robot.jobs == 2
    # During a job the map is half scanned: the drawing stays, the robot moves.
    robot.api.status.in_cleaning = 1
    robot.scan(fake.ground_floor(seed=5, fray=6), robot=(-300, -300))
    ground = robot.read()["maps"][0]
    assert robot.jobs == 2
    assert (ground["robot"]["x"], ground["robot"]["y"]) == (-300, -300)


def test_two_panels_at_once_share_one_reading(robot):
    async def both():
        return await asyncio.gather(robot.reader.read(), robot.reader.read())

    one, two = asyncio.run(both())
    assert one["maps"][0]["revision"] == two["maps"][0]["revision"]
    assert robot.jobs == 2


def test_it_is_small(robot):
    assert len(json.dumps(robot.read())) < 6_000


def test_what_is_missing_is_said(robot, caplog):
    def reason():
        result = robot.read()
        assert result["status"] == "unavailable" and "maps" in result
        return result["reason"]

    contents = robot.home.home_map_content
    robot.home.home_map_content = None
    assert reason() == "map_not_fetched"
    robot.home.home_map_content = {}
    assert reason() == "map_not_fetched"
    robot.home.home_map_content = {0: content(fake.upstairs(), picture=bytes((fake.HALF * 2) ** 2))}
    assert reason() == "no_rooms"
    robot.home.home_map_content = contents
    robot.entry.state.value = "setup_retry"
    assert reason() == "robot_not_ready"
    robot.entry.state.value = "loaded"
    del robot.coordinator.properties_api
    assert reason() == "unsupported_robot"
    robot.row.platform = "ecovacs"
    assert reason() == "unsupported_robot"
    robot.robots.clear()
    assert reason() == "no_robot"


def test_one_unreadable_map_does_not_take_the_other_down(robot):
    broken = content(fake.ground_floor())
    broken.raw_api_response = broken.raw_api_response[:5000]
    robot.home.home_map_content[0] = broken
    ground, above = robot.read()["maps"]
    assert (ground["status"], ground["reason"]) == ("unavailable", "map_format")
    assert above["status"] == "ok"


def test_a_picture_read_differently_than_the_library_is_refused(robot):
    robot.home.home_map_content[0].map_data.rooms[KITCHEN].x1 += 50
    assert robot.read()["maps"][0]["reason"] == "map_format"


def test_nothing_about_the_home_is_logged(robot, caplog):
    caplog.set_level(logging.DEBUG)
    robot.home.home_map_content[1].raw_api_response = b"rr" + b"\x00" * 90
    robot.read()
    assert [record for record in caplog.records if record.name != "asyncio"] == []


def test_the_fixture_has_every_room(robot):
    assert set(robot.home.home_map_content[0].map_data.rooms) == {KITCHEN, LIVING, HALL, TOILET}
    assert set(robot.home.home_map_content[1].map_data.rooms) == {HALL, BEDROOM}
