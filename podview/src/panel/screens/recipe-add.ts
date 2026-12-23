// »Tilføj opskrift« (Opskrifter → +): the one add in progress, kept in a module store so closing the sheet or leaving
// Opskrifter loses nothing (a reload does; the add-on's upload journal keeps every outcome). One press sends one link
// (podvoice.recipe_add); a page still being fetched is followed by its receipt id in the journal (podvoice.recipe_uploads)
// every 2 s for at most 30 s. A saved recipe carries »Ny« on its card until it is opened or the panel reloads, and so
// does one an iPhone saved (the journal, read every minute and at once when an iPhone sends, has a saved id not seen
// before; recipe-phone.ts), which also gives the notice while Opskrifter is shown. No AI is involved: the add-on's
// import is deterministic.
import type {QueryClient} from '@tanstack/react-query';
import {create} from 'zustand';
import {recordFault} from '../../lib/diagnostics/faults';
import {addRecipe, readUploadRows, recipeUploadsKey, recipesKeyAll} from '../../lib/ha/recipes';
import type {Recipe, RecipeUpload} from '../../lib/ha/recipes';

export type AddOutcome =
  | 'saved' | 'duplicate'
  | 'not_recipe' | 'incomplete' | 'ambiguous' | 'unreadable' | 'unsafe_url'
  | 'blocked' | 'not_found' | 'paywall'
  | 'unavailable' | 'timeout' | 'interrupted'
  | 'invalid' | 'offline' | 'unknown';

export const ADD_IDLE_TEXT = 'Sæt linket ind her, og tryk på Tilføj.';
export const NOT_LINK_TEXT = 'Det ligner ikke et link. Et link begynder med https://';
export const SENDING_TEXT = 'Sender linket …';
export const FETCHING_TEXT = 'Henter opskriften fra siden …';
export const SLOW_TEXT = 'Vi henter stadig opskriften. I kan lukke vinduet imens.';
export const savedText = (title: string) => `Gemt: ${title}`;
export const duplicateText = (title: string) => `Findes allerede: ${title}`;

/** What the sheet says for an outcome that did not save (and the panel's reason text in Uploadhistorik). */
export const OUTCOME_TEXT: Record<Exclude<AddOutcome, 'saved' | 'duplicate'>, string> = {
  not_recipe: 'Jeg kunne ikke læse opskriften. Prøv et link til en side med ingredienser og trin.',
  incomplete: 'Der mangler ingredienser eller trin. Prøv en anden opskrift.',
  ambiguous: 'Siden indeholder flere opskrifter. Brug linket til én opskrift.',
  unreadable: 'Jeg kunne ikke læse alle trin. Prøv et andet link.',
  unsafe_url: 'Jeg kan ikke åbne det link. Prøv et andet.',
  blocked: 'Siden lader mig ikke hente opskriften. Prøv igen senere.',
  not_found: 'Siden findes ikke. Tjek linket.',
  paywall: 'Siden kræver login. Prøv en opskrift, alle kan se.',
  unavailable: 'Siden kunne ikke hentes lige nu.',
  timeout: 'Siden svarede ikke i tide.',
  interrupted: 'Hentningen blev afbrudt.',
  invalid: 'Linket kan ikke bruges. Kopiér det igen fra Safari.',
  offline: 'PodVoice svarer ikke lige nu. Prøv igen om lidt.',
  unknown: 'Jeg kan ikke se, om opskriften blev gemt. Tjek Uploadhistorik først.',
};

/** »Prøv igen« that clears the page's own refusal first (retry: true): one press, one new import. */
export const RETRY_CLEARS: ReadonlySet<AddOutcome> = new Set(['blocked', 'not_found', 'paywall']);
/** »Prøv igen« that sends the link again as it is: safe, the add-on joins a running import or answers »duplicate«. */
export const RETRY_PLAIN: ReadonlySet<AddOutcome> = new Set(['unavailable', 'timeout', 'interrupted', 'offline',
  'unknown']);
/** The page itself is the problem: no retry key, the text is selected for a new link. */
export const CONTENT_REJECTIONS: ReadonlySet<AddOutcome> = new Set(['not_recipe', 'incomplete', 'ambiguous',
  'unreadable', 'unsafe_url']);

/** The add's clock (tests shorten it). */
export const addTiming = {sendMs: 12_000, slowMs: 8000, pollMs: 2000, pollForMs: 30_000};

export type AddPhase = 'idle' | 'sending' | 'fetching' | 'result';

export interface AddNotice {
  id: string;
  level: 'ok' | 'fejl';
  title: string;
}

interface AddState {
  /** The sheet is open (an outcome while it is closed becomes a notice above the grid). */
  open: boolean;
  text: string;
  phase: AddPhase;
  /** Submitted without a link: nothing was sent. */
  notLink: boolean;
  /** Still fetching 8 s after the press. */
  slow: boolean;
  outcome: AddOutcome | null;
  title: string | null;
  /** The added (or existing) recipe as the catalogue names it: its source link, else `title:<title>`. */
  recipe: string | null;
  /** The recipes that carry »Ny«, named as `recipe` is. */
  fresh: string[];
  notice: AddNotice | null;
  /** A confirmed link import to bring into view as soon as the catalogue includes it. */
  reveal: string | null;
  /** The journal's saved ids already seen (null: not read yet while Opskrifter was shown). */
  seen: string[] | null;
  token: number;
}

const START: Pick<AddState, 'text' | 'phase' | 'notLink' | 'slow' | 'outcome' | 'title' | 'recipe'> = {
  text: '', phase: 'idle', notLink: false, slow: false, outcome: null, title: null, recipe: null,
};

export const useRecipeAdd = create<AddState>(() => ({
  ...START, open: false, fresh: [], notice: null, reveal: null, seen: null, token: 0,
}));

export function resetRecipeAdd() {
  useRecipeAdd.setState(state => ({...START, open: false, fresh: [], notice: null, reveal: null, seen: null,
    token: state.token + 1}));
}

const busy = (phase: AddPhase) => phase === 'sending' || phase === 'fetching';

/** The field's text; an answer shown for the old text goes with it. */
export function setAddText(text: string) {
  const state = useRecipeAdd.getState();
  if (busy(state.phase)) return;
  useRecipeAdd.setState(state.phase === 'result'
    ? {...START, text}
    : {text, notLink: false});
}

export function openAddSheet() {
  useRecipeAdd.setState({open: true, notice: null});
}

/** Closing ends an answer shown in the sheet; an add on its way goes on (its outcome becomes a notice). */
export function closeAddSheet() {
  const state = useRecipeAdd.getState();
  useRecipeAdd.setState(busy(state.phase) ? {open: false} : {...START, open: false});
}

export function clearAddNotice(id: string) {
  if (useRecipeAdd.getState().notice?.id === id) useRecipeAdd.setState({notice: null});
}

/** How the catalogue names a recipe for »Ny« and navigation. */
export const recipeKey = (recipe: Recipe) => recipe.source.url;
const titleKey = (title: string) => `title:${title}`;

/** The recipe a key names, in the catalogue as it is now. */
export function findAdded(recipes: readonly Recipe[], key: string | null): Recipe | null {
  if (!key) return null;
  if (key.startsWith('title:')) return recipes.find(recipe => titleKey(recipe.title) === key) ?? null;
  return recipes.find(recipe => recipe.source.url === key) ?? null;
}

export const isFresh = (fresh: readonly string[], recipe: Recipe) =>
  fresh.includes(recipe.source.url) || fresh.includes(titleKey(recipe.title));

/** Opening a recipe takes its »Ny« away. */
export function markOpened(recipe: Recipe) {
  const {fresh} = useRecipeAdd.getState();
  if (!isFresh(fresh, recipe)) return;
  useRecipeAdd.setState({fresh: fresh.filter(key => key !== recipe.source.url && key !== titleKey(recipe.title))});
}

export function revealDone() {
  useRecipeAdd.setState({reveal: null});
}

const ERRORS: Record<string, AddOutcome> = {
  invalid_recipe_submission: 'invalid',
  addon_unavailable: 'offline',
  recipes_unavailable: 'offline',
  service_unavailable: 'offline',
  not_connected: 'offline',
  addon_refused: 'offline',
};

const REJECTED: ReadonlySet<string> = new Set([...CONTENT_REJECTIONS, ...RETRY_CLEARS]);
const FAILED: ReadonlySet<string> = new Set(['unavailable', 'timeout', 'interrupted']);

/** A receipt's or journal row's end, or null while the page is still fetched. */
export function outcomeOf(status: string | undefined, reason: string | undefined): AddOutcome | null {
  if (status === 'saved' || status === 'duplicate') return status;
  if (status === 'rejected') return reason && REJECTED.has(reason) ? reason as AddOutcome : 'unreadable';
  if (status === 'failed') return reason && FAILED.has(reason) ? reason as AddOutcome : 'unavailable';
  return null;
}

interface Ending {
  outcome: AddOutcome;
  id?: string | undefined;
  title?: string | undefined;
  /** The recipe's own link in the catalogue (a journal row's url, a duplicate's existing link). */
  url?: string | undefined;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// A dropped HA socket may never settle. A timeout ends the wait, never retries the write.
async function bounded<T>(pending: Promise<T>, delay: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([pending, new Promise<null>(resolve => {
      timer = setTimeout(() => { resolve(null); }, delay);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

// Measure exactly one terminal result per submitted link, independent of the visible screen or catalogue refresh.
// Never include the receipt id, raw server reason, URL, title or text. An expired poll cannot prove a failed import.
function recordAdd(outcome: AddOutcome, started: number, stage: 'command_reply' | 'command_confirm') {
  const ms = performance.now() - started;
  if (outcome === 'saved' || outcome === 'duplicate') {
    recordFault(outcome === 'saved' ? 'recipe_add' : 'recipe_duplicate', 'ok', ms, 'recipes');
    return;
  }
  const code = outcome === 'unknown' || outcome === 'timeout' || outcome === 'offline' ? outcome
    : outcome === 'interrupted' || outcome === 'unavailable' ? 'unavailable' : 'rejected';
  const cause = outcome === 'unknown' ? 'unobserved' : outcome === 'invalid' ? 'validation' : outcome;
  recordFault('recipe_add', code, ms, 'recipes', {stage, cause});
}

async function finish(client: QueryClient, token: number, ending: Ending) {
  const {outcome, id} = ending;
  let title = ending.title;
  let url = ending.url;
  const done = outcome === 'saved' || outcome === 'duplicate';
  if (outcome === 'saved' && !url && id) {
    // A save answered at once names no link: the journal's row for it does.
    const row = (await bounded(readUploadRows(), 1200))?.find(item => item.id === id);
    url = row?.url;
    title ??= row?.title;
  }
  if (done) {
    // The catalogue is read again before the answer shows, so »Åbn opskrift« finds the recipe.
    await bounded(client.invalidateQueries({queryKey: recipesKeyAll}), 1200);
    void client.invalidateQueries({queryKey: recipeUploadsKey});
  } else {
    void client.invalidateQueries({queryKey: recipeUploadsKey});
  }
  const state = useRecipeAdd.getState();
  if (state.token !== token) return;
  const key = url ?? (title ? titleKey(title) : null);
  const seen = id && outcome === 'saved' && state.seen && !state.seen.includes(id) ? [...state.seen, id]
    : state.seen;
  const fresh = outcome === 'saved' && key && !state.fresh.includes(key) ? [...state.fresh, key] : state.fresh;
  const reveal = done ? key : state.reveal;
  if (state.open) {
    useRecipeAdd.setState({phase: 'result', slow: false, outcome, title: title ?? null, recipe: key, fresh, seen,
      reveal});
    return;
  }
  // The sheet was closed meanwhile: the outcome is a notice above the grid, and the sheet starts afresh.
  const text = outcome === 'saved' ? savedText(title ?? '') : outcome === 'duplicate' ? duplicateText(title ?? '')
    : OUTCOME_TEXT[outcome];
  useRecipeAdd.setState({...START, fresh, seen, reveal,
    notice: {id: `add-${String(token)}`, level: done ? 'ok' : 'fejl', title: text}});
}

async function follow(client: QueryClient, token: number, id: string, started: number) {
  const until = Date.now() + addTiming.pollForMs;
  while (Date.now() < until) {
    await sleep(addTiming.pollMs);
    if (useRecipeAdd.getState().token !== token) return;
    const rows = await bounded(readUploadRows(), Math.max(0, until - Date.now()));
    const row = rows?.find(item => item.id === id);
    if (useRecipeAdd.getState().token !== token) return;
    const outcome = row ? outcomeOf(row.status, row.reason) : null;
    if (row && outcome) {
      recordAdd(outcome, started, 'command_confirm');
      await finish(client, token, {outcome, id, title: row.title, url: outcome === 'duplicate' ? row.existing
        : row.url});
      return;
    }
  }
  recordAdd('unknown', started, 'command_confirm');
  await finish(client, token, {outcome: 'unknown', id});
}

/** One press of »Tilføj« or »Prøv igen«: at most one call; nothing is sent without a link in the text. */
export async function submitAdd(client: QueryClient, {retry = false}: {retry?: boolean} = {}) {
  const state = useRecipeAdd.getState();
  if (busy(state.phase)) return;
  const text = state.text.trim();
  if (!/https?:\/\/\S/i.test(text)) {
    useRecipeAdd.setState({...START, text: state.text, notLink: true});
    return;
  }
  const token = state.token + 1;
  const started = performance.now();
  useRecipeAdd.setState({...START, text: state.text, phase: 'sending', token});
  const slow = setTimeout(() => {
    const now = useRecipeAdd.getState();
    if (now.token === token && busy(now.phase)) useRecipeAdd.setState({slow: true});
  }, addTiming.slowMs);
  try {
    const answer = await bounded(addRecipe(text, retry), addTiming.sendMs)
      ?? {ok: false as const, error: 'unknown'};
    if (useRecipeAdd.getState().token !== token) return;
    if (!answer.ok) {
      const failure = Object.hasOwn(ERRORS, answer.error) ? ERRORS[answer.error] ?? 'unknown' : 'unknown';
      recordAdd(failure, started, 'command_reply');
      await finish(client, token, {outcome: failure});
      return;
    }
    const outcome = outcomeOf(answer.status, answer.reason);
    if (outcome) {
      recordAdd(outcome, started, 'command_reply');
      await finish(client, token, {outcome, id: answer.id, title: answer.title, url: answer.existing});
      return;
    }
    useRecipeAdd.setState({phase: 'fetching'});
    await follow(client, token, answer.id, started);
  } finally {
    clearTimeout(slow);
  }
}

/** The journal as Opskrifter reads it: a saved id not seen before (an iPhone's share) reads the catalogue again,
 *  badges that card »Ny« and says so above the grid. The first read learns what is there: only what was saved since
 *  this panel started is »Ny«, and that is no news to announce. */
export function noteJournal(client: QueryClient, rows: readonly RecipeUpload[]) {
  const state = useRecipeAdd.getState();
  const saved = rows.filter(row => row.status === 'saved');
  const seen = state.seen ?? saved.filter(row => (row.updatedAt ?? 0) < performance.timeOrigin).map(row => row.id);
  if (!state.seen) useRecipeAdd.setState({seen});
  const arrived = saved.filter(row => !seen.includes(row.id));
  if (!arrived.length) return;
  const keys = arrived.flatMap(row => (row.url ? [row.url] : row.title ? [titleKey(row.title)] : []));
  const latest = arrived.reduce((a, b) => ((b.updatedAt ?? 0) > (a.updatedAt ?? 0) ? b : a));
  // The wall's own add on its way says its own end.
  const news = state.seen && !busy(state.phase) && latest.title
    ? {notice: {id: `phone-${latest.id}`, level: 'ok' as const, title: savedText(latest.title)}} : {};
  useRecipeAdd.setState({...news, seen: [...seen, ...arrived.map(row => row.id)],
    fresh: [...state.fresh, ...keys.filter(key => !state.fresh.includes(key))]});
  void client.invalidateQueries({queryKey: recipesKeyAll});
}
