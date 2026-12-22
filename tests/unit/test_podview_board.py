"""The visual answer's own rules: what nobody said is left out, and the rest stays.

The 25 everyday questions in gatekeeper/svar_questions.json carry an answer and an example of
what the card model may return, faults included. They are the same questions a trial with a
real key asks (gatekeeper/answer_trial.py); here everything runs without a provider.
"""

import copy
import json
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator

from gatekeeper.podview_board import (
    HEROES,
    SCHEMA,
    durations,
    honest_board,
    valid_board,
    written,
)
from gatekeeper.podview_presentation import bicycle_context, board_content
from gatekeeper.podview_receipts import validated_archive_display

ROOT = Path(__file__).parents[2]
QUESTIONS = json.loads((ROOT / "podvoice/gatekeeper/svar_questions.json").read_text())
BY_ID = {row["id"]: row for row in QUESTIONS}


def board(case, **changes):
    card = {**copy.deepcopy(case["card"]), **changes}
    return honest_board(
        card,
        case["question"],
        case["answer"],
        case["sources"],
        bicycle=bicycle_context(case["question"]),
    )


def saved(case, receipt):
    presentation, _ = board(case)
    return {
        "receiptId": receipt,
        "family": "board",
        "title": presentation["title"],
        "observedAt": 1_760_000_000,
        "content": board_content(presentation, receipt, source_label="AI-forklaring fra PodVoice"),
        "provenance": {"kind": "ai_explanation"},
    }


def test_the_25_questions_cover_every_main_thing_and_every_action():
    assert len(QUESTIONS) == len(BY_ID) == 25
    heroes = {(row["card"]["hero"] or {"kind": None})["kind"] for row in QUESTIONS}
    assert heroes == {*HEROES, None}
    actions = {action["kind"] for row in QUESTIONS for action in row["card"]["actions"]}
    assert actions == {"timer", "light", "music", "page"}


@pytest.mark.parametrize("case", QUESTIONS, ids=list(BY_ID))
def test_each_question_gives_its_picture_and_loses_only_what_nobody_said(case):
    Draft202012Validator(SCHEMA).validate(case["card"])
    presentation, left_out = board(case)
    if case["card"]["show"] is False:
        assert presentation is None
        return
    content = presentation["content"]
    assert valid_board(content)
    assert (content["hero"] or {"kind": "text"})["kind"] in case["expect"]["hero"]
    assert sorted(set(left_out)) == sorted(case["left_out"])
    shown = {action["kind"] for action in content["actions"]} - {"page"}
    assert shown == set(case["expect"]["actions"])
    row = saved(case, "a" * 32)
    assert validated_archive_display(row) == row


def test_the_wall_draws_exactly_what_the_server_makes_of_the_25_questions():
    """The panel's tests and pictures use this file; it is never written by hand."""
    path = ROOT / "podview/src/lib/ha/fixtures/svar-boards.json"
    rows = [
        {
            "id": case["id"],
            "question": case["question"],
            "answer": case["answer"],
            **saved(case, f"{n:032x}"),
        }
        for n, case in enumerate(QUESTIONS, 1)
        if case["card"]["show"]
    ]
    assert json.loads(path.read_text()) == rows


def test_one_wrong_figure_takes_only_itself():
    case = BY_ID["pandekager"]
    presentation, left_out = board(case, facts=[{"label": "Hviletid", "value": "40 min"}])
    assert left_out == ["quantity.item", "facts.value"]
    hero = presentation["content"]["hero"]
    assert [item["label"] for item in hero["items"]] == ["mel", "mælk", "æg", "salt"]
    assert presentation["content"]["facts"] == []
    assert presentation["summary"] == "Lad dejen hvile, før du bager"


def test_a_wrong_summary_is_replaced_by_chads_own_first_sentence():
    presentation, _ = board(BY_ID["maanen"], summary="Der er 400.000 km til Månen")
    assert presentation["summary"] == "Der er i gennemsnit 384.400 kilometer til Månen."


@pytest.mark.parametrize(
    "hero",
    [
        {"kind": "number", "value": "384.400", "unit": "m", "label": "", "total": None},
        {"kind": "number", "value": "400.000", "unit": "km", "label": "", "total": None},
        {"kind": "number", "value": "<b>1</b>", "unit": None, "label": "", "total": None},
        {"kind": "steps", "steps": ["Kig op", "Vent 9 minutter"]},
        {"kind": "list", "check": False, "items": [{"label": "Kun én", "detail": None}]},
        {"kind": "comparison", "columns": ["A"], "rows": "forkert"},
        {"kind": "timeline", "events": None},
        {"kind": "match", "home": "Månen", "away": "Mars", "scorers": []},
        {"kind": "run_script", "steps": ["a", "b"]},
        ["number"],
    ],
)
def test_a_main_thing_nobody_said_leaves_the_sentence_standing(hero):
    presentation, _ = board(BY_ID["maanen"], hero=hero)
    assert presentation["content"]["hero"] is None
    assert presentation["summary"] == BY_ID["maanen"]["card"]["summary"]
    assert [fact["value"] for fact in presentation["content"]["facts"]] == ["3 dage", "1,3 sek"]


def test_amounts_belong_to_their_own_ingredient():
    answer = "Til 4 portioner skal du bruge 150 ml mælk og 45 g smør. Mel: 200 g."
    items = [
        {"label": "mælk", "amount": 45, "unit": "g"},
        {"label": "smør", "amount": 150, "unit": "ml"},
        {"label": "smør", "amount": 45, "unit": "g"},
        {"label": "mel", "amount": 200, "unit": "g"},
    ]
    hero = {"kind": "quantity", "portions": 4, "of": "portioner", "items": items}
    card = {"show": True, "title": "Dej", "summary": "Dej", "topic": "mad", "hero": hero}
    presentation, left_out = honest_board(card, None, answer, [])
    assert presentation["content"]["hero"]["items"] == items[2:]
    assert left_out == ["quantity.item", "quantity.item"]
    # An unsaid number of people cannot be the start of a calculation. The amounts still stand.
    hero["portions"] = 8
    presentation, _ = honest_board(card, None, answer, [])
    assert presentation["content"]["hero"] == {
        "kind": "list",
        "check": False,
        "items": [{"label": "smør", "detail": "45 g"}, {"label": "mel", "detail": "200 g"}],
    }


@pytest.mark.parametrize(
    "action",
    [
        {"kind": "timer", "seconds": 999, "label": "Vent"},
        {"kind": "timer", "seconds": True, "label": None},
        {"kind": "light", "room": "Garagen", "percent": 100},
        {"kind": "light", "room": "stuen", "percent": 45},
        {"kind": "page", "page": "https://example.com"},
        {"kind": "unlock", "room": "stuen"},
        {"kind": "music", "query": {"url": "x"}},
        "timer",
    ],
)
def test_only_known_and_mentioned_things_can_be_offered(action):
    presentation, _ = board(
        BY_ID["filmaften"], actions=[action, {"kind": "music", "query": "jazz"}]
    )
    assert presentation["content"]["actions"] == [{"kind": "music", "query": "jazz"}]


def test_step_timers_come_from_the_steps_own_words():
    presentation, _ = board(BY_ID["risengrod"])
    seconds = [step["seconds"] for step in presentation["content"]["hero"]["steps"]]
    assert seconds == [120, None, 2100, None]


@pytest.mark.parametrize(
    "spoken, form, lengths",
    [
        ("to og en halv deciliter", "2,5 dl", []),
        ("en halv time", "0,5 t", [1800]),
        ("halvandet minut", "1,5 min", [90]),
        ("en time og tredive minutter", "1 t og 30 min", [5400]),
        ("12\u201315 min", "12-15 min", [720, 900]),
        ("et kvarter", "15 min", [900]),
        ("klokken halv otte", "klokken 7.30", []),
        ("femogtyve procent", "25 %", []),
        ("384.400 kilometer", "384400 km", []),
        ("minus fem grader", "-5 °", []),
        ("sæt en timer på ti minutter", "sæt 1 ur på 10 min", [600]),
    ],
)
def test_spoken_danish_and_written_figures_mean_the_same(spoken, form, lengths):
    assert written(spoken) == form
    assert durations(form) == lengths


def test_an_answer_saved_before_the_board_is_still_read_from_the_archive():
    rows = json.loads((ROOT / "tests/fixtures/answers_before_board.json").read_text())
    assert len(rows) == 16
    for row in rows:
        assert validated_archive_display(row) == row


def test_a_board_is_only_ever_an_ai_explanation_with_its_own_closed_shape():
    row = saved(BY_ID["maanen"], "b" * 32)
    for change in (
        {"provenance": {"kind": "tool_result"}},
        {"content": {**row["content"], "html": "x"}},
        {"content": {**row["content"], "topic": "lyserød"}},
        {"content": {**row["content"], "actions": [{"kind": "unlock"}]}},
        {"content": {**row["content"], "hero": {"kind": "number", "value": "1"}}},
    ):
        assert validated_archive_display({**row, **change}) is None
