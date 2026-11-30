"""Svar's plain text cards: every completed voice turn of the room, also when no visual card was made.

The product rule (30 Nov): each completed conversation the family had with the room's Voice PE shows in Svar,
newest first. An answer that was only spoken becomes a plain text card (the question as asked, the answer as
spoken), never silently dropped. The text is read from the conversation history the add-on already writes as the
words arrive (``/data/history.jsonl``, history.py), so an add-on restart or install never loses a completed turn.

A turn is the person's words and the assistant's reply after them, inside one explicit wake session. The newest
turn of the conversation that is still open is left out: its reply may still be coming, and the live answer shows
it. A turn that already has a saved visual card (same session, observed during the turn) keeps that card instead.
"""

from __future__ import annotations

import hashlib
import math
import re
import time

from .history import History

SOURCE_LABEL = "Samtale med PodVoice"
TITLE_MAX = 160
SUMMARY_MAX = 600
CONVERSATIONS = 20


def _clip(text: str, maximum: int) -> str:
    if len(text) <= maximum:
        return text
    cut = text[: maximum - 1]
    space = cut.rfind(" ")
    if space > maximum // 2:
        cut = cut[:space]
    return cut.rstrip(" ,.;:-") + "…"


def _words(parts: list[str]) -> str:
    return re.sub(r"\s+", " ", " ".join(parts)).strip()


def _turns(conversation: dict) -> list[dict]:
    turns: list[dict] = []
    current: dict | None = None
    for row in conversation["turns"]:
        text = row.get("text")
        if not isinstance(text, str) or not text.strip():
            continue
        if row.get("dir") == "in":
            if current is None or current["answer"]:
                current = {"started": float(row["ts"]), "ended": float(row["ts"])}
                current.update(question=[], answer=[])
                turns.append(current)
            current["question"].append(text)
        elif row.get("dir") == "out" and current is not None:
            current["answer"].append(text)
            current["ended"] = max(current["ended"], float(row.get("end_ts", row["ts"])))
    return [turn for turn in turns if turn["answer"]]


def text_answers(
    history: History,
    room: str,
    *,
    open_session: str | None,
    visual: list[tuple[str | None, float]],
) -> list[dict]:
    """The room's completed turns as closed ``concise`` history rows, newest first.

    ``visual`` holds (sessionId, observedAt) of the saved visual cards; a turn they belong to gets no text card.
    """
    from .podview_receipts import validated_archive_display

    rows: list[dict] = []
    now = time.time()
    for conversation in history.conversations(CONVERSATIONS, room=room):
        session = conversation.get("session")
        if not isinstance(session, str) or not 0 < len(session) <= 256:
            continue  # Only explicit wake sessions are voice conversations.
        turns = _turns(conversation)
        if session == open_session:
            turns = turns[:-1]
        for index, turn in enumerate(turns):
            until = turns[index + 1]["started"] if index + 1 < len(turns) else math.inf
            if any(owner == session and turn["started"] <= at < until for owner, at in visual):
                continue
            question, answer = _words(turn["question"]), _words(turn["answer"])
            if not question or not answer:
                continue
            seed = f"{room}\n{session}\n{turn['started']!r}".encode()
            receipt = hashlib.sha256(seed).hexdigest()[:32]
            display = validated_archive_display(
                {
                    "receiptId": receipt,
                    "family": "concise",
                    "title": _clip(question, TITLE_MAX),
                    "observedAt": min(turn["ended"], now),
                    "content": {
                        "summary": _clip(answer, SUMMARY_MAX),
                        "sources": [
                            {
                                "id": "source:" + receipt,
                                "kind": "owner_receipt",
                                "receiptId": receipt,
                                "label": SOURCE_LABEL,
                                "scope": "conversation_answer",
                            }
                        ],
                    },
                    "provenance": {"kind": "ai_explanation"},
                }
            )
            if display is not None:
                rows.append({**display, "sessionId": session})
    rows.sort(key=lambda row: row["observedAt"], reverse=True)
    return rows
