import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {chooseDestination, resetSpeakers, SELECTED_IDLE_MS, storedSelection, useSpeakers,
  watchSpeakerSelection} from '../../lib/ha/podconnect';

const selected = 'media_player.karla';

beforeEach(() => {
  vi.useFakeTimers();
  chooseDestination(selected);
});

afterEach(() => {
  resetSpeakers();
  vi.useRealTimers();
});

it('long playback survives reload and gives the room back only after ten confirmed quiet minutes', () => {
  const stop = watchSpeakerSelection(selected, 'playing', () => true);
  vi.advanceTimersByTime(SELECTED_IDLE_MS * 3 + 13_000);
  expect(storedSelection()).toBe(selected);
  stop();
  const clear = watchSpeakerSelection(selected, 'paused', () => true);
  vi.advanceTimersByTime(SELECTED_IDLE_MS - 1);
  expect(storedSelection()).toBe(selected);
  vi.advanceTimersByTime(1);
  expect(useSpeakers.getState().nextDestination).toBeNull();
  expect(storedSelection()).toBeNull();
  clear();
});

it('does not treat a lost connection as silence, nor refresh a different choice', () => {
  const stop = watchSpeakerSelection(selected, 'idle', () => false);
  vi.advanceTimersByTime(SELECTED_IDLE_MS);
  expect(useSpeakers.getState().nextDestination).toBe(selected);
  stop();
  const cancel = watchSpeakerSelection(selected, 'playing', () => true);
  chooseDestination('media_player.stue');
  vi.advanceTimersByTime(120_000);
  expect(storedSelection()).toBe('media_player.stue');
  cancel();
});
