import {useEffect, useRef} from 'react';
import {currentScreen, useNav} from '../../panel/nav';
import {useRest} from '../../panel/Rest';
import {recordFault} from './faults';

// A greyed-out catalogue can prevent a tap entirely. Count a prolonged visible episode once,
// excluding prewarm, ordinary discovery, hidden screens and the time the app was asleep.
export function useSpeakerFault(available: boolean, known: boolean) {
  const open = useNav(state => currentScreen(state) === 'find');
  const rest = useRest(state => state.active);
  const missing = useRef(0);
  useEffect(() => {
    if (!open || rest) {
      missing.current = 0;
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      if (available) {
        if (missing.current) recordFault('speaker', 'recovered', Date.now() - missing.current);
        missing.current = 0;
      } else if (!missing.current) {
        const since = Date.now();
        timer = setTimeout(() => {
          if (document.hidden) return;
          missing.current = since;
          recordFault('speaker', known ? 'unavailable' : 'timeout', Date.now() - since);
        }, 8_000);
      }
    };
    check();
    document.addEventListener('visibilitychange', check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [open, rest, available, known]);
}
