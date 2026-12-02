"""When a Voice PE Live conversation ends: one follow-up window per reply.

Pure policy (no I/O, no clock of its own). ThinSession feeds it facts with a monotonic
``now`` and asks ``due(now)`` for a close reason. States and numbers follow the owner's
spec of 2 Dec (VOICE-END, Fable 5.2 review):

REPLY     the assistant is answering or working; no deadline runs.
WINDOW    the reply has finished playing (T_end); the deadline D = T_end + W runs.
HEARING   someone has spoken for ``speech_trigger_ms`` inside the window.
DECIDING  that speech stopped; Live has ``decision_timeout_s`` (from the last word Live
          heard) to answer or work. Music stays down until then.
CLOSING   a close reason was returned; nothing reopens the conversation.

W is chosen at T_end from the turn: an answer 8 s, a media/smart-home action 4 s, a
question from the assistant (or a pending confirmation) 12 s, a marked last turn 0 s.
The deadline is absolute: speech that Live does not answer cannot extend it, and the
first wait_for_user caps it at now + ``wait_cap_s``. An utterance in progress is never
cut: the deadline and the 14 s cap wait for its end (absolute ceiling ``ceiling_s``).
The window right after the wake word is the user's first request: it has only the
silent timeout (no speech at all) and a long wait for Live after speech.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field

from . import constants as C

_FOLD = {"å": "a", "æ": "ae", "ø": "oe"}


def normalize(text: str) -> str:
    """Lowercase, fold Danish letters, punctuation to spaces (as the old watchdog did)."""
    out = []
    for ch in unicodedata.normalize("NFKD", text).lower():
        if ch in _FOLD:
            out.append(_FOLD[ch])
        elif unicodedata.combining(ch):
            continue
        else:
            out.append(ch if ch.isalnum() or ch.isspace() else " ")
    return "".join(out)


REPLY, WINDOW, HEARING, DECIDING, CLOSING = "REPLY", "WINDOW", "HEARING", "DECIDING", "CLOSING"
ANSWER, MEDIA, QUESTION, LAST = "answer", "media", "question", "last"

_HARD = frozenset(normalize(w) for w in C.HARD_STOP_WORDS)
_CLOSE = frozenset(normalize(w) for w in C.CLOSURE_WORDS)
_POLITE = _CLOSE | frozenset(normalize(w) for w in C.CLOSURE_COMPANION_WORDS)
# Whole-utterance closers without "tak"/"farvel" in them.
_CLOSE_PHRASES = frozenset({"det var det", "det var alt", "jeg er faerdig", "jeg er faerdig nu"})
# Clock samples arrive on a 100 ms grid; float sums must not miss a boundary.
_EPS = 1e-6
# After a question these are answers, not goodbyes.
_ANSWERS = frozenset({"ja tak", "nej tak", "ja", "nej", "ja gerne", "nej ellers tak"})


def closer_kind(text: str, *, after_question: bool = False) -> str | None:
    """``"stop"`` for a bare stop/vent/stille, ``"closer"`` for a whole-utterance goodbye.

    Only the WHOLE utterance counts: "tak, og hvad med i morgen?" and "stop musikken"
    are requests, not endings.
    """
    norm = " ".join(re.findall(r"\w+", normalize(text)))
    tokens = set(norm.split())
    if not tokens:
        return None
    if tokens <= _HARD:
        return "stop"
    if after_question and norm in _ANSWERS:
        return None
    if norm in _CLOSE_PHRASES or (tokens & _CLOSE and tokens <= _POLITE):
        return "closer"
    return None


@dataclass(frozen=True)
class Knobs:
    followup_window_s: float = 8.0  # answer or conversation (owner range 6-10)
    media_window_s: float = 4.0  # after a media or smart-home action (0-6)
    question_window_s: float = 12.0  # the assistant asked, or a confirmation is pending
    window_level_pct: int = 70  # music in the window, % of the restore level (50-100)
    speech_trigger_ms: int = 300  # sustained speech that re-ducks (200-500)
    wait_cap_s: float = 4.0  # first wait_for_user caps the deadline at now + this (2-6)
    hearing_hold_s: float = 1.2  # HEARING lasts at least this long once entered
    decision_timeout_s: float = 3.5  # after the last heard word, without a response
    wake_decision_timeout_s: float = 8.0  # the first request after the wake word
    hard_cap_s: float = 14.0  # a decision that ends past T_end + this is a hard_cap close
    ceiling_s: float = 30.0  # absolute: even an unending segment (TV) closes here
    closer_debounce_s: float = 0.6  # a goodbye closes after this long without speech
    stop_debounce_s: float = 0.5  # a bare stop/vent/stille must be the whole utterance
    new_segment_gap_s: float = 1.0  # silence that starts a new utterance

    def window_s(self, kind: str) -> float:
        return {
            ANSWER: self.followup_window_s,
            MEDIA: self.media_window_s,
            QUESTION: self.question_window_s,
            LAST: 0.0,
        }[kind]


@dataclass
class VoiceWindow:
    knobs: Knobs = field(default_factory=Knobs)
    state: str = REPLY
    kind: str = ANSWER
    t_end: float | None = None
    deadline: float | None = None
    t_end_source: str = ""
    reason: str | None = None
    closer_text: str = ""
    # counters for the voice_end line
    reducks: int = 0
    false_reducks: int = 0
    waits: int = 0
    window_turns: int = 0
    grace_used: bool = False
    _speech_since: float | None = None  # local detector: current segment start
    _quiet_since: float | None = None  # local detector: silence start
    _heard_at: float | None = None
    _decide_at: float | None = None
    _closer_at: float | None = None
    _stop_at: float | None = None
    _utterance: str = ""
    _no_reduck: bool = False
    _turn_waits: int = 0
    _suspended: float | None = None
    _heard: bool = False  # this window re-ducked for speech

    # ------------------------------------------------------------------ facts
    @property
    def music_ducked(self) -> bool:
        """Music is down while the assistant replies, someone is heard, or Live decides.

        Only the plain window lets it back up, and only once per window: vocals in the
        music cost one re-duck, then the unanswered segment closes (B1). The window
        right after the wake word keeps the music down: the request is still coming.
        """
        if self.state == CLOSING:
            return False
        return self.state in (REPLY, HEARING, DECIDING) or self.t_end_source == "wake"

    @property
    def segment_open(self) -> bool:
        """Someone is speaking now (local detector), whatever re-duck policy applies."""
        return self._speech_since is not None or self.state == HEARING

    def reply_started(self, now: float, *, work: bool = False) -> None:
        """Live answers (audio) or works (a delegation/tool): the deadline is cancelled.

        Work alone keeps the old deadline aside: if it ends in wait_for_user (speech
        not addressed), the window resumes from it and is never extended.
        """
        if self.state == CLOSING:
            return
        if not work and self.state in (HEARING, DECIDING, WINDOW) and self.t_end is not None:
            self.window_turns += 1
        if work and self.deadline is not None:
            self._suspended = self.deadline
        elif not work:
            self._suspended = None
        self.state = REPLY
        self.deadline = None
        self._heard_at = self._decide_at = None
        if not work:
            self._closer_at = self._stop_at = None
            self._utterance = ""

    def reply_ended(self, now: float, kind: str, *, source: str = "playback") -> None:
        """T_end: the reply finished playing and no work is pending."""
        if self.state == CLOSING:
            return
        self.kind = kind
        self.t_end = now
        self.t_end_source = source
        self.deadline = now + self.knobs.window_s(kind)
        self.state = WINDOW
        self._no_reduck = False
        self._turn_waits = 0
        self._suspended = None
        self._heard = False
        self._heard_at = self._decide_at = None
        self._speech_since = None  # reply echo is not the user's segment

    def speech(self, now: float, active: bool) -> None:
        """One native speech-detector sample (about every 100 ms)."""
        if self.state == CLOSING:
            return
        if not active:
            if self._speech_since is not None or self._quiet_since is None:
                self._quiet_since = now
            self._speech_since = None
            if (
                self.state == HEARING
                and self._heard_at is not None
                and now - self._heard_at + _EPS >= self.knobs.hearing_hold_s
            ):
                self.state = DECIDING
                self._decide_at = now
            return
        if self._speech_since is None:
            self._speech_since = now
            gap = now - self._quiet_since if self._quiet_since is not None else None
            if gap is not None and gap + _EPS >= self.knobs.new_segment_gap_s:
                self._utterance = ""  # a new utterance: an old goodbye no longer stands
                self.closer_text = "" if self.state != CLOSING else self.closer_text
            self._closer_at = self._stop_at = None  # the user went on talking
        self._quiet_since = None
        sustained = now - self._speech_since + _EPS >= self.knobs.speech_trigger_ms / 1000
        # Sustained speech in DECIDING is the same user going on after a breath: it
        # restarts the decision clock (music is ducked here, so vocals in the music
        # cannot keep it alive), but not past T_end + hard_cap_s.
        if (
            sustained
            and self.state == DECIDING
            and self.t_end is not None
            and now + _EPS < self.t_end + self.knobs.hard_cap_s
        ):
            self._decide_at = now
        if sustained and self.state == WINDOW and not self._no_reduck:
            self._hear(now)

    def provider_speech_started(self, now: float) -> None:
        """Live reports speech (input transcription): a segment Live is hearing."""
        if self.state == WINDOW and not self._no_reduck:
            self._hear(now)
        self.heard_words(now)

    def heard_words(self, now: float) -> None:
        """Live heard words (a transcript delta): the decision clock restarts here."""
        if self.state == DECIDING:
            self._decide_at = now

    def _hear(self, now: float) -> None:
        self.reducks += 1
        self._heard = True
        self.state = HEARING
        self._heard_at = now
        self._decide_at = None

    def wait_for_user(self, now: float) -> None:
        """Live judged the speech not addressed to it. Never extends the deadline."""
        if self.state == CLOSING:
            return
        self.waits += 1
        self._turn_waits += 1
        if self._heard:
            self.false_reducks += 1
            self._heard = False
        if self._turn_waits >= 2:
            self._close("not_addressed")
            return
        deadline = self.deadline if self.deadline is not None else self._suspended
        self._suspended = None
        if deadline is not None:
            self.deadline = min(deadline, now + self.knobs.wait_cap_s)
        self.state = WINDOW if self.deadline is not None else REPLY
        self._no_reduck = True
        self._heard_at = self._decide_at = None

    def user_text(self, now: float, delta: str, *, after_question: bool = False) -> None:
        """A transcript delta of the current utterance (deltas are word fragments).

        A goodbye or a bare stop only counts once the utterance is whole: no further
        delta and no local speech for the debounce (checked in ``due``).
        """
        if self.state == CLOSING:
            return
        self._utterance = (self._utterance + delta)[-160:]
        self.heard_words(now)
        kind = closer_kind(self._utterance, after_question=after_question or self.kind == QUESTION)
        self._closer_at = now if kind == "closer" else None
        self._stop_at = now if kind == "stop" else None
        if kind:
            self.closer_text = self._utterance.strip()[:40]

    def end_requested(self, reason: str) -> None:
        self._close(reason)

    def _close(self, reason: str) -> None:
        if self.state != CLOSING:
            self.state = CLOSING
            self.reason = reason

    # ------------------------------------------------------------------ decision
    def due(self, now: float, *, work_pending: bool = False) -> str | None:
        """A close reason once the conversation must end, else None.

        ``work_pending``: Live has a response, delegation or tool batch in flight; an
        unanswered segment is never closed under it.
        """
        if self.state == CLOSING:
            return None
        quiet = self._speech_since is None
        spoke = self._quiet_since  # when the local detector last went quiet
        if quiet and self._stop_at is not None:
            # From the later of the word and the end of speech, strictly longer than
            # the debounce: a delta arriving exactly then still counts.
            since = max(self._stop_at, spoke if spoke is not None else self._stop_at)
            if now - since - _EPS >= self.knobs.stop_debounce_s:
                self._close("stop")
                return self.reason
        if quiet and self._closer_at is not None:
            since = max(self._closer_at, spoke if spoke is not None else self._closer_at)
            if now - since + _EPS >= self.knobs.closer_debounce_s:
                self._close("closer")
                return self.reason
        if self.state == REPLY or self.deadline is None or self.t_end is None:
            return None
        wake = self.t_end_source == "wake"
        if self.state == DECIDING and not work_pending:
            timeout = self.knobs.wake_decision_timeout_s if wake else self.knobs.decision_timeout_s
            if now - (self._decide_at or now) + _EPS >= timeout:
                capped = not wake and now + _EPS >= self.t_end + self.knobs.hard_cap_s
                self._close("hard_cap" if capped else "not_addressed")
                return self.reason
        if now + _EPS < self.deadline:
            return None
        if self.state == WINDOW and not self.segment_open:
            self._close("window_timeout")
            return self.reason
        # The absolute ceiling holds for every window, the wake window too (a false
        # wake beside a TV must not keep the music ducked until max_session).
        if now + _EPS >= self.t_end + self.knobs.ceiling_s:
            self._close("hard_cap")
            return self.reason
        if wake:
            return None  # the first request after the wake word is otherwise never cut
        # A segment is open at the deadline: one grace period. Past the 14 s cap the
        # utterance still ends and gets its decision (reason hard_cap).
        self.grace_used = True
        return None

    def record(self) -> dict:
        """Fields for the one ``voice_end`` log line per conversation."""
        return {
            "reason": self.reason,
            "W_ms": int(self.knobs.window_s(self.kind) * 1000),
            "kind": self.kind,
            "t_end_source": self.t_end_source or "none",
            "reducks": self.reducks,
            "false_reducks": self.false_reducks,
            "waits": self.waits,
            "window_turns": self.window_turns,
            "grace": self.grace_used,
            "closer": self.closer_text,
        }
