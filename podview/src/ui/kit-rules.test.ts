// @vitest-environment node
// The kit's rules for shadows and transitions (owner, 30 Nov: »skygger forkert«, »skift som cuttes«), read from the
// source of every screen and kit part, so a new ad-hoc shadow or a cutting transition fails here before it is drawn.
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));

function sources(dir: string): {file: string; text: string}[] {
  return readdirSync(join(SRC, dir), {withFileTypes: true}).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [{file: path, text: readFileSync(join(SRC, path), 'utf8')}];
  });
}

const FILES = [...sources('ui'), ...sources('panel'), ...sources('screens')];

// Every arbitrary box shadow's layers: a layer that is not inset and has an offset is elevation.
function elevations(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/shadow-\[([^\]]+)\]/g)) {
    const layers = (match[1] ?? '').split(/,(?![^(]*\))/);
    if (layers.some(layer => !layer.startsWith('inset') && /^-?\d+(px)?_-?[1-9]/.test(layer))) found.push(match[0]);
  }
  for (const match of text.matchAll(/boxShadow:\s*[`'"]([^`'"]+)/g)) {
    if (!/^(inset|none)/.test(match[1] ?? '')) found.push(match[0]);
  }
  return found;
}

describe('one typeface (owner, 22 Dec)', () => {
  it('no number, time or word is set in another family than PodView\'s', () => {
    const tokens = readFileSync(join(SRC, 'styles/tokens.css'), 'utf8');
    expect([...tokens.matchAll(/^\s*--font-(pv[a-z-]*):/gm)].map(match => match[1])).toEqual(['pv']);
    expect(FILES.filter(({text}) => /\bfont-(pv-)?(mono|serif)\b/.test(text)).map(({file}) => file)).toEqual([]);
  });
});

describe('the kit\'s shadows', () => {
  it('exactly three elevations (lift, float, overlay) as tokens; no screen or kit part draws its own', () => {
    const tokens = readFileSync(join(SRC, 'styles/tokens.css'), 'utf8');
    const shadows = [...tokens.matchAll(/^\s*--shadow-(pv-[a-z]+):/gm)].map(match => match[1]);
    expect(shadows).toEqual(['pv-lift', 'pv-float', 'pv-overlay', 'pv-edge', 'pv-key']);
    // Tailwind's own shadow scale is off.
    expect(tokens).toContain('--shadow-*: initial;');
    const adHoc = FILES.flatMap(({file, text}) => elevations(text).map(found => `${file}: ${found}`));
    expect(adHoc).toEqual([]);
  });

  it('a shadow is never paint: nothing fills an area with a shadow', () => {
    const paint = FILES.filter(({text}) => /shadow-\[0_-?\d+px_0_0_var\(--color/.test(text)).map(({file}) => file);
    expect(paint).toEqual([]);
  });
});

describe('the kit\'s transitions', () => {
  it('nothing waits for the old to leave (mode="wait") and nothing leaves in no time', () => {
    const cuts = FILES.flatMap(({file, text}) => [
      ...(text.includes('mode="wait"') ? [`${file}: mode="wait"`] : []),
      ...[...text.matchAll(/exit=\{\{[^}]*transition:\s*\{duration:\s*0\}/g)].map(match => `${file}: ${match[0]}`),
    ]);
    expect(cuts).toEqual([]);
  });

  it('the hairline under the topbar is the shell\'s alone', () => {
    const owners = FILES.filter(({text}) => text.includes('data-scroll-divider')).map(({file}) => file);
    expect(owners).toEqual(['panel/Shell.tsx']);
  });
});

describe('the kit\'s press rule', () => {
  it('only a tap presses: React Aria\'s Button and ToggleButton are used through TapButton and TapToggle alone', () => {
    // Owner, 2 Dec: scrolling the queue started songs (its rows used React Aria's Button directly, which presses on
    // a release however far the finger travelled). One rule in the kit (Button.tsx), so no list can miss it again.
    const direct = FILES.filter(({file, text}) => file !== 'ui/Button.tsx' &&
      [...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'react-aria-components'/g)]
        .some(match => /(^|[\s,])(Button|ToggleButton)(\s+as\s+\w+)?\s*(,|$)/.test(match[1] ?? '')))
      .map(({file}) => file);
    expect(direct).toEqual([]);
  });
});
