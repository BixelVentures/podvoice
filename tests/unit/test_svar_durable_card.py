"""Svar keeps every answer card the family saw, also after an add-on restart (owner report 30 Nov)."""

from unit.test_answer_card_summarizer import SPORT, FakeSummarizer, answer, search, settle

from gatekeeper.history import History
from gatekeeper.podview_receipts import VisualReceiptOwner


async def test_a_later_search_for_the_same_question_keeps_saving_cards(tmp_path):
    path = tmp_path / "history.jsonl"
    owner, store = object(), VisualReceiptOwner()
    store.bind_history(History(path))
    store.configure_card_summarizer(FakeSummarizer(SPORT))
    # Live answers one question with two delegations (Green 13 Nov): each its own turn and task.
    for call_id, n in (("a", "1"), ("b", "2")):
        ids = dict(turn_id=f"live:1:r{n}", task_id=f"answer:d{n}", delegation_id=f"d{n}")
        search(owner, store, call_id=call_id, **ids)
        answer(owner, store, response_id=f"r{n}", **ids)
        await settle(store)
    assert store.history_persistence_status() == "saved"
    # The next question in the same session is still saved, and both survive a restart.
    ids = dict(turn_id="live:1:r3", task_id="answer:d3", delegation_id="d3", input_revision=2)
    search(owner, store, call_id="c", **ids)
    answer(owner, store, response_id="r3", **ids)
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
