// Fake HA service for Opskrifter (installed by createFakeHass): podvoice.recipes_snapshot answers with the add-on's
// own bundled catalog (podvoice/gatekeeper/podview_recipes.json), so nothing here is invented. `recipesState` lets a
// test or the browser journey switch the add-on's answer.
import type {FakeHass} from '../ha-fixture';
import catalog from '../../../../../podvoice/gatekeeper/podview_recipes.json';

export const RECIPES: unknown[] = catalog;

// `deleted`: the source links podvoice.recipe_delete has taken out of the catalog (the add-on's own rule: one link,
// gone for good); `deleteMode` lets a test make the add-on refuse or leave the outcome unknown.
// `added`: recipes the add-on saved since (podvoice.recipe_add, or a phone's share a test plays), after the bundled ones.
export const recipesState: {
  mode: 'ready' | 'empty' | 'unavailable';
  deleted: Set<string>;
  deleteMode: 'ok' | 'unavailable' | 'unknown';
  added: unknown[];
} = {mode: 'ready', deleted: new Set(), deleteMode: 'ok', added: []};

// podvoice.recipe_uploads: the add-on's upload journal rows (recipe_submissions.py's shape) and the shortcut's facts.
// `admin` decides whether the upload code is sent (the integration's rule).
export const UPLOADS_SAMPLE: unknown[] = [
  {id: 'a'.repeat(64), url: 'https://www.arla.dk/opskrifter/boller/', title: 'Boller med hytteost', status: 'saved',
    message: 'Gemt', receivedAt: Date.parse('2026-11-12T12:38:00Z'), updatedAt: Date.parse('2026-11-12T12:39:00Z')},
  {id: 'b'.repeat(64), url: 'https://example.org/side-uden-opskrift', status: 'rejected',
    message: 'Siden har ingen opskrift, PodVoice kan læse', receivedAt: Date.parse('2026-11-10T08:00:00Z'),
    updatedAt: Date.parse('2026-11-10T08:00:10Z')},
];
export const uploadsState: {
  mode: 'ready' | 'unavailable' | 'no_journal';
  uploads: unknown[];
  admin: boolean;
  codeSet: boolean;
  outdated: boolean;
} = {mode: 'ready', uploads: UPLOADS_SAMPLE, admin: true, codeSet: true, outdated: false};
export const UPLOAD_CODE = 'u'.repeat(40);

// podvoice/recipe_setup_link (recipe_setup.py): a new setup link per call, for an administrator only. `expiresIn` in
// seconds; `fail` leaves the answer unreadable; `shared`: there is a shortcut to give; `minted` counts the links.
export const setupState: {expiresIn: number; fail: boolean; shared: boolean; minted: number} = {
  expiresIn: 600, fail: false, shared: true, minted: 0};
// podvoice/recipe_phones_subscribe: the connected iPhones. A test plays the moments with `phoneEvent`.
export const phonesState: {phones: string[]} = {phones: []};
export function phoneEvent(fake: FakeHass, event: Record<string, unknown>) {
  if (event.event === 'connected') phonesState.phones = event.phones as string[];
  for (const {message, push} of fake.subscriptions.values()) {
    if (message.type === 'podvoice/recipe_phones_subscribe') push(event);
  }
}
/** A recipe an iPhone's shortcut has sent: saved in the catalogue and the journal; its receipt. */
export function phoneSaves(url: string, title: string) {
  const id = (++addState.serial).toString(16).padStart(64, '0');
  recipesState.added = [...recipesState.added, addedRecipe(url, title)];
  journal({id, url, title, status: 'saved', message: 'Gemt'});
  return {event: 'receipt', id};
}
export const setupToken = (serial: number) => `setup${String(serial).padStart(4, '0')}${'t'.repeat(13)}`;

// podvoice.recipe_add, as the add-on's import answers (recipe_submissions.py's receipts): the page a link names decides,
// by its path, so a test or the journey picks an outcome by the link it pastes. A link to a recipe in the catalogue is
// a duplicate; /langsom is fetched for `slowMs` (202, then the journal says saved); /findes-ikke stays »not_found«
// until `pageBack` and a retry; any other link saves a new recipe named `title` (else after the path).
// `addon`: down answers addon_unavailable; unknown leaves the outcome unknown (no readable answer).
export const addState: {
  addon: 'up' | 'down' | 'unknown';
  slowMs: number;
  pageBack: boolean;
  title: string | null;
  category: string;
  external: boolean;
  serial: number;
} = {addon: 'up', slowMs: 1200, pageBack: false, title: null, category: 'Aftensmad', external: true, serial: 0};

const REJECTED_PATHS: [string, string][] = [
  ['/ikke-opskrift', 'not_recipe'], ['/mangler', 'incomplete'], ['/flere', 'ambiguous'],
  ['/ulaeselig', 'unreadable'], ['/usikker', 'unsafe_url'], ['/afvist', 'blocked'], ['/login', 'paywall'],
];
const FAILED_PATHS: [string, string][] = [['/nede', 'unavailable'], ['/svarer-ikke', 'timeout']];

/** recipe_import.py publishes one heading per step and empty strings for missing facts. */
export function addedRecipe(url: string, title: string, category = 'Aftensmad'): unknown {
  return {title, categories: [category], publisher: 'Mormors køkken', portions: '4 pers.', totalTime: '40 min',
    groups: [{title: 'Ingredienser', lines: ['500 g mel', '2 dl mælk']}], steps: ['Bland det hele.', 'Bag den.'],
    phases: ['', 'Bagning'], description: '', image: '', images: [], cookingTime: '', source: {url, files: []}};
}

const firstLink = (text: string) => /https?:\/\/[^\s<>"']+/i.exec(text)?.[0] ?? null;
const bare = (url: string) => url.replace(/[?#].*$/, '').replace(/\/+$/, '');
const titleOf = (url: string) => {
  const word = bare(url).split('/').pop() ?? 'opskrift';
  return word.charAt(0).toLocaleUpperCase('da-DK') + word.slice(1).replace(/-/g, ' ');
};

const sourceOf = (recipe: unknown) => (recipe as {source: {url: string}}).source.url;

const catalogue = () => [...RECIPES, ...recipesState.added].filter(recipe => !recipesState.deleted.has(sourceOf(recipe)));

// One journal row (newest first), as recipe_submissions.py keeps it.
function journal(row: Record<string, unknown>) {
  const at = Date.now();
  const rows = uploadsState.uploads.filter(item => (item as {id: string}).id !== row.id);
  uploadsState.uploads = [{receivedAt: at, updatedAt: at, ...row}, ...rows];
}

function addAnswer(data: Record<string, unknown>): {response: unknown} {
  if (addState.addon === 'down') return {response: {ok: false, error: 'addon_unavailable'}};
  if (addState.addon === 'unknown') return {response: null};
  const url = firstLink(typeof data.url === 'string' ? data.url : '');
  if (!url) return {response: {ok: false, error: 'invalid_recipe_submission'}};
  const known = catalogue().find(recipe => bare(sourceOf(recipe)) === bare(url));
  const id = (++addState.serial).toString(16).padStart(64, '0');
  if (known) {
    const title = (known as {title: string}).title;
    journal({id, url, title, status: 'duplicate', message: 'Findes allerede', existing: sourceOf(known)});
    return {response: {ok: true, id, status: 'duplicate', title, existing: sourceOf(known)}};
  }
  const rejected = REJECTED_PATHS.find(([path]) => url.includes(path));
  const gone = url.includes('/findes-ikke') && !(addState.pageBack && data.retry === true);
  if (rejected || gone) {
    const reason = rejected ? rejected[1] : 'not_found';
    journal({id, url, status: 'rejected', reason, message: 'Afvist'});
    return {response: {ok: true, id, status: 'rejected', reason}};
  }
  const failed = FAILED_PATHS.find(([path]) => url.includes(path));
  if (failed) {
    journal({id, url, status: 'failed', reason: failed[1], message: 'Mislykkedes'});
    return {response: {ok: true, id, status: 'failed', reason: failed[1]}};
  }
  const title = addState.title ?? titleOf(url);
  const save = () => {
    recipesState.added = [...recipesState.added, addedRecipe(bare(url), title, addState.category)];
    journal({id, url: bare(url), title, status: 'saved', message: 'Gemt'});
  };
  if (url.includes('/langsom')) {
    journal({id, url, status: 'importing', message: 'Henter opskriften fra siden'});
    setTimeout(save, addState.slowMs);
    return {response: {ok: true, id, status: 'importing'}};
  }
  save();
  return {response: {ok: true, id, status: 'saved', title}};
}

export const fakeRecipes = {recipesState, uploadsState, addState, setupState, phonesState, addedRecipe, phoneEvent,
  phoneSaves};

export function installRecipesFake(fake: FakeHass): void {
  fake.commands.set('podvoice/recipe_setup_link', () => {
    if (!uploadsState.admin) throw Object.assign(new Error('Unauthorized'), {code: 'unauthorized'});
    if (setupState.fail) return {nope: true};
    setupState.minted += 1;
    return {path: `/api/podvoice/g/${setupToken(setupState.minted)}`, expires_in: setupState.expiresIn};
  });
  fake.subscribers.set('podvoice/recipe_phones_subscribe', () => ({event: 'phones', phones: phonesState.phones}));
  fake.handle('podvoice.recipe_add', data => addAnswer(data));
  fake.handle('podvoice.recipes_snapshot', () => {
    if (recipesState.mode === 'unavailable') return {response: {ok: false, error: 'addon_unavailable'}};
    const shown = catalogue();
    return {response: {ok: true, recipes: recipesState.mode === 'empty' ? [] : shown}};
  });
  fake.handle('podvoice.recipe_delete', data => {
    const url = typeof data.url === 'string' ? data.url : '';
    if (recipesState.deleteMode === 'unavailable') return {response: {ok: false, error: 'recipes_unavailable'}};
    if (recipesState.deleteMode === 'unknown') return {response: null};
    if (recipesState.deleted.has(url) || !RECIPES.some(recipe => sourceOf(recipe) === url)) {
      return {response: {ok: false, error: 'recipe_not_found'}};
    }
    recipesState.deleted.add(url);
    return {response: {ok: true}};
  });
  fake.handle('podvoice.recipe_uploads', () => {
    const state = uploadsState;
    if (state.mode === 'unavailable') return {response: {ok: false, error: 'addon_unavailable'}};
    return {response: {ok: true, uploads: state.mode === 'no_journal' ? null : state.uploads, shortcut: {
      version: 4, outdated: state.outdated, address: 'https://hjem.example.org/api/podvoice/recipe-submissions',
      uploadCodeSet: state.codeSet, uploadCode: state.admin && state.codeSet ? UPLOAD_CODE : null,
      external: addState.external,
      link: setupState.shared ? 'https://www.icloud.com/shortcuts/0123456789abcdef0123456789abcdef' : null,
    }}};
  });
}
