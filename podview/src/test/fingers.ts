// Fingers on the glass as a browser reports them: for every finger its pointer event, then the touch event that names
// all that are down. Listeners hear them in the browser's order; positions are client pixels.
// The touches carry a hand's own times (a finger every 12 ms, a move every 16), however slowly the test runs.
import {act} from '@testing-library/react';

export interface Spot {
  x: number;
  y: number;
}

export class Fingers {
  private now = performance.now();
  private down = new Map<number, Spot & {target: Element}>();

  private pointer(type: string, id: number, spot: Spot, target: EventTarget) {
    const event = new PointerEvent(type, {bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch',
      button: type === 'pointermove' ? -1 : 0, buttons: 1, clientX: spot.x, clientY: spot.y, width: 24, height: 24});
    // React Aria reads the page's own coordinates, which happy-dom leaves at 0.
    Object.defineProperties(event, {pageX: {value: spot.x}, pageY: {value: spot.y}});
    target.dispatchEvent(event);
  }

  private touch(type: string, target: EventTarget): Event {
    const touches = [...this.down].map(([identifier, spot]) => ({identifier, clientX: spot.x, clientY: spot.y,
      radiusX: 12, radiusY: 12, target: spot.target}));
    const event = Object.assign(new Event(type, {bubbles: true, cancelable: true}), {touches, changedTouches: []});
    Object.defineProperty(event, 'timeStamp', {value: this.now});
    target.dispatchEvent(event);
    return event;
  }

  /** The hand stays as it is for a while. */
  rest(ms: number) { this.now += ms; }

  land(id: number, spot: Spot, target: Element) {
    this.now += 12;
    act(() => {
      this.down.set(id, {...spot, target});
      this.pointer('pointerdown', id, spot, target);
      this.touch('touchstart', target);
    });
  }

  /** All that are down move by (dx, dy). True: the page kept the move from the browser. */
  move(dx: number, dy: number, only?: readonly number[]): boolean {
    let prevented = false;
    this.now += 16;
    act(() => {
      for (const [id, spot] of this.down) {
        if (only && !only.includes(id)) continue;
        spot.x += dx;
        spot.y += dy;
        this.pointer('pointermove', id, spot, spot.target);
      }
      const first = [...this.down.values()][0];
      if (first) prevented = this.touch('touchmove', first.target).defaultPrevented;
    });
    return prevented;
  }

  lift(...ids: number[]) {
    this.now += 8;
    act(() => {
      for (const id of ids.length ? ids : [...this.down.keys()]) {
        const spot = this.down.get(id);
        if (!spot) continue;
        this.pointer('pointerup', id, spot, spot.target);
        this.down.delete(id);
        this.touch('touchend', spot.target);
        spot.target.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, detail: 1}));
      }
    });
  }

  /** The system takes them all. */
  cancel() {
    act(() => {
      for (const [id, spot] of [...this.down]) {
        this.pointer('pointercancel', id, spot, spot.target);
        this.down.delete(id);
        this.touch('touchcancel', spot.target);
      }
    });
  }
}
