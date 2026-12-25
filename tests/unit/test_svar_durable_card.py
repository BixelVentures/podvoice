"""Svar keeps every answer card the family saw, also after an add-on restart (owner report 30 Nov)."""

import asyncio
import threading

import pytest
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


@pytest.mark.parametrize("revoke", [False, True])
async def test_slow_card_storage_never_stalls_live_fragments(tmp_path, monkeypatch, revoke):
    path = tmp_path / "history.jsonl"
    history = History(path)
    owner, store = object(), VisualReceiptOwner()
    store.bind_history(history)
    store.configure_card_summarizer(FakeSummarizer(SPORT))
    loop = asyncio.get_running_loop()
    started, release = asyncio.Event(), threading.Event()
    rewrite = history._rewrite
    progressed = []

    def slow(lines):
        loop.call_soon_threadsafe(started.set)
        progressed.append(release.wait(2))
        return rewrite(lines)

    monkeypatch.setattr(history, "_rewrite", slow)
    search(owner, store)
    assert answer(owner, store)
    try:
        await asyncio.wait_for(started.wait(), 4)
        assert store.snapshot("kitchen", owner)["items"]
        assert store.history_persistence_status() == "pending"
        history.append_fragment("kitchen", "out", "One", session="session", generation=1)
        history.append_fragment("kitchen", "out", "Two", session="session", generation=1)
        if revoke:
            store.revoke("kitchen", owner, "session", 1)
            assert not store.history("kitchen", owner)["items"]
    finally:
        release.set()
    await settle(store)
    await store.aclose()
    assert progressed and all(progressed)
    assert len(History(path).visual_snapshots()) == (0 if revoke else 1)
    text = path.read_text()
    assert text.index("One") < text.index("Two")


@pytest.mark.parametrize("target,expected", [("kitchen", 0), (None, 0), ("elsewhere", 1)])
async def test_clear_while_card_queued_only_affects_the_cleared_rooms(tmp_path, target, expected):
    path = tmp_path / "history.jsonl"
    history = History(path)
    owner, store = object(), VisualReceiptOwner()
    store.bind_history(history)
    store.configure_card_summarizer(FakeSummarizer(SPORT))
    async with store._write_lock:
        search(owner, store)
        assert answer(owner, store)
        async with asyncio.timeout(3):
            while not store._writes:  # noqa: ASYNC110
                await asyncio.sleep(0)
        assert history.clear(target)
    await settle(store)
    assert len(History(path).visual_snapshots()) == expected
    assert len(store.history("kitchen", owner)["items"]) == expected


@pytest.mark.parametrize("reason", ["panel", "privacy", "stop-word", "live-fault"])
async def test_wall_stop_retires_live_reads_but_keeps_published_cards_only_for_panel(
    tmp_path, reason, monkeypatch
):
    from integration.test_thin import ROOM, LiveFake, _build

    events = []

    def report(action, code, *, count=1, cause=None):
        events.append((action, code, count, cause))

    monkeypatch.setattr("gatekeeper.podview_receipts.record_voice_event", report)
    path = tmp_path / "history.jsonl"
    owner, store = object(), VisualReceiptOwner()
    store.bind_history(History(path))
    store.configure_card_summarizer(FakeSummarizer(SPORT))
    session = _build(LiveFake())[0]
    session._presentation_owner = owner
    session.tools.podview_receipts = store
    await session.start()
    try:
        await session.wake()
        binding = dict(session_id=session._history_session, session_epoch=session._epoch)
        search(owner, store, **binding)
        assert answer(owner, store, **binding)
        await settle(store)
        previous = store.history(ROOM, owner)
        assert len(previous["items"]) == 1
        assert store.snapshot(ROOM, owner)["items"]

        # A second question is still being illustrated when the user stops.
        store.configure_card_summarizer(FakeSummarizer(SPORT, delay=1))
        search(owner, store, **binding, input_revision=2)
        assert answer(owner, store, **binding, input_revision=2)
        assert "pending" in store.snapshot(ROOM, owner)
        await session.stop(reason)
        await settle(store)
        snapshot = store.snapshot(ROOM, owner)
        assert "pending" not in snapshot
        assert snapshot["items"] == []
        assert events[:2] == [("card_publish", "ok", 1, None), ("card_archive", "ok", 1, None)]
        if reason == "panel":
            assert store.history(ROOM, owner) == previous
            assert events[2:] == [("card_skip", "ok", 1, "panel_cancelled")]
        else:
            assert store.history(ROOM, owner)["items"] == []
            cause = {"privacy": "privacy", "stop-word": "stop", "live-fault": "error"}[reason]
            assert events[2:] == [
                ("card_skip", "ok", 1, "revoked"),
                ("card_revoked", "blocked" if cause == "error" else "ok", 1, cause),
            ]
    finally:
        await session.aclose()
        await store.aclose()
    restarted = VisualReceiptOwner()
    restarted.bind_history(History(path))
    assert restarted.history(ROOM, object())["items"] == (
        previous["items"] if reason == "panel" else []
    )


@pytest.mark.parametrize("after", ["idle", "privacy", "panel", "next_session", "clear"])
async def test_final_answer_illustration_can_finish_after_idle_only_while_read_authority_survives(
    tmp_path, after
):
    owner, store = object(), VisualReceiptOwner()
    storage = History(tmp_path / "history.jsonl")
    store.bind_history(storage)
    store.configure_card_summarizer(FakeSummarizer(SPORT))
    active = True
    search(owner, store)
    assert answer(
        owner,
        store,
        current=lambda: active,
        read_current=lambda sealed: sealed and after != "next_session",
    )
    store.complete("kitchen", owner, "session", 1)
    active = False
    if after in {"privacy", "panel"}:
        store.revoke("kitchen", owner, "session", 1, cause=after)
    if after == "clear":
        storage.clear("kitchen")
    await settle(store)
    assert len(store.history("kitchen", owner)["items"]) == (1 if after == "idle" else 0)
    if after == "idle":
        assert store.snapshot("kitchen", owner)["readOnlyCompleted"]
    await store.aclose()


async def test_wall_automatic_webrtc_close_keeps_an_archived_answer_without_playback_ack(tmp_path):
    from integration.test_thin import ROOM, LiveFake, _build

    owner, store = object(), VisualReceiptOwner()
    path = tmp_path / "history.jsonl"
    store.bind_history(History(path))
    store.configure_card_summarizer(FakeSummarizer(SPORT))
    session = _build(LiveFake())[0]
    session._presentation_owner = owner
    session.tools.podview_receipts = store
    await session.start()
    try:
        await session.wake()
        binding = dict(session_id=session._history_session, session_epoch=session._epoch)
        search(owner, store, **binding)
        assert answer(owner, store, **binding)
        await settle(store)
        previous = store.history(ROOM, owner)
        assert len(previous["items"]) == 1
        await session.stop("live-browser-drain-unconfirmed")
        await settle(store)
        assert store.history(ROOM, owner) == previous
    finally:
        await session.aclose()
        await store.aclose()
    restarted = VisualReceiptOwner()
    restarted.bind_history(History(path))
    assert restarted.history(ROOM, object())["items"] == previous["items"]
