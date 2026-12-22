// Opskrifter: the pure functions the catalog and the recipe page are drawn from (no DOM), with the old wall page's
// words (podview/src/screens/recipe/model.ts before 2.1.42).
import type {Recipe} from '../../lib/ha/recipes';

export interface RecipeGroup {
  title: string;
  lines: string[];
}

export const collator = new Intl.Collator('da');
export const recipeId = (recipe: Recipe) => recipe.source.url;
export const recipeCount = (count: number) => (count === 1 ? '1 opskrift' : `${String(count)} opskrifter`);
export const categoriesOf = (recipe: Recipe) => (recipe.categories?.length ? recipe.categories : ['Øvrige']);
// The catalogue's filter row holds »Alle« and at most this many categories.
export const RECIPE_FILTERS = 6;

// Number ranges read with an en dash (»12–15 min.«), as on the canvas; dates stay untouched.
const RANGE = /(?<![\d.,:-])(\d{1,3}(?:[.,]\d+)?) ?- ?(\d{1,3}(?:[.,]\d+)?)(?![\d-])/g;
export const rangeDash = (value: string) => value.replace(RANGE, '$1–$2');

// Every category with its number of recipes: most recipes first, ties alphabetically.
export function rankCategories(recipes: readonly Recipe[]): {name: string; count: number}[] {
  const counts = new Map<string, number>();
  for (const recipe of recipes) {
    for (const name of new Set(categoriesOf(recipe))) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, count]) => ({name, count}))
    .sort((a, b) => b.count - a.count || collator.compare(a.name, b.name));
}

// The catalogue in a category (null = Alle), alphabetically.
export function catalog(recipes: readonly Recipe[], category: string | null): Recipe[] {
  return recipes
    .filter(recipe => category === null || categoriesOf(recipe).includes(category))
    .sort((a, b) => collator.compare(a.title, b.title));
}

export const groupsOf = (recipe: Recipe): RecipeGroup[] =>
  recipe.groups ?? [{title: 'Råvarer', lines: recipe.ingredients ?? []}];

// ---- Facts: the yield and ONE time, short and normalised (owner, 27 Nov) ------------------------------------------
// Every recipe shows the same facts in the same order and form: what it yields (»15 stk.«, »4 pers.«) and one time,
// the total when the source gives one, else the rise (what a day is planned around), else the cooking, else the
// baking. A field that says there is nothing (»Ingen hævetid«) is not a fact and is never shown.

// »Ingen hævetid«, »Ikke nødvendigt«, »0 min.«: the source saying there is nothing.
const NOTHING = /^(?:ingen|ikke|intet|0\s*min)\b/i;

// Shorter words for the same thing: »min.« → »min«, »timer«/»time« → »t«, »Ca.« → »ca.«, »personer« → »pers.«.
function shorten(value: string): string {
  return rangeDash(value.trim())
    .replace(/^ca\.?\s*/i, 'ca. ')
    .replace(/\bmin(?:utter)?\.?(?=\s|$)/gi, 'min')
    .replace(/(\d)\s*(?:timer|time)\b/gi, '$1 t')
    .replace(/\bpersoner\b/gi, 'pers.')
    .replace(/\s+/g, ' ')
    .replace(/^\p{Lu}(?=\p{Ll})/u, letter => letter.toLocaleLowerCase('da-DK'));
}

const present = (value: string | undefined): value is string => !!value?.trim() && !NOTHING.test(value.trim());

/** The recipe's yield, short (»15 stk.«, »4 pers.«, »8–10 stk.«, »ca. 15 stk.«), or null when it gives none. */
export function yieldOf(recipe: Recipe): string | null {
  return present(recipe.portions) ? shorten(recipe.portions) : null;
}

/** The recipe's one time, short (»45 min i alt«, »2–3 t hævning«, »12–15 min bagetid«), or null. */
export function timeOf(recipe: Recipe): string | null {
  const time = [recipe.totalTime, recipe.waiting, recipe.cookingTime, recipe.baking].find(present);
  if (!time) return null;
  return shorten(time);
}

/** The facts in their fixed order (the yield, then the time); only the ones that exist. */
export function factsOf(recipe: Recipe): string[] {
  return [yieldOf(recipe), timeOf(recipe)].filter((value): value is string => value !== null);
}

/** Facts as one line (»15 stk. · 2–3 t hævning«): the line starts with a capital, as any line does. */
export function factsLine(facts: readonly (string | null)[]): string {
  const line = facts.filter((value): value is string => !!value).join(' · ');
  return line.charAt(0).toLocaleUpperCase('da-DK') + line.slice(1);
}

// The phase title that starts at a step, if the recipe names its phases.
export const phaseAt = (recipe: Recipe, step: number) => recipe.phases?.[String(step)] ?? null;

// The first step not yet done, or −1 when every step is.
export const nextStep = (recipe: Recipe, done: readonly number[]) =>
  recipe.steps.findIndex((_, index) => !done.includes(index));

// »Trin N af M« for the step in progress (the last one when all are ticked).
export function progressOf(recipe: Recipe, done: readonly number[]): {step: number; total: number; label: string} {
  const total = recipe.steps.length;
  const next = nextStep(recipe, done);
  const step = next === -1 ? total : next + 1;
  return {step, total, label: next === -1 ? 'Alle trin er gjort' : `Trin ${String(step)} af ${String(total)}`};
}

// ---- Portions (O2/O9) and amounts --------------------------------------------------------------------------------

// The fractions the wall writes (»½ tsk«), as values and back.
const FRACTIONS: Record<string, number> = {'¼': 0.25, '½': 0.5, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3};
const FRACTION_SIGNS: [number, string][] = [[0.25, '¼'], [0.5, '½'], [0.75, '¾']];

// One amount at the start of a line: »350«, »1½«, »1 1/2«, »½«, »0,5«, »1/2«.
const AMOUNT = String.raw`(?:\d+(?:[.,]\d+)?(?: ?[¼½¾⅓⅔]| \d\/\d)?|[¼½¾⅓⅔]|\d\/\d)`;
// The units an amount may carry; anything else is part of the ingredient's name (»2 æg«).
const UNITS = ['kg', 'g', 'l', 'dl', 'cl', 'ml', 'tsk', 'spsk', 'stk.', 'stk', 'fed', 'nip', 'håndfuld', 'knsp',
  'bdt', 'ds', 'pk'];
const QUANTITY = new RegExp(
  String.raw`^(ca\. ?)?(${AMOUNT})(?: ?[–-] ?(${AMOUNT}))?(?: (${UNITS.map(unit => unit.replace('.', String.raw`\.`))
    .join('|')}))?(?= |$)`, 'i');

export function amountValue(text: string): number {
  const trimmed = text.trim();
  const sign = Object.keys(FRACTIONS).find(key => trimmed.endsWith(key));
  if (sign) {
    const whole = trimmed.slice(0, -sign.length).trim();
    return (whole ? Number(whole.replace(',', '.')) : 0) + (FRACTIONS[sign] ?? 0);
  }
  const mixed = /^(\d+) (\d)\/(\d)$/.exec(trimmed);
  if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  const fraction = /^(\d)\/(\d)$/.exec(trimmed);
  if (fraction) return Number(fraction[1]) / Number(fraction[2]);
  return Number(trimmed.replace(',', '.'));
}

export interface Quantity {
  /** »Ca. « when the recipe says so. */
  about: boolean;
  from: number;
  to: number | null;
  unit: string;
  /** The ingredient without its amount (»koldt vand«). */
  text: string;
}

// The amount and unit an ingredient line starts with, or null (»Sesamfrø«, »Fintrevet skal af ½ citron«).
export function quantityOf(line: string): Quantity | null {
  const match = QUANTITY.exec(line.trim());
  if (!match) return null;
  const from = amountValue(match[2] ?? '');
  const to = match[3] ? amountValue(match[3]) : null;
  if (!Number.isFinite(from) || (to !== null && !Number.isFinite(to))) return null;
  const text = line.trim().slice(match[0].length).trim();
  if (!text) return null;
  return {about: !!match[1], from, to, unit: match[4]?.toLowerCase() ?? '', text};
}

// Grams and millilitres read as whole numbers (to 5 from 100, as the canvas rounds); a litre or kilo with one
// decimal; things counted one by one (æg, stk., fed, a bundle or a tin: no unit, or a counting unit) to whole numbers
// or halves (G7 ruling: never »2¾ æg«); measures (tsk, spsk, dl) to the nearest quarter, written with ¼ ½ ¾.
const WHOLE = new Set(['g', 'ml', 'cl']);
const DECIMAL = new Set(['kg', 'l']);
const COUNTED = new Set(['', 'stk', 'stk.', 'fed', 'bdt', 'ds', 'pk', 'håndfuld']);
export function formatAmount(value: number, unit: string): string {
  if (WHOLE.has(unit)) return String(value >= 100 ? Math.round(value / 5) * 5 : Math.max(1, Math.round(value)));
  if (DECIMAL.has(unit)) return (Math.round(value * 10) / 10).toLocaleString('da-DK');
  if (COUNTED.has(unit)) {
    const halves = Math.max(1, Math.round(value * 2));
    return `${halves >= 2 ? String(Math.floor(halves / 2)) : ''}${halves % 2 ? '½' : ''}`;
  }
  const quarters = Math.max(1, Math.round(value * 4));
  const whole = Math.floor(quarters / 4);
  const sign = FRACTION_SIGNS.find(([part]) => part === (quarters % 4) / 4)?.[1] ?? '';
  return `${whole ? String(whole) : ''}${sign}` || '¼';
}

// An ingredient's amount column at `factor` times the recipe (»350 ml«, »2«, »4–6 dl«), or null without one.
export function scaledAmount(quantity: Quantity, factor: number): string {
  const one = (value: number) => formatAmount(value * factor, quantity.unit);
  const amount = quantity.to === null ? one(quantity.from) : `${one(quantity.from)}–${one(quantity.to)}`;
  const unit = quantity.unit === 'stk' || quantity.unit === 'stk.' ? '' : quantity.unit;
  return `${quantity.about ? 'ca. ' : ''}${amount}${unit ? ` ${unit}` : ''}`;
}

export interface Portions {
  base: number;
  /** The word after the number (»stk.«, »personer«, »bagels«). */
  unit: string;
  step: number;
  min: number;
  max: number;
}

// The recipe's yield as a number the stepper can change (»15 stk.«, »4 personer«, »Ca. 15 stk.«); a range
// (»8–10 stk.«) or no number is not scaled.
export function portionsOf(recipe: Recipe): Portions | null {
  const match = /^(?:ca\.\s*)?(\d{1,3})\s+(\S.*)$/i.exec(recipe.portions?.trim() ?? '');
  if (!match || /^[–-]/.test(match[2] ?? '')) return null;
  const base = Number(match[1]);
  if (!base) return null;
  const step = base >= 10 ? 5 : 1;
  return {base, unit: match[2] ?? '', step, min: step, max: Math.max(base, Math.min(40, base * 4))};
}

// ---- Step timers (O3) --------------------------------------------------------------------------------------------

// The first duration a step names (»hvile 30–60 min.« → 30 min, »ca. 2–3 timer« → 2 t): a range starts at its
// shorter end, as the canvas's step timers do. Hours and minutes said together are one time (»1 time og 30 minutter«),
// and halves are read as people write them (»1½ time«, »1 1/2 time«, »en halv time«, »halvanden time«). None when the
// step names no time.
const MINUTES = String.raw`min\b|minut(?:ter)?\b`;
const DURATION = new RegExp(String.raw`(?:(${AMOUNT})(?:\s?[–-]\s?${AMOUNT})?|` +
  String.raw`(?:^|[^\wæøåé])(halvanden|(?:en )?halv|en|én))\s?` +
  String.raw`(${MINUTES}|timer?\b|t\b\.?)(?:\s*(?:og\s+|,\s*)?(\d{1,2})\s?(?:${MINUTES}))?`, 'i');

const wordOf = (text: string) => (/^halvanden$/i.test(text) ? 1.5 : /halv$/i.test(text) ? 0.5 : 1);

export function stepMinutes(step: string): number | null {
  const match = DURATION.exec(step);
  if (!match) return null;
  const [, number, word = '', unit = '', more] = match;
  const value = number ? amountValue(number) : wordOf(word);
  const minutes = /^min/i.test(unit) ? value : value * 60 + Number(more ?? 0);
  return Number.isFinite(minutes) && minutes >= 1 && minutes <= 24 * 60 ? Math.round(minutes) : null;
}

// »30 min«, »2 t«, »1½ t«, »1 t 20 min«.
export function minutesLabel(minutes: number): string {
  if (minutes < 60) return `${String(minutes)} min`;
  if (minutes % 15) return `${String(Math.floor(minutes / 60))} t ${String(minutes % 60)} min`;
  return `${formatAmount(minutes / 60, 't')} t`;
}

/** A chosen count with its unit, short, as the locked yield of a recipe in progress reads (»4 pers.«, »15 stk.«). */
export const portionLabel = (count: number, unit: string) => shorten(`${String(count)} ${unit}`);
