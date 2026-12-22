// @vitest-environment node
// The evening colours, read from the stylesheets: every text stays readable on every surface it stands on, the parts
// that keep the day's look get exactly the day's values back, and nothing is left behind when a token is added.
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import {GROUND} from '../panel/evening';
import {TOPIC_TONE} from '../ui/SvarScene';

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8');
const values = (css: string) => new Map([...css.matchAll(/^\s*--color-(pv-[\w-]+):\s*([^;]+);/gm)]
  .map(match => [match[1] ?? '', match[2] ?? ''] as const));
const day = values(read('tokens.css'));
const [evening, kept] = read('evening.css').split(':root[data-evening] [data-daylight] {').map(values);

function luminance(hex: string) {
  const channel = (at: number) => {
    const part = parseInt(hex.slice(at, at + 2), 16) / 255;
    return part <= .04045 ? part / 12.92 : ((part + .055) / 1.055) ** 2.4;
  };
  return .2126 * channel(1) + .7152 * channel(3) + .0722 * channel(5);
}
const contrast = (text: string, ground: string) => {
  const a = luminance(evening?.get(text) ?? day.get(text) ?? ''), b = luminance(evening?.get(ground) ?? '');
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
    ['recipe-scaled', 'surface'], ['voice-ink', 'voice-open'], ['ai-ink', 'ai-tint'], ['muted', 'surface']])(
    '%s is readable on %s', (text, ground) => {
      expect(contrast(`pv-${text}`, `pv-${ground}`)).toBeGreaterThanOrEqual(4.5);
    });

  it.each(Object.entries(TOPIC_TONE).filter(([, tone]) => !tone.dark))(
    'a filled share and the step Chad stands on are the clearest on an answer\'s table (%s)', (_, tone) => {
      const table = luminance(evening?.get(tone.table.replace('bg-', '')) ?? '');
      const [filled, rest] = (tone.evening ?? [tone.dots, tone.rest]).map(color => (luminance(color) + .05) / (table + .05));
      expect(filled).toBeGreaterThanOrEqual(4.5);
      expect(rest).toBeLessThan(2.4);
      expect(rest).toBeGreaterThan(1.2);
    });

  it('what keeps the day\'s look gets every colour of the day back', () => {
    expect([...kept ?? []]).toEqual([...evening ?? []].map(([name]) => [name, day.get(name)]));
  });

  it('every colour has an evening value or is the same by night on purpose', () => {
    expect([...day.keys()].filter(name => !evening?.has(name))).toEqual(['pv-warning', 'pv-recipe-now',
      'pv-listen-ring', 'pv-timer-accent', 'pv-light-lit', 'pv-today', 'pv-starting', 'pv-night', 'pv-night-2',
      'pv-night-3']);
  });

  it('the layer that carries the change has the two grounds\' own colours', () => {
    expect(GROUND).toEqual({evening: evening?.get('pv-bg'), day: day.get('pv-bg')});
  });
});
