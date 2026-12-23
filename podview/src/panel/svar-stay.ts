// The open answer stays where it is while someone works with it (screens/svar-use.ts): Svar's own way back
// (svar-present.tsx) and Ro (Rest.tsx) both wait for it.
import {useEffect, useState} from 'react';
import {useNav} from './nav';
import {stayUntil, useSvarUse} from './screens/svar-use';

/** True while the picture on the wall is in use or a timer from it runs. */
export function useAnswerStays(): boolean {
  const id = useNav(state => {
    const top = state.stack.at(-1);
    return top?.screen === 'answers' && top.answer?.board ? top.answer.id : null;
  });
  const until = useSvarUse(state => (id ? stayUntil(state.uses[id]) : 0));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const left = until - Date.now();
    if (left <= 0) return;
    const handle = window.setTimeout(() => { setNow(Date.now()); }, left + 50);
    return () => { window.clearTimeout(handle); };
  }, [until, now]);
  return until > now;
}
