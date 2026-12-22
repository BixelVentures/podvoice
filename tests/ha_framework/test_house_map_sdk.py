"""podvoice.house_map in the pinned HA cores: real map bytes through HA's own Roborock coordinator, python-roborock's
cache and parser, and the service as a signed-in viewer calls it. The robot's channel is inert."""

import base64
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, patch

import ha_fixture as fixture
from homeassistant.components.roborock.coordinator import RoborockDataUpdateCoordinator
from homeassistant.core import Context
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from roborock.data import CombinedMapInfo, MultiMapsListMapInfo, NamedRoomMapping
from roborock.devices.traits.v1.home import HomeTrait
from roborock.devices.traits.v1.map_content import MapContentTrait
from roborock.devices.traits.v1.maps import MapsTrait
from roborock.devices.traits.v1.status import StatusTrait

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fakes import robot_map as fake

GROUND, ABOVE = 0, 1


class HouseMapTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        await fixture.PodVoiceFramework.asyncSetUp(self)
        self.viewer_context = Context(user_id=self.viewer.id)
        areas = ar.async_get(self.hass)
        self.kitchen = areas.async_create("Køkken").id
        self.bedroom = areas.async_create("Soveværelse").id
        own = self.hass.config_entries.async_entries("podvoice")[0]
        device = dr.async_get(self.hass).async_get_or_create(
            config_entry_id=own.entry_id, identifiers={("roborock", "DUID")}, name="Qrevo"
        )
        registry = er.async_get(self.hass)
        registry.async_get_or_create(
            "vacuum",
            "roborock",
            "duid_slug",
            config_entry=own,
            device_id=device.id,
            suggested_object_id="qrevo",
        )
        registry.async_update_entity_options(
            "vacuum.qrevo",
            "vacuum",
            {"area_mapping": {self.kitchen: ["0_16"], self.bedroom: ["1_20"]}},
        )
        self.hass.states.async_set("vacuum.qrevo", "cleaning")
        self.coordinator = await self.robot()
        entry = NS(
            domain="roborock", state=NS(value="loaded"), runtime_data={"DUID": self.coordinator}
        )
        find = self.hass.config_entries.async_get_entry
        patcher = patch.object(
            self.hass.config_entries,
            "async_get_entry",
            lambda entry_id: entry if entry_id == own.entry_id else find(entry_id),
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    async def robot(self):
        """HA's coordinator over the library's real home cache, with two storeys saved on disk."""
        status = StatusTrait(NS())
        status.map_status = 3  # The library's own property makes this map 0.
        maps = MapsTrait(status)
        maps.map_info = [
            MultiMapsListMapInfo(map_flag=GROUND, name="Stueplan", add_time=1_757_636_125),
            MultiMapsListMapInfo(map_flag=ABOVE, name="1. sal"),
        ]
        maps.refresh = AsyncMock()
        self.saved = {
            GROUND: fake.raw_map(fake.ground_floor(), dock=(-480, -40), robot=(-300, -60)),
            ABOVE: fake.raw_map(fake.upstairs(), dock=None, robot=None),
        }
        hall = NamedRoomMapping(segment_id=fake.HALL, iot_id="inert", raw_name="Entré")
        cache = NS(
            home_map_info={
                GROUND: CombinedMapInfo(map_flag=GROUND, name="Stueplan", rooms=[hall]),
                ABOVE: CombinedMapInfo(map_flag=ABOVE, name="1. sal", rooms=[]),
            },
            home_map_content_base64={
                flag: base64.b64encode(raw).decode() for flag, raw in self.saved.items()
            },
        )
        self.content = MapContentTrait()
        self.channel = NS(send_command=AsyncMock(return_value=self.saved[GROUND]))
        self.content._rpc_channel = self.channel
        self.home = HomeTrait(
            status,
            maps,
            self.content,
            NS(refresh=AsyncMock(), rooms=[hall]),
            NS(get=AsyncMock(return_value=cache), set=AsyncMock()),
        )
        await self.home.discover_home()
        coordinator = object.__new__(RoborockDataUpdateCoordinator)
        coordinator.__dict__["duid_slug"] = "duid_slug"
        coordinator.properties_api = NS(
            status=status, maps=maps, home=self.home, map_content=self.content
        )
        coordinator.last_home_update = None
        return coordinator

    async def read(self, context=None):
        return await self.hass.services.async_call(
            "podvoice",
            "house_map",
            {},
            blocking=True,
            return_response=True,
            context=context or self.viewer_context,
        )

    async def test_two_storeys_from_disk_then_the_robot_once_it_has_been_fetched(self):
        result = await self.read()
        self.assertEqual(result["status"], "ok", result)
        ground, above = result["maps"]
        self.assertEqual([ground["name"], above["name"]], ["Stueplan", "1. sal"])
        names = {room["id"]: (room["areaId"], room["name"]) for room in ground["rooms"]}
        self.assertEqual(names["0_16"], (self.kitchen, "Køkken"))
        self.assertEqual(names["0_18"], (None, "Entré"))
        self.assertEqual(len(ground["rooms"]), 4)
        self.assertIn(self.bedroom, [room["areaId"] for room in above["rooms"]])
        self.assertIsNone(ground["robot"])
        self.assertIsNone(ground["ageSeconds"])
        self.channel.send_command.assert_not_awaited()

        self.channel.send_command.return_value = fake.raw_map(
            fake.ground_floor(fray=6, specks=60), dock=(-480, -40), robot=(60, -120)
        )
        await self.coordinator.update_map()
        self.assertEqual(self.channel.send_command.await_count, 1)
        fresh = (await self.read())["maps"][0]
        self.assertEqual(self.channel.send_command.await_count, 1)  # A read never asks the robot.
        self.assertEqual(fresh["revision"], ground["revision"])
        self.assertEqual(fresh["dock"], {"x": -480, "y": -40})
        self.assertEqual((fresh["robot"]["x"], fresh["robot"]["y"]), (60, -120))
        self.assertEqual(fresh["robot"]["roomId"], "0_17")
        self.assertLessEqual(fresh["robot"]["ageSeconds"], 5)
        self.assertLess(len(json.dumps(result)), 6_000)

    async def test_only_a_signed_in_user_gets_the_plan(self):
        with self.assertRaises(Unauthorized):
            await self.read(Context())
        await self.hass.auth.async_update_user(self.viewer, is_active=False)
        with self.assertRaises(Unauthorized):
            await self.read()


if __name__ == "__main__":
    unittest.main()
