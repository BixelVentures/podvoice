// The recipe catalogue's read and its Hjem tile (RecipesTile, useRecipeCatalog): what Hjem reads, apart from the
// Opskrifter screens (Recipes.tsx), so their code is its own chunk (panel/screen-chunks.ts).

import {useEffect, useMemo} from 'react';
import {useRecipes} from '../../lib/ha/recipes';
import type {Recipe} from '../../lib/ha/recipes';
import {useLink} from '../../lib/ha/transport';
import {phaseAt, progressOf, rankCategories, recipeCount, recipeId} from '../../screens/recipe/model';
import {useRecipeSession} from '../../screens/recipe/session';
import {currentScreen, useNav} from '../nav';
import {Widget} from '../../ui';

export const LOADING_TEXT = 'Henter opskrifter …';
export const ERROR_TEXT = 'Opskrifterne kunne ikke hentes lige nu. PodVoice svarer ikke; prøv igen om lidt.';
export const EMPTY_TEXT = 'Ingen opskrifter endnu. Del en opskrift fra iPhone med genvejen »Opskrifter til PodView«.';
export const RESET_TEXT = 'Afkrydsninger og antal nulstilles.';
export const ALL_DONE = 'Alle trin er gjort';
// The categories that stand in the segment beside »Alle«; any others are under »Flere«.
export const SEGMENT_CATEGORIES = 5;

// The catalogue as the screens need it: the recipes, the one in progress and its progress. The session of a recipe
// the catalogue no longer has ends once the catalogue is read.
export function useRecipeCatalog() {
  const {generation} = useLink();
  const read = useRecipes(generation);
  const data = read.data;
  const recipes = useMemo(() => (data?.ok ? data.recipes : []), [data]);
  const session = useRecipeSession(state => state.session);
  const prune = useRecipeSession(state => state.prune);
  useEffect(() => {
    if (data?.ok) prune(new Set(data.recipes.map(recipeId)), Date.now());
  }, [data, prune]);
  const active = session ? (recipes.find(recipe => recipeId(recipe) === session.id) ?? null) : null;
  return {read, recipes, session, active};
}

export const imageOf = (recipe: Recipe) => recipe.image ?? recipe.images?.[0];
export const lower = (text: string) => text.charAt(0).toLocaleLowerCase('da-DK') + text.slice(1);

// The phase the step in progress belongs to (the last one starting at or before it).
function phaseOf(recipe: Recipe, step: number): string | null {
  for (let index = step; index >= 0; index--) {
    const phase = phaseAt(recipe, index);
    if (phase) return phase;
  }
  return null;
}

// Where a recipe in progress stands, short (»trin 2/5«, »alle trin er gjort«), and the phase of its step.
export function standing(recipe: Recipe, steps: readonly number[]) {
  const progress = progressOf(recipe, steps);
  const allDone = progress.label === ALL_DONE;
  return {progress, short: allDone ? lower(ALL_DONE) : `trin ${String(progress.step)}/${String(progress.total)}`,
    phase: allDone ? null : phaseOf(recipe, progress.step - 1)};
}

// The Home tile: the recipe in progress with its step, else the catalogue's size; hidden while HA has no catalogue.
export function RecipesTile() {
  const {read, recipes, session, active} = useRecipeCatalog();
  const push = useNav(state => state.push);
  const show = useRecipeSession(state => state.show);
  if (!read.data?.ok && !read.isPending) return null;
  const progress = active && session ? progressOf(active, session.steps) : null;
  const categories = rankCategories(recipes).length;
  const empty = !!read.data?.ok && !recipes.length;
  return (
    <Widget
      id="home-recipes"
      kind="opskrift"
      state={active ? 'igang' : empty ? 'tom' : 'katalog'}
      opens={active ? 'recipe' : 'recipes'}
      tile="recipe"
      {...(active ? {label: 'Opskrift'} : {})}
      prim={active ? active.title : empty ? 'Ingen opskrifter' : read.data?.ok ? recipeCount(recipes.length) : ''}
      ctx={progress ? progress.label : empty ? 'Der er ingen opskrifter endnu.' : categories
        ? `${String(categories)} ${categories === 1 ? 'kategori' : 'kategorier'}` : ''}
      {...(progress ? {steps: {total: progress.total, current: progress.step}, description: progress.label} : {})}
      onPress={() => {
        if (active) {
          show(recipeId(active));
          openUnderCatalogue();
        } else push('recipes');
      }}
    />
  );
}

// The recipe in progress, opened from Hjem, stands on the catalogue: its »Tilbage« goes to the catalogue (with the
// recipe pinned at its top), and the catalogue's »Tilbage« to Hjem. One move, from Hjem to the recipe.

export function openUnderCatalogue() {
  useNav.setState(state => ({stack: [state.stack[0] ?? {screen: 'home'}, {screen: 'recipes'}, {screen: 'recipe'}],
    direction: 1, previous: currentScreen(state), warm: null}));
}
