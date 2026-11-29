// A voice answer on the wall (the old wall page's LiveAnswerView present-answer and answer-auto-return.js):
// - A new live answer (GPT-Live's current turn, lib/ha/answers.ts) opens Svar by itself over whatever is shown, Ro and
//   the night screen too (Ro gives way), once nobody has touched the wall for PRESENT_QUIET_MS. The answers already
//   there when the page starts never open it. While a dialog or sheet is open, or the page is hidden, it does not open
//   (the Svar key's red dot says a new answer is there); a finger that keeps touching gets PRESENT_WAIT_MS before the
//   answer gives up and waits on the key. Already on Svar, the card itself shows it (Answers.tsx).
// - Svar then goes back by itself AUTO_RETURN_MS after the conversation is over (the add-on's voice phase at rest, no
//   visual answer being built): to Ro if it was shown over Ro (at night the night screen), else to the screen under it.
//   A touch on the wall keeps Svar until the user leaves it; Ro then comes on its own clock (Rest.tsx), never held back
//   by Svar. A Svar the user opened never goes back by itself.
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

export const AUTO_RETURN_MS = 30_000;
export const PRESENT_QUIET_MS = 1_000;
export const PRESENT_WAIT_MS = 10_000;
// The answers remembered as seen (the old page's CANCELLED_LIMIT): the set never grows for the life of the wall.
export const SEEN_LIMIT = 32;

/** What Svar goes back to: Ro (it was shown over Ro) or the screen under it. */
export type SvarOver = 'rest' | 'back';

export interface SvarPresented {
  /** The answer shown (its receipt, else its id). */
  answer: string;
  over: SvarOver;
  /** When it was shown (Date.now()); a later answer of the same conversation shows anew. */
  at: number;
}

/** The answer the wall opened Svar for, until a touch, leaving Svar or its own return ends it. */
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
    // Already on Svar: the card shows it; a conversation the wall opened goes back 30 s after this answer.
    if (shown) useSvarPresented.setState({shown: {...shown, answer, at: Date.now()}});
    return;
  }
  let over: SvarOver = 'back';
  if (rest.active) {
    over = 'rest';
    rest.wake();
    nav.home();
  }
  useNav.getState().push('answers');
  useSvarPresented.setState({shown: {answer, over, at: Date.now()}});
}

// A touch (finger, key, wheel) is noted for the quiet rule and ends a presentation: Svar stays until the user leaves.
function useTouches() {
  useEffect(() => {
    const touched = (event: Event) => {
      touch.at = Date.now();
      const id = (event as {pointerId?: unknown}).pointerId;
      if (event.type === 'pointerdown' && typeof id === 'number') touch.down.add(id);
      if (useSvarPresented.getState().shown) useSvarPresented.setState({shown: null});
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

// The newest live answer the page has not seen yet (null until one arrives), with when it arrived.
function useNewAnswer(answers: readonly Answer[] | null, live: readonly Answer[]) {
  const seen = useRef<string[] | null>(null);
  const [fresh, setFresh] = useState<{answer: string; since: number} | null>(null);
  useEffect(() => {
    if (!answers) return;
    const all = [...answers, ...live].map(keyOf);
    if (!seen.current) {
      // The answers there when the page starts were given before it: they never open Svar.
      seen.current = all.slice(-SEEN_LIMIT);
      return;
    }
    const known = new Set(seen.current);
    const next = newest(live.filter(answer => !known.has(keyOf(answer))));
    seen.current = [...seen.current, ...all.filter(key => !known.has(key))].slice(-SEEN_LIMIT);
    if (next) setFresh({answer: keyOf(next), since: Date.now()});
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
  // Opened once the wall is quiet; given up behind a dialog, on a hidden page or after PRESENT_WAIT_MS of touches.
  useEffect(() => {
    if (!fresh) return;
    let handle = 0;
    const attempt = () => {
      const now = Date.now();
      if (document.visibilityState === 'hidden' || modalOpen() || now - fresh.since > PRESENT_WAIT_MS) {
        setFresh(null);
        return;
      }
      const quiet = now - touch.at;
      if (touch.down.size > 0 || quiet < PRESENT_QUIET_MS) {
        handle = window.setTimeout(attempt, Math.max(50, PRESENT_QUIET_MS - quiet));
        return;
      }
      setFresh(null);
      present(fresh.answer);
    };
    attempt();
    return () => {
      window.clearTimeout(handle);
    };
  }, [fresh, setFresh]);
  const shown = useSvarPresented(state => state.shown);
  const onSvar = useNav(state => currentScreen(state) === 'answers');
  const resting = useRest(state => state.active);
  const talking = TALKING.has(voicePhase(useEntity(VOICE_PHASE_ENTITY), room)) || !!data?.building;
  // Leaving Svar, by a tap or under Ro, ends the presentation.
  useEffect(() => {
    if (shown && (!onSvar || resting)) useSvarPresented.setState({shown: null});
  }, [shown, onSvar, resting]);
  // Back by itself 30 s after the conversation is over (each answer of it starts the 30 s again).
  useEffect(() => {
    if (!shown || !onSvar || resting || talking) return;
    const handle = window.setTimeout(() => {
      useSvarPresented.setState({shown: null});
      // An alarm or a dialog is up: Svar stays under it, and Ro comes on its own clock.
      if (modalOpen() || document.visibilityState === 'hidden') return;
      useRest.getState().stir();
      if (shown.over === 'rest') enterRest();
      else useNav.getState().back();
    }, AUTO_RETURN_MS);
    return () => {
      window.clearTimeout(handle);
    };
  }, [shown, onSvar, resting, talking]);
  return null;
}

const NONE: readonly Answer[] = [];
