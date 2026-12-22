"""Bounded data selection, never interpretation of a user's words or intent."""

from __future__ import annotations

import json
from typing import Any

MAX_TOOL_RESULT_BYTES = 2_048
MAX_PLAYBACK_TARGET_RESULT_BYTES = 4_096


def tool_result_limit(name: str) -> int:
    """Only the complete playback catalog gets a measured read-specific allowance."""
    return (
        MAX_PLAYBACK_TARGET_RESULT_BYTES
        if name == "podconnect_get_targets"
        else MAX_TOOL_RESULT_BYTES
    )


DEFAULT_DATA_LIMIT = 5


def tool_result_json(response: object) -> str:
    """The exact tool-output encoding sent to the provider (not schema encoding)."""
    return (
        response
        if isinstance(response, str)
        else json.dumps(response, ensure_ascii=False, separators=(",", ":"))
    )


def tool_result_size(response: object) -> int:
    return len(tool_result_json(response).encode("utf-8"))


def data_limit(args: dict) -> int:
    """Validate even direct router calls; bool/float are not integer limits."""
    limit = args.get("limit", DEFAULT_DATA_LIMIT)
    if set(args) - {"limit"} or type(limit) is not int or not 1 <= limit <= 50:
        raise ValueError("limit must be an integer from 1 to 50; no other filters are supported")
    return limit


def select_track_result(data: object, limit: int) -> dict:
    """Keep whole source rows in source order, with explicit *sample* coverage.

    No sorting, deduplication, date filtering or inferred library totals. Unknown
    fields remain intact; malformed rows fail instead of being silently skipped.
    """
    if not isinstance(data, dict):
        return _invalid_tracks()
    if data.get("ok") is False or data.get("success") is False or data.get("error"):
        return {"ok": False, "error_kind": "source_error", "data": data}
    if not isinstance(data.get("tracks"), list):
        return _invalid_tracks()
    tracks = data["tracks"]
    if any(
        not isinstance(row, dict)
        or any(
            not isinstance(row.get(key), str) or not row[key].strip()
            for key in ("name", "artist", "uri")
        )
        for row in tracks
    ):
        return _invalid_tracks()
    selected = tracks[:limit]
    selection = {
        "requested_limit": limit,
        "source_sample_count": len(tracks),
        "returned_count": len(selected),
        "more_in_sample": len(tracks) > len(selected),
        "size_limited": False,
        "coverage": "Source sample only; not a complete library or timestamped play history.",
    }
    result = {"ok": True, "data": {**data, "tracks": selected}, "selection": selection}
    if not tracks:
        result["empty"] = True
    while tool_result_size(result) > MAX_TOOL_RESULT_BYTES and selected:
        selected.pop()
        selection.update(returned_count=len(selected), more_in_sample=True, size_limited=True)
    if (tracks and not selected) or tool_result_size(result) > MAX_TOOL_RESULT_BYTES:
        return {
            "ok": False,
            "error_kind": "result_too_large",
            "error": "No complete requested record fits within the result limit.",
        }
    return result


def _invalid_tracks() -> dict:
    return {
        "ok": False,
        "error_kind": "invalid_result",
        "error": "The source did not return a valid track list; this is not an empty library.",
    }


def bounded_tool_output(response: object, *, max_bytes: int = MAX_TOOL_RESULT_BYTES) -> str:
    """Bound provider context while preserving truthful mutation acknowledgements."""
    output = tool_result_json(response)
    if len(output.encode("utf-8")) <= max_bytes:
        return output
    if isinstance(response, dict):
        summary = response.get("summary")
        if response.get("ok") is True:
            bounded = {
                "ok": True,
                "summary": (
                    summary.strip()[:500]
                    if isinstance(summary, str) and summary.strip()
                    else "Værktøjet gennemførte forespørgslen, men detaljerne var for store."
                ),
                "data": {"truncated": True},
                "result_truncated": True,
            }
        else:
            bounded = {
                "ok": False,
                "error_kind": "result_too_large",
                "error": "Værktøjsresultatet var for stort til en sikker stemmerespons.",
            }
    else:
        bounded = {
            "ok": False,
            "error_kind": "result_too_large",
            "error": "Værktøjsresultatet var for stort til en sikker stemmerespons.",
        }
    output = tool_result_json(bounded)
    # A character cap is not a UTF-8 byte cap (e.g. emoji in a source summary).
    # Only the already-lossy fallback summary is shortened, never result fields.
    fallback_summary = bounded.get("summary")
    while (
        len(output.encode("utf-8")) > MAX_TOOL_RESULT_BYTES
        and isinstance(fallback_summary, str)
        and fallback_summary
    ):
        fallback_summary = fallback_summary[:-1]
        bounded["summary"] = fallback_summary
        output = tool_result_json(bounded)
    return output


def refused(kind: str, text: str, **extra: Any) -> dict:
    """An honest no: nothing was done, and the same call is not made again."""
    return {"ok": False, "error_kind": kind, "error": text, "retry_allowed": False, **extra}


def missed(kind: str, text: str, key: str, rows: list) -> dict:
    """Nothing carries the spoken words; the rows are what there is, and one of them may be chosen.

    The words were heard, not spelled (»skraldespanden« for »Skrald ud«), so a sure match in the
    rows allows one new try, which the prompt otherwise forbids after an error.
    """
    if not rows:
        return refused(kind, text, **{key: []})
    text += " Er én af dem helt sikkert den, så prøv igen med den; ellers spørg."
    base = refused(kind, text, retry_allowed=True)
    return {k: v for k, v in fitted(base, key, rows, 0, "more_from").items() if k != "more_from"}


def fitted(base: dict, key: str, values: list, start: int, more: str) -> dict:
    """As many whole values as one result holds, and where the rest begins."""
    kept: list = []
    for value in values[start:]:
        rest = start + len(kept) + 1
        trial = {**base, key: [*kept, value], more: rest}
        if kept and tool_result_size({"ok": True, "data": trial}) > MAX_TOOL_RESULT_BYTES - 100:
            return {**base, key: kept, more: start + len(kept)}
        kept.append(value)
    return {**base, key: kept}
