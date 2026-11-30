"""Svar keeps every answer card the family saw, also after an add-on restart (owner report 30 Nov)."""

from unit.test_answer_card_summarizer import SPORT, FakeSummarizer, search, settle

from gatekeeper.history import History
from gatekeeper.podview_receipts import VisualReceiptOwner


async def test_a_later_search_for_the_same_question_keeps_saving_cards(tmp_path):
    path = tmp_path / "history.jsonl"
    owner, store = object(), VisualReceiptOwner()
    store.bind_history(History(path))
    store.configure_card_summarizer(FakeSummarizer(SPORT))
    # Live answers one question with two delegations (Green 13 Nov): each its own turn and task.
    search(owner, store, call_id="a", turn_id="live:1:r1", task_id="answer:d1", delegation_id="d1")
    await settle(store)
    search(owner, store, call_id="b", turn_id="live:1:r2", task_id="answer:d2", delegation_id="d2")
    await settle(store)
    assert store.history_persistence_status() == "saved"
    # The next question in the same session is still saved, and both survive a restart.
    search(
        owner,
        store,
        call_id="c",
        turn_id="live:1:r3",
        task_id="answer:d3",
        delegation_id="d3",
        input_revision=2,
    )
    await settle(store)
    restarted = VisualReceiptOwner()
    restarted.bind_history(History(path))
    assert len(restarted.history("kitchen", object())["items"]) == 2


async def test_an_addon_restart_keeps_the_last_conversations_saved_cards(tmp_path):
    from integration.test_thin import ROOM, LiveFake, _build
    from unit.test_podview_receipts import offer, selected_store

    path = tmp_path / "history.jsonl"
    session = _build(LiveFake())[0]
    store = selected_store()
    store.bind_history(History(path))
    session.tools.podview_receipts = store
    await session.start()
    try:
        await session.wake()
        await session.stop("model-close")  # The conversation ended well ...
        assert offer(
            store,
            owner=session,
            room_id=ROOM,
            session_id=session._history_session,
            session_epoch=session._epoch,
            current=lambda: True,
        )
        await store._selection
        assert len(store.history(ROOM, session)["items"]) == 1
    finally:
        await session.aclose()  # ... and the add-on is then restarted (an install).
    restarted = VisualReceiptOwner()
    restarted.bind_history(History(path))
    assert len(restarted.history(ROOM, object())["items"]) == 1


class Room:
    """The room's voice session as the receipt owner sees it."""

    def __init__(self, session="", active=False):
        self._history_session, self._active = session, active


def said(history, session, *turns, start=1000.0):
    for offset, (direction, text) in enumerate(turns):
        history.append_fragment(
            "kitchen", direction, text, session=session, generation=1, ts=start + offset * 10
        )


def test_a_spoken_only_answer_is_a_plain_text_card_that_survives_a_restart(tmp_path):
    path = tmp_path / "history.jsonl"
    history = History(path)
    said(history, "kitchen:1", ("in", "Hvad er klokken?"), ("out", "Den er kvart over tolv."))
    store = VisualReceiptOwner()
    store.bind_history(history)
    item = store.history("kitchen", Room())["items"][0]
    assert (item["family"], item["title"]) == ("concise", "Hvad er klokken?")
    assert item["content"]["summary"] == "Den er kvart over tolv."
    assert item["content"]["sources"][0]["label"] == "Samtale med PodVoice"
    assert item["sessionId"] == "kitchen:1" and item["provenance"] == {"kind": "ai_explanation"}
    restarted = VisualReceiptOwner()
    restarted.bind_history(History(path))
    assert restarted.history("kitchen", Room())["items"] == [item]


def test_text_cards_are_newest_first_and_wait_for_the_open_turn(tmp_path):
    history = History(tmp_path / "history.jsonl")
    said(history, "kitchen:1", ("in", "Første?"), ("out", "Første svar."), start=1000)
    said(history, "kitchen:2", ("in", "Anden?"), ("out", "Andet svar."), start=2000)
    said(history, "kitchen:2", ("in", "Tredje?"), ("out", "Tredje svar"), start=2100)
    store = VisualReceiptOwner()
    store.bind_history(history)
    talking = store.history("kitchen", Room("kitchen:2", active=True))
    assert [i["title"] for i in talking["items"]] == ["Anden?", "Første?"]
    ended = store.history("kitchen", Room("kitchen:2"))
    assert [i["title"] for i in ended["items"]] == ["Tredje?", "Anden?", "Første?"]
    assert ended["revision"] > talking["revision"]
    assert ended["receiptIds"] == [i["receiptId"] for i in ended["items"]]


def test_a_turn_with_a_saved_visual_card_keeps_the_card_not_a_text_copy(tmp_path):
    import asyncio

    from unit.test_podview_receipts import offer, selected_store

    history = History(tmp_path / "history.jsonl")
    store = selected_store()
    store.bind_history(history)
    owner = Room("session")

    async def admit():
        said(history, "session", ("in", "Hvornår blev Rundetårn bygget?"), start=0)
        assert offer(store, owner=owner, session_id="session")
        await store._selection
        said(history, "session", ("out", "I 1642."), start=1)

    asyncio.run(admit())
    items = store.history("kitchen", owner)["items"]
    assert [i["family"] for i in items] == ["fact-card"]


async def test_one_failed_save_is_retried_by_the_next_answer_and_saving_recovers(tmp_path):
    from unit.test_answer_history57 import admit
    from unit.test_podview_receipts import selected_store

    path = tmp_path / "history.jsonl"
    history = History(path)
    store = selected_store()
    store.bind_history(history)
    owner = object()
    rewrite, failures = history._rewrite, [1]

    def hiccup(lines):
        if failures:
            failures.pop()  # One eMMC hiccup: the write fails once.
            history.visual_saved = False
            return False
        return rewrite(lines)

    history._rewrite = hiccup
    first = await admit(store, owner, "first", "call-1")
    assert store.history_persistence_status() == "not_saved"
    second = await admit(store, owner, "second", "call-2")
    assert store.history_persistence_status() == "saved"
    restarted = VisualReceiptOwner()
    restarted.bind_history(History(path))
    saved = [row["receiptId"] for row in restarted.history("kitchen", object())["items"]]
    assert saved == [second["receiptId"], first["receiptId"]]
