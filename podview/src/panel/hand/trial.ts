// The five-minute test: waking the screen five times, then four marks on the floor with seven tries at each, then a
// minute of ordinary busy hands (what wakes or does something nobody asked for). It asks for one thing at a time and
// keeps count by itself. Plain logic: times come in, what to show and the result come out.
import type {Did} from './stage';

export type Ask = 'next' | 'previous' | 'pause' | 'up' | 'aim';

export const MARKS = [0.6, 1, 1.5, 2] as const;
export const MARK_MS = 8000;
export const TRY_MS = 6000;
export const BETWEEN_MS = 1000;
/** The aim must rest this long on the tile that was asked for. */
export const AIM_MS = 600;
export const BUSY_MS = 60_000;
/** Waking: the hand is down this long (or, if it never is, the test goes on), then so long to wake it. */
export const DOWN_MS = 800;
export const DOWN_MOST_MS = 5000;
export const WAKE_MS = 5000;
export const WAKES = 5;
const WAKE_AT = 1;

const TRIES: readonly Ask[] = ['next', 'aim', 'pause', 'previous', 'up', 'next', 'aim'];

export type Outcome = 'hit' | 'wrong' | 'missed';
export interface Try {ask: Ask; metres: number; outcome: Outcome; ms: number | null}

export type TrialStep =
  | {kind: 'mark'; metres: number}
  /** The hand goes down, then wakes the screen. */
  | {kind: 'down'; number: number}
  | {kind: 'wake'; number: number}
  | {kind: 'try'; ask: Ask; metres: number; tile: string | null; number: number}
  | {kind: 'busy'}
  | {kind: 'done'};

export class Trial {
  readonly tries: Try[] = [];
  /** How long each waking took, null for one that did not come. */
  readonly wakes: (number | null)[] = [];
  /** What a busy hand set off that nobody asked for, and how often the page woke for it. */
  readonly busy = {did: 0, woke: 0, ms: 0};
  private at = 0;
  private since: number;
  private outcome: Outcome | null = null;
  private onTile: number | null = null;
  private downAt: number | null = null;
  private readonly plan: readonly TrialStep[];

  /** `tiles`: the names a try can ask for, taken in turn. */
  constructor(now: number, tiles: readonly string[]) {
    let tile = 0;
    let number = 0;
    const wakes = Array.from({length: WAKES}, (_, index): TrialStep[] =>
      [{kind: 'down', number: index + 1}, {kind: 'wake', number: index + 1}]).flat();
    this.plan = [{kind: 'mark', metres: WAKE_AT}, ...wakes,
      ...MARKS.flatMap((metres): TrialStep[] => [{kind: 'mark', metres}, ...TRIES.map((ask): TrialStep => ({
      kind: 'try', ask, metres, number: ++number, tile: ask === 'aim' ? tiles[tile++ % tiles.length] ?? null : null,
    }))]), {kind: 'busy'}, {kind: 'done'}];
    this.since = now;
  }

  static readonly count = MARKS.length * TRIES.length;

  get step(): TrialStep { return this.plan[this.at] ?? {kind: 'done'}; }
  /** How the try that just ended went, while it is still shown. */
  get answer() { return this.outcome; }

  left(now: number) {
    const {step} = this;
    const whole = {mark: MARK_MS, busy: BUSY_MS, try: TRY_MS, down: DOWN_MOST_MS, wake: WAKE_MS, done: 0}[step.kind];
    return Math.max(0, whole - (now - this.since));
  }

  /** Time passes. `focus`: what an awake hand aims at. `up`: an open hand is held up. True when a new step begins. */
  tick(now: number, focus: string | null, up = false): boolean {
    const {step} = this;
    if (step.kind === 'done') return false;
    if (this.outcome) return now - this.since >= BETWEEN_MS && this.next(now);
    if (step.kind === 'try') {
      if (step.tile !== null) {
        this.onTile = focus === step.tile ? this.onTile ?? now : null;
        if (this.onTile !== null && now - this.onTile >= AIM_MS) this.close('hit', now, step);
      }
      if (!this.left(now)) this.close('missed', now, step);
      return false;
    }
    if (step.kind === 'down') {
      this.downAt = up ? null : this.downAt ?? now;
      return (!this.left(now) || this.downAt !== null && now - this.downAt >= DOWN_MS) && this.next(now);
    }
    if (this.left(now)) return false;
    if (step.kind === 'wake') {
      this.wakes.push(null);
      this.answered('missed', now);
      return false;
    }
    if (step.kind === 'busy') this.busy.ms = BUSY_MS;
    return this.next(now);
  }

  private next(now: number) {
    this.at += 1;
    this.since = now;
    this.outcome = null;
    this.onTile = null;
    this.downAt = null;
    return true;
  }

  private close(outcome: Outcome, now: number, step: Extract<TrialStep, {kind: 'try'}>) {
    this.tries.push({ask: step.ask, metres: step.metres, outcome,
      ms: outcome === 'hit' ? Math.round(now - this.since) : null});
    this.answered(outcome, now);
  }

  private answered(outcome: Outcome, now: number) {
    this.outcome = outcome;
    this.since = now;
  }

  woke(now: number) {
    const {kind} = this.step;
    if (kind === 'busy') this.busy.woke += 1;
    else if (kind === 'wake' && !this.outcome) {
      this.wakes.push(Math.round(now - this.since));
      this.answered('hit', now);
    }
  }

  did(did: Did, now: number) {
    const {step} = this;
    if (step.kind === 'busy') this.busy.did += 1;
    else if (step.kind === 'try' && !this.outcome) this.close(did === step.ask ? 'hit' : 'wrong', now, step);
  }
}

export interface Cell {hits: number; of: number; percent: number | null}
export interface Result {
  rows: {ask: Ask; cells: Cell[]; seconds: number | null}[];
  marks: Cell[];
  wrong: number;
  missed: number;
  busy: {did: number; woke: number; minutes: number};
  /** Waking the screen: how many of the tries, and typically how fast. */
  wake: {hits: number; of: number; seconds: number | null};
}

const cell = (tries: readonly Try[]): Cell => {
  const hits = tries.filter(one => one.outcome === 'hit').length;
  return {hits, of: tries.length, percent: tries.length ? Math.round(hits / tries.length * 100) : null};
};

/** The middle one, in seconds with one decimal. */
function typical(times: readonly number[]) {
  const middle = [...times].sort((a, b) => a - b)[Math.floor((times.length - 1) / 2)];
  return middle === undefined ? null : Math.round(middle / 100) / 10;
}

export function resultOf(trial: Pick<Trial, 'tries' | 'busy' | 'wakes'>): Result {
  const {tries, busy, wakes} = trial;
  const woken = wakes.filter(ms => ms !== null);
  const rows = (['next', 'previous', 'pause', 'up', 'aim'] as const).map(ask => {
    const own = tries.filter(one => one.ask === ask);
    return {ask, cells: MARKS.map(metres => cell(own.filter(one => one.metres === metres))),
      seconds: typical(own.flatMap(one => one.ms === null ? [] : [one.ms]))};
  });
  return {
    rows, marks: MARKS.map(metres => cell(tries.filter(one => one.metres === metres))),
    wrong: tries.filter(one => one.outcome === 'wrong').length,
    missed: tries.filter(one => one.outcome === 'missed').length,
    busy: {did: busy.did, woke: busy.woke, minutes: busy.ms / 60_000},
    wake: {hits: woken.length, of: wakes.length, seconds: typical(woken)},
  };
}

/** The result in one plain sentence. Works: at least 8 of 10 tries at that mark and every nearer one, and at
 *  most one thing nobody asked for in the busy minute. */
export function verdictOf(result: Result): string {
  const bad = MARKS.findIndex((_, index) => (result.marks[index]?.percent ?? 0) < 80);
  const far = MARKS[(bad < 0 ? MARKS.length : bad) - 1];
  const metres = far === undefined ? '' : `${String(far).replace('.', ',')} meter`;
  if (far === undefined) return 'Den rammer ikke sikkert nok endnu.';
  if (result.busy.did > 1) return `Den virker ud til ${metres}, men gør for meget af sig selv.`;
  return `Den virker ud til ${metres}.`;
}

/** Whether the open palm is good enough as the start: it wakes at least 4 of 5 times, and at most once by itself. */
export function wakeVerdictOf({wake, busy}: Pick<Result, 'wake' | 'busy'>): string {
  const sure = wake.hits >= wake.of * 0.8;
  if (busy.woke > 1) return sure ? 'Håndfladen vækker den, men den vågner også af sig selv.'
    : 'Håndfladen er ikke god nok som start.';
  return sure ? 'Håndfladen vækker den sikkert.' : 'Håndfladen vækker den ikke sikkert nok.';
}
