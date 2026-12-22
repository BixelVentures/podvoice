"""The twelve presentation families, published only by the answer card summarizer.

No provider calls: a fake card model stands in for gpt-6-luna.
"""

import asyncio
import copy

import pytest

from gatekeeper.podview_presentation import FAMILIES, explanation_content
from gatekeeper.podview_receipts import VisualReceiptOwner

CONTENTS = {
    "concise": {"visualValue": "reference"},
    "comparison": {"columns": ["Materiale"], "items": [{"label": "Papirfly", "values": ["Papir"]}]},
    "choices": {"items": [{"label": "Tegn", "detail": "Et lokalt forslag"}]},
    "chart": {
        "unit": "eksempler",
        "unitSingular": "eksempel",
        "items": [{"label": "Undervisningseksempel", "value": 3}],
    },
    "steps": {"steps": ["Fold papiret på midten."]},
    "checklist": {"items": [{"label": "Find papir"}]},
    "fact-card": {
        "facts": [{"label": "Princip", "value": "Rotation", "detail": "En generel AI-forklaring"}]
    },
    "answer-timeline": {
        "events": [{"time": "Først", "label": "Find materialer", "detail": "Et foreslået forløb"}]
    },
    "simple-diagram": {"nodes": [{"label": "Pedaler", "detail": "Driver kæden"}]},
    "sourced-image": {"ownedImage": "bicycle_drivetrain"},
    "sport-result": {
        "match": {
            "home": "Sevilla",
            "away": "FC Barcelona",
            "homeScore": 1,
            "awayScore": 3,
            "date": "I går",
            "competition": None,
        },
        "scorers": [],
    },
    "key-points": {"points": ["Fold papiret", "Kast let"]},
}
AI_FAMILIES = [family for family in CONTENTS if family not in {"fact-card", "chart"}]
SPOKEN = "Sådan virker det: Sevilla tabte 1-3 til FC Barcelona i går."


def presentation(family="concise"):
    return {
        "family": family,
        "title": "En forklaring",
        "summary": "Et undervisningseksempel.",
        "origin": "ai_explanation",
        "content": copy.deepcopy(CONTENTS[family]),
        "sourceCalls": [],
    }


def context(owner, **changes):
    """One delegation's final answer as Thin offers it, the moment it exists."""
    args = dict(
        owner=owner,
        room_id="kitchen",
        session_id="session",
        session_epoch=1,
        turn_id="live:1:response-final",
        provider_generation=1,
        task_id="answer:delegation",
        input_revision=1,
        delegation_id="delegation",
        response_id="response-final",
        message=SPOKEN,
        question_context="Hvordan virker cyklens kæde og pedaler?",
        current=lambda: True,
        read_current=lambda completed: True,
    )
    args.update(changes)
    return args


class CardModel:
    """Stands in for gpt-6-luna: returns one prepared card (or None) and records its input."""

    available = True

    def __init__(self, card=None):
        self.card, self.calls = card, []

    async def summarize(self, question, answer, sources):
        self.calls.append((question, answer, list(sources)))
        await asyncio.sleep(0)
        return copy.deepcopy(self.card)


async def settle(sink):
    for task in list(sink._card_tasks.values()):
        await asyncio.gather(task, return_exceptions=True)


async def publish(sink, owner, card, **changes):
    """Offer a final answer with ``card`` as the card model's answer; True when it started."""
    sink.configure_card_summarizer(card if isinstance(card, CardModel) else CardModel(card))
    started = sink.offer_completed_answer(**context(owner, **changes))
    await settle(sink)
    return started


def test_twelve_closed_families():
    assert len(FAMILIES - {"board"}) == 12  # The new answers are their own (test_podview_board.py).


@pytest.mark.parametrize("family", AI_FAMILIES)
def test_each_card_family_validates_into_server_owned_ids(family):
    images = {"bicycle_drivetrain": {"url": "assets/x.webp", "alt": "a", "kind": "illustration"}}
    content = explanation_content(presentation(family), "r1", owned_images=images)
    assert content["sources"][0] == {
        "id": "source:r1",
        "kind": "owner_receipt",
        "receiptId": "r1",
        "label": "AI-forklaring fra PodVoice",
        "scope": "conversation_answer",
    }


@pytest.mark.parametrize("family", ["fact-card", "chart"])
def test_fact_card_and_chart_are_never_ai_authored(family):
    with pytest.raises(ValueError):
        explanation_content(presentation(family), "r1")


@pytest.mark.parametrize("family", AI_FAMILIES)
async def test_each_family_publishes_from_the_answer_card_with_history_and_source(family):
    owner, sink = object(), VisualReceiptOwner()
    assert await publish(sink, owner, presentation(family))
    row = sink.snapshot("kitchen", owner)["items"][0]
    assert row["schema"] == "podview.presentation.v1" and row["family"] == family
    assert row["allowedActions"] == [] and row["provenance"] == {"kind": "ai_explanation"}
    assert row["content"]["sources"][0]["scope"] == "conversation_answer"
    assert (
        sink.source("kitchen", row["receiptId"], owner)["schema"]
        == "podview.presentation.source.v1"
    )
    assert sink.source("other", row["receiptId"], owner) is None
    assert sink._history["kitchen"]["items"][0]["display"]["family"] == family


@pytest.mark.parametrize("family", ["fact-card", "chart"])
async def test_generated_facts_and_chart_numbers_never_publish(family):
    owner, sink = object(), VisualReceiptOwner()
    await publish(sink, owner, presentation(family))
    assert sink.snapshot("kitchen", owner)["items"] == [] and sink._history == {}


async def test_missing_or_tampered_pinned_asset_does_not_publish_an_image(monkeypatch):
    import gatekeeper.podview_presentation as producer

    monkeypatch.setattr(producer, "owned_image_sources", lambda: {})
    owner, sink = object(), VisualReceiptOwner()
    await publish(sink, owner, presentation("sourced-image"))
    assert sink.snapshot("kitchen", owner)["items"] == [] and sink._history == {}


@pytest.mark.parametrize("failure", ["missing", "tampered"])
def test_real_owned_webp_asset_must_exist_and_match_pin(monkeypatch, failure):
    from pathlib import Path

    import gatekeeper.podview_presentation as producer

    original = Path.read_bytes

    def read(path):
        if path.name == "bicycle-drivetrain-illustration.webp":
            if failure == "missing":
                raise FileNotFoundError("inert missing asset")
            return b"wrong asset bytes"
        return original(path)

    monkeypatch.setattr(Path, "read_bytes", read)
    assert producer.owned_image_sources() == {}


@pytest.mark.parametrize(
    "question", [None, "Lav italiensk tomatsuppe", "Hvilken cykel skal jeg købe?"]
)
async def test_model_bicycle_title_cannot_authorize_unrelated_or_missing_user_context(question):
    owner, sink = object(), VisualReceiptOwner()
    card = presentation("sourced-image")
    card.update(title="Cyklens kæde", summary="Cyklens pedaler og baghjul")
    await publish(sink, owner, card, question_context=question)
    assert sink.snapshot("kitchen", owner)["items"] == [] and sink._history == {}


async def test_unrelated_context_removes_optional_diagram_illustration_only():
    owner, sink = object(), VisualReceiptOwner()
    card = presentation("simple-diagram")
    card["content"]["ownedImage"] = "bicycle_drivetrain"
    assert await publish(sink, owner, card, question_context="Forklar en tomatplante")
    row = sink.snapshot("kitchen", owner)["items"][0]
    assert row["family"] == "simple-diagram" and "illustration" not in row["content"]


async def test_bicycle_question_keeps_the_owned_illustration():
    owner, sink = object(), VisualReceiptOwner()
    card = presentation("simple-diagram")
    card["content"]["ownedImage"] = "bicycle_drivetrain"
    assert await publish(sink, owner, card)
    row = sink.snapshot("kitchen", owner)["items"][0]
    assert row["content"]["illustration"]["url"] == "assets/bicycle-drivetrain-illustration.webp"


@pytest.mark.parametrize(
    "raw_content",
    [
        {},
        {"visualValue": "acknowledgement"},
        {"visualValue": True},
        {"visualValue": "reference", "automatic": True},
    ],
)
async def test_concise_requires_closed_explicit_reference_judgment(raw_content):
    owner, sink = object(), VisualReceiptOwner()
    card = presentation("concise")
    card["content"] = raw_content
    await publish(sink, owner, card)
    assert sink.snapshot("kitchen", owner)["items"] == [] and sink._history == {}


async def test_card_model_declining_a_later_answer_keeps_the_existing_card_and_archive():
    owner, sink = object(), VisualReceiptOwner()
    assert await publish(sink, owner, presentation("steps"))
    before = copy.deepcopy(sink.snapshot("kitchen", owner))
    archive = copy.deepcopy(sink._history["kitchen"], {id(owner): owner})
    await publish(sink, owner, None, response_id="spoken-ack", message="Ja, det var alt.")
    assert sink.snapshot("kitchen", owner) == before
    assert sink._history["kitchen"] == archive


@pytest.mark.parametrize(
    "family,content",
    [
        ("comparison", {"columns": ["A"], "items": []}),
        ("steps", {"steps": []}),
        ("choices", {"items": [{"label": "A"}]}),
        ("simple-diagram", {"nodes": []}),
        (
            "sport-result",
            {"match": {"home": "Sevilla", "away": "FC Barcelona", "date": ""}, "scorers": []},
        ),
    ],
)
async def test_invalid_family_content_gives_no_card_at_all(family, content, caplog):
    caplog.set_level("INFO", logger="podvoice.podview")
    owner, sink = object(), VisualReceiptOwner()
    card = presentation(family)
    card["content"] = content
    await publish(sink, owner, card)
    assert sink.snapshot("kitchen", owner)["items"] == [] and sink._history == {}
    messages = [r.getMessage() for r in caplog.records if "podview card" in r.getMessage()]
    assert any("stage=invalid path=answer_summarizer" in m for m in messages)
    assert not any("stage=publish" in m for m in messages)


def test_interactive_explanations_round_trip_from_server_to_panel_and_archive():
    """Neither the question nor its language selects a renderer. Both ends validate the data."""
    import json
    import subprocess
    from pathlib import Path

    from gatekeeper.podview_receipts import validated_archive_display

    variants = [
        {"kind": "orbit", "gravity": False},
        {"kind": "clock", "hour": 0, "minute": 59},
        {
            "kind": "quantity",
            "portions": 4,
            "items": [{"label": "Papir", "amount": 1.5, "unit": "ark"}],
        },
        {"kind": "breakdown", "unit": "km", "total": 42, "part": 21, "label": "Cykel"},
        {
            "kind": "bars",
            "unit": "m",
            "items": [{"label": "Bro A", "value": 20}, {"label": "Bro B", "value": 75}],
        },
    ]
    rows = []
    for i, variant in enumerate(variants):
        card = presentation()
        card["content"]["interaction"] = variant
        receipt = f"{i:032x}"
        row = dict(
            receiptId=receipt,
            family="concise",
            title="Vis mig det",
            observedAt=100,
            content=explanation_content(card, receipt),
            provenance={"kind": "ai_explanation"},
        )
        assert validated_archive_display(row) == row
        rows.append(row)
    bad = [
        {"kind": "orbit", "gravity": 1},
        {"kind": "clock", "hour": 24, "minute": 0},
        {"kind": "clock", "hour": True, "minute": 2},
        {"kind": "clock", "hour": 11, "minute": 30, "onClick": "start"},
        {"kind": "quantity", "portions": 0, "items": variants[2]["items"]},
        {"kind": "quantity", "portions": 1, "items": variants[2]["items"] * 2},
        {"kind": "bars", "unit": "m", "items": [{"label": "A", "value": 0}]},
        {**variants[3], "part": 43},
        {**variants[3], "label": "<img src=x>"},
        {**variants[3], "label": "https://example.com"},
        {**variants[3], "label": "  "},
        {**variants[3], "part": -1},
        {"kind": "html", "body": "Hello"},
    ]
    for spec in bad:
        card["content"]["interaction"] = spec
        with pytest.raises(ValueError):
            explanation_content(card, receipt)
        invalid = {**row, "content": {**row["content"], "interaction": spec}}
        assert validated_archive_display(invalid) is None
    path = Path(__file__).parents[2] / "podview/src/lib/answers/owner.ts"
    script = f"""import {{historicalAnswers}} from {json.dumps(path.as_uri())};
import assert from 'node:assert/strict';
let input='';for await (const chunk of process.stdin) input+=chunk;
const {{rows, bad}}=JSON.parse(input);
const ids=rows.map(r=>r.receiptId);
const snapshot={{bootId:'boot',roomId:'room',capabilities:{{answerRead:true}},answerHistoryReceiptIds:ids,
  answerHistoryRevision:1,answerHistoryRemovalRevision:0}};
const history={{bootId:'boot',roomId:'room',schema:'podview.answer-history.v1',items:rows,receiptIds:ids,
  revision:1,removalRevision:0}};
const result=historicalAnswers(history,snapshot);
assert.deepEqual(result.items.map(r=>r.content),rows.map(r=>r.content));
for (const spec of bad) {{
  rows[0].content.interaction=spec;
  assert.throws(()=>historicalAnswers(history,snapshot));
}}"""
    subprocess.run(
        ["node", "--input-type=module", "-e", script],
        input=json.dumps({"rows": rows, "bad": bad}),
        text=True,
        timeout=10,
        check=True,
    )
