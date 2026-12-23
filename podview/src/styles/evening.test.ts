// @vitest-environment node
// The evening colours, read from the stylesheets: every text stays readable on every surface it stands on, the parts
// that keep the day's look get exactly the day's values back, and nothing is left behind when a token is added.
import {readdirSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import {GROUND} from '../panel/evening';
import {TOPIC_TONE} from '../ui/SvarScene';

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8');
const values = (css: string) => new Map([...css.matchAll(/^\s*--color-(pv-[\w-]+):\s*([^;]+);/gm)]
  .map(match => [match[1] ?? '', match[2] ?? ''] as const));
const day = values(read('tokens.css'));
const [evening, kept, darkest] = read('evening.css').split(/^:root\[data-evening\] \[data-\w+\] \{$/m).map(values);

function luminance(hex: string) {
  const channel = (at: number) => {
    const part = parseInt(hex.slice(at, at + 2), 16) / 255;
    return part <= .04045 ? part / 12.92 : ((part + .055) / 1.055) ** 2.4;
  };
  return .2126 * channel(1) + .7152 * channel(3) + .0722 * channel(5);
}
const contrast = (text: string, ground: string, look = evening) => {
  const a = luminance(look?.get(text) ?? day.get(text) ?? ''), b = luminance(look?.get(ground) ?? '');
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
};

const GROUNDS = ['bg', 'surface', 'surface-2', 'entry', 'weather', 'robot', 'light', 'tesla', 'music', 'tasks', 'radio',
  'recipe', 'answer', 'listen', 'placeholder', 'notice-info', 'warning-tint', 'danger-tint', 'voice-open', 'voice-warm',
  'ai-tint', 'robot-active', 'tesla-live'];

describe('the evening look', () => {
  it.each(GROUNDS)('text is readable on %s', ground => {
    for (const ink of ['ink', 'ink-2', 'ink-3']) {
      expect(contrast(`pv-${ink}`, `pv-${ground}`), ink).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each([['on-dark', 'ink'], ['on-dark', 'dark'], ['on-danger', 'danger'], ['on-danger', 'ok'],
    ['on-danger', 'alert'], ['danger', 'surface'], ['danger', 'danger-tint'], ['notice-error-ink', 'danger-tint'],
    ['notice-action-ink', 'notice-action'], ['weather-hour', 'weather'], ['weather-ink', 'weather'],
    ['robot-ink', 'robot'], ['light-ink', 'light'], ['light-on', 'light'], ['tesla-ink', 'tesla'],
    ['tesla-line', 'tesla'], ['music-meta', 'music'], ['recipe-ink', 'recipe'], ['recipe-meta', 'recipe'],
    ['recipe-scaled', 'surface'], ['ink', 'light-disc'], ['voice-ink', 'voice-open'], ['ai-ink', 'ai-tint'],
    ['muted', 'surface']])(
    '%s is readable on %s', (text, ground) => {
      expect(contrast(`pv-${text}`, `pv-${ground}`)).toBeGreaterThanOrEqual(4.5);
    });

  it('the timer, its alarm and the score are warm and still the darkest surface, by their own values', () => {
    expect(luminance(darkest?.get('pv-dark') ?? '')).toBeLessThan(luminance(evening?.get('pv-bg') ?? ''));
    for (const [text, ground] of [['on-dark', 'dark'], ['on-dark-2', 'dark'], ['on-dark-3', 'dark'],
      ['on-dark', 'dark-2'], ['on-dark', 'ink'], ['on-dark', 'ink-2'], ['ink', 'surface'],
      ['ink', 'on-dark'], ['ink-2', 'surface-2'], ['timer-accent', 'dark']] as const)
      expect(contrast(`pv-${text}`, `pv-${ground}`, darkest), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    for (const name of ['../ui/Timer.tsx', '../ui/KitchenTimer.tsx', '../ui/Widget.tsx', '../panel/TimerAlarm.tsx'])
      expect(read(name), name).toContain('data-darkest');
  });

  it('a QR code is dark on light by night too, the way a phone\'s camera reads it', () => {
    const [, ground = '', ink = ''] = /\bbg-(pv-[\w-]+) text-(pv-[\w-]+)/.exec(read('../ui/QrCode.tsx')) ?? [];
    for (const look of [day, evening]) {
      expect(luminance(look?.get(ground) ?? '')).toBeGreaterThan(luminance(look?.get(ink) ?? ''));
      expect(contrast(ink, ground, look)).toBeGreaterThanOrEqual(7);
    }
  });

  it.each(Object.entries(TOPIC_TONE).filter(([, tone]) => !tone.dark))(
    'a filled share and the step Chad stands on are the clearest on an answer\'s table (%s)', (_, tone) => {
      const table = luminance(evening?.get(tone.table.replace('bg-', '')) ?? '');
      const [filled, rest] = (tone.evening ?? [tone.dots, tone.rest]).map(color => (luminance(color) + .05) / (table + .05));
      expect(filled).toBeGreaterThanOrEqual(4.5);
      expect(rest).toBeLessThan(2.4);
      expect(rest).toBeGreaterThan(1.2);
    });

  it('the car\'s lights have one orange day and night, and it is clear on the evening\'s card', () => {
    const light = luminance(day.get('pv-car-light') ?? '');
    for (const card of ['pv-tesla', 'pv-tesla-live'])
      expect((light + .05) / (luminance(evening?.get(card) ?? '') + .05), card).toBeGreaterThanOrEqual(3);
  });

  it('what keeps the day\'s look gets every colour of the day back', () => {
    expect([...kept ?? []]).toEqual([...evening ?? []].map(([name]) => [name, day.get(name)]));
  });

  it('every colour has an evening value or is the same by night on purpose', () => {
    expect([...day.keys()].filter(name => !evening?.has(name))).toEqual(['pv-warning', 'pv-recipe-now',
      'pv-listen-ring', 'pv-timer-accent', 'pv-light-lit', 'pv-car-light', 'pv-today', 'pv-starting', 'pv-night',
      'pv-night-2', 'pv-night-3']);
  });

  // A surface written as a colour of its own stays light in the evening under words that turn light. Kept on purpose:
  // the parts with their own picture (data-daylight) and Ro.
  it('no screen or kit part paints a surface past the tokens', () => {
    const own = ['Rest.tsx', 'SvarArt.tsx', 'rest-offline.tsx'];
    const files = ['../ui', '../panel', '../panel/screens'].flatMap(dir => readdirSync(fileURLToPath(new URL(
      dir, import.meta.url))).filter(name => /(?<!\.test)\.tsx$/.test(name) && !own.includes(name))
      .map(name => `${dir}/${name}`));
    expect(files.length).toBeGreaterThan(40);
    expect(files.filter(name => /\bbg-(\[(#|rgba?\(\d)|white\b(?!\/1\d\b)|black\b)/.test(read(name)))).toEqual([]);
  });

  it('no part fades from the old colour while the values change', () => {
    expect(read('evening.css')).toMatch(/:root\[data-evening-swap\] \*[^{]*\{\s*transition: none !important;/);
  });

  it('the layer that carries the change has the two grounds\' own colours', () => {
    expect(GROUND).toEqual({evening: evening?.get('pv-bg'), day: day.get('pv-bg')});
  });
});
