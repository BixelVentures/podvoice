"""What a wall stall report may carry (panel_stall.py): known keys only, short strings and numbers. No HA imports,
so the unit tests load it as it is."""

from __future__ import annotations

from typing import Any

_KINDS = {"stall", "recovered", "died", "reloaded"}
_CRUMB = {
    "screen": 32,
    "rest": 8,
    "tap": 80,
    "tapAgoS": 12,
    "dom": 12,
    "imgs": 12,
    "connected": 8,
    "uptimeS": 12,
    "visible": 8,
    "bundle": 16,
    "wishes": 12,
    "heapMb": 12,
    "longTaskMs": 12,
    "imgSrc": 12,
    "canvases": 12,
    "canvasKpx": 12,
    "anims": 12,
    "storageKb": 12,
    "frameWaitMs": 12,
    # Touches on the panel and on HA's page around it, the last return to the front, HA's page (its age, how it was
    # opened, whether it sits in another page), the watchdog's rebuilds.
    "taps": 12,
    "hostTaps": 12,
    "shownAgoS": 12,
    "topUpS": 12,
    "topNav": 16,
    "nested": 8,
    "rebuilds": 12,
}


def clean_report(data: Any) -> dict | None:
    """The report as it may be logged: known keys only, short strings and numbers."""
    if not isinstance(data, dict) or data.get("kind") not in _KINDS:
        return None
    out: dict[str, Any] = {"kind": data["kind"]}
    for key in ("gapMs", "stalledMs", "ageMs"):
        value = data.get(key)
        if isinstance(value, (int, float)) and 0 <= value < 1e9:
            out[key] = int(value)
    # Why the page reloaded itself (podview/src/panel/reload.ts): a short word.
    why = data.get("why")
    if isinstance(why, str) and why:
        out["why"] = why[:32]
    crumb = data.get("crumb")
    if isinstance(crumb, dict):
        kept: dict[str, Any] = {}
        for key, limit in _CRUMB.items():
            value = crumb.get(key)
            if isinstance(value, bool) or (isinstance(value, (int, float)) and abs(value) < 1e12):
                kept[key] = value
            elif isinstance(value, str):
                kept[key] = value[:limit]
        out["crumb"] = kept
    return out
