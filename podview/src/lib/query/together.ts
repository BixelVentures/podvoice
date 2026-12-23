// The first answers behind Hjem's cards show together. Home Assistant answers each read by itself, so on a page that
// has just opened the cards filled one by one. Now what has come waits, for a moment, for the rest. The cards stand in
// their places meanwhile, saying what a read on its way always says. Only the page's own start does this: once shown,
// every answer shows when it comes.
import {useEffect} from 'react';
import {create} from 'zustand';

/** The longest an answer that has come waits for the others. A slower one comes by itself. */
export const TOGETHER_MS = 1500;

const useStart = create<{held: boolean}>(() => ({held: false}));
let waiting = 0;
let start: {begin: () => void; show: () => void} | null = null;

/** From the page's start until every read on the screen has its first answer, the wall is touched, or time is up. */
export function holdFirstAnswers(win: Window): () => void {
  start?.show();
  let timer = 0;
  const mine = {
    // The time is counted from the first card on the screen, however long the page took to draw it.
    begin: () => {
      timer ||= win.setTimeout(mine.show, TOGETHER_MS);
    },
    show: () => {
      if (start !== mine) return;
      start = null;
      win.clearTimeout(timer);
      win.removeEventListener('pointerdown', mine.show, true);
      useStart.setState({held: false});
    },
  };
  win.addEventListener('pointerdown', mine.show, true);
  start = mine;
  useStart.setState({held: true});
  return mine.show;
}

// Asked when an effect has run: the other cards of the same moment are counted first.
const check = () => {
  queueMicrotask(() => {
    if (!waiting) start?.show();
  });
};

const ON_ITS_WAY = {
  data: undefined, status: 'pending', isPending: true, isLoading: true, isSuccess: false, isError: false,
  isFetched: false,
} as const;

/**
 * A read that says it is still on its way until its answer may show.
 * `settled`: it has answered, has failed or is not asked for. Always true: nobody waits for this one.
 */
export function useTogether<T extends {data?: unknown}>(read: T, settled: boolean) {
  const held = useStart(state => state.held);
  useEffect(() => {
    start?.begin();
    check();
    if (settled) return;
    waiting += 1;
    return () => {
      waiting -= 1;
      check();
    };
  }, [settled]);
  return held ? {...read, ...ON_ITS_WAY} : read;
}
