"""The issue pool counts attempts, not notifications, and stores no household content."""

import importlib.util
from pathlib import Path

P = Path(__file__).resolve().parents[2] / "custom_components/podvoice/panel_fault_data.py"
spec = importlib.util.spec_from_file_location("panel_fault_data", P)
pool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pool)
NOW = 1_797_480_000


def event(num=1, at=NOW, bundle="a" * 12, **kwargs):
    row = {"action": "start", "screen": "find", "code": "unknown", "count": 2, "max_ms": 450}
    return {"batch": f"{num:032x}", "bundle": bundle, "at": at, "rows": [row | kwargs]}


def test_private_closed_shape():
    for bad in [
        event(screen="song"),
        event(reason="irrelevant"),
        event(action=[]),
        event(count=True),
        event(max_ms=-1),
        event(code="Lyrics"),
        event(bundle="a" * 13),
        event(at=NOW - 90000),
        event() | {"text": "do not keep"},
        event() | {"rows": []},
        event(at=NOW + 500),
    ]:
        assert pool.clean_batch(bad, NOW) is None
    assert pool.clean_batch(event(), NOW) == event()
    assert pool.clean_batch(event(action="read", stage="read", cause="syntax_error"), NOW)
    assert pool.clean_batch(event(action="library", stage="read_page", cause="range_error"), NOW)


def test_rollup_retries_new_versions_and_recovery():
    data = {}
    for batch in [
        event(),
        event(),
        event(2, code="ok", count=6),
        event(3, bundle="b" * 12, code="ok", count=1),
        event(4, at=NOW - 86400, count=3, max_ms=600),
    ]:
        data = pool.merge_batch(data, batch, NOW)
    report = pool.summary(data, NOW)
    assert len(report["groups"]) == 1
    group = report["groups"][0]
    assert group["count"] == 5
    assert group["attempts"] == 11
    assert group["max_ms"] == 600
    assert group["first"] == NOW - 86400 and group["last"] == NOW
    assert any(item["bundle"] == "b" * 12 for item in report["activity"])
    assert not pool.summary(data, NOW + 15 * 86400)["groups"]


def test_priority_and_signals_are_not_duplicate_incidents():
    data = {}
    for batch in [
        event(1, action="page", code="stall", count=1),
        event(2, action="page", code="recovered", count=1),
        event(3, action="navigation", code="slow", count=23),
        event(4, action="library", code="unavailable"),
    ]:
        data = pool.merge_batch(data, batch, NOW)
    groups = pool.summary(data, NOW)["groups"]
    assert len(groups) == 3
    assert groups[0]["code"] == "stall" and groups[0]["recovered"] == 1
    assert next(g for g in groups if g["action"] == "library")["attempts"] is None


def test_last_complete_day_across_midnight_and_partial_intervals():
    end = NOW // 900 * 900
    data = {}
    for i, (offset, code) in enumerate(
        [(-86401, "unknown"), (-86400, "unknown"), (-2, "ok"), (1, "unknown")]
    ):
        data = pool.merge_batch(data, event(i, at=end + offset, code=code), end + offset)
    report = pool.summary(data, end + 2)
    assert report["window_24h_end_exclusive"] == end
    group = report["groups"][0]
    assert group["count_24h"] == 2 and group["attempts_24h"] == 4
    assert group["count"] == 6 and "slots" not in group
    assert report["activity"][0]["ok_24h"] == 2


def test_ipad_return_signals_are_activity_only():
    actions = ["ipad_return", "ipad_touch", "ipad_pointer", "ipad_click", "ipad_host_pointer"]
    data = {}
    for number, action in enumerate(actions):
        batch = event(number, action=action, code="ok", max_ms=0)
        assert pool.clean_batch(batch, NOW) == batch
        data = pool.merge_batch(data, batch, NOW)
    report = pool.summary(data, NOW)
    assert not report["groups"]
    assert {row["action"] for row in report["activity"]} == set(actions)
    assert all(row["attempts"] is None and row["ok"] == 2 for row in report["activity"])


def test_vehicle_read_write_and_legacy_results_are_closed_and_never_merged():
    actions = [
        "vehicle",
        "vehicle_status",
        "vehicle_history",
        "vehicle_prepare",
        "vehicle_climate_on",
        "vehicle_climate_off",
        "vehicle_temperature",
        "vehicle_lock",
        "vehicle_unlock",
        "vehicle_trunk",
        "vehicle_driver_seat",
        "vehicle_passenger_seat",
        "vehicle_defrost_on",
        "vehicle_defrost_off",
    ]
    data = {}
    for number, action in enumerate(actions):
        batch = event(number, screen="vehicle", action=action)
        assert pool.clean_batch(batch, NOW) == batch
        data = pool.merge_batch(data, batch, NOW)
    for code in (
        "unknown_service",
        "unknown_low_soc",
        "unknown_no_response",
        "unknown_wake_failed",
        "unknown_rate_limited",
        "unknown_policy",
    ):
        batch = event(
            len(data["receipts"]), screen="vehicle", action="vehicle_climate_on", code=code
        )
        assert pool.clean_batch(batch, NOW) == batch
        data = pool.merge_batch(data, batch, NOW)
    report = pool.summary(data, NOW)
    assert {row["action"] for row in report["activity"]} == set(actions)
    assert all(row["priority"] == 1 for row in report["groups"])
    assert pool.clean_batch(event(action="vehicle_private"), NOW) is None
    assert pool.clean_batch(event(code="unknown_private"), NOW) is None


def test_closed_causes_separate_unknowns_without_double_counting_or_losing_legacy():
    for bad in [
        event(stage="read"),
        event(cause="other"),
        event(stage="private", cause="object"),
        event(stage="read", cause="private"),
        event(stage="read", cause=["other"]),
        event(stage="read", cause="object", message="private"),
        event(stage="read", cause="object", code="ok"),
    ]:
        assert pool.clean_batch(bad, NOW) is None
    data = {}
    for batch in [
        event(),
        event(2, stage="command_send", cause="type_error"),
        event(2, stage="command_send", cause="type_error"),
        event(3, stage="command_send", cause="type_error"),
        event(4, stage="command_send", cause="object"),
        event(5, stage="command_reply", cause="object"),
        event(6, code="ok"),
    ]:
        assert pool.clean_batch(batch, NOW) == batch
        data = pool.merge_batch(data, batch, NOW)
    report = pool.summary(data, NOW)
    assert {(g.get("stage"), g.get("cause"), g["count"]) for g in report["groups"]} == {
        (None, None, 2),
        ("command_send", "type_error", 4),
        ("command_send", "object", 2),
        ("command_reply", "object", 2),
    }
    assert all(g["priority"] == 1 and g["last_ok"] == NOW for g in report["groups"])
    assert report["activity"][0]["attempts"] == 12


def test_device_events_have_closed_codes_and_never_derive_no_input_from_elapsed_time():
    for name in (
        "wake_activation_needed wake_denied wake_lost wake_unavailable resume_no_input "
        "dim_unconfirmed dim_restore_failed dim_unavailable "
        "volume_unconfirmed volume_restore_failed volume_unavailable"
    ).split():
        code = pool.DEVICE_EVENTS[name]
        assert pool.clean_batch(event(action=name, code=code), NOW)
        assert pool.clean_batch(event(action=name, code="recovered"), NOW)
        assert not pool.clean_batch(event(action=name, code="ok"), NOW)
    assert not pool.clean_batch(event(action="private", code="unavailable"), NOW)
    data = pool.merge_batch({}, event(action="wake_lost", code="unavailable"), NOW)
    assert [g["action"] for g in pool.summary(data, NOW + 3600)["groups"]] == ["wake_lost"]
