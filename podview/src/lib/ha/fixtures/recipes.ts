// Fake HA service for Opskrifter (installed by createFakeHass): podvoice.recipes_snapshot answers with the add-on's
// own bundled catalog (podvoice/gatekeeper/podview_recipes.json), so nothing here is invented. `recipesState` lets a
// test or the browser journey switch the add-on's answer.
import type {FakeHass} from '../ha-fixture';
import catalog from '../../../../../podvoice/gatekeeper/podview_recipes.json';

export const RECIPES: unknown[] = catalog;

export const recipesState: {mode: 'ready' | 'empty' | 'unavailable'} = {mode: 'ready'};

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

export function installRecipesFake(fake: FakeHass): void {
  fake.handle('podvoice.recipes_snapshot', () => {
    if (recipesState.mode === 'unavailable') return {response: {ok: false, error: 'addon_unavailable'}};
    return {response: {ok: true, recipes: recipesState.mode === 'empty' ? [] : RECIPES}};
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
