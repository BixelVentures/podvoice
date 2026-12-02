"""The follow-up window policy (VOICE-END, 2 Dec + review): one rule per test."""

from itertools import pairwise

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


def ended(kind=ANSWER, at=100.0, source="playback"):
    w = VoiceWindow()
    w.reply_ended(at, kind, source=source)
    return w


def run(w, start, stop, *, active=False, step=0.1, work=False, ducks=None):
    """Feed speech samples every 100 ms; return the first close reason and its time."""
    t = start
    while t <= stop + 1e-9:
        w.speech(t, active)
        if ducks is not None:
            ducks.append(w.music_ducked)
        reason = w.due(t, work_pending=work)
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


def test_music_stays_down_until_live_decides_and_vocals_cost_one_reduck():
    """B1: vocals in the music must not pump the duck; one re-duck, then closed."""
    w = ended()
    ducks = []
    run(w, 100.0, 101.0, ducks=ducks)
    pattern = [True, True, True, True, True, False, False]  # 0.5 s sung, 0.2 s gap
    t = 101.1
    reason = None
    while reason is None and t < 140:
        for active in pattern:
            w.speech(t, active)
            ducks.append(w.music_ducked)
            reason = w.due(t)
            t = round(t + 0.1, 3)
            if reason:
                break
    assert reason is not None and w.reducks == 1
    flips = sum(1 for a, b in pairwise(ducks) if a != b)
    assert flips == 1  # down once at the first sung phrase, never back up before the close


def test_unanswered_speech_never_extends_the_window():
    w = ended()
    run(w, 101.0, 102.0, active=True)
    assert w.state == HEARING
    # Heard at 101.3, held 1.2 s to 102.5, then 3.5 s without a response.
    assert run(w, 102.1, 120.0) == ("not_addressed", 6.0)


def test_words_live_hears_restart_the_decision_clock():
    """B2: a 2 s hesitation mid-sentence is not the end of the request."""
    w = ended()
    run(w, 101.0, 102.0, active=True)
    run(w, 102.1, 104.0)
    w.heard_words(104.0)  # a late transcript delta of the same sentence
    assert run(w, 104.1, 107.4) == (None, None)
    assert w.due(107.5) == "not_addressed"


def test_no_close_while_live_is_working():
    w = ended()
    run(w, 101.0, 102.0, active=True)
    assert run(w, 102.1, 107.9, work=True) == (None, None)


def test_first_request_after_the_wake_word_waits_for_slow_live():
    """B2: wake, speech 1-4 s, Live answers 2.6 s later: never closed."""
    w = ended(source="wake")
    assert w.music_ducked
    run(w, 100.0, 100.9)
    run(w, 101.0, 104.0, active=True)
    assert run(w, 104.1, 106.6) == (None, None)
    w.reply_started(106.7)
    assert w.state == REPLY


def test_wake_with_no_speech_closes_silently_at_eight_seconds():
    assert run(ended(source="wake"), 100.0, 120.0) == ("window_timeout", 8.0)


def test_an_utterance_crossing_the_deadline_is_not_cut():
    w = ended()
    run(w, 107.0, 109.0, active=True)
    assert w.state == HEARING and w.grace_used
    w.speech(109.1, False)
    assert w.state == DECIDING and w.due(109.1) is None
    w.reply_started(109.8)
    assert w.state == REPLY


def test_the_hard_cap_waits_for_the_utterance_then_decides():
    w = ended()
    assert run(w, 107.0, 116.0, active=True) == (None, None)  # past 14 s, still speaking
    assert run(w, 116.1, 125.0) == ("hard_cap", 19.6)  # then its 3.5 s decision


def test_tv_without_any_pause_closes_at_the_ceiling():
    assert run(ended(), 103.0, 140.0, active=True) == ("hard_cap", 30.0)


def test_first_wait_for_user_caps_the_deadline_and_the_second_closes():
    w = ended()
    run(w, 101.0, 102.0, active=True)
    w.reply_started(102.4, work=True)  # Live delegates the decision
    w.wait_for_user(102.5)
    assert w.state == WINDOW and w.deadline == pytest.approx(106.5)
    assert w.window_turns == 0  # a wait is not a turn
    # No further re-duck in this window, and the cap is never extended.
    assert run(w, 103.0, 104.0, active=True) == (None, None)
    assert w.state == WINDOW and w.reducks == 1
    w.wait_for_user(104.5)
    assert w.state == CLOSING and w.reason == "not_addressed"


def test_speech_at_the_capped_deadline_still_gets_grace():
    """S6: no re-duck after a wait, but an utterance in progress is not cut."""
    w = ended()
    w.wait_for_user(101.0)
    assert run(w, 101.1, 104.5) == (None, None)
    assert run(w, 104.6, 106.0, active=True) == (None, None)  # crosses D = 105.0
    assert run(w, 106.1, 106.1) == ("window_timeout", 6.1)


def test_wait_for_user_cannot_lengthen_a_short_media_window():
    w = ended(MEDIA)
    w.wait_for_user(101.0)
    assert w.deadline == pytest.approx(104.0)


def test_a_goodbye_closes_after_the_debounce_and_a_continuation_cancels_it():
    w = ended()
    w.user_text(101.0, "Tak!")
    assert w.due(101.5) is None
    assert w.due(101.6) == "closer" and w.closer_text == "Tak!"
    w = ended()
    w.user_text(101.0, "Tak")
    w.speech(101.3, True)  # the user goes on talking
    w.user_text(101.8, ", og hvad med i morgen?")
    assert w.due(103.0) is None and w.state != CLOSING


def test_a_new_utterance_drops_an_old_goodbye_text():
    w = ended()
    w.speech(100.5, True)
    w.user_text(100.6, "tak")
    w.speech(100.7, False)
    w.speech(102.5, True)  # gap >= 1 s: a new utterance
    w.user_text(102.6, "hvad er klokken")
    w.speech(102.7, False)
    assert w.due(104.0) is None and w.closer_text == ""


@pytest.mark.parametrize("text", ["stop", "Vent!", "stille"])
def test_a_whole_stop_word_closes_after_half_a_second(text):
    w = VoiceWindow()  # even mid-reply
    w.user_text(100.0, text)
    assert w.due(100.5) is None
    assert w.due(100.6) == "stop" and w.reason == "stop"


def test_stop_then_musikken_half_a_second_later_is_a_request():
    """N5: speech has ended after "stop"; the next delta comes 0.5 s later."""
    w = VoiceWindow()
    w.speech(99.8, True)
    w.user_text(99.9, "stop")
    w.speech(100.0, False)
    assert w.due(100.4) is None
    assert w.due(100.4 + 0.1) is None  # 0.5 s after the delta, not yet strictly past
    w.user_text(100.5, " musikken")
    assert w.due(102.0) is None and w.state != CLOSING


@pytest.mark.parametrize(
    "fragments", [["stop", " musikken"], ["Vent", " lige", " lidt"], ["stille", " og rolig"]]
)
def test_a_stop_word_that_continues_is_a_request(fragments):
    """B3: deltas are word fragments; "stop musikken" stops the music, not the session."""
    w = VoiceWindow()
    for i, fragment in enumerate(fragments):
        w.user_text(100.0 + i * 0.15, fragment)
    assert w.due(101.0) is None and w.state != CLOSING


def test_a_stop_word_while_still_speaking_waits_for_the_utterance():
    w = VoiceWindow()
    w.speech(100.0, True)
    w.user_text(100.1, "stop")
    assert w.due(100.5) is None  # local detector still active
    w.speech(100.6, False)
    assert w.due(101.1) is None
    assert w.due(101.2) == "stop"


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


def test_nej_tak_while_a_question_is_being_asked_is_an_answer():
    w = VoiceWindow()  # REPLY: the question is still playing
    w.user_text(100.0, "nej tak", after_question=True)
    assert w.due(101.0) is None


def test_voice_end_record_has_the_fields():
    w = ended(MEDIA)
    run(w, 100.0, 110.0)
    rec = w.record()
    assert rec["reason"] == "window_timeout" and rec["W_ms"] == 4000
    assert set(rec) >= {"t_end_source", "reducks", "false_reducks", "waits", "window_turns"}


def test_a_breath_mid_sentence_does_not_close_a_follow_up():
    """N1: speech 3.0-4.5 s, 0.3 s pause, speech 4.8-10 s, no transcript deltas."""
    w = ended()
    run(w, 100.0, 102.9)
    assert run(w, 103.0, 104.4, active=True) == (None, None)
    assert run(w, 104.5, 104.7) == (None, None)
    assert w.state == DECIDING
    assert run(w, 104.8, 110.0, active=True) == (None, None)  # never cut mid-utterance
    # The utterance ends at 10.1 s; Live has its 3.5 s decision from the last speech.
    assert run(w, 110.1, 120.0) == ("not_addressed", 13.5)


def test_sustained_speech_past_the_hard_cap_no_longer_extends_the_decision():
    w = ended()
    run(w, 103.0, 104.4, active=True)
    run(w, 104.5, 104.7)
    assert w.state == DECIDING
    assert run(w, 104.8, 125.0, active=True)[0] == "hard_cap"


def test_a_false_wake_beside_a_tv_closes_at_the_ceiling():
    """N2: the wake window has the 30 s ceiling too."""
    assert run(ended(source="wake"), 100.5, 140.0, active=True) == ("hard_cap", 30.0)
