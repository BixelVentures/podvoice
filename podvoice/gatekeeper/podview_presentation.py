"""The closed PodView presentation families and their validators.

The answer-card summarizer (podview_enrichment.AnswerCardSummarizer) is the only AI that
proposes a card; everything here only validates and shapes its proposal. No provider,
model, network, quota, device action or audio operation lives here.
"""

from __future__ import annotations

import copy
import re
from typing import Any

from .podview_board import FAMILY, valid_board

FAMILIES = frozenset(
    {
        "concise",
        "comparison",
        "choices",
        "chart",
        "steps",
        "checklist",
        "fact-card",
        "sourced-image",
        "answer-timeline",
        "simple-diagram",
        "sport-result",
        "key-points",
        # The new answers (podview_board.py), while they are switched on.
        FAMILY,
    }
)


class InvalidPresentationField(ValueError):
    """Which field broke which rule. Carries names only, never the value itself."""

    def __init__(self, field: str, rule: str) -> None:
        super().__init__(f"invalid presentation {field}: {rule}")
        self.field, self.rule = field, rule


def _object(value: Any, fields: set[str], field: str = "object") -> dict:
    if not isinstance(value, dict) or set(value) != fields:
        raise InvalidPresentationField(field, "shape")
    return value


def _text_rule(value: Any, maximum: int) -> str | None:
    if not isinstance(value, str):
        return "type"
    if not value.strip():
        return "empty"
    if len(value) > maximum:
        return "too_long"
    if re.search(r"https?://|<[/!a-zA-Z]", value):
        return "markup"
    return None


def _text(value: Any, maximum: int = 240, field: str = "text") -> str:
    rule = _text_rule(value, maximum)
    if rule is not None:
        raise InvalidPresentationField(field, rule)
    return value


def _rows(value: Any, maximum: int = 8, field: str = "rows") -> list:
    if not isinstance(value, list) or not 1 <= len(value) <= maximum:
        raise InvalidPresentationField(field, "count")
    return value


def validate_interaction(value: object) -> dict:
    """Optional read-only illustration. Only data crosses the boundary, never UI or actions."""
    if type(value) is not dict:
        raise InvalidPresentationField("interaction", "shape")

    def number(n: Any, maximum: float, *, positive: bool = False) -> None:
        if type(n) not in (int, float) or not 0 <= n <= maximum or (positive and n == 0):
            raise InvalidPresentationField("interaction", "range")

    def label(text: object, limit: int = 40) -> str:
        name = _text(text, limit, "interaction.label")
        if re.search(r"[\x00-\x1f\x7f<>]|://", name):
            raise InvalidPresentationField("interaction.label", "markup")
        return name.strip().lower()

    kind = value.get("kind")
    if kind == "orbit":
        _object(value, {"kind", "gravity"})
        if type(value["gravity"]) is not bool:
            raise InvalidPresentationField("interaction.gravity", "type")
    elif kind == "clock":
        _object(value, {"kind", "hour", "minute"})
        for key, limit in (("hour", 23), ("minute", 59)):
            if type(value[key]) is not int or not 0 <= value[key] <= limit:
                raise InvalidPresentationField("interaction.time", "range")
    elif kind == "breakdown":
        _object(value, {"kind", "unit", "total", "part", "label"})
        label(value["label"])
        label(value["unit"], 16)
        number(value["total"], 1e9, positive=True)
        number(value["part"], value["total"])
    elif kind in ("bars", "quantity"):
        bars = kind == "bars"
        _object(value, {"kind", "items", "unit" if bars else "portions"})
        if bars:
            label(value["unit"], 16)
        elif type(value["portions"]) is not int or not 1 <= value["portions"] <= 24:
            raise InvalidPresentationField("interaction.portions", "range")
        items = _rows(value["items"], 6, "interaction.items")
        if bars and len(items) < 2:
            raise InvalidPresentationField("interaction.items", "count")
        labels = set()
        for row in items:
            _object(row, {"label", "value"} if bars else {"label", "amount", "unit"})
            name = label(row["label"])
            if name in labels:
                raise InvalidPresentationField("interaction.label", "duplicate")
            labels.add(name)
            if bars:
                number(row["value"], 1e9)
            else:
                number(row["amount"], 1e6, positive=True)
                label(row["unit"], 16)
    else:
        raise InvalidPresentationField("interaction.kind", "unknown")
    return copy.deepcopy(value)


def owned_image_sources() -> dict:
    """Only a real pinned app illustration; absent/mutated artifact is unavailable."""
    import hashlib
    from pathlib import Path

    asset = Path(__file__).parent / "presentation_assets/bicycle-drivetrain-illustration.webp"
    try:
        if (
            hashlib.sha256(asset.read_bytes()).hexdigest()
            != "6696fc1ef1ad1a2829efb4b1d6168ddac7f15b804d50aae9c9bf2ea1365de534"
        ):
            return {}
    except OSError:
        return {}
    return {
        "bicycle_drivetrain": {
            "url": "assets/bicycle-drivetrain-illustration.webp",
            "alt": "AI-illustration af cyklens baghjul, kæde og pedaler, set fra siden.",
            "caption": "AI-genereret illustration · principskitse, ikke en teknisk tegning.",
            "credit": "PodView · AI-genereret eksempel",
            "kind": "illustration",
        }
    }


def board_content(presentation: dict, receipt_id: str, *, source_label: str) -> dict:
    """The board the wall gets: identity and source are assigned here, never by the model."""
    if presentation.get("origin") != "ai_explanation" or presentation.get("sourceCalls") != []:
        raise InvalidPresentationField("origin", "not_explanation")
    if presentation.get("family") != FAMILY or not valid_board(presentation["content"]):
        raise InvalidPresentationField("content", "not_a_board")
    return {
        "summary": _text(presentation["summary"], 600, "summary"),
        "sources": [
            {
                "id": "source:" + receipt_id,
                "kind": "owner_receipt",
                "receiptId": receipt_id,
                "label": source_label,
                "scope": "conversation_answer",
            }
        ],
        **copy.deepcopy(presentation["content"]),
    }


def explanation_content(
    presentation: dict,
    receipt_id: str,
    *,
    owned_images: dict | None = None,
    source_label: str = "AI-forklaring fra PodVoice",
) -> dict:
    """Assign all identifiers and sources here; generated content has no tool badge."""
    if presentation.get("origin") != "ai_explanation" or presentation.get("sourceCalls") != []:
        raise InvalidPresentationField("origin", "not_explanation")
    family, raw = presentation["family"], presentation["content"]
    if family in {"fact-card", "chart"}:
        raise InvalidPresentationField("family", "needs_owner_source")
    source = "source:" + receipt_id
    content: dict = {
        "summary": _text(presentation["summary"], 600, "summary"),
        "sources": [
            {
                "id": source,
                "kind": "owner_receipt",
                "receiptId": receipt_id,
                "label": source_label,
                "scope": "conversation_answer",
            }
        ],
    }

    def row_id(index: int) -> str:
        return f"presentation:{receipt_id}:{index}"

    if family == "concise":
        # Semantic intent comes from the existing conversation model, never a
        # local phrase/length heuristic. Do not admit an unqualified text echo.
        if isinstance(raw, dict) and "interaction" in raw:
            _object(raw, {"visualValue", "interaction"})
            content["interaction"] = validate_interaction(raw["interaction"])
        else:
            _object(raw, {"visualValue"})
        if raw["visualValue"] != "reference":
            raise ValueError("concise requires explicit useful reference value")
    elif family == "sport-result":
        _object(raw, {"match", "scorers"}, "content")
        match = raw["match"]
        if (
            not isinstance(match, dict)
            or not {"home", "away", "date"} <= set(match)
            or set(match) - {"home", "away", "homeScore", "awayScore", "date", "competition"}
        ):
            raise InvalidPresentationField("match", "shape")
        scores = [match.get("homeScore"), match.get("awayScore")]
        if any(v is not None and (type(v) is not int or not 0 <= v <= 999) for v in scores):
            raise InvalidPresentationField("match.score", "range")
        if (scores[0] is None) != (scores[1] is None):
            raise InvalidPresentationField("match.score", "pair")
        content["match"] = {
            "home": _text(match["home"], 80, "match.home"),
            "away": _text(match["away"], 80, "match.away"),
            "homeScore": scores[0],
            "awayScore": scores[1],
            "date": _text(match["date"], 80, "match.date"),
            "competition": _text(match["competition"], 80, "match.competition")
            if match.get("competition") is not None
            else None,
        }
        scorers = raw["scorers"]
        if not isinstance(scorers, list) or len(scorers) > 12:
            raise InvalidPresentationField("scorers", "count")
        rows = []
        for i, row in enumerate(scorers):
            if not isinstance(row, dict) or set(row) - {"team", "name", "minute"}:
                raise InvalidPresentationField("scorers.row", "shape")
            if row.get("team") not in {"home", "away"}:
                raise InvalidPresentationField("scorers.team", "enum")
            minute = row.get("minute")
            rows.append(
                {
                    "id": row_id(i),
                    "team": row["team"],
                    "name": _text(row.get("name"), 80, "scorers.name"),
                    "minute": _text(minute, 24, "scorers.minute") if minute is not None else None,
                    "sourceId": source,
                }
            )
        content["scorers"] = rows
    elif family == "key-points":
        _object(raw, {"points"}, "content")
        content["points"] = [
            {"id": row_id(i), "text": _text(value, 240, "points"), "sourceId": source}
            for i, value in enumerate(_rows(raw["points"], 4, "points"))
        ]
    elif family == "comparison":
        _object(raw, {"columns", "items"})
        columns = [_text(label, 80) for label in _rows(raw["columns"], 3)]
        items: list[dict] = []
        for i, row in enumerate(_rows(raw["items"], 6)):
            _object(row, {"label", "values"})
            if not isinstance(row["values"], list) or len(row["values"]) != len(columns):
                raise ValueError("inconsistent comparison")
            items.append(
                {
                    "id": row_id(i),
                    "label": _text(row["label"], 80),
                    "values": [_text(v, 80) for v in row["values"]],
                    "sourceId": source,
                }
            )
        content.update(
            columns=[{"id": f"column:{i}", "label": label} for i, label in enumerate(columns)],
            items=items,
        )
    elif family in {"choices", "checklist"}:
        _object(raw, {"items"})
        items = []
        for i, row in enumerate(_rows(raw["items"], 6 if family == "choices" else 8)):
            _object(row, {"label", "detail"} if family == "choices" else {"label"})
            items.append(
                {
                    "id": row_id(i),
                    "label": _text(row["label"], 80 if family == "choices" else 120),
                    "sourceId": source,
                    **(
                        {"detail": _text(row["detail"], 200)}
                        if family == "choices"
                        else {"checked": False}
                    ),
                }
            )
        content["items"] = items
    elif family == "steps":
        _object(raw, {"steps"})
        content["steps"] = [
            {"id": row_id(i), "text": _text(value, 300), "sourceId": source}
            for i, value in enumerate(_rows(raw["steps"]))
        ]
    elif family == "answer-timeline":
        _object(raw, {"events"})
        events = []
        for i, row in enumerate(_rows(raw["events"])):
            _object(row, {"time", "label", "detail"})
            events.append(
                {
                    "id": row_id(i),
                    "time": _text(row["time"], 80),
                    "label": _text(row["label"], 120),
                    "detail": _text(row["detail"], 240),
                    "status": "planned",
                    "sourceId": source,
                }
            )
        content["events"] = events
    elif family == "simple-diagram":
        _object(
            raw,
            {"nodes", "ownedImage"} if isinstance(raw, dict) and "ownedImage" in raw else {"nodes"},
        )
        nodes = []
        for i, row in enumerate(_rows(raw["nodes"], 5)):
            _object(row, {"label", "detail"})
            nodes.append(
                {
                    "id": row_id(i),
                    "label": _text(row["label"], 80),
                    "detail": _text(row["detail"], 200),
                    "sourceId": source,
                }
            )
        content["nodes"] = nodes
        if "ownedImage" in raw:
            image = (owned_images or {}).get(raw["ownedImage"])
            if not isinstance(image, dict):
                raise ValueError("unadmitted diagram illustration")
            content["illustration"] = {**copy.deepcopy(image), "sourceId": source}
    elif family == "sourced-image":
        _object(raw, {"ownedImage"})
        image = (owned_images or {}).get(raw["ownedImage"])
        if not isinstance(image, dict):
            raise ValueError("unadmitted image")
        content["image"] = {**copy.deepcopy(image), "sourceId": source}
    else:
        raise ValueError("unsupported presentation")
    return content


def same_task(left: tuple, right: tuple) -> bool:
    """Only response/turn IDs may differ inside one explicit delegation task."""
    return (
        len(left) == len(right) == 7
        and left[0] is right[0]
        and left[1:3] == right[1:3]
        and left[4:] == right[4:]
    )


def bicycle_context(text: object) -> bool:
    """Narrow current user input only; model presentation text is not evidence."""
    if not isinstance(text, str) or not 1 <= len(text) <= 1200:
        return False
    folded = text.casefold()
    bicycle = re.search(r"\b(?:cyk(?:el|l)\w*|bicycl\w*|bike\w*)\b", folded)
    drivetrain = re.search(
        r"\b(?:kæde\w*|pedal\w*|drivlinje\w*|baghjul\w*|gear\w*|chain\w*|drivetrain\w*|rear wheel)\b",
        folded,
    )
    return bool(bicycle and drivetrain)
