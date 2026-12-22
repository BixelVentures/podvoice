// »Svar på bordet«: one answer as the wall shows it, with one big main thing, a few facts and a few things the family
// can press. The add-on has already checked every word against what was said (podvoice/gatekeeper/podview_board.py);
// this is the same closed shape read back, so nothing else can reach the screen. A press never sends what is written
// here: the panel looks the room, the recipe or the music up in the real home first (panel/screens/svar-actions.ts).
import {list, record, string} from './content.ts';
import type {AdmitOptions, Json, Source} from './content.ts';
import {validateSources} from './content.ts';

export const TOPICS = ['mad', 'rum', 'vejr', 'natur', 'krop', 'hjem', 'musik', 'sport', 'tid', 'viden'] as const;
export const PICTURES = ['bicycle_drivetrain', 'orbit'] as const;
export const PAGES = ['vejr', 'musik', 'lys', 'timer', 'robot', 'bil', 'pligter', 'opskrifter'] as const;
export type Topic = (typeof TOPICS)[number];
export type PictureName = (typeof PICTURES)[number];
export type PageName = (typeof PAGES)[number];

export interface Labelled {
  label: string;
  detail: string | null;
}
export interface NumberHero {
  kind: 'number';
  value: string;
  unit: string | null;
  label: string | null;
  total: string | null;
}
export interface PictureHero {
  kind: 'picture';
  picture: PictureName;
  parts: Labelled[];
}
export interface StepsHero {
  kind: 'steps';
  steps: {text: string; seconds: number | null}[];
}
export interface ComparisonHero {
  kind: 'comparison';
  columns: string[];
  rows: {label: string; values: (string | null)[]}[];
}
export interface TimelineHero {
  kind: 'timeline';
  events: {time: string | null; label: string; detail: string | null}[];
}
export interface ListHero {
  kind: 'list';
  check: boolean;
  items: Labelled[];
}
export interface QuantityHero {
  kind: 'quantity';
  portions: number;
  of: string;
  items: {label: string; amount: number; unit: string | null}[];
}
export interface MatchHero {
  kind: 'match';
  home: string;
  away: string;
  homeScore: number | null;
  awayScore: number | null;
  date: string | null;
  scorers: {team: 'home' | 'away'; name: string; minute: string | null}[];
}
export type BoardHero = NumberHero | PictureHero | StepsHero | ComparisonHero | TimelineHero | ListHero |
  QuantityHero | MatchHero;

export type BoardAction =
  | {kind: 'timer'; seconds: number; label: string | null}
  | {kind: 'light'; room: string; percent: number}
  | {kind: 'music'; query: string}
  | {kind: 'recipe'; query: string}
  | {kind: 'page'; page: PageName};

export interface BoardContent {
  summary: string;
  sources: Source[];
  topic: Topic;
  hero: BoardHero | null;
  facts: {label: string; value: string}[];
  actions: BoardAction[];
}

function fail(): never {
  throw new Error('Invalid board');
}

const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  (values as readonly unknown[]).includes(value);

/** Exactly these fields, as an object. */
function closed(value: unknown, keys: readonly string[]): Json {
  const row = record(value);
  if (!row || Object.keys(row).length !== keys.length || keys.some(key => !(key in row))) fail();
  return row;
}

function text(value: unknown, max: number): string {
  if (!string(value, max) || /https?:\/\/|<[/!a-zA-Z]|[\x00-\x1f\x7f]/.test(value)) fail();
  return value;
}
const optional = (value: unknown, max: number) => (value === null ? null : text(value, max));

function whole(value: unknown, low: number, high: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < low || value > high) fail();
  return value;
}

function each<T>(value: unknown, low: number, high: number, read: (item: unknown) => T): T[] {
  const items = list(value);
  if (!items || items.length < low || items.length > high) fail();
  return items.map(read);
}

const labelled = (value: unknown): Labelled => {
  const row = closed(value, ['label', 'detail']);
  return {label: text(row.label, 80), detail: optional(row.detail, 160)};
};

function readHero(value: unknown): BoardHero {
  const kind = record(value)?.kind;
  switch (kind) {
    case 'number': {
      const h = closed(value, ['kind', 'value', 'unit', 'label', 'total']);
      return {kind, value: text(h.value, 12), unit: optional(h.unit, 16), label: optional(h.label, 80),
        total: optional(h.total, 12)};
    }
    case 'picture': {
      const h = closed(value, ['kind', 'picture', 'parts']);
      if (!isOneOf(PICTURES, h.picture)) fail();
      return {kind, picture: h.picture, parts: each(h.parts, 0, 5, labelled)};
    }
    case 'steps': {
      const h = closed(value, ['kind', 'steps']);
      return {kind, steps: each(h.steps, 2, 8, item => {
        const row = closed(item, ['text', 'seconds']);
        return {text: text(row.text, 200), seconds: row.seconds === null ? null : whole(row.seconds, 1, 86400)};
      })};
    }
    case 'comparison': {
      const h = closed(value, ['kind', 'columns', 'rows']);
      const columns = each(h.columns, 1, 3, item => text(item, 40));
      return {kind, columns, rows: each(h.rows, 2, 6, item => {
        const row = closed(item, ['label', 'values']);
        const values = each(row.values, columns.length, columns.length, cell => optional(cell, 60));
        if (values.every(cell => cell === null)) fail();
        return {label: text(row.label, 60), values};
      })};
    }
    case 'timeline': {
      const h = closed(value, ['kind', 'events']);
      return {kind, events: each(h.events, 2, 8, item => {
        const row = closed(item, ['time', 'label', 'detail']);
        return {time: optional(row.time, 24), label: text(row.label, 80), detail: optional(row.detail, 160)};
      })};
    }
    case 'list': {
      const h = closed(value, ['kind', 'check', 'items']);
      if (typeof h.check !== 'boolean') fail();
      return {kind, check: h.check, items: each(h.items, 2, 8, labelled)};
    }
    case 'quantity': {
      const h = closed(value, ['kind', 'portions', 'of', 'items']);
      return {kind, portions: whole(h.portions, 1, 24), of: text(h.of, 20), items: each(h.items, 1, 8, item => {
        const row = closed(item, ['label', 'amount', 'unit']);
        if (typeof row.amount !== 'number' || !(row.amount > 0 && row.amount <= 1_000_000)) fail();
        return {label: text(row.label, 60), amount: row.amount, unit: optional(row.unit, 16)};
      })};
    }
    case 'match': {
      const h = closed(value, ['kind', 'home', 'away', 'homeScore', 'awayScore', 'date', 'scorers']);
      if ((h.homeScore === null) !== (h.awayScore === null)) fail();
      const score = (goals: unknown) => (goals === null ? null : whole(goals, 0, 999));
      return {kind, home: text(h.home, 40), away: text(h.away, 40), homeScore: score(h.homeScore),
        awayScore: score(h.awayScore), date: optional(h.date, 40), scorers: each(h.scorers, 0, 12, item => {
          const row = closed(item, ['team', 'name', 'minute']);
          if (row.team !== 'home' && row.team !== 'away') fail();
          return {team: row.team, name: text(row.name, 60), minute: optional(row.minute, 12)};
        })};
    }
    default:
      return fail();
  }
}

function readAction(value: unknown): BoardAction {
  const kind = record(value)?.kind;
  switch (kind) {
    case 'timer': {
      const a = closed(value, ['kind', 'seconds', 'label']);
      return {kind, seconds: whole(a.seconds, 1, 86400), label: optional(a.label, 24)};
    }
    case 'light': {
      const a = closed(value, ['kind', 'room', 'percent']);
      return {kind, room: text(a.room, 40), percent: whole(a.percent, 0, 100)};
    }
    case 'music':
    case 'recipe':
      return {kind, query: text(closed(value, ['kind', 'query']).query, 60)};
    case 'page': {
      const {page} = closed(value, ['kind', 'page']);
      if (!isOneOf(PAGES, page)) fail();
      return {kind, page};
    }
    default:
      return fail();
  }
}

/** The closed copy of a board, or an error: never a half-read one. */
export function validateBoard(raw: unknown, options: AdmitOptions = {}): BoardContent {
  const board = closed(raw, ['summary', 'sources', 'topic', 'hero', 'facts', 'actions']);
  if (!isOneOf(TOPICS, board.topic)) fail();
  return {
    summary: text(board.summary, 600),
    sources: validateSources(board.sources, options),
    topic: board.topic,
    hero: board.hero === null ? null : readHero(board.hero),
    facts: each(board.facts, 0, 4, item => {
      const row = closed(item, ['label', 'value']);
      return {label: text(row.label, 40), value: text(row.value, 48)};
    }),
    actions: each(board.actions, 0, 3, readAction),
  };
}
