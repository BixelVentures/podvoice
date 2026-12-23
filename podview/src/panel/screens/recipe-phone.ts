// The iPhones that send recipes with the shortcut »Gem i PodView«, as the integration pushes them while Opskrifter is
// mounted (podvoice/recipe_phones_subscribe). Two uses: »Opsæt iPhone« (RecipePhone.tsx) answers a scan and a connected
// iPhone at once, and a recipe an iPhone sends is read from the journal at once instead of at its next minute, so its
// card lands with »Ny« whatever is open (recipe-add.ts's noteJournal).
import type {QueryClient} from '@tanstack/react-query';
import {create} from 'zustand';
import {readUploadRows, recipeUploadsKey, watchPhones} from '../../lib/ha/recipes';
import {addTiming, outcomeOf} from './recipe-add';

/** The code is shown → an iPhone has opened it → its shortcut is connected. */
export type PhoneStage = 'code' | 'found' | 'ready';

interface PhoneState {
  open: boolean;
  stage: PhoneStage;
  /** The iPhones with a connected shortcut, the newest first. */
  phones: string[];
}

export const useRecipePhone = create<PhoneState>(() => ({open: false, stage: 'code', phones: []}));

export function resetRecipePhone() {
  useRecipePhone.setState({open: false, stage: 'code', phones: []});
}

export function openPhoneSheet() {
  useRecipePhone.setState({open: true, stage: 'code'});
}

export function closePhoneSheet() {
  useRecipePhone.setState({open: false});
}

/** Back to the code: the scan was by mistake, or there is one more iPhone. */
export function showCode() {
  useRecipePhone.setState({stage: 'code'});
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// The add-on answers most pages at once; a slow one is followed in the journal for as long as the wall's own link is.
async function readArrival(client: QueryClient, id: string, live: () => boolean) {
  const until = Date.now() + addTiming.pollForMs;
  while (live() && Date.now() < until) {
    const row = (await readUploadRows())?.find(item => item.id === id);
    if (row && outcomeOf(row.status, row.reason)) break;
    await sleep(addTiming.pollMs);
  }
  if (live()) void client.invalidateQueries({queryKey: recipeUploadsKey});
}

/** Follows the iPhones until the returned stop is called. */
export function followPhones(client: QueryClient): () => void {
  let live = true;
  const stop = watchPhones(event => {
    if (event.event === 'phones') useRecipePhone.setState({phones: event.phones});
    else if (event.event === 'scanned') useRecipePhone.setState({stage: 'found'});
    else if (event.event === 'connected') useRecipePhone.setState({phones: event.phones, stage: 'ready'});
    else void readArrival(client, event.id, () => live);
  });
  return () => {
    live = false;
    stop();
  };
}
