"""Aggregate closed, anonymous wall measurements. No messages, stack traces or identities."""

from __future__ import annotations

import re
from typing import Any

DAY = 86400
INTERVAL = 900
RETENTION = 14 * DAY
MAX_BUCKETS = 1400
MAX_RECEIPTS = 2500
SCREENS = frozenset(
    (
        "home music find radio lights weather timers robot vehicle answers tasks recipes recipe house "
        "rest queue other"
    ).split()
)
DEVICE_EVENTS = {
    "wake_activation_needed": "blocked",
    "wake_denied": "policy",
    "wake_lost": "unavailable",
    "wake_unavailable": "unavailable",
    "resume_no_input": "blocked",
    "dim_unconfirmed": "unconfirmed",
    "dim_restore_failed": "unconfirmed",
    "dim_unavailable": "unavailable",
    "volume_unconfirmed": "unconfirmed",
    "volume_restore_failed": "unconfirmed",
    "volume_unavailable": "unavailable",
}
ACTIONS = frozenset(DEVICE_EVENTS) | frozenset(
    (
        "card_received card_rendered card_display recipe_add recipe_duplicate "
        "read wall radio_read speaker_rooms "
        "start move play skip skip_next skip_previous volume mute seek "
        "queue_jump queue_add light timer robot vehicle task_read "
        "vehicle_status vehicle_history vehicle_prepare vehicle_climate_on vehicle_climate_off "
        "vehicle_temperature vehicle_defrost_on vehicle_defrost_off vehicle_driver_seat "
        "vehicle_passenger_seat vehicle_lock vehicle_unlock vehicle_trunk "
        "task_write command radio search picks library queue_read weather photos recipes answers talk link "
        "tap page navigation ro_open ro_close scroll press render speaker resume_frame "
        "ipad_return ipad_touch ipad_pointer ipad_click ipad_host_pointer"
    ).split()
)
STAGES = frozenset(
    "command_check command_send command_reply command_confirm read read_reply read_page render".split()
)
CAUSES = frozenset(
    (
        "type_error syntax_error range_error reference_error network abort timeout validation "
        "permission ha_service ha_other exception object text number empty other unobserved offline service "
        "not_recipe incomplete ambiguous unreadable unsafe_url blocked not_found paywall unavailable interrupted "
        "card_absent page_hidden dialog_open pointer_down recent_input"
    ).split()
)
UNKNOWN_EFFECTS = frozenset(
    (
        "unknown unknown_service unknown_low_soc unknown_no_response unknown_wake_failed unknown_vehicle_offline "
        "unknown_rate_limited unknown_policy"
    ).split()
)
CODES = UNKNOWN_EFFECTS | frozenset(
    (
        "ok unconfirmed rejected not_sent timeout unreadable offline unavailable conflict login "
        "rate_limited policy error unhandledrejection boundary remount load slow stall recovered blocked"
    ).split()
)
# Only paths with a terminal outcome for every measured attempt have a denominator.
MEASURED = frozenset(
    (
        "start move play skip skip_next skip_previous volume mute seek "
        "queue_jump queue_add light task_write command radio talk "
        "navigation ro_open ro_close scroll press voice_music_start recipe_add recipe_duplicate"
    ).split()
)


# Return signals and received-card counters have no duration. The add-on's
# voice_music_start counters have no client timings either.
TIMED = (MEASURED - {"voice_music_start"}) | {"task_read", "resume_frame", "card_rendered"}


def _integer(n: Any, low: int, high: int) -> bool:
    return type(n) is int and low <= n <= high


def clean_batch(msg: Any, now_s: int) -> dict | None:
    if not isinstance(msg, dict) or msg.keys() != {"batch", "at", "bundle", "rows"}:
        return None
    for key, size in (("batch", 32), ("bundle", 12)):
        if not isinstance(msg[key], str) or not re.fullmatch(rf"[a-f0-9]{{{size}}}", msg[key]):
            return None
    if not _integer(msg["at"], now_s - DAY, now_s + 120):
        return None
    rows = msg["rows"]
    if not isinstance(rows, list) or not 1 <= len(rows) <= 32:
        return None
    required = {"screen", "action", "code", "count", "max_ms"}
    for row in rows:
        if not isinstance(row, dict) or row.keys() not in (required, required | {"stage", "cause"}):
            return None
        for key, allowed in (("screen", SCREENS), ("action", ACTIONS), ("code", CODES)):
            if not isinstance(row[key], str) or row[key] not in allowed:
                return None
        event_code = DEVICE_EVENTS.get(row["action"])
        if event_code and row["code"] not in (event_code, "recovered"):
            return None
        if "stage" in row:
            if row["code"] in {"ok", "recovered"}:
                return None
            for key, allowed in (("stage", STAGES), ("cause", CAUSES)):
                if not isinstance(row[key], str) or row[key] not in allowed:
                    return None
        if not _integer(row["count"], 1, 10000) or not _integer(row["max_ms"], 0, 3600000):
            return None
    return msg


def _fingerprint(row: dict) -> tuple[str, ...]:
    key = row["bundle"], row["screen"], row["action"], row["code"]
    return (*key, row["stage"], row["cause"]) if "stage" in row else key


def _combine(old: dict | None, row: dict) -> dict:
    if not old:
        return row.copy()
    return old | {
        "first": min(old["first"], row["first"]),
        "last": max(old["last"], row["last"]),
        "max_ms": max(old["max_ms"], row["max_ms"]),
        "count": old["count"] + row["count"],
    }


def prune(data: dict, now_s: int) -> dict:
    if not data:
        return {}
    return {
        "receipts": {
            key: t for key, t in data.get("receipts", {}).items() if t >= now_s - DAY - 120
        },
        "buckets": {
            k: r for k, r in data.get("buckets", {}).items() if r["first"] > now_s - RETENTION
        },
        "trimmed": data.get("trimmed", 0),
    }


def merge_batch(data: dict, batch: dict, now_s: int) -> dict:
    """Copy on write. A timed-out save may have succeeded, so a retry keeps the same receipt."""
    clean = prune(data, now_s)
    recent = clean.get("receipts", {})
    if batch["batch"] in recent:
        return clean
    recent[batch["batch"]] = now_s
    at = min(batch["at"], now_s)
    rows = clean.get("buckets", {})
    for item in batch["rows"]:
        row = item | {"bundle": batch["bundle"], "first": at, "last": at}
        key = ":".join((*_fingerprint(row), str(at // DAY)))
        merged = _combine(rows.get(key), row)
        # Sparse quarter-hours, limited to each UTC day. No per-event timestamps.
        slot = str(at // INTERVAL)
        slots = merged.get("slots", {})
        merged["slots"] = slots | {slot: slots.get(slot, 0) + row["count"]}
        # A UTC-day maximum cannot answer a rolling 24-hour query. Keep only
        # the count and peak of timed successes in each completed or open slot.
        if row["code"] == "ok" and row["action"] in TIMED:
            timings = merged.get("ok_timings", {})
            count, peak = timings.get(slot, (0, 0))
            merged["ok_timings"] = timings | {
                slot: [count + row["count"], max(peak, row["max_ms"])]
            }
        rows[key] = merged
    trimmed = data.get("trimmed", 0)
    if len(recent) > MAX_RECEIPTS:
        trimmed = now_s
    if len(rows) > MAX_BUCKETS:
        trimmed = now_s
        rows = dict(sorted(rows.items(), key=lambda pair: pair[1]["last"])[-MAX_BUCKETS:])
    return {
        "receipts": dict(list(recent.items())[-MAX_RECEIPTS:]),
        "buckets": rows,
        "trimmed": trimmed,
    }


def _priority(code: str) -> int:
    if code in UNKNOWN_EFFECTS or code in {"stall", "blocked", "boundary", "login", "unconfirmed"}:
        return 1
    return 3 if code in {"slow", "conflict", "rate_limited", "policy"} else 2


def summary(data: dict, now_s: int) -> dict:
    """Only observed signals. A later success is evidence of use, not proof of a fix."""
    counts: dict[tuple, dict] = {}
    totals: dict[tuple, dict] = {}
    recent: dict[tuple, int] = {}
    since = now_s // INTERVAL * INTERVAL - DAY
    for row in data.get("buckets", {}).values():
        if row["first"] <= now_s - RETENTION:
            continue
        key = _fingerprint(row)
        slots = row["slots"]
        n = sum(v for k, v in slots.items() if since <= int(k) * INTERVAL < since + DAY)
        recent[key] = recent.get(key, 0) + n
        counts[key] = _combine(
            counts.get(key), {k: v for k, v in row.items() if k not in {"slots", "ok_timings"}}
        )
        scope = key[:3]
        info = totals.setdefault(
            scope,
            {
                "bundle": scope[0],
                "screen": scope[1],
                "action": scope[2],
                "attempts": 0 if row["action"] in MEASURED else None,
                "attempts_24h": 0 if row["action"] in MEASURED else None,
                "ok_24h": 0,
                "ok_timed_24h": 0,
                "ok_max_ms_24h": None,
                "recovered_24h": 0,
                "ok": 0,
                "recovered": 0,
                "last": 0,
            },
        )
        info["last"] = max(info["last"], row["last"])
        code = row["code"]
        if code in {"ok", "recovered"}:
            if code == "ok":
                info["last_ok"] = max(info.get("last_ok", 0), row["last"])
                # Older batches contribute to ok_24h only. Distinguish a real
                # zero from missing data even when old and new slots overlap.
                for slot, (count, peak) in row.get("ok_timings", {}).items():
                    if since <= int(slot) * INTERVAL < since + DAY:
                        info["ok_timed_24h"] += count
                        info["ok_max_ms_24h"] = max(info["ok_max_ms_24h"] or 0, peak)
            info[code] += row["count"]
            info[code + "_24h"] += n
        if info["attempts"] is not None and code != "recovered":
            info["attempts"] += row["count"]
            info["attempts_24h"] += n
    groups = []
    stages = []
    for key, row in counts.items():
        if row["bundle"].startswith("podvoice-"):
            stages.append(row | {"count_24h": recent[key]})
        if row["code"] in {"ok", "recovered"}:
            continue
        info = totals[key[:3]]
        groups.append(
            row
            | {
                "priority": _priority(row["code"]),
                "count_24h": recent[key],
                "attempts_24h": info["attempts_24h"],
                "attempts": info["attempts"],
                "recovered": info["recovered"],
                "last_ok": info.get("last_ok"),
            }
        )
    groups.sort(key=lambda g: (g["priority"], -g["count"], -g["last"]))
    return {
        "at": now_s,
        "days": 14,
        "window_24h_end_exclusive": since + DAY,
        "groups": groups,
        "activity": list(totals.values()),
        "voice_stages": stages,
        "limited": bool(data.get("trimmed") and data["trimmed"] > now_s - RETENTION),
    }


# Only the trusted loopback read can add these actions. A panel cannot forge an
# add-on failure, and no free-form field from the add-on can reach the report.
VOICE_ACTIONS = {
    "voice_music_start",
    "voice_tool",
    "voice_duck",
    "card_publish",
    "card_archive",
    "card_revoked",
    "card_skip",
}
VOICE_CODES = {
    "ok",
    "recovered",
    "unavailable",
    "unknown",
    "rejected",
    "unconfirmed",
    "timeout",
    "blocked",
    "error",
    "not_sent",
    "policy",
}
VOICE_STAGES = set(
    "target permission busy search setup execute stale release restore engage dispatch other".split()
)
VOICE_CAUSES = set(
    (
        "music_unavailable target_not_granted music_busy target_unavailable stale no_results "
        "native_start_unavailable native_account_claim_required native_account_unproven "
        "owner_replaced stale_observation awaiting_observation authentication_required forbidden "
        "rate_limited unsupported_action malformed_response unavailable rejected outcome_unknown accepted "
        "error timeout music_start start_refused start_unknown attention privacy stop other no_summarizer "
        "no_loop data_answer superseded no_card stale_turn ungrounded image_context invalid room_limit "
        "panel_cancelled revoked not_saved bad_args stale_schema unknown_room approval_denied "
        "unknown_outcome not_ready owner_mismatch"
    ).split()
)


def with_voice(data: dict, now: int, voice: Any) -> dict:
    """Join by source on read only. A second review never increments the stored totals."""
    if not isinstance(voice, dict) or set(voice) != {"rows", "limited"}:
        return summary(data, now) | {"voice_status": "unavailable"}
    if (
        type(voice["limited"]) is not bool
        or not isinstance(voice["rows"], list)
        or len(voice["rows"]) > 8192
    ):
        return summary(data, now) | {"voice_status": "unavailable"}
    buckets = dict(data.get("buckets", {}))
    for index, row in enumerate(voice["rows"]):
        if not isinstance(row, (tuple, list)) or len(row) != 9:
            return summary(data, now) | {"voice_status": "unavailable"}
        slot, version, action, code, stage, cause, n, first, last = row
        if not (
            all(isinstance(s, str) for s in (version, action, code, stage, cause))
            and re.fullmatch(r"[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}", version)
            and action in VOICE_ACTIONS
            and code in VOICE_CODES
            and stage in VOICE_STAGES
            and cause in VOICE_CAUSES
            and _integer(n, 1, 1000000000)
            and _integer(first, 1, now + 120)
            and _integer(last, first, now + 120)
            and type(slot) is int
            and first // INTERVAL == last // INTERVAL == slot
        ):
            return summary(data, now) | {"voice_status": "unavailable"}
        buckets[index] = {
            "bundle": f"podvoice-{version}",
            "screen": "answers"
            if action.startswith("card_")
            else "music"
            if action != "voice_tool"
            else "other",
            "action": action,
            "code": code,
            "stage": stage,
            "cause": cause,
            "count": n,
            "first": first,
            "last": last,
            "slots": {str(slot): n},
            "max_ms": 0,
        }
    result = summary(data | {"buckets": buckets}, now)
    result["voice_status"] = "partial" if voice["limited"] else "ok"
    result["limited"] |= voice["limited"]
    return result
