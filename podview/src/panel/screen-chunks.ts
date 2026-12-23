// The screens whose code is its own chunk (lazy-screen.ts): not part of the page's start, fetched by the warm-up
// (prefetch.tsx) or when the screen is first built. Hjem, its tiles (the *-tile modules) and the screens Hjem's tiles
// read from stay in the first chunk.
import {lazyScreen} from './lazy-screen';
import type {LazyScreen} from './lazy-screen';

export const FindMusicChunk = lazyScreen(() => import('./screens/FindMusic').then(module => module.FindMusicScreen));
export const RadioChunk = lazyScreen(() => import('./screens/Radio').then(module => module.RadioScreen));
export const RobotChunk = lazyScreen(() => import('./screens/Robot').then(module => module.RobotScreen));
export const VehicleChunk = lazyScreen(() => import('./screens/Vehicle').then(module => module.VehicleScreen));
export const RecipesChunk = lazyScreen(() => import('./screens/Recipes').then(module => module.RecipesScreen));
export const RecipeChunk = lazyScreen(() => import('./screens/Recipes').then(module => module.RecipeScreen));
export const HouseChunk = lazyScreen(() => import('./screens/House').then(module => module.HouseScreen));

/** Fetches every screen chunk (the warm-up's last step; tests load them before they start). */
const CHUNKS = [FindMusicChunk, RadioChunk, RobotChunk, VehicleChunk, RecipesChunk, RecipeChunk, HouseChunk];
export const preloadScreens = () => Promise.all(CHUNKS.map(chunk => chunk.preload()));

/** The warm-up's way: one chunk after the other, never a burst of requests; one that fails does not stop the rest. */
export async function preloadScreensInTurn(chunks: readonly LazyScreen[] = CHUNKS) {
  for (const chunk of chunks) await chunk.preload().catch(() => undefined);
}
