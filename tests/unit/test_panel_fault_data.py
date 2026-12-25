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


def test_card_display_accepts_only_closed_obstacle_names():
    for cause in ("card_absent", "page_hidden", "dialog_open", "pointer_down", "recent_input"):
        assert pool.clean_batch(event(action="card_display", stage="render", cause=cause), NOW)
    assert (
        pool.clean_batch(event(action="card_display", stage="render", cause="private text"), NOW)
        is None
    )


def test_skip_direction_keeps_separate_attempts_and_legacy_counts():
    end = NOW // pool.INTERVAL * pool.INTERVAL
    data = {}
    for i, action in enumerate(("skip", "skip_next", "skip_previous")):
        batch = event(i, at=end - 1, action=action, code="ok", count=1, max_ms=200 + i)
        assert pool.clean_batch(batch, end)
        data = pool.merge_batch(data, batch, end)
    assert pool.clean_batch(event(action="skip_private"), NOW) is None
    activity = pool.summary(data, end)["activity"]
    assert {row["action"]: (row["attempts_24h"], row["ok_max_ms_24h"]) for row in activity} == {
        "skip": (1, 200),
        "skip_next": (1, 201),
        "skip_previous": (1, 202),
    }


def test_recipe_import_is_distinct_from_catalogue_reads_and_duplicate_receipts():
    end = NOW // pool.INTERVAL * pool.INTERVAL
    data = {}
    for i, row in enumerate(
        [
            {"code": "rejected", "stage": "command_reply", "cause": "not_recipe"},
            {"code": "unknown", "stage": "command_confirm", "cause": "unobserved"},
            {"code": "ok"},
            {"action": "recipe_duplicate", "code": "ok"},
        ]
    ):
        batch = event(i, at=end - 1, screen="recipes", count=1, **({"action": "recipe_add"} | row))
        assert pool.clean_batch(batch, end) == batch
        data = pool.merge_batch(data, batch, end)
        data = pool.merge_batch(data, batch, end)
    report = pool.summary(data, end)
    assert {(g["cause"], g["count_24h"], g["attempts_24h"]) for g in report["groups"]} == {
        ("not_recipe", 1, 3),
        ("unobserved", 1, 3),
    }
    assert {row["action"]: row["ok_24h"] for row in report["activity"]} == {
        "recipe_add": 1,
        "recipe_duplicate": 1,
    }
    assert (
        pool.clean_batch(
            event(action="recipe_add", stage="command_reply", cause="https://private"), end
        )
        is None
    )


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


def test_ok_duration_is_scoped_to_complete_quarters_and_one_action():
    end = NOW // pool.INTERVAL * pool.INTERVAL
    data = {}
    for i, (offset, ms) in enumerate(
        [(-86401, 9900), (-86400, 1500), (-31, 1800), (-30, 1200), (0, 9800)]
    ):
        batch = event(i, at=end + offset, action="talk", code="ok", count=2, max_ms=ms)
        if offset == -31:
            batch["rows"].extend(
                [
                    event(action="talk", code="timeout", max_ms=10000)["rows"][0],
                    event(action="talk", code="recovered", max_ms=2700)["rows"][0],
                    event(action="skip", code="ok", max_ms=221)["rows"][0],
                    event(action="start", code="ok", max_ms=2400)["rows"][0],
                    event(action="talk", code="ok", screen="home", max_ms=3090)["rows"][0],
                ]
            )
        data = pool.merge_batch(data, batch, end + offset)
        data = pool.merge_batch(data, batch, end + offset)
    report = pool.summary(data, end + 2)
    activity = {(row["screen"], row["action"]): row for row in report["activity"]}
    talk = activity["find", "talk"]
    assert talk["ok_24h"] == talk["ok_timed_24h"] == 6
    assert talk["ok_max_ms_24h"] == 1800
    assert activity["home", "talk"]["ok_max_ms_24h"] == 3090
    assert activity["find", "skip"]["ok_max_ms_24h"] == 221
    assert activity["find", "start"]["ok_max_ms_24h"] == 2400
    assert report["groups"][0]["max_ms"] == 10000
    assert "ok_timings" not in str(report)


def test_ok_duration_reports_coverage_during_upgrade_in_the_same_quarter():
    end = NOW // pool.INTERVAL * pool.INTERVAL
    data = pool.merge_batch({}, event(at=end - 3, code="ok", max_ms=5000), end)
    # Legacy data has a UTC-day maximum but no time for the individual quarter.
    next(iter(data["buckets"].values())).pop("ok_timings", None)
    old = pool.summary(data, end)["activity"][0]
    assert old["ok_24h"] == 2 and old["ok_timed_24h"] == 0
    assert old["ok_max_ms_24h"] is None
    batch = event(2, at=end - 1, code="ok", max_ms=0, count=1)
    upgraded = pool.merge_batch(data, batch, end)
    mixed = pool.summary(upgraded, end)["activity"][0]
    assert mixed["ok_24h"] == 3 and mixed["ok_timed_24h"] == 1
    assert mixed["ok_max_ms_24h"] == 0
    assert pool.summary(data, end)["activity"][0] == old


def test_ipad_return_signals_are_activity_only():
    actions = ["ipad_return", "ipad_touch", "ipad_pointer", "ipad_click", "ipad_host_pointer"]
    data = {}
    for number, action in enumerate(actions):
        batch = event(number, action=action, code="ok", max_ms=0)
        assert pool.clean_batch(batch, NOW) == batch
        data = pool.merge_batch(data, batch, NOW)
    report = pool.summary(data, NOW + pool.INTERVAL)
    assert not report["groups"]
    assert {row["action"] for row in report["activity"]} == set(actions)
    for row in report["activity"]:
        assert row["ok_24h"] == 2 and row["ok_timed_24h"] == 0
        assert row["ok_max_ms_24h"] is None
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
        "unknown_vehicle_offline",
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


def test_terminal_voice_failures_are_reported_separately_from_delivery(tmp_path, monkeypatch):
    from podvoice.gatekeeper import podview_voice_faults as voice

    monkeypatch.setattr(voice, "_path", tmp_path / "voice.db")
    monkeypatch.setattr(voice, "time", lambda: NOW)
    for _ in range(3):
        voice.record_voice_event(
            "voice_music_start", "unavailable", stage="setup", cause="unavailable"
        )
    voice.record_voice_event("card_publish", "ok", count=3)
    voice.record_voice_event("card_revoked", "blocked", count=3, cause="error")
    voice.record_voice_event("voice_duck", "unconfirmed", stage="restore", cause="start_unknown")
    voice.record_voice_event("voice_tool", "error", stage="dispatch", cause="My private song")
    voice.record_voice_event("card_skip", "ok", cause="no_card")
    assert voice._ACTIONS == pool.VOICE_ACTIONS
    assert voice._CODES == pool.VOICE_CODES
    assert voice._STAGES == pool.VOICE_STAGES
    assert voice._CAUSES == pool.VOICE_CAUSES
    raw = voice.read_voice_events()
    assert "private" not in str(raw) and "secret" not in str(raw)
    panel = {}
    for i, action in enumerate(("card_received", "card_rendered", "card_display")):
        batch = event(i, screen="answers", action=action, code="blocked" if i == 2 else "ok")
        assert pool.clean_batch(batch, NOW)
        panel = pool.merge_batch(panel, batch, NOW)
    for _ in range(2):
        report = pool.with_voice(panel, NOW + 1000, raw)
        assert report["voice_status"] == "ok"
        issues = {g["action"]: g for g in report["groups"]}
        assert issues.keys() == {
            "voice_music_start",
            "voice_duck",
            "card_revoked",
            "voice_tool",
            "card_display",
        }
        assert issues["voice_music_start"]["attempts_24h"] == 3
        assert issues["voice_music_start"]["stage"] == "setup"
        assert issues["voice_music_start"]["bundle"].startswith("podvoice-")
        assert issues["card_revoked"]["count_24h"] == 3
        assert issues["voice_tool"]["cause"] == "other"
        success = {a["action"]: a["ok"] for a in report["activity"]}
        assert (
            success["card_publish"] == 3
            and success["card_received"] == success["card_rendered"] == 2
        )
    assert pool.with_voice(panel, NOW, None)["voice_status"] == "unavailable"
    assert pool.with_voice(panel, NOW, {"rows": [["private"]]})["voice_status"] == "unavailable"
    monkeypatch.setattr(voice, "_limited", 0)
    voice.record_voice_event("secret", "error")
    incomplete = voice.read_voice_events()
    assert "secret" not in str(incomplete)
    assert pool.with_voice(panel, NOW, incomplete)["voice_status"] == "partial"
    monkeypatch.setattr(voice, "time", lambda: NOW + 15 * 86400)
    assert voice.read_voice_events()["rows"] == []


async def test_local_voice_read_denies_ingress_and_lan():
    from types import SimpleNamespace

    from podvoice.gatekeeper import podview

    for ip, headers in [
        ("172.30.32.2", {}),
        ("192.168.1.1", {}),
        ("127.0.0.1", {"X-Remote-User-Id": "id"}),
    ]:
        result = await podview._voice_faults(SimpleNamespace(remote=ip, headers=headers))
        assert result.status == 403


async def test_dispatch_counts_refused_music_once_only_and_never_its_query(
    tmp_path, monkeypatch, caplog
):
    from podvoice.gatekeeper import podview_voice_faults as voice
    from podvoice.gatekeeper.tools import ToolRouter

    monkeypatch.setattr(voice, "_path", tmp_path / "voice.db")
    router = ToolRouter(None)

    async def dispatch(name, args, **kwargs):
        if args["owner"]:
            voice.record_voice_event(
                "voice_music_start", "unavailable", stage="setup", cause="unavailable"
            )
            return {"ok": False, "error_kind": "music_unavailable", "error": "secret room"}
        return {"ok": False, "error_kind": "unknown_room", "error": "secret room"}

    monkeypatch.setattr(router, "_dispatch_locked", dispatch)
    for owner in (True, False):
        await router.dispatch("podview_play_music", {"query": "secret song", "owner": owner})
    rows = voice.read_voice_events()["rows"]
    assert {(r[2], r[4], r[5], r[6]) for r in rows} == {
        ("voice_music_start", "setup", "unavailable", 1),
        ("voice_music_start", "dispatch", "unknown_room", 1),
    }
    assert "secret" not in str(rows) and "secret" not in caplog.text


async def test_loopback_counts_survive_a_round_trip_and_reject_invalid_shapes(
    tmp_path, monkeypatch
):
    import json
    from types import SimpleNamespace

    from podvoice.gatekeeper import podview
    from podvoice.gatekeeper import podview_voice_faults as voice

    monkeypatch.setattr(voice, "_path", tmp_path / "voice.db")
    monkeypatch.setattr(voice, "time", lambda: NOW)
    voice.record_voice_event("voice_duck", "ok", stage="restore", cause="start_refused")
    request = SimpleNamespace(
        remote="127.0.0.1", headers={"X-PodVoice-Reader": "panel-fault-summary"}
    )
    response = await podview._voice_faults(request)
    assert response.status == 200 and response.headers["Cache-Control"] == "no-store"
    counters = json.loads(response.body)
    report = pool.with_voice({}, NOW, counters)
    assert report["groups"] == []
    assert report["voice_stages"][0]["cause"] == "start_refused"
    counters["rows"][0][5] = "private"
    report = pool.with_voice({}, NOW, counters)
    assert report["voice_status"] == "unavailable"
    assert "private" not in str(report)
