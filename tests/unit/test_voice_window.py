"""The follow-up window policy (VOICE-END, 2 Dec): one rule per test, numbers from the spec."""

import pytest

from gatekeeper.voice_window import (
    ANSWER,
    CLOSING,
    DECIDING,
    HEARING,
    LAST,
    MEDIA,
    QUESTION,
    REPLY,
    WINDOW,
    VoiceWindow,
    closer_kind,
)


def ended(kind=ANSWER, at=100.0):
    w = VoiceWindow()
    w.reply_ended(at, kind)
    return w


def run(w, start, stop, *, active=False, step=0.1):
    """Feed speech samples every 100 ms; return the first close reason and its time."""
    t = start
    while t <= stop + 1e-9:
        w.speech(t, active)
        reason = w.due(t)
        if reason:
            return reason, round(t - 100.0, 1)
        t = round(t + step, 3)
    return None, None


@pytest.mark.parametrize(("kind", "seconds"), [(ANSWER, 8.0), (MEDIA, 4.0), (QUESTION, 12.0)])
def test_window_length_follows_the_last_turn(kind, seconds):
    assert run(ended(kind), 100.0, 130.0) == ("window_timeout", seconds)


def test_marked_last_turn_closes_at_t_end():
    assert ended(LAST).due(100.0) == "window_timeout"


def test_no_deadline_runs_while_the_assistant_replies():
    w = VoiceWindow()
    assert w.state == REPLY and run(w, 100.0, 140.0) == (None, None)


def test_a_follow_up_at_seven_and_a_half_seconds_is_heard_and_answered():
    w = ended()
    assert run(w, 100.0, 107.4) == (None, None)
    assert run(w, 107.5, 108.0, active=True) == (None, None)
    assert w.state == HEARING and w.music_ducked and w.reducks == 1
    w.reply_started(108.5)  # Live answers: the deadline is gone.
    assert w.state == REPLY and w.window_turns == 1
    assert run(w, 108.6, 130.0) == (None, None)


def test_speech_shorter_than_the_trigger_does_not_reduck():
    w = ended()
    w.speech(101.0, True)
    w.speech(101.2, True)
    w.speech(101.3, False)
    assert w.state == WINDOW and w.reducks == 0 and not w.music_ducked


def test_unanswered_speech_never_extends_the_window():
    w = ended()
    run(w, 101.0, 102.0, active=True)
    assert w.state == HEARING
    # Heard at 101.3, held 1.2 s to 102.5, then Live stays silent: closed 2 s later.
    assert run(w, 102.1, 120.0) == ("not_addressed", 4.5)


def test_speech_in_progress_at_the_deadline_gets_one_grace_but_the_hard_cap_holds():
    w = ended()
    assert run(w, 107.0, 130.0, active=True) == ("hard_cap", 14.0)
    assert w.grace_used


def test_an_utterance_crossing_the_deadline_is_not_cut():
    w = ended()
    run(w, 107.0, 109.0, active=True)
    assert w.state == HEARING and w.grace_used
    w.speech(109.1, False)
    assert w.state == DECIDING and w.due(109.1) is None
    w.reply_started(109.8)
    assert w.state == REPLY


def test_first_wait_for_user_caps_the_deadline_and_the_second_closes():
    w = ended()
    run(w, 101.0, 102.0, active=True)
    w.wait_for_user(102.5)
    assert w.state == WINDOW and w.deadline == pytest.approx(106.5)
    # No further re-duck in this window, and the cap is never extended.
    assert run(w, 103.0, 104.0, active=True) == (None, None)
    assert w.state == WINDOW and w.reducks == 1
    w.wait_for_user(104.5)
    assert w.state == CLOSING and w.reason == "not_addressed"


def test_wait_for_user_cannot_lengthen_a_short_media_window():
    w = ended(MEDIA)
    w.wait_for_user(101.0)
    assert w.deadline == pytest.approx(104.0)


def test_a_goodbye_closes_after_the_debounce_and_a_continuation_cancels_it():
    w = ended()
    assert w.user_text(101.0, "Tak!") is None
    assert w.due(101.5) is None
    assert w.due(101.6) == "closer" and w.closer_text == "Tak!"
    w = ended()
    w.user_text(101.0, "Tak")
    w.speech(101.3, True)  # the user goes on talking
    w.user_text(101.8, "Tak, og hvad med i morgen?")
    assert w.due(103.0) is None and w.state != CLOSING


@pytest.mark.parametrize("text", ["stop", "Vent!", "stille"])
def test_stop_words_close_at_once(text):
    w = VoiceWindow()  # even mid-reply
    assert w.user_text(100.0, text) == "stop" and w.reason == "stop"


@pytest.mark.parametrize(
    ("text", "after_question", "kind"),
    [
        ("tak", False, "closer"),
        ("mange tak", False, "closer"),
        ("det var det", False, "closer"),
        ("Jeg er færdig.", False, "closer"),
        ("farvel", False, "closer"),
        ("tak, og hvad med i morgen?", False, None),
        ("sluk lyset, tak", False, None),
        ("stop musikken", False, None),
        ("nej tak", True, None),
        ("ja tak", True, None),
        ("nej tak", False, "closer"),
    ],
)
def test_closers_are_whole_utterances(text, after_question, kind):
    assert closer_kind(text, after_question=after_question) == kind


def test_voice_end_record_has_the_fields():
    w = ended(MEDIA)
    run(w, 100.0, 110.0)
    rec = w.record()
    assert rec["reason"] == "window_timeout" and rec["W_ms"] == 4000
    assert set(rec) >= {"t_end_source", "reducks", "false_reducks", "waits", "window_turns"}
