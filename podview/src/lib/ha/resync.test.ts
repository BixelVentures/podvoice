// A wake fires visibilitychange and pageshow together: one resync (one round of reads), not two.
import {describe, expect, it, vi} from 'vitest';
import {createQueryClient} from '../query/client';
import {createFakeHass} from './ha-fixture';
import {callService, createHaTransport, haKeys, LINK_GRACE} from './transport';
import {installResync, RESYNC_QUIET_MS} from './resync';
import type {HaTransport} from './transport';

describe('resync on wake', () => {
  it('leaves a disconnected snapshot untouched until HA reconnects, then reads once', () => {
    const client = createQueryClient();
    const source = createHaTransport(client);
    const fake = createFakeHass();
    source.setHass(fake.hass);
    fake.setConnected(false);
    source.setHass(fake.hass);
    const observed = vi.fn();
    const unwatch = source.onEntity((entity, id) => {
      if (id === 'light.kokken_o') observed(entity);
    });
    const stop = installResync(source);
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
      expect(observed).not.toHaveBeenCalled();
      expect(client.getQueryData(haKeys.link)).toMatchObject({connected: false, generation: 0});
      expect(source.read('light.kokken_o')?.state).toBe('off');
      fake.patch('light.kokken_o', 'on');
      fake.setConnected(true);
      source.setHass(fake.hass);
      window.dispatchEvent(new Event('pageshow'));
      expect(client.getQueryData(haKeys.link)).toMatchObject({connected: true, generation: 1});
      expect(observed).toHaveBeenCalledTimes(1);
      expect(source.read('light.kokken_o')?.state).toBe('on');
      expect(fake.calls).toHaveLength(0);
      expect(fake.ws).toHaveLength(0);
    } finally {
      stop();
      unwatch();
      client.clear();
    }
  });

  it('sees a closed HA socket before the panel gets a new hass, then waits for the fresh handoff', async () => {
    vi.useFakeTimers();
    const oldGrace = LINK_GRACE.ms;
    LINK_GRACE.ms = 2000;
    const client = createQueryClient();
    const source = createHaTransport(client);
    const fake = createFakeHass();
    const socket = {...fake.hass.connection, connected: true};
    source.setHass({...fake.hass, connection: socket});
    const stop = installResync(source);
    try {
      socket.connected = false; // The latest hass still says true.
      document.dispatchEvent(new Event('visibilitychange'));
      expect(source.current()?.connected).toBe(true);
      expect(source.connected()).toBe(false);
      expect(client.getQueryData(haKeys.link)).toMatchObject({connected: true, generation: 0});
      vi.advanceTimersByTime(2000);
      expect(client.getQueryData(haKeys.link)).toMatchObject({connected: false, generation: 0});
      socket.connected = true;
      window.dispatchEvent(new Event('pageshow'));
      const call = {domain: 'light', service: 'turn_on', entityId: 'light.kokken_o'} as const;
      expect(await callService(call, source)).toMatchObject({ok: false, outcome: 'not_sent'});
      expect(source.read('light.kokken_o')?.state).toBe('off');
      fake.patch('light.kokken_o', 'on');
      source.setHass({...fake.hass, connection: socket});
      expect(source.read('light.kokken_o')?.state).toBe('on');
      expect(client.getQueryData(haKeys.link)).toEqual({connected: true, generation: 1, lostAt: null});
      expect(fake.calls).toHaveLength(0);
      expect(fake.ws).toHaveLength(0);
    } finally {
      stop();
      client.clear();
      LINK_GRACE.ms = oldGrace;
      vi.useRealTimers();
    }
  });

  it('a wake (visibilitychange and pageshow) is one resync; a later wake is another', () => {
    let at = 1000;
    const resync = vi.fn();
    const stop = installResync({resync} as unknown as HaTransport, window, () => at);
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
      expect(resync).toHaveBeenCalledTimes(1);
      at += RESYNC_QUIET_MS;
      window.dispatchEvent(new Event('pageshow'));
      expect(resync).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  });
});

it('refreshes on iPad host-only return or sustained blur, never on ordinary focus changes', () => {
  let at = 1000;
  const resync = vi.fn();
  const host = new EventTarget();
  Object.assign(host, {document: new EventTarget()});
  const child = new EventTarget() as Window;
  Object.assign(child, {parent: host, document, navigator: {platform: 'MacIntel', maxTouchPoints: 5}});
  const stop = installResync({resync} as unknown as HaTransport, child, () => at);
  try {
    host.dispatchEvent(new Event('pageshow'));
    expect(resync).toHaveBeenCalledTimes(1);
    child.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
    at += 2500;
    child.dispatchEvent(new Event('focus'));
    child.dispatchEvent(new Event('blur'));
    at += 100;
    child.dispatchEvent(new Event('focus'));
    expect(resync).toHaveBeenCalledTimes(1);
    child.dispatchEvent(new Event('blur'));
    at += 3500;
    child.dispatchEvent(new Event('focus'));
    expect(resync).toHaveBeenCalledTimes(2);
  } finally { stop(); }
  at += 3000;
  host.dispatchEvent(new Event('pageshow'));
  expect(resync).toHaveBeenCalledTimes(2);
});

it('keeps a healthy Mac window current on refocus but still notices a closed socket and a real wake', () => {
  let at = 0;
  const client = createQueryClient();
  const source = createHaTransport(client);
  const fake = createFakeHass();
  const socket = {...fake.hass.connection, connected: true};
  source.setHass({...fake.hass, connection: socket});
  const host = new EventTarget();
  Object.assign(host, {document: new EventTarget()});
  const child = new EventTarget() as Window;
  Object.assign(child, {parent: host, document, navigator: {platform: 'MacIntel', maxTouchPoints: 0}});
  const stop = installResync(source, child, () => at);
  const refocus = () => {
    host.dispatchEvent(new Event('blur'));
    at += 10_000;
    child.dispatchEvent(new Event('focus'));
  };
  try {
    refocus();
    refocus();
    expect(client.getQueryData(haKeys.link)).toMatchObject({connected: true, generation: 0});
    host.dispatchEvent(new Event('pageshow'));
    expect(client.getQueryData(haKeys.link)).toMatchObject({connected: true, generation: 1});
    socket.connected = false;
    refocus();
    expect(client.getQueryData(haKeys.link)).toMatchObject({connected: false, generation: 1});
    socket.connected = true;
    expect(source.connected()).toBe(false);
    source.setHass({...fake.hass, connection: socket});
    expect(client.getQueryData(haKeys.link)).toMatchObject({connected: true, generation: 2});
    expect(fake.calls).toHaveLength(0);
  } finally {
    stop();
    client.clear();
  }
});
