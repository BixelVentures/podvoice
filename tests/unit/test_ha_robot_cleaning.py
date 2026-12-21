"""The panel's room cleaning rules (custom_components/podvoice/robot_cleaning.py) and the car's
recent events (vehicle_control.history_events), against inert HA-shaped fakes."""

import asyncio
import enum
import importlib
import logging
import sys
import types
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace as NS

import pytest

PACKAGE = Path(__file__).parents[2] / "custom_components/podvoice"


def _load(name):
    if "pv_cc" not in sys.modules:
        package = types.ModuleType("pv_cc")
        package.__path__ = [str(PACKAGE)]
        sys.modules["pv_cc"] = package
    return importlib.import_module(f"pv_cc.{name}")


cleaning = _load("robot_cleaning")
robot = _load("robot_control")
vehicle = _load("vehicle_control")
ROBOROCK = 4 | 8 | 16 | 32 | 8192


def run(coroutine):
    return asyncio.run(coroutine)


def now():
    return datetime.now(UTC)


def state(entity_id, value, attributes=None, age=60):
    at = now() - timedelta(seconds=age)
    return NS(
        entity_id=entity_id,
        state=value,
        attributes=attributes or {},
        last_changed=at,
        last_updated=at,
        last_reported=at,
        as_dict=lambda: {},
    )


class States(dict):
    def get(self, entity_id, default=None):
        return super().get(entity_id, default)


class Registry:
    def __init__(self, rows):
        self.entities = {row.entity_id: row for row in rows}

    def async_get(self, entity_id):
        return self.entities.get(entity_id)


class Areas:
    def __init__(self, names):
        self.names = names

    def async_get_area(self, area_id):
        name = self.names.get(area_id)
        return NS(id=area_id, name=name) if name else None


class Services:
    def __init__(self):
        self.calls, self.fail = [], None

    async def async_call(self, domain, service, data, blocking=False, context=None):
        self.calls.append((domain, service, data))
        if self.fail is not None and service in self.fail:
            raise RuntimeError("no answer")


class Store:
    def __init__(self, data=None):
        self.data = data

    async def async_load(self):
        return self.data

    async def async_save(self, data):
        self.data = data


def row(entity_id, key=None, platform="roborock", options=None):
    return NS(
        entity_id=entity_id,
        id="id-" + entity_id,
        unique_id="u-" + entity_id,
        platform=platform,
        config_entry_id="rr",
        device_id="robot",
        disabled_by=None,
        translation_key=key,
        options=options or {},
    )


MAPPING = {
    "area_mapping": {
        "kitchen": ["1_16"],
        "living": ["1_17", "1_18"],
        "office": ["2_20"],
        "split": ["1_19", "2_21"],
        "stale": ["1_99"],
        "deleted": ["1_22"],
    },
    "last_seen_segments": [
        {"id": "1_16", "group": "Stueplan"},
        {"id": "1_17", "group": "Stueplan"},
        {"id": "1_18", "group": "Stueplan"},
        {"id": "1_19", "group": "Stueplan"},
        {"id": "1_22", "group": "Stueplan"},
        {"id": "2_20", "group": "1. sal"},
        {"id": "2_21", "group": "1. sal"},
    ],
}


@pytest.fixture
def home(monkeypatch):
    rows = [
        row("vacuum.qrevo", options={"vacuum": MAPPING}),
        row("select.qrevo_mode", "cleaning_mode"),
        row("select.qrevo_water", "mop_intensity"),
        row("select.qrevo_map", "selected_map"),
    ]
    registry = Registry(rows)
    areas = Areas({"kitchen": "Køkken", "living": "Stue", "office": "Kontor", "split": "Gang"})
    states = States(
        {
            "vacuum.qrevo": state(
                "vacuum.qrevo",
                "docked",
                {
                    "supported_features": ROBOROCK,
                    "fan_speed": "balanced",
                    "fan_speed_list": ["quiet", "balanced", "turbo"],
                },
            ),
            "select.qrevo_mode": state(
                "select.qrevo_mode", "vac_and_mop", {"options": ["vacuum", "mop", "vac_and_mop"]}
            ),
            "select.qrevo_water": state(
                "select.qrevo_water", "moderate", {"options": ["off", "mild", "moderate"]}
            ),
            "select.qrevo_map": state(
                "select.qrevo_map", "Stueplan", {"options": ["Stueplan", "1. sal"]}
            ),
        }
    )
    devices = NS(devices={}, async_get=lambda _id: NS(id="robot", name="Qrevo", name_by_user=None))
    monkeypatch.setattr(cleaning, "_registries", lambda _hass: (areas, registry))
    monkeypatch.setattr(robot, "_registries", lambda _hass: (devices, registry))

    async def no_addon(_hass):
        return {"status": "addon_unavailable", "items": []}

    monkeypatch.setattr(cleaning, "read_addon_journal", no_addon)
    hass = NS(states=states, services=Services())
    hass.journal = cleaning.Journal(Store())
    return hass


def offer(hass):
    return cleaning.offer(hass, cleaning._robot(hass, "vacuum.qrevo"))


def start(hass, **extra):
    current = offer(hass)
    request = {
        "entity_id": "vacuum.qrevo",
        "area_ids": ["kitchen"],
        "repeat": 1,
        "settings": {},
        "expected_state": "docked",
        "revision": current["revision"],
        **extra,
    }
    return run(cleaning.start(hass, hass.journal, request))


def test_only_whole_areas_of_the_active_floor_are_rooms(home):
    current = offer(home)
    assert current["mapName"] == "Stueplan"
    assert [(r["id"], r["name"]) for r in current["rooms"]] == [
        ("kitchen", "Køkken"),
        ("living", "Stue"),
    ]
    assert current["method"] == "segment_clean"
    # The old screen's »Antal gange«: once or twice.
    assert current["repeat"] == {"min": 1, "max": 2}
    home.states["select.qrevo_map"] = state(
        "select.qrevo_map", "1. sal", {"options": ["Stueplan", "1. sal"]}
    )
    assert [r["id"] for r in offer(home)["rooms"]] == ["office"]


def test_without_an_area_mapping_nothing_can_be_started(home):
    home_row = cleaning._robot(home, "vacuum.qrevo")["entity"]
    home_row.options = {}
    current = offer(home)
    assert current["rooms"] == [] and current["reason"] == "area_mapping_not_configured"
    assert start(home)["reason"] == "unsupported_action"


def test_roborock_start_sends_settings_first_then_segments_with_repeat(home):
    answer = start(
        home,
        area_ids=["living", "kitchen"],
        repeat=2,
        settings={"suction": "turbo", "cleaning_mode": "vacuum", "mop_intensity": "moderate"},
    )
    assert answer["outcome"] == "accepted"
    assert answer["applied"] == ["cleaning_mode", "suction"]
    assert home.services.calls == [
        ("select", "select_option", {"entity_id": "select.qrevo_mode", "option": "vacuum"}),
        ("vacuum", "set_fan_speed", {"entity_id": "vacuum.qrevo", "fan_speed": "turbo"}),
        (
            "vacuum",
            "send_command",
            {
                "entity_id": "vacuum.qrevo",
                "command": "app_segment_clean",
                "params": [{"segments": [17, 18, 16], "repeat": 2}],
            },
        ),
    ]


def test_a_setting_without_an_answer_stops_before_the_start(home):
    home.services.fail = {"set_fan_speed"}
    answer = start(home, settings={"cleaning_mode": "vacuum", "suction": "turbo"})
    assert answer == {
        "outcome": "unknown",
        "reason": "setting_failed",
        "applied": ["cleaning_mode"],
    }
    assert [call[1] for call in home.services.calls] == ["select_option", "set_fan_speed"]
    assert run(home.journal.records("vacuum.qrevo")) == []


@pytest.mark.parametrize(
    ("extra", "reason"),
    [
        ({"area_ids": ["office"]}, "unknown_room"),
        ({"repeat": 3}, "unsupported_repeat"),
        ({"settings": {"suction": "max"}}, "unsupported_setting"),
        ({"settings": {"mop_mode": "deep"}}, "unsupported_setting"),
        ({"revision": "0" * 64}, "changed_observation"),
        ({"expected_state": "idle"}, "changed_observation"),
    ],
)
def test_start_refusals_send_nothing(home, extra, reason):
    assert start(home, **extra) == {"outcome": "rejected", "reason": reason}
    assert home.services.calls == []


def test_a_working_robot_cannot_start(home):
    home.states["vacuum.qrevo"] = state(
        "vacuum.qrevo", "cleaning", {"supported_features": ROBOROCK}
    )
    assert start(home, expected_state="cleaning")["reason"] == "not_ready"


def test_unknown_start_blocks_until_ha_shows_the_robot_again(home):
    home.services.fail = {"send_command"}
    assert start(home)["outcome"] == "unknown"
    [record] = run(home.journal.records("vacuum.qrevo"))
    assert record["outcome"] == "unknown"
    home.services.fail = None
    assert start(home)["reason"] == "previous_unknown"
    # HA showed the robot after the unknown start: it no longer blocks.
    home.states["vacuum.qrevo"] = state(
        "vacuum.qrevo", "docked", {"supported_features": ROBOROCK}, age=-1
    )
    assert not cleaning.blocked(home, "vacuum.qrevo", [record])
    # Nor after fifteen minutes.
    old = {**record, "recordedAt": record["recordedAt"] - cleaning.UNKNOWN_BLOCK_SECONDS}
    home.states["vacuum.qrevo"] = state("vacuum.qrevo", "docked", {}, age=3600)
    assert not cleaning.blocked(home, "vacuum.qrevo", [old])


def test_a_second_start_before_the_robot_shows_the_first_is_refused_unsent(home):
    """One start in flight per robot: a double tap (or a second screen) never sends app_segment_clean twice."""
    assert start(home)["outcome"] == "accepted"
    assert start(home) == {"outcome": "rejected", "reason": "not_ready"}
    assert [call[1] for call in home.services.calls] == ["send_command"]
    # HA showed the robot since (it started, or came back): a new start may go.
    home.states["vacuum.qrevo"] = state(
        "vacuum.qrevo", "docked", {"supported_features": ROBOROCK}, age=-1
    )
    assert start(home)["outcome"] == "accepted"


def test_two_starts_at_the_same_moment_send_once(home):
    current = offer(home)
    request = {
        "entity_id": "vacuum.qrevo",
        "area_ids": ["kitchen"],
        "repeat": 1,
        "settings": {},
        "expected_state": "docked",
        "revision": current["revision"],
    }

    async def both():
        return await asyncio.gather(
            cleaning.start(home, home.journal, dict(request)),
            cleaning.start(home, home.journal, dict(request)),
        )

    answers = run(both())
    assert sorted(answer["outcome"] for answer in answers) == ["accepted", "rejected"]
    assert [call[1] for call in home.services.calls] == ["send_command"]


def test_the_journal_keeps_three_starts_per_robot(home):
    journal = home.journal
    for index in range(5):
        run(
            journal.begin(
                "vacuum.qrevo", {"areaIds": ["kitchen"], "repeat": index % 3 + 1, "settings": {}}
            )
        )
    run(journal.begin("vacuum.s8", {"areaIds": ["office"], "repeat": 1, "settings": {}}))
    assert len(run(journal.records("vacuum.qrevo"))) == 3
    assert len(run(journal.records("vacuum.s8"))) == 1


def test_recipes_are_reusable_only_as_they_were(home):
    assert (
        start(home, area_ids=["kitchen"], repeat=2, settings={"suction": "turbo"})["outcome"]
        == "accepted"
    )
    state_now = run(cleaning.cleaning_state(home, home.journal, "vacuum.qrevo"))
    [item] = state_now["journal"]["items"]
    assert item["reusable"] and item["areaNames"] == ["Køkken"] and item["source"] == "panel"
    assert state_now["journal"]["addon"] == "addon_unavailable"
    home.services.calls.clear()
    # The first start ran and HA showed the robot again (else it is still in flight).
    shown = home.states["vacuum.qrevo"]
    home.states["vacuum.qrevo"] = state("vacuum.qrevo", "docked", dict(shown.attributes), age=-1)
    assert start(
        home, area_ids=["kitchen"], repeat=1, settings={"suction": "turbo"}, recipe_id=item["id"]
    ) == {
        "outcome": "rejected",
        "reason": "recipe_changed",
    }
    assert home.services.calls == []
    answer = start(
        home, area_ids=["kitchen"], repeat=2, settings={"suction": "turbo"}, recipe_id=item["id"]
    )
    assert answer["outcome"] == "accepted"


def test_addon_receipts_join_by_entity_and_name_current_settings():
    current = {
        "rooms": [{"id": "kitchen", "name": "Køkken", "segments": ["1_16"]}],
        "mapName": "Stueplan",
        "method": "segment_clean",
        "repeat": {"min": 1, "max": 3},
        "settings": [
            {
                "key": "suction",
                "entityId": "vacuum.qrevo",
                "options": ["quiet", "turbo"],
                "current": "quiet",
            },
        ],
    }
    good = cleaning._addon_item(
        {
            "id": "a" * 32,
            "entityId": "vacuum.qrevo",
            "recordedAt": 100.0,
            "acceptedAt": 101.0,
            "outcome": "accepted_by_ha",
            "recipe": {
                "areaIds": ["kitchen"],
                "mapName": "Stueplan",
                "repeat": 2,
                "completeSetup": True,
                "verifiedSettings": [{"entityId": "vacuum.qrevo", "value": "turbo"}],
            },
        }
    )
    unknown_setting = {**good, "id": "b" * 32, "entityValues": {"select.gone": "x"}}
    other_robot = {**good, "id": "c" * 32, "entityId": "vacuum.s8"}
    items = cleaning.journal_items(
        [], [good, unknown_setting, other_robot], current, "vacuum.qrevo"
    )
    assert [(i["id"][0], i["source"], i["reusable"]) for i in items] == [
        ("a", "addon", True),
        ("b", "addon", False),
    ]
    assert items[0]["settings"] == {"suction": "turbo"} and items[0]["outcome"] == "accepted"
    assert cleaning._addon_item({"id": "x"}) is None


def _water(home, *, supported=True, mode=207, distance=60, water="custom_water_flow"):
    """The Qrevo's water select and the Roborock coordinator's cached water box."""
    options = ["off", "low", "medium", "high", "custom_water_flow", "custom"]
    home.states["select.qrevo_water"] = state("select.qrevo_water", water, {"options": options})
    api = NS(
        device_features=NS(is_custom_water_box_distance_supported=supported),
        status=NS(water_box_mode=mode, distance_off=distance, msg_seq=2004),
    )

    async def refresh():
        pass

    coordinator = NS(
        duid_slug="u-vacuum.qrevo",
        properties_api=api,
        async_refresh=refresh,
        last_update_success=True,
        _last_update_success_time=now() - timedelta(seconds=5),
    )
    entry = NS(domain="roborock", state="loaded", runtime_data={"duid": coordinator})
    home.config_entries = NS(async_get_entry=lambda entry_id: entry if entry_id == "rr" else None)


def _new_sample(owner):
    owner._last_update_success_time = now()
    owner.properties_api.status.msg_seq += 1


def _water_row(home):
    rows = cleaning.settings(home, cleaning._robot(home, "vacuum.qrevo"))
    return next(row for row in rows if row["key"] == "mop_intensity")


def test_extreme_water_is_offered_only_where_the_robot_has_custom_water_distance(home):
    # The old screen's »Extreme«: custom water flow with distance_off 60 (water box mode 207).
    _water(home)
    row = _water_row(home)
    assert row["options"][-1] == "extreme" and row["current"] == "extreme"
    _water(home, distance=30)
    assert _water_row(home)["current"] == "custom_water_flow"
    _water(home, water="high")
    assert _water_row(home)["current"] == "high"
    _water(home, supported=False)
    assert "extreme" not in _water_row(home)["options"]
    del home.config_entries
    assert "extreme" not in _water_row(home)["options"]


def test_extreme_water_is_custom_water_flow_then_distance_60(home):
    _water(home, water="high", mode=203, distance=85)
    send = home.services.async_call

    async def report(domain, service, data, **kwargs):
        await send(domain, service, data, **kwargs)
        if data.get("command") == "set_water_box_distance_off":
            status = (
                home.config_entries.async_get_entry("rr").runtime_data["duid"].properties_api.status
            )
            status.water_box_mode = 207
            status.distance_off = data["params"]["distance_off"]
            _new_sample(home.config_entries.async_get_entry("rr").runtime_data["duid"])

    home.services.async_call = report
    base = {
        "entity_id": "vacuum.qrevo",
        "key": "mop_intensity",
        "setting_entity_id": "select.qrevo_water",
        "value": "extreme",
        "expected_current": "high",
    }
    assert run(cleaning.setting(home, base)) == {"outcome": "accepted"}
    extreme = [
        (
            "select",
            "select_option",
            {"entity_id": "select.qrevo_water", "option": "custom_water_flow"},
        ),
        (
            "vacuum",
            "send_command",
            {
                "entity_id": "vacuum.qrevo",
                "command": "set_water_box_distance_off",
                "params": {"distance_off": 60},
            },
        ),
    ]
    assert home.services.calls == extreme
    home.services.calls.clear()
    _water(home, water="high", mode=203, distance=85)
    answer = start(home, settings={"mop_intensity": "extreme"})
    assert answer["outcome"] == "accepted" and answer["applied"] == ["mop_intensity"]
    assert home.services.calls[:2] == extreme
    assert home.services.calls[2][1] == "send_command"


def test_setting_refusals_and_a_value_already_shown(home):
    base = {
        "entity_id": "vacuum.qrevo",
        "key": "mop_intensity",
        "setting_entity_id": "select.qrevo_water",
    }
    assert run(cleaning.setting(home, {**base, "value": "mild", "expected_current": "off"}))[
        "reason"
    ] == ("changed_observation")
    assert (
        run(cleaning.setting(home, {**base, "value": "intense", "expected_current": "moderate"}))[
            "reason"
        ]
        == "unsupported_setting"
    )
    assert run(
        cleaning.setting(home, {**base, "value": "moderate", "expected_current": "moderate"})
    ) == {"outcome": "accepted"}
    assert home.services.calls == []
    assert run(
        cleaning.setting(home, {**base, "value": "mild", "expected_current": "moderate"})
    ) == {"outcome": "accepted"}
    assert home.services.calls == [
        ("select", "select_option", {"entity_id": "select.qrevo_water", "option": "mild"})
    ]


def test_vehicle_events_are_real_changes_within_a_day_newest_first():
    at = datetime.now(UTC).timestamp()

    def recorded(value, ago):
        return NS(state=value, last_changed=datetime.fromtimestamp(at - ago, UTC))

    changes = {
        "lock.car": [
            recorded("locked", 90000),
            recorded("unlocked", 3600),
            recorded("unlocked", 3000),
            recorded("locked", 600),
        ],
        "sensor.charge": [
            recorded("disconnected", 7200),
            recorded("unknown", 5000),
            recorded("charging", 4000),
        ],
        "climate.car": [recorded("off", 7000), recorded("heat_cool", 100)],
    }
    entities = {"locked": "lock.car", "charging": "sensor.charge", "climate": "climate.car"}
    events = vehicle.history_events(changes, entities, at)
    assert [(e["field"], e["value"]) for e in events] == [
        ("climate", "heat_cool"),
        ("locked", "locked"),
        ("locked", "unlocked"),
    ]


def test_vehicle_history_is_read_in_pages_with_a_more_flag():
    events = [{"at": float(100 - i), "field": "locked", "value": "locked"} for i in range(12)]
    first = vehicle.history_page(events, 5)
    assert [e["at"] for e in first["items"]] == [100.0, 99.0, 98.0, 97.0, 96.0]
    assert first["more"] is True
    assert vehicle.history_page(events, 10)["more"] is True
    last = vehicle.history_page(events, 15)
    assert len(last["items"]) == 12 and last["more"] is False


def test_vehicle_events_skip_what_tesla_fleet_writes_at_a_restart_while_the_car_is_away():
    """Green, 29 Nov (the recorder's own rows): HA restarted at 10.48 and 11.26 while the car was offline; Tesla
    Fleet's rear cover rendered the missing rt as »open« each time, the status sensor said unknown."""

    def at(clock):
        return datetime.fromisoformat(f"2026-11-29T{clock}+00:00")

    def rows(*pairs):
        return [NS(state=value, last_changed=at(clock)) for clock, value in pairs]

    changes = {
        "cover.trunk": rows(
            ("00:00:00", "closed"),
            ("06:14:10.445484", "unavailable"),
            ("06:14:11.261308", "open"),
            ("08:32:26.233242", "closed"),
            ("09:19:53.734450", "open"),
            ("09:39:42.867267", "closed"),
            ("09:48:03.336985", "open"),
            ("10:18:04.713142", "closed"),
            ("10:26:38.607301", "open"),
        ),
        "binary_sensor.status": rows(
            ("00:00:00", "off"),
            ("06:14:10.433980", "unavailable"),
            ("06:14:11.206983", "unknown"),
            ("08:32:26.220684", "on"),
            ("09:01:01.378390", "off"),
            ("09:11:01.867964", "on"),
            ("09:19:53.691917", "unknown"),
            ("09:39:42.855525", "on"),
            ("09:48:03.303295", "unknown"),
            ("10:18:04.701116", "on"),
            ("10:26:38.569566", "unknown"),
        ),
        "lock.car": rows(
            ("00:00:00", "locked"),
            ("08:32:26.234954", "locked"),
            ("08:51:01.113682", "unlocked"),
            ("09:11:01.873066", "locked"),
            ("09:19:53.743024", "unknown"),
        ),
    }
    entities = {"trunk": "cover.trunk", "status": "binary_sensor.status", "locked": "lock.car"}
    events = vehicle.history_events(changes, entities, at("11:30:00").timestamp())
    # Only the lock's two real changes while the car reported; no trunk »open« and no »closed« after one.
    assert [(e["field"], e["value"]) for e in events] == [
        ("locked", "locked"),
        ("locked", "unlocked"),
    ]


def test_a_restart_with_the_car_asleep_is_dated_by_the_recorder_run():
    """The status sensor stays off over the restart (no unknown row): HA's start (the recorder's run) dates it."""
    now = datetime.now(UTC).timestamp()

    def recorded(value, ago):
        return NS(state=value, last_changed=datetime.fromtimestamp(now - ago, UTC))

    changes = {
        "cover.trunk": [recorded("closed", 7200), recorded("open", 595)],
        "climate.car": [recorded("off", 7200), recorded("heat_cool", 590)],
        "binary_sensor.status": [recorded("off", 7200)],
    }
    entities = {"trunk": "cover.trunk", "climate": "climate.car", "status": "binary_sensor.status"}
    assert [e["value"] for e in vehicle.history_events(changes, entities, now)] == [
        "heat_cool",
        "open",
    ]
    assert vehicle.history_events(changes, entities, now, starts=[now - 600]) == []
    # A change a minute and more after the start, or while the car reports, stays an event.
    awake = {**changes, "binary_sensor.status": [recorded("off", 7200), recorded("on", 597)]}
    assert [
        e["value"] for e in vehicle.history_events(awake, entities, now, starts=[now - 600])
    ] == ["heat_cool", "open"]


class VacuumEntityFeature(enum.IntFlag):
    """HA's own flag type, as the vacuum entity writes it into the live state (never ``type(...) is int``)."""

    PAUSE = 4
    STOP = 8
    RETURN_HOME = 16
    FAN_SPEED = 32
    START = 8192
    CLEAN_AREA = 16384


def test_ha_vacuum_flags_offer_suction_and_start_with_it(home):
    """With HA's VacuumEntityFeature the suction setting vanished from the offer, and a start naming it was
    refused as unsupported_setting."""
    attrs = dict(home.states["vacuum.qrevo"].attributes)
    attrs["supported_features"] = VacuumEntityFeature(ROBOROCK)
    home.states["vacuum.qrevo"] = state("vacuum.qrevo", "docked", attrs)
    assert "suction" in [r["key"] for r in offer(home)["settings"]]
    answer = start(home, settings={"suction": "turbo"})
    assert answer["outcome"] == "accepted" and answer["applied"] == ["suction"]


def test_ha_vacuum_flags_choose_clean_area():
    other = {"entity": NS(platform="other")}
    flags = VacuumEntityFeature.START | VacuumEntityFeature.CLEAN_AREA
    assert cleaning._method(other, [], flags) == "clean_area"


def test_a_cleaning_refusal_logs_what_and_why(home, caplog):
    with caplog.at_level(logging.INFO, logger=cleaning.__name__):
        answer = start(home, area_ids=["nowhere"])
    lines = [r.getMessage() for r in caplog.records if r.name == cleaning.__name__]
    assert lines == [f"Robot start on vacuum.qrevo refused: {answer['reason']}"]


def test_extreme_keeps_wrong_level_out_of_journal_and_never_starts(home):
    # The robot acknowledged both writes, then reported mode 207 with distance 85.
    _water(home, distance=85)
    answer = start(home, settings={"mop_intensity": "extreme"})
    assert answer == {"outcome": "unknown", "reason": "setting_failed", "applied": []}
    assert [data.get("command") for _, _, data in home.services.calls] == [
        "set_water_box_distance_off"
    ]
    assert run(home.journal.records("vacuum.qrevo")) == []


def test_extreme_direct_needs_the_requested_water_level(home):
    _water(home, distance=85)
    request = {
        "entity_id": "vacuum.qrevo",
        "key": "mop_intensity",
        "setting_entity_id": "select.qrevo_water",
        "value": "extreme",
        "expected_current": "custom_water_flow",
    }
    assert run(cleaning.setting(home, request))["outcome"] == "unknown"
    assert len(home.services.calls) == 1
    assert home.services.calls[0][2]["params"] == {"distance_off": 60}


def test_extreme_after_mode_change_reads_late_update_without_replaying(home):
    _water(home)
    owner = home.config_entries.async_get_entry("rr").runtime_data["duid"]
    send = home.services.async_call
    reads = []

    async def reset_profile(domain, service, data, **kwargs):
        await send(domain, service, data, **kwargs)
        if service == "set_fan_speed":
            owner.properties_api.status.distance_off = 85

    async def refresh():
        reads.append(True)
        owner.properties_api.status.distance_off = 60
        _new_sample(owner)

    owner.async_refresh = refresh
    home.services.async_call = reset_profile
    result = start(home, settings={"suction": "turbo", "mop_intensity": "extreme"})
    assert result["outcome"] == "accepted"
    assert result["applied"] == ["suction", "mop_intensity"]
    assert reads == [True]
    assert [data.get("command", service) for _, service, data in home.services.calls] == [
        "set_fan_speed",
        "set_water_box_distance_off",
        "app_segment_clean",
    ]


def test_extreme_never_trusts_a_failed_refresh(home):
    _water(home)
    home.config_entries.async_get_entry("rr").runtime_data["duid"].last_update_success = False
    assert "extreme" not in _water_row(home)["options"]


@pytest.mark.parametrize("advance", ["neither", "stamp", "sequence"])
def test_extreme_matching_cache_without_new_robot_report_does_not_start(home, advance):
    # A Roborock refresh may return the old data without marking last_update_success false.
    _water(home)
    owner = home.config_entries.async_get_entry("rr").runtime_data["duid"]
    reads = []

    async def refresh():
        reads.append(True)
        if advance == "stamp":
            owner._last_update_success_time = now()
        if advance == "sequence":
            owner.properties_api.status.msg_seq += 1

    owner.async_refresh = refresh
    result = start(home, settings={"suction": "turbo", "mop_intensity": "extreme"})
    assert result == {"outcome": "unknown", "reason": "setting_failed", "applied": ["suction"]}
    assert reads == [True]
    assert [service for _, service, _ in home.services.calls] == ["set_fan_speed"]
    assert run(home.journal.records("vacuum.qrevo")) == []


def test_extreme_already_set_starts_with_new_sample_and_no_water_writes(home):
    _water(home)
    owner = home.config_entries.async_get_entry("rr").runtime_data["duid"]
    reads = []

    async def refresh():
        reads.append(True)
        _new_sample(owner)

    owner.async_refresh = refresh
    result = start(home, settings={"mop_intensity": "extreme"})
    assert result["outcome"] == "accepted" and result["applied"] == []
    assert reads == [True]
    assert [data["command"] for _, _, data in home.services.calls] == ["app_segment_clean"]


def test_extreme_select_report_cannot_confirm_later_distance_write(home):
    _water(home, water="high", mode=203, distance=85)
    owner = home.config_entries.async_get_entry("rr").runtime_data["duid"]
    send = home.services.async_call
    reads = []

    async def report(domain, service, data, **kwargs):
        await send(domain, service, data, **kwargs)
        if service == "select_option":
            owner.properties_api.status.water_box_mode = 207
            owner.properties_api.status.distance_off = 60
            _new_sample(owner)

    async def refresh():
        reads.append(True)

    owner.async_refresh = refresh
    home.services.async_call = report
    request = {
        "entity_id": "vacuum.qrevo",
        "key": "mop_intensity",
        "setting_entity_id": "select.qrevo_water",
        "value": "extreme",
        "expected_current": "high",
    }
    assert run(cleaning.setting(home, request))["outcome"] == "unknown"
    assert reads == [True]
    assert [service for _, service, _ in home.services.calls] == ["select_option", "send_command"]


def test_extreme_no_change_does_not_accept_a_stale_duplicate_sample(home):
    _water(home)
    owner = home.config_entries.async_get_entry("rr").runtime_data["duid"]
    reads = []

    async def refresh():
        reads.append(True)
        owner._last_update_success_time = now()

    owner.async_refresh = refresh
    request = {
        "entity_id": "vacuum.qrevo",
        "key": "mop_intensity",
        "setting_entity_id": "select.qrevo_water",
        "value": "extreme",
        "expected_current": "extreme",
    }
    assert run(cleaning.setting(home, request))["outcome"] == "unknown"
    assert reads == [True] and home.services.calls == []
