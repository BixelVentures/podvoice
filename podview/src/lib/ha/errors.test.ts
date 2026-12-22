import {describe, expect, it} from 'vitest';
import {shortNotice, wishNotice} from '../../panel/ui';
import {NOT_SENT_TEXT, OUTCOME, UNKNOWN_TEXT} from './outcome';
import type {Wish} from './commands';
import {readHaError, reasonText, shortMessage} from './errors';

const haError = (code: string, message: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), {code, ...extra});

const wish = (phase: Wish['phase'], reason: string): Wish =>
  ({key: 'k', entityId: null, value: null, phase, seq: 1, reason, answeredAt: 0, sentAt: 0});

describe('HA errors in short Danish', () => {
  it('classifies known faults independently of the displayed reason', () => {
    expect(readHaError(haError('error', 'HTTP 429')).fault).toBe('rate_limited');
    expect(readHaError(haError('conflict', 'Week has changed')).fault).toBe('conflict');
    expect(readHaError(haError('reauth_required', 'private')).fault).toBe('login');
    expect(readHaError(haError('unrecognized', 'private')).fault).toBeUndefined();
  });

  it('reads PodConnect’s »Native route unavailable« as a refusal with its reason, not as unknown', () => {
    expect(readHaError(haError('home_assistant_error', 'Native route unavailable'))).toEqual(
      {outcome: 'rejected', reason: 'PodConnect kan ikke nå højttaleren lige nu', fault: 'unavailable'});
  });

  it('keeps an unknown outcome only when there is no answer', () => {
    expect(readHaError({code: 3, message: 'Connection lost'})).toEqual({outcome: 'unknown', reason: 'timeout'});
    expect(readHaError(haError('timeout', 'Timeout'))).toEqual({outcome: 'unknown', reason: 'timeout'});
    expect(readHaError(haError('unknown_error', 'Unknown error'))).toMatchObject({outcome: 'unknown'});
    expect(readHaError(haError('home_assistant_error', 'Native command rejected or outcome unknown')))
      .toMatchObject({outcome: 'unknown'});
    expect(readHaError(haError('home_assistant_error', 'Command timed out'))).toMatchObject({outcome: 'unknown'});
    expect(readHaError(3)).toEqual({outcome: 'not_sent', reason: 'not_connected'});
  });

  it('maps translation keys, known messages and HA’s own codes from one table', () => {
    expect(readHaError(haError('service_validation_error', 'Room action not allowed', {
      translation_domain: 'podconnect', translation_key: 'room_action_not_allowed',
      translation_placeholders: {room: 'Børneværelse', action: 'play'},
    })).reason).toBe('Familiens højttalerregler tillader det ikke i Børneværelse');
    expect(readHaError(haError('home_assistant_error', 'Spotify rejected the command: 403')).reason)
      .toBe('Spotify afviste kommandoen');
    expect(readHaError(haError('home_assistant_error', 'Vehicle is offline')).reason).toBe('Bilen er ikke online');
    expect(readHaError(haError('home_assistant_error', 'Rate limit exceeded')).reason)
      .toBe('For mange forespørgsler lige nu · prøv igen om lidt');
    expect(readHaError(haError('home_assistant_error', 'Missing scope vehicle_cmds')).reason)
      .toBe('Ingen adgang · tilladelsen mangler');
    expect(readHaError(haError('unauthorized', 'Unauthorized')).reason).toBe('Ingen adgang i Home Assistant');
    expect(readHaError(haError('not_found', 'Service light.foo not found')).reason)
      .toBe('Funktionen findes ikke i Home Assistant');
  });

  it('falls back to HA’s own message, trimmed, never a stack or an id', () => {
    expect(readHaError(haError('home_assistant_error', 'Robot snapshot unavailable'))).toEqual(
      {outcome: 'rejected', reason: 'Blev afvist · Robot snapshot unavailable'});
    expect(readHaError(haError('service_validation_error',
      'Natskærmen skal starte og slutte på to forskellige tidspunkter')).reason)
      .toBe('Blev afvist · Natskærmen skal starte og slutte på to forskellige tidspunkter');
    expect(shortMessage('Device 0123456789abcdef0123 failed\n  at foo()')).toBe('Device failed');
    expect(shortMessage('Traceback (most recent call last):')).toBe('');
    expect(shortMessage('x'.repeat(200))).toHaveLength(80);
    expect(readHaError(haError('home_assistant_error', '')).reason).toBe('');
  });

  it('the notice says the reason; a refusal without one, and an unknown outcome, keep their plain texts', () => {
    expect(wishNotice(wish('rejected', 'PodConnect kan ikke nå højttaleren lige nu')))
      .toBe('Blev afvist · PodConnect kan ikke nå højttaleren lige nu');
    expect(wishNotice(wish('rejected', ''))).toBe(OUTCOME.rejected);
    expect(wishNotice(wish('rejected', 'rejected'))).toBe(OUTCOME.rejected);
    expect(wishNotice(wish('unknown', 'timeout'))).toBe(UNKNOWN_TEXT);
    expect(wishNotice(wish('not_sent', 'not_connected'))).toBe(NOT_SENT_TEXT);
    // The same words where there is only room for two.
    expect((['not_sent', 'rejected', 'unknown'] as const).map(phase => shortNotice(wish(phase, ''))))
      .toEqual(['Ikke sendt', 'Blev afvist', 'Ikke bekræftet']);
  });

  it('the music bridge’s closed codes read in the same words', () => {
    expect(reasonText('queue_changed')).toBe('Køen skiftede imens · prøv igen');
    expect(reasonText('')).toBe('');
  });
});
