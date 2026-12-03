"""The wall's flight recorder: what a stall report may carry into HA's log."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


def _module():
    spec = importlib.util.spec_from_file_location(
        "panel_stall_report", ROOT / "custom_components/podvoice/panel_stall_report.py"
    )
    module = importlib.util.module_from_spec(spec)
    assert spec.loader
    spec.loader.exec_module(module)
    return module


def test_a_report_keeps_known_fields_only_and_clips_them():
    clean = _module().clean_report
    report = clean(
        {
            "kind": "stall",
            "gapMs": 5200.7,
            "token": "never-kept",
            "crumb": {
                "screen": "x" * 99,
                "rest": True,
                "dom": 2400,
                "tap": "Pause",
                "entity": "media_player.a",
            },
        }
    )
    assert report == {
        "kind": "stall",
        "gapMs": 5200,
        "crumb": {"screen": "x" * 32, "rest": True, "dom": 2400, "tap": "Pause"},
    }


def test_a_report_keeps_what_held_memory_and_the_frame_wait():
    counts = {
        "imgSrc": 3,
        "canvases": 3,
        "canvasKpx": 46,
        "anims": 4,
        "storageKb": 78,
        "frameWaitMs": 6000,
    }
    report = _module().clean_report(
        {"kind": "died", "ageMs": 9000, "crumb": {**counts, "src": "x"}}
    )
    assert report == {"kind": "died", "ageMs": 9000, "crumb": counts}


@pytest.mark.parametrize("data", [None, [], {"kind": "other"}, {"gapMs": 1}])
def test_anything_else_is_refused(data):
    assert _module().clean_report(data) is None


def test_a_reload_says_why_and_the_crumb_keeps_touches_and_ha_s_page():
    seen = {
        "taps": 0,
        "hostTaps": 3,
        "shownAgoS": 26,
        "topUpS": 31,
        "topNav": "reload",
        "nested": False,
        "rebuilds": 0,
    }
    report = _module().clean_report(
        {"kind": "reloaded", "ageMs": 4000, "why": "upkeep-daily" + "x" * 40, "crumb": seen}
    )
    assert report == {
        "kind": "reloaded",
        "ageMs": 4000,
        "why": ("upkeep-daily" + "x" * 40)[:32],
        "crumb": seen,
    }
