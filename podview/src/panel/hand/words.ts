// Every word the try-out page says (Danish), in one place.
import type {Off, Starting} from './camera';
import type {Snapshot} from './practice';
import type {Kind} from './wall';

/** The whole language: what the hand does, and what happens. */
export const LEARN = [
  ['Hold hånden åben og stille', 'væggen vågner'],
  ['Skub den lidt', 'næste ting'],
  ['Knib og slip', 'åbn, afspil, pause'],
  ['Knib og løft', 'mere lyd, mere lys, videre ned'],
  ['Knib og træk', 'næste sang, eller hjem'],
] as const;

/** How far a nudge must go. */
export const STEPS = [{id: 'small', label: 'Små', stride: 0.7}, {id: 'normal', label: 'Normale', stride: 1},
  {id: 'large', label: 'Store', stride: 1.6}] as const;
export type StepId = (typeof STEPS)[number]['id'];

/** Why the camera is off, in one true sentence, and the key that goes on. */
export const OFF: Record<Off, {title: string; line: string; key: string}> = {
  new: {title: 'Styr PodView med hånden', key: 'Tænd kamera',
    line: 'Alt her er kun til øvelse. Intet i huset bliver ændret.'},
  https: {title: 'Kameraet kræver HTTPS', key: 'Prøv igen',
    line: 'Åbn Home Assistant med en adresse, der begynder med https.'},
  missing: {title: 'Der er intet kamera her', key: 'Prøv igen', line: 'Åbn siden på en iPad med kamera.'},
  denied: {title: 'Kameraet er ikke tilladt', key: 'Prøv igen',
    line: 'Tillad kamera for Home Assistant i iPad\'ens Indstillinger.'},
  busy: {title: 'Kameraet kunne ikke starte', key: 'Prøv igen', line: 'Luk andre apps, der bruger kameraet.'},
  taken: {title: 'Kameraet blev afbrudt', key: 'Tænd kamera', line: 'Noget andet på iPad\'en tog det.'},
  away: {title: 'Kameraet er slukket', key: 'Tænd kamera', line: 'Det slukkede, da du forlod PodView.'},
  chad: {title: 'Kameraet er slukket', key: 'Tænd kamera',
    line: 'Chad bruger mikrofonen. Tænd igen, når I er færdige.'},
  nohand: {title: 'Kameraet er slukket', key: 'Tænd kamera', line: 'Der var ingen hånd i tre minutter.'},
  blank: {title: 'Kameraet giver intet billede', key: 'Prøv igen',
    line: 'Luk Home Assistant-appen helt, og åbn den igen.'},
  model: {title: 'Håndstyringen kunne ikke hentes', key: 'Prøv igen', line: 'Tjek forbindelsen til Home Assistant.'},
  broke: {title: 'Håndstyringen gik i stå', key: 'Prøv igen', line: 'Den kunne ikke komme i gang igen af sig selv.'},
};
/** What the start waits for right now. */
export const STARTING: Record<Starting, string> = {
  camera: 'Venter på kameraet. Sig ja, hvis iPad\'en spørger.',
  picture: 'Kameraet er tændt. Venter på det første billede.',
  finder: 'Gør håndfinderen klar. Første gang kan det tage lidt tid.',
};
export const PRIVACY = 'Billedet forlader aldrig iPad\'en, og intet bliver gemt.';
export const MEASURE = {key: 'Mål kameraet', again: 'Mål igen', done: 'Færdig',
  title: 'Det ser kameraet', line: 'Tag et billede af listen, og send det.'} as const;
export const PAUSED = 'Kameraet holder pause, mens noget andet bruger det.';
/** True also when nobody is there. */
export const UNSEEN = 'Har ikke set en hånd endnu. Kom lidt tættere på.';

/** What to do next, in one short sentence, from what the page understands right now. */
export function coach({phase, hint, page, ringing}: Pick<Snapshot, 'phase' | 'hint' | 'page' | 'ringing'>,
  kind: Kind) {
  if (hint === 'closer') return 'Kom lidt tættere på';
  if (phase === 'away') return 'Hold en åben hånd op';
  if (phase === 'seen') return hint === 'still' ? 'Hold den stille et øjeblik' : 'Vis en åben hånd';
  if (ringing) return 'Knib for at stoppe';
  if (kind === 'music') return 'Knib for pause, løft for lyd';
  if (kind === 'amount') return 'Knib og løft for mere lys';
  return page ? 'Knib og træk til højre: hjem' : 'Skub videre, eller knib for at åbne';
}
