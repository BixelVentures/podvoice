// The page's code after its start (later.ts), one chunk: every screen but Hjem, Skærm og enhed and »Afspil på«. The
// loader fetches it beside the start (entries/loader.ts) and entries/panel.ts asks for it before Hjem is drawn; a tap
// before it is here waits for it like any screen being built (stack.tsx). What Hjem, Ro and the topbar need of a
// screen lives beside it (screens/*-tile.tsx and the like).
import {lazyCode} from './lazy-screen';
import {attemptUrl} from './loader';
import type * as LaterModule from './later';
import type {ScreenId} from './nav';

type Later = typeof LaterModule;

const asks = new Set<() => void>();
/** Calls `ask` when the code could not be fetched: after an update it may be gone, which only a new page mends. */
export function onLaterMissing(ask: () => void): () => void {
  asks.add(ask);
  return () => asks.delete(ask);
}

// A new ask is a new URL; the build knows the chunk's name (vite.panel.config.ts).
const later = lazyCode(attempt => attempt === 0 ? import('./later')
  : import(/* @vite-ignore */ attemptUrl(new URL(__PODVIEW_LATER__, import.meta.url), attempt)) as Promise<Later>,
() => { asks.forEach(ask => { ask(); }); });

export const preloadScreens = later.preload;
export const laterMissing = later.missing;
/** The screen's code while it is on its way (it settles also when it cannot come), or null: nothing to wait for. */
export const codeOnItsWay = (screen: ScreenId): Promise<unknown> | null =>
  screen === 'home' || later.loaded() ? null : later.preload().catch(() => undefined);

export const AnswersScreen = later.part(code => code.AnswersScreen);
export const FindMusicScreen = later.part(code => code.FindMusicScreen);
export const HouseScreen = later.part(code => code.HouseScreen);
export const LightsScreen = later.part(code => code.LightsScreen);
export const RadioScreen = later.part(code => code.RadioScreen);
export const RecipeScreen = later.part(code => code.RecipeScreen);
export const RecipesScreen = later.part(code => code.RecipesScreen);
export const RobotScreen = later.part(code => code.RobotScreen);
export const RoomSheet = later.part(code => code.RoomSheet);
export const ScreenSettings = later.part(code => code.ScreenSettings);
export const TasksScreen = later.part(code => code.TasksScreen);
export const TimersScreen = later.part(code => code.TimersScreen);
export const VehicleScreen = later.part(code => code.VehicleScreen);
export const WeatherScreen = later.part(code => code.WeatherScreen);
