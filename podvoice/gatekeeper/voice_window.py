"""When a Voice PE Live conversation ends: one follow-up window per reply.

Pure policy (no I/O, no clock of its own). ThinSession feeds it facts with a monotonic
``now`` and asks ``due(now)`` for a close reason. States and numbers follow the owner's
spec of 2 Dec (VOICE-END, Fable 5.2 review):

REPLY     the assistant is answering or working; no deadline runs.
WINDOW    the reply has finished playing (T_end); the deadline D = T_end + W runs.
HEARING   someone has spoken for ``speech_trigger_ms`` inside the window.
DECIDING  that speech stopped; Live has ``decision_timeout_s`` to answer or call a tool.
CLOSING   a close reason was returned; nothing reopens the conversation.

W is chosen at T_end from the turn: an answer 8 s, a media/smart-home action 4 s, a
question from the assistant (or a pending confirmation) 12 s, a marked last turn 0 s.
Transcripts are never a timer input. The deadline is absolute: speech that Live does not
answer cannot extend it, and the first wait_for_user caps it at now + ``wait_cap_s``.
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
# After a question these are answers, not goodbyes.
# Clock samples arrive on a 100 ms grid; float sums must not miss a boundary.
_EPS = 1e-6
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
    decision_timeout_s: float = 2.0  # DECIDING without a response closes (not_addressed)
    hard_cap_s: float = 14.0  # never past T_end + this, whatever the room does
    closer_debounce_s: float = 0.6  # a goodbye closes after this long without speech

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
    _speech_since: float | None = None
    _heard_at: float | None = None
    _decide_at: float | None = None
    _closer_at: float | None = None
    _no_reduck: bool = False
    _turn_waits: int = 0
    _suspended: float | None = None
    _heard: bool = False  # this window re-ducked for speech

    # ------------------------------------------------------------------ facts
    @property
    def music_ducked(self) -> bool:
        """REPLY and HEARING hold the duck; the window and DECIDING let music back up.

        The window right after the wake word (no reply yet) keeps the music down: the
        room just asked for attention and the request is still coming.
        """
        return self.state in (REPLY, HEARING) or (
            self.state != CLOSING and self.t_end_source == "wake"
        )

    @property
    def ring_bright(self) -> bool:
        return self.state == HEARING

    def reply_started(self, now: float, *, work: bool = False) -> None:
        """Live answers (audio) or works (a delegation/tool): the deadline is cancelled.

        Work alone keeps the old deadline aside: if it ends in wait_for_user (speech
        not addressed), the window resumes from it and is never extended.
        """
        if self.state == CLOSING:
            return
        if self.state in (HEARING, DECIDING, WINDOW) and self.t_end is not None:
            self.window_turns += 1
        if work and self.deadline is not None:
            self._suspended = self.deadline
        elif not work:
            self._suspended = None
        self.state = REPLY
        self.deadline = None
        self._heard_at = self._decide_at = None
        self._closer_at = None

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

    def speech(self, now: float, active: bool) -> None:
        """One native speech-detector sample (about every 100 ms)."""
        if self.state == CLOSING:
            return
        if not active:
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
            self._closer_at = None  # the user went on talking after the goodbye
        sustained = now - self._speech_since + _EPS >= self.knobs.speech_trigger_ms / 1000
        if sustained and self.state in (WINDOW, DECIDING) and not self._no_reduck:
            self._hear(now)

    def provider_speech_started(self, now: float) -> None:
        if self.state in (WINDOW, DECIDING) and not self._no_reduck:
            self._hear(now)

    def _hear(self, now: float) -> None:
        if self.state == WINDOW:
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

    def user_text(self, now: float, text: str) -> str | None:
        """The whole current user utterance; returns "stop" when it must close now."""
        if self.state == CLOSING:
            return None
        kind = closer_kind(text, after_question=self.kind == QUESTION)
        if kind == "stop":
            self.closer_text = text.strip()[:40]
            self._close("stop")
            return "stop"
        if kind == "closer":
            self.closer_text = text.strip()[:40]
            self._closer_at = now
        else:
            self._closer_at = None
        return None

    def end_requested(self, reason: str) -> None:
        self._close(reason)

    def _close(self, reason: str) -> None:
        if self.state != CLOSING:
            self.state = CLOSING
            self.reason = reason

    # ------------------------------------------------------------------ decision
    def due(self, now: float) -> str | None:
        """A close reason once the conversation must end, else None."""
        if self.state == CLOSING:
            return None
        if (
            self._closer_at is not None
            and self._speech_since is None
            and now - self._closer_at + _EPS >= self.knobs.closer_debounce_s
        ):
            self._close("closer")
            return self.reason
        if self.state == REPLY or self.deadline is None or self.t_end is None:
            return None
        decided = now - (self._decide_at or now) + _EPS
        if self.state == DECIDING and decided >= self.knobs.decision_timeout_s:
            self._close("not_addressed")
            return self.reason
        if now + _EPS < self.deadline:
            return None
        if self.state == WINDOW:
            self._close("window_timeout")
            return self.reason
        # A segment is open at the deadline: one grace period, never past the cap.
        self.grace_used = True
        if now + _EPS >= self.t_end + self.knobs.hard_cap_s:
            self._close("hard_cap")
            return self.reason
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
