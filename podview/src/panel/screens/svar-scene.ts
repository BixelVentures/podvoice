// Every answer as ONE picture: a topic (its colour and what Chad sits on), a headline, one main thing, a few facts and
// what can be done. A board (lib/answers/board.ts) already is one; the answers saved before it, and the home's own
// results, are read into the same shape here, so the wall has one look and one set of rules for all of them.
import {validateBoard} from '../../lib/answers/board';
import type {BoardAction, BoardHero, Topic} from '../../lib/answers/board';
import {isTypedFamily, isVisualFamily, validateTypedAnswerContent, validateVisualContent} from '../../lib/answers/content';
import type {Interaction, Picture, Source, TypedContent, VisualContent} from '../../lib/answers/content';
import {weatherFacts} from '../../lib/answers/weather-display';
import type {Answer} from '../../screens/answers/types';
import {underBars} from '../../ui/SvarScene';
import {svarGlyph, svarHomeDomain, svarTone} from './svar-model';

export type SceneHero = BoardHero
  /** A state in words (»Tændt«) or a measured figure, with what it says about itself. */
  | {kind: 'word'; value: string; unit: string | null; label: string; note: string | null}
  /** A picture with its caption (an album's cover, a photo with its credit). */
  | {kind: 'cover'; image: Picture; loads: boolean};

export interface Scene {
  topic: Topic;
  /** What was asked, or the answer's name: the small line on top. */
  title: string;
  headline: string;
  hero: SceneHero | null;
  facts: readonly {label: string; value: string; detail?: string}[];
  actions: readonly BoardAction[];
  sources: readonly Source[];
}

const HOME_TOPIC = {light: 'hjem', robot: 'hjem', climate: 'vejr', timer: 'tid', device: 'hjem'} as const;
const GLYPH_TOPIC: Partial<Record<ReturnType<typeof svarGlyph>, Topic>> = {
  rain: 'vejr', music: 'musik', moon: 'rum', timer: 'tid', bulb: 'hjem', ball: 'sport', clock: 'tid'};

function topicOf(answer: Answer): Topic {
  const home = svarHomeDomain(answer);
  if (home) return HOME_TOPIC[home];
  return GLYPH_TOPIC[svarGlyph(answer)] ?? 'viden';
}

const number = (value: number) => value.toLocaleString('da-DK', {maximumFractionDigits: 2});
const two = (value: number) => String(value).padStart(2, '0');

function interactionHero(art: Interaction): BoardHero | null {
  switch (art.kind) {
    case 'orbit':
      return null;
    case 'clock':
      return {kind: 'number', value: `${String(art.hour)}.${two(art.minute)}`, unit: null, label: null, total: null};
    case 'breakdown':
      return {kind: 'number', value: number(art.part), unit: art.unit, label: art.label, total: number(art.total)};
    case 'bars':
      return {kind: 'comparison', columns: [art.unit],
        rows: art.items.map(item => ({label: item.label, values: [`${number(item.value)} ${art.unit}`]}))};
    case 'quantity':
      return {kind: 'quantity', portions: art.portions, of: art.portions === 1 ? 'person' : 'personer', items: art.items};
  }
}

function typedHero(family: string, content: TypedContent): SceneHero | null {
  const items = content.items ?? [];
  switch (family) {
    case 'steps':
      return {kind: 'steps', steps: (content.steps ?? []).map(step => ({text: step.text, seconds: null}))};
    case 'choices':
      return {kind: 'list', check: false, items: items.map(item => ({label: item.label, detail: item.detail ?? null}))};
    case 'checklist':
      return {kind: 'list', check: true, items: items.map(item => ({label: item.label, detail: null}))};
    case 'comparison':
      return {kind: 'comparison', columns: (content.columns ?? []).map(column => column.label),
        rows: items.map(item => ({label: item.label, values: item.values ?? []}))};
    case 'chart':
      return {kind: 'comparison', columns: [content.unit ?? ''], rows: items.map(item => ({label: item.label,
        values: [`${number(item.value ?? 0)} ${item.value === 1 ? content.unitSingular ?? '' : content.unit ?? ''}`]}))};
    default:
      return content.interaction ? interactionHero(content.interaction) : null;
  }
}

const detail = (text: string) => (text.trim() ? text : null);

function visualScene(answer: Answer, content: VisualContent): Pick<Scene, 'hero' | 'facts'> {
  const plain = {hero: null, facts: []};
  switch (answer.kind) {
    case 'fact-card': {
      const rows = weatherFacts({live: answer.live === true, kind: answer.kind, presentation: answer.presentation,
        provenance: {kind: answer.provenance?.kind ?? ''}, receiptId: answer.receiptId,
        ownerReceiptIds: answer.ownerReceiptIds ?? [], weatherDisplayFactIds: answer.weatherDisplayFactIds,
        facts: content.facts ?? [], sources: content.sources});
      const [first, ...rest] = rows;
      if (!first) return plain;
      const big = figure(first.value);
      const short = !!svarHomeDomain(answer) || first.value.length <= 14;
      const facts = (short ? rest : rows).map(({label, value, detail: more}) => ({label, value, detail: more}));
      return {facts, hero: !short ? null : {kind: 'word', label: first.label, note: detail(first.detail),
        value: big ? first.value.slice(0, first.value.length - big.unit.length).trim() : first.value,
        unit: big?.unit ? big.unit : null}};
    }
    case 'sourced-image':
      return content.image ? {hero: {kind: 'cover', image: content.image, loads: answer.historical !== true ||
        content.image.url.startsWith('assets/')}, facts: []} : plain;
    case 'answer-timeline':
      return {hero: {kind: 'timeline', events: (content.events ?? []).map(event => ({time: detail(event.time),
        label: event.label, detail: detail([event.status === 'observed' ? 'Registreret' : '', event.detail.trim()]
          .filter(Boolean).join(' · '))}))}, facts: []};
    case 'simple-diagram': {
      const parts = (content.nodes ?? []).map(node => ({label: node.label, detail: detail(node.detail)}));
      return {hero: content.illustration ? {kind: 'picture', picture: 'bicycle_drivetrain', parts}
        : {kind: 'list', check: false, items: parts}, facts: []};
    }
    case 'key-points':
      return {hero: {kind: 'list', check: false, items: (content.points ?? []).map(point =>
        ({label: point.text, detail: null}))}, facts: []};
    case 'sport-result': {
      const {match} = content;
      if (!match) return plain;
      return {hero: {kind: 'match', home: match.home, away: match.away, homeScore: match.homeScore,
        awayScore: match.awayScore, date: match.date, scorers: (content.scorers ?? []).map(({team, name, minute}) =>
          ({team, name, minute}))}, facts: match.competition ? [{label: 'Turnering', value: match.competition}] : []};
    }
    default:
      return plain;
  }
}

/** The answer as a picture, or null when it cannot be read (then nothing of it is drawn). */
export function sceneOf(answer: Answer): Scene | null {
  const options = {ownerReceiptIds: answer.ownerReceiptIds ?? [],
    allowConversation: answer.provenance?.kind === 'ai_explanation'};
  const asked = (answer.title ?? '').trim();
  const named = (summary: string) => (asked && asked !== summary && asked !== 'Svar fra PodVoice' ? asked : '');
  try {
    if (answer.kind === 'board') {
      const {summary, topic, hero, facts, actions, sources} = validateBoard(answer.content, options);
      return {topic, title: named(summary), headline: summary, hero, facts, actions, sources};
    }
    const tone = svarTone(answer);
    const actions: BoardAction[] = tone === 'vejr' ? [{kind: 'page', page: 'vejr'}]
      : tone === 'musik' ? [{kind: 'page', page: 'musik'}] : [];
    if (isTypedFamily(answer.kind)) {
      const content = validateTypedAnswerContent(answer.kind, answer.content, options);
      return {topic: content.interaction?.kind === 'orbit' ? 'rum' : content.interaction?.kind === 'quantity' ? 'mad'
        : topicOf(answer), title: named(content.summary), headline: content.summary,
      hero: typedHero(answer.kind, content), facts: [], actions, sources: content.sources};
    }
    if (isVisualFamily(answer.kind)) {
      const content = validateVisualContent(answer.kind, answer.content, options);
      return {topic: topicOf(answer), title: named(content.summary), headline: content.summary,
        ...visualScene(answer, content), actions, sources: content.sources};
    }
  } catch {
    return null;
  }
  return null;
}

/** The answer in the fewest signs, for the shelf: its figure, its first or its highest. Null when words say it best. */
export function gistOf({hero}: Scene): string | null {
  const short = (text: string | null | undefined, most = 18) => (text && text.length <= most ? text : null);
  switch (hero?.kind) {
    case 'number':
    case 'word':
      return short([hero.value, hero.unit].filter(Boolean).join(hero.unit === '°' ? '' : ' '));
    case 'match':
      return hero.homeScore === null || hero.awayScore === null ? null
        : `${String(hero.homeScore)} – ${String(hero.awayScore)}`;
    case 'quantity':
      return short(`${String(hero.portions)} ${hero.of}`);
    case 'steps':
      return `${String(hero.steps.length)} trin`;
    case 'timeline':
      return short(hero.events[0]?.time);
    case 'list':
      return hero.check ? `${String(hero.items.length)} ting` : null;
    case 'comparison': {
      const bars = barsOf(hero);
      return short(bars?.find(item => item.share === 1)?.text);
    }
    default:
      return null;
  }
}

/** What the answer already had ticked when it was made. */
export function ticksOf(answer: Answer): number[] {
  if (answer.kind !== 'checklist') return [];
  return (answer.content?.items ?? []).flatMap((item, index) => (item.checked ? [index] : []));
}

// ---- Figures --------------------------------------------------------------------------------------------------------

const HALVES: Readonly<Record<string, string>> = {'0.25': '¼', '0.5': '½', '0.75': '¾', '0.33': '⅓', '0.67': '⅔'};
const WHOLE_UNITS = /^(g|gram|ml|kcal|kr\.?)$/i;

/** An amount for the hand: halves and quarters as such, grams without decimals. An amount worked out for another
 *  number of people (`scaled`) is one that can be measured: a spoon in quarters, an egg at most halved. */
export function amountText(amount: number, unit: string | null, scaled = false): string {
  if (unit && WHOLE_UNITS.test(unit)) return number(amount >= 20 ? Math.round(amount / 5) * 5 : Math.round(amount) || amount);
  const whole = Math.floor(amount + 0.005);
  const rest = HALVES[String(Math.round((amount - whole) * 100) / 100)];
  const finest = !unit || /^stk/i.test(unit) ? .5 : /^(tsk|spsk)/i.test(unit) && !rest ? .25 : 0;
  const measured = scaled && finest && amount < 20 ? Math.max(finest, Math.round(amount / finest) * finest) : amount;
  if (measured !== amount) return amountText(measured, unit);
  if (rest) return `${whole ? String(whole) : ''}${rest}`;
  if (amount >= 20) return number(Math.round(amount));
  const quarter = Math.round(amount * 4) / 4;
  return amount >= 1 && quarter !== amount && Math.abs(quarter - amount) / amount < 0.08 ? amountText(quarter, null)
    : number(Math.round(amount * 100) / 100);
}

/** »100.000 kr.« as 100000 and »kr.«; null when the words are not one plain figure. */
export function figure(text: string | null): {value: number; unit: string} | null {
  const match = /^\s*(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:,\d+)?)\s*(\D*)$/u.exec(text ?? '');
  if (!match?.[1]) return null;
  return {value: Number(match[1].replaceAll('.', '').replace(',', '.')), unit: (match[2] ?? '').trim()};
}

/** The bars of a comparison in one column of like figures, else null (then it is a table). */
export function barsOf(hero: Extract<BoardHero, {kind: 'comparison'}>):
  {label: string; text: string; share: number}[] | null {
  if (hero.columns.length !== 1) return null;
  const read = hero.rows.map(row => figure(row.values[0] ?? null));
  const units = new Set(read.map(item => item?.unit.toLocaleLowerCase('da-DK').replace(/s$/, '')));
  const values = read.map(item => item?.value ?? NaN);
  const max = Math.max(...values);
  if (read.some(item => !item) || units.size !== 1 || !(max > 0)) return null;
  if (!underBars(hero.rows.map(row => row.label))) return null;
  return hero.rows.map((row, index) => ({label: row.label, text: row.values[0] ?? '', share: (values[index] ?? 0) / max}));
}

/** The part a figure is of its whole (»71 %«, »180 af 240«), 0–1, or null. */
export function shareOf(hero: Extract<BoardHero, {kind: 'number'}>): number | null {
  const value = figure(hero.value);
  const total = hero.unit === '%' ? 100 : figure(hero.total)?.value;
  return value && total && value.value <= total ? value.value / total : null;
}

/** A clock time (»15.38«), for a clock that shows it. */
export function clockOf(value: string): {hour: number; minute: number} | null {
  const match = /^([01]?\d|2[0-3])[.:]([0-5]\d)$/.exec(value.trim());
  return match ? {hour: Number(match[1]), minute: Number(match[2])} : null;
}

export function spoken(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return [hours ? `${String(hours)} t` : '', minutes ? `${String(minutes)} min` : '',
    rest && !hours ? `${String(rest)} sek` : ''].filter(Boolean).join(' ');
}
