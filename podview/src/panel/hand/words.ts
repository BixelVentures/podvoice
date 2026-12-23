// Every word the try-out page says (Danish), in one place.
import type {Off} from './camera';
import type {Hint} from './engine';
import type {Snapshot} from './session';
import type {Did} from './stage';
import {MUSIC} from './stage';
import type {Ask} from './trial';

export type GestureId = 'wake' | 'next' | 'previous' | 'pause' | 'volume' | 'open' | 'back';

/** The gestures to practise, in the order they are easiest to learn: what each does, and how it is made. */
export const GESTURES: readonly {id: GestureId; name: string; how: string}[] = [
  {id: 'wake', name: 'Væk skærmen', how: 'Hold en åben hånd helt stille'},
  {id: 'next', name: 'Næste sang', how: 'Knib, og træk til venstre'},
  {id: 'previous', name: 'Forrige sang', how: 'Knib, og træk til højre'},
  {id: 'pause', name: 'Pause', how: 'Knib kort, og slip'},
  {id: 'volume', name: 'Skru op og ned', how: 'Knib, og løft eller sænk'},
  {id: 'open', name: 'Åbn en widget', how: 'Peg på den, og knib kort'},
  {id: 'back', name: 'Tilbage', how: 'Knib, og skub siden væk'},
];
export const gestureOf = (did: Did): GestureId => did === 'up' || did === 'down' ? 'volume' : did;

export const TILE_NAMES: Record<string, string> = {
  [MUSIC]: 'musikken', weather: 'Vejr', robot: 'Robotstøvsuger', lights: 'Lys', car: 'Tesla', tasks: 'Pligter',
  recipes: 'Opskrifter', picks: 'Musik',
};
export const nameOf = (id: string) => TILE_NAMES[id] ?? id;

/** Why the camera is off, in one true sentence, and the key that goes on. */
export const OFF: Record<Off, {title: string; line: string; key: string}> = {
  new: {title: 'Styr PodView med hånden', key: 'Tænd kamera',
    line: 'Hold en åben hånd stille, så vågner skærmen. Musikken og widgets her er kun til øvelse.'},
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
  model: {title: 'Håndstyringen kunne ikke hentes', key: 'Prøv igen', line: 'Tjek forbindelsen til Home Assistant.'},
};
export const PRIVACY = 'Billedet forlader aldrig iPad\'en, og intet bliver gemt.';
export const MEASURE = {key: 'Mål kameraet', again: 'Mål igen', done: 'Færdig',
  title: 'Det ser kameraet', line: 'Tag et billede af listen, og send det.'} as const;
export const PAUSED = 'Kameraet holder pause, mens noget andet bruger det.';

const HINT: Record<Exclude<Hint, null>, string> = {
  closer: 'Kom lidt tættere på', open: 'Vis en åben hånd', still: 'Hold den stille et øjeblik',
  one: 'Brug kun én hånd',
};

/** What to do next, in one short sentence, from what the page understands right now. */
export function coach({phase, hint, open, focus, pull}: Pick<Snapshot, 'phase' | 'hint' | 'open' | 'focus' | 'pull'>) {
  if (phase === 'away') return hint === 'closer' ? HINT.closer : 'Hold en åben hånd op';
  if (phase === 'seen' || phase === 'waking') return hint ? HINT[hint] : 'Hold en åben hånd op';
  if (phase === 'awake') {
    if (open) return 'Knib, og skub siden væk';
    return focus === MUSIC ? 'Knib to fingre sammen for at tage fat' : `Knib kort for at åbne ${nameOf(focus)}`;
  }
  if (open) return pull.far ? 'Slip, så lukker siden' : 'Skub den længere væk';
  if (focus !== MUSIC) return pull.axis ? 'Slip, og prøv igen' : `Slip for at åbne ${nameOf(focus)}`;
  if (pull.axis === 'y') return 'Løft for højere, sænk for lavere';
  if (pull.axis === 'x') {
    if (!pull.far) return 'Træk lidt længere, eller gå tilbage';
    return pull.left ? 'Slip for næste sang' : 'Slip for forrige sang';
  }
  return 'Slip for pause, eller træk';
}

export const DONE: Record<Did | 'wake', string> = {
  wake: 'Skærmen er vågen',
  next: 'Næste sang', previous: 'Forrige sang', pause: 'Pause', up: 'Skruet op', down: 'Skruet ned', open: 'Åbnet',
  back: 'Tilbage',
};

export const metres = (value: number) => `${String(value).replace('.', ',')} meter`;

/** What the test asks for. */
export const ASK: Record<Ask, string> = {
  next: 'Træk til næste sang', previous: 'Træk til forrige sang', pause: 'Knib kort for pause',
  up: 'Knib og løft: skru op',
  aim: 'Peg på',
};
export const ROW: Record<Ask, string> = {
  next: 'Træk til venstre', previous: 'Træk til højre', pause: 'Knib kort', up: 'Løft', aim: 'Peg på en widget',
};
export const TIMES = (count: number) => count === 1 ? '1 gang' : `${String(count)} gange`;
/** The big word when a try ends. */
export const ANSWER = {hit: 'Ramt', wrong: 'Den gjorde noget andet', missed: 'Tiden gik'} as const;
