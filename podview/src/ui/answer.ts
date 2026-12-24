// A widget's one large answer (owner, 22 Dec): read from two metres, so »71 %«, »5 tilbage« and »Tændt« are the
// biggest thing on the card. A number stands at 40 px with its unit small beside it, words at about 30; what is too
// long for one line steps down or takes two, and is never cut while a smaller step holds it. The widths are the
// typeface's own (Schibsted Grotesk, 800 and 400, in em), so the size is known without measuring the page, and the
// materials know where the text ends.
const widths = (table: Record<string, string>) => new Map(Object.entries(table)
  .flatMap(([width, letters]) => Array.from(letters, letter => [letter, Number(width) / 100] as const)));
const HEAVY = widths({19: ' ', 31: 'ijl.:,·', 38: 'f', 40: 't', 43: '1', 46: 'I-', 47: '°', 48: 'r', 58: 'sz7gFL', 62:
  'caeåE23hovø6', 64: 'knuxy5890bdpq4', 67: 'S', 71: 'BPRTC', 75: 'VGUADKÅ', 78: 'HOØN', 94: 'wmæ%M', 99: 'Æ…',
  100: '—'});
const PLAIN = widths({19: ' ', 28: 'ijl.:,·', 34: 'ft1', 36: 'I', 40: 'r', 43: '°', 49: '-', 53: 'zs7', 57:
  'ackvyåLgxFeh2', 60: 'nu34589bdpqE60oø', 64: 'PSRBT', 68: 'KUV', 73: 'ACDÅGHN…', 77: 'OØ', 88: 'w%mMæ', 93: 'Æ'});
const TRACKING = -0.015;
/** Extra space between the words of a heavy heading, in em. */
const WORD = 0.1;

function widthOf(text: string, size: number, table = HEAVY) {
  const heavy = table === HEAVY;
  return Array.from(text).reduce((sum, letter) => sum + (table.get(letter) ?? 0.65) + (heavy ? TRACKING : 0) +
    (heavy && letter === ' ' ? WORD : 0), 0) * size;
}

/** The context line's width at 17 px (it steps to 15 when that is wider than its place). */
export const contextWidth = (text: string) => widthOf(text, 17, PLAIN);
export const headWidth = (text: string, size: number) => widthOf(text, size);

export interface Answer {
  /** Number and unit pairs (»71« »%«; a time has no unit), or null: words. */
  parts: {value: string; unit: string; space: boolean}[] | null;
  size: number;
  unitSize: number;
  lines: 1 | 2;
  /** The answer's widest line in px, for the material beside it. */
  width: number;
}

// The words over two lines at `size`: the widest line, or null when they do not fit.
function twoLines(text: string, size: number, room: number): number | null {
  const words = text.split(' ');
  let best: number | null = null;
  for (let at = 1; at < words.length; at++) {
    const width = Math.max(widthOf(words.slice(0, at).join(' '), size), widthOf(words.slice(at).join(' '), size));
    if (width <= room && (best === null || width < best)) best = width;
  }
  return best;
}

const PARTS = /^(\d+)(?:(:\d\d)|( ?)(%|\p{L}+)(?: (\d+) (min))?)$/u;

/** How `text` stands in `room` px: `large` is the size words start at (30 in a small card, 32 in a wide one). */
export function answer(text: string, room: number, large = 30): Answer {
  const match = PARTS.exec(text);
  if (match) {
    const [, value = '', clock, space, unit = '', more, moreUnit = ''] = match;
    const parts = clock ? [{value: value + clock, unit: '', space: false}]
      : [{value, unit, space: space !== ''}, ...(more ? [{value: more, unit: moreUnit, space: true}] : [])];
    for (const [size, small] of [[40, unit === '%' ? 24 : 17], [36, unit === '%' ? 22 : 16], [32, 15]] as const) {
      const width = parts.reduce((sum, part) => sum + widthOf(part.value, size) + widthOf(` ${part.unit}`, small), 0);
      if (width <= room) return {parts, size, unitSize: small, lines: 1, width};
    }
  }
  const words = (size: number, lines: 1 | 2, width: number): Answer =>
    ({parts: null, size, unitSize: size, lines, width: Math.min(width, room)});
  for (const size of [large, large - 2, large - 4]) {
    const width = widthOf(text, size);
    if (width <= room) return words(size, 1, width);
  }
  for (const size of [26, 24, 22, 20]) {
    const width = twoLines(text, size, room);
    if (width !== null) return words(size, 2, width);
  }
  // One long word, or a title longer than two lines (it ends in an ellipsis).
  const word = [24, 22, 20, 18].find(size => widthOf(text, size) <= room);
  return word ? words(word, 1, widthOf(text, word)) : text.includes(' ') ? words(20, 2, room) : words(18, 1, room);
}
