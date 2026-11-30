// Fake HA service for Opskrifter (installed by createFakeHass): podvoice.recipes_snapshot answers with the add-on's
// own bundled catalog (podvoice/gatekeeper/podview_recipes.json), so nothing here is invented. `recipesState` lets a
// test or the browser journey switch the add-on's answer.
import type {FakeHass} from '../ha-fixture';
import catalog from '../../../../../podvoice/gatekeeper/podview_recipes.json';

export const RECIPES: unknown[] = catalog;

// `deleted`: the source links podvoice.recipe_delete has taken out of the catalog (the add-on's own rule: one link,
// gone for good); `deleteMode` lets a test make the add-on refuse or leave the outcome unknown.
export const recipesState: {
  mode: 'ready' | 'empty' | 'unavailable';
  deleted: Set<string>;
  deleteMode: 'ok' | 'unavailable' | 'unknown';
} = {mode: 'ready', deleted: new Set(), deleteMode: 'ok'};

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

const sourceOf = (recipe: unknown) => (recipe as {source: {url: string}}).source.url;

export function installRecipesFake(fake: FakeHass): void {
  fake.handle('podvoice.recipes_snapshot', () => {
    if (recipesState.mode === 'unavailable') return {response: {ok: false, error: 'addon_unavailable'}};
    const shown = RECIPES.filter(recipe => !recipesState.deleted.has(sourceOf(recipe)));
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
      version: 2, outdated: state.outdated, address: 'https://hjem.example.org/api/podvoice/recipe-submissions',
      uploadCodeSet: state.codeSet, uploadCode: state.admin && state.codeSet ? UPLOAD_CODE : null,
    }}};
  });
}
