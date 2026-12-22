// When the wall's quiet loops hold still: a screen is moving (the stack's move, panel/stack.tsx) or a finger is down (a
// tap, a drag, a scroll). A loop that shares the frame with a move takes frames from it, and a text that wanders under
// a finger is a moving target.
import {createStore} from 'zustand/vanilla';

export const still = createStore(() => ({moves: 0, finger: false}));

/** A screen starts to move; the returned release is called when it rests (or is interrupted). */
export function holdStill(): () => void {
  still.setState(state => ({moves: state.moves + 1}));
  let released = false;
  return () => {
    if (released) return;
    released = true;
    still.setState(state => ({moves: state.moves - 1}));
  };
}

let watching = false;
/** Follows the finger from the first loop that needs it, for the page's life. A lost release (an app switch) is let go
 *  with the page's own visibility. */
export function watchFinger(win: Window = window) {
  if (watching) return;
  watching = true;
  const set = (finger: boolean) => () => {
    if (still.getState().finger !== finger) still.setState({finger});
  };
  const options = {capture: true, passive: true};
  win.addEventListener('pointerdown', set(true), options);
  win.addEventListener('pointerup', set(false), options);
  win.addEventListener('pointercancel', set(false), options);
  win.document.addEventListener('visibilitychange', set(false));
}
