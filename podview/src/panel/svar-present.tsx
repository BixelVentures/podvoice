// A voice answer on the wall (the old wall page's LiveAnswerView present-answer and answer-auto-return.js):
// - A new live answer (GPT-Live's current turn, lib/ha/answers.ts) opens Svar by itself over whatever is shown, Ro and
//   the night screen too (Ro gives way), once nobody has touched the wall for PRESENT_QUIET_MS. The answers already
//   there when the page starts never open it. While the wall is busy (a dialog or sheet, a hidden page, a finger on
//   it) the answer waits and opens as soon as the wall is free, while it is PRESENT_FRESH_MS fresh; older, it simply
//   stays in »Tidligere svar«. There is no unread dot (owner 2 Dec). Already on Svar, the card shows it (Answers.tsx).
// - Svar always goes back by itself AUTO_RETURN_MS (20 s) after the last touch, however it was opened (by an answer,
//   the Svar key or anywhere else), while no conversation is running (the add-on's voice phase at rest, no visual
//   answer being built): to Ro if an answer showed it over Ro (at night the night screen), else to the screen under
//   it. A touch only restarts the 20 s; one rule, no special case (owner 2 Dec: »Ja, altid 20 s«).
import {useEffect, useRef, useState} from 'react';
import {create} from 'zustand';
import {useAnswers} from '../lib/ha/answers';
import {useEntity, useLink} from '../lib/ha/transport';
import type {Answer} from '../screens/answers/types';
import {modalOpen} from './health';
import {currentScreen, useNav} from './nav';
import {enterRest, useRest} from './Rest';
import {useAnswerRoom, VOICE_PHASE_ENTITY} from './screens/Answers';
import {voicePhase} from './screens/svar-model';
import {talking as talkingNow, useWallTalk} from './wall-talk';

export const AUTO_RETURN_MS = 20_000;
export const PRESENT_QUIET_MS = 1_000;
// A held-back answer opens when the wall is free, while it is this fresh (owner 2 Dec: no unread dot).
export const PRESENT_FRESH_MS = 120_000;
// The answers remembered as seen (the old page's CANCELLED_LIMIT): the set never grows for the life of the wall.
export const SEEN_LIMIT = 32;

/** What Svar goes back to: Ro (it was shown over Ro) or the screen under it. */
export type SvarOver = 'rest' | 'back';

export interface SvarPresented {
  /** The answer the wall showed (its receipt, else its id); null while it shows none (the user opened Svar). */
  answer: string | null;
  over: SvarOver;
  /** When the wall showed the answer (Date.now()), null for none; a later answer of the conversation shows anew. */
  at: number | null;
  /** When the 20 s last started (shown, an answer or a touch). */
  since: number;
}

/** Svar on the wall, until leaving Svar or its own return ends it (a touch restarts the 20 s). */
export const useSvarPresented = create<{shown: SvarPresented | null}>(() => ({shown: null}));

const TALKING = new Set(['listening', 'thinking', 'answering', 'followup']);
const touch = {at: 0, down: new Set<number>()};
const keyOf = (answer: Answer) => answer.receiptId ?? answer.id;
const newest = (answers: readonly Answer[]) =>
  [...answers].sort((a, b) => (b.observedAt ?? 0) - (a.observedAt ?? 0))[0] ?? null;

/** Forget the touches and the presentation (tests). */
export function resetSvarPresent() {
  touch.at = 0;
  touch.down.clear();
  useSvarPresented.setState({shown: null});
}

function present(answer: string) {
  const nav = useNav.getState();
  const rest = useRest.getState();
  const shown = useSvarPresented.getState().shown;
  rest.stir();
  if (!rest.active && currentScreen(nav) === 'answers') {
    // Already on Svar: the card shows it; a conversation the wall opened goes back 20 s after this answer.
    const page = nav.stack.at(-1)?.answer;
    if (!page?.presented && !talkingNow(useWallTalk.getState())) return;
    nav.openAnswer(answer, !page || page.presented);
    if (shown) useSvarPresented.setState({shown: {...shown, answer, at: Date.now(), since: Date.now()}});
    return;
  }
  let over: SvarOver = 'back';
  if (rest.active) {
    over = 'rest';
    rest.wake();
    nav.home();
  }
  useNav.getState().push('answers');
  useNav.getState().openAnswer(answer, true);
  useSvarPresented.setState({shown: {answer, over, at: Date.now(), since: Date.now()}});
}

// A touch (finger, key, wheel) is noted for the quiet rule and restarts a presentation's countdown.
function useTouches() {
  useEffect(() => {
    const touched = (event: Event) => {
      touch.at = Date.now();
      const id = (event as {pointerId?: unknown}).pointerId;
      if (event.type === 'pointerdown' && typeof id === 'number') touch.down.add(id);
      // A touch restarts the countdown (owner 2 Dec): Svar always goes back by itself.
      const shown = useSvarPresented.getState().shown;
      if (shown) useSvarPresented.setState({shown: {...shown, since: Date.now()}});
    };
    const lifted = (event: Event) => {
      const id = (event as {pointerId?: unknown}).pointerId;
      if (typeof id === 'number') touch.down.delete(id);
    };
    const options = {capture: true, passive: true};
    const kinds = ['pointerdown', 'touchstart', 'keydown', 'wheel'] as const;
    for (const type of kinds) window.addEventListener(type, touched, options);
    window.addEventListener('pointerup', lifted, options);
    window.addEventListener('pointercancel', lifted, options);
    return () => {
      for (const type of kinds) window.removeEventListener(type, touched, options);
      window.removeEventListener('pointerup', lifted, options);
      window.removeEventListener('pointercancel', lifted, options);
    };
  }, []);
}

// Only the first snapshot suppresses saved receipts. A new receipt can be saved just before its live push.
function useNewAnswer(answers: readonly Answer[] | null, live: readonly Answer[]) {
  const seen = useRef<string[] | null>(null);
  const [fresh, setFresh] = useState<{answer: string; since: number} | null>(null);
  useEffect(() => {
    if (!answers) return;
    if (!seen.current) {
      seen.current = [...new Set([...answers, ...live].map(keyOf))].slice(-SEEN_LIMIT);
      return;
    }
    const known = new Set(seen.current);
    const unseen = live.filter(answer => !known.has(keyOf(answer)));
    const next = newest(unseen);
    if (!next) return;
    seen.current = [...seen.current, ...unseen.map(keyOf)].slice(-SEEN_LIMIT);
    const now = Date.now();
    const since = next.observedAt === undefined ? now : Math.min(now, next.observedAt * 1000);
    setFresh({answer: keyOf(next), since});
  }, [answers, live]);
  return [fresh, setFresh] as const;
}

/** Mounted once by the shell. */
export function SvarPresenter() {
  const link = useLink();
  const room = useAnswerRoom();
  const read = useAnswers(room, link.generation, link.connected);
  const data = read.data?.ok ? read.data : null;
  useTouches();
  const [fresh, setFresh] = useNewAnswer(data?.answers ?? null, data?.live ?? NONE);
  // A held receipt may pass from live to saved. Never open an empty history in the gap or after removal.
  const offered = !!fresh && !!data && ((data.live ?? NONE).some(item => keyOf(item) === fresh.answer) ||
    data.answers.some(item => keyOf(item) === fresh.answer));
  // Opened once the wall is free and quiet, while the answer is PRESENT_FRESH_MS fresh.
  useEffect(() => {
    if (!fresh || !offered) return;
    let handle = 0;
    const attempt = () => {
      const now = Date.now();
      // Too old to open now (the wall was busy the whole time): it waits in »Tidligere svar«, no unread dot.
      if (now - fresh.since > PRESENT_FRESH_MS) {
        setFresh(null);
        return;
      }
      const quiet = now - touch.at;
      // Busy (a dialog, a hidden page or a finger on the wall): it opens as soon as the wall is free.
      if (document.visibilityState === 'hidden' || modalOpen() || touch.down.size > 0 || quiet < PRESENT_QUIET_MS) {
        handle = window.setTimeout(attempt, Math.max(250, PRESENT_QUIET_MS - quiet));
        return;
      }
      setFresh(null);
      present(fresh.answer);
    };
    attempt();
    return () => {
      window.clearTimeout(handle);
    };
  }, [fresh, offered, setFresh]);
  const shown = useSvarPresented(state => state.shown);
  const onSvar = useNav(state => currentScreen(state) === 'answers');
  const resting = useRest(state => state.active);
  // The wall's own long-press conversation (wall-talk.ts) is a conversation too.
  const wallTalking = useWallTalk(talkingNow);
  const talking = TALKING.has(voicePhase(useEntity(VOICE_PHASE_ENTITY), room)) || !!data?.building || wallTalking;
  // Leaving Svar, by a tap or under Ro, ends it; Svar the user opened goes back to the screen under it the same way.
  useEffect(() => {
    if (shown && (!onSvar || resting)) useSvarPresented.setState({shown: null});
    else if (!shown && onSvar && !resting) {
      useSvarPresented.setState({shown: {answer: null, over: 'back', at: null, since: Date.now()}});
    }
  }, [shown, onSvar, resting]);
  // Back by itself 20 s after the last touch with no conversation running; each answer and touch starts them again.
  useEffect(() => {
    if (!shown || !onSvar || resting || talking) return;
    const handle = window.setTimeout(() => {
      // An alarm or a dialog is up, or the page is hidden: the 20 s start again (Svar always goes back).
      if (modalOpen() || document.visibilityState === 'hidden') {
        useSvarPresented.setState({shown: {...shown, since: Date.now()}});
        return;
      }
      useSvarPresented.setState({shown: null});
      useRest.getState().stir();
      if (shown.over === 'rest') enterRest();
      else {
        useNav.getState().openAnswer(null);
        useNav.getState().back();
      }
    }, AUTO_RETURN_MS);
    return () => {
      window.clearTimeout(handle);
    };
  }, [shown, onSvar, resting, talking]);
  return null;
}

const NONE: readonly Answer[] = [];
