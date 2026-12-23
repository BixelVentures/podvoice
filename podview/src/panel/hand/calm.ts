// The hand's place, calm at rest and close behind when it moves. One of these per axis, in palms (about 10 cm).
// `add` once per camera picture, `at` once per screen picture: what is drawn then moves on every screen picture and
// not in the camera's steps, and nothing after it needs to smooth again.
export const CALM = {
  still: 0.4,        // Hz at rest: long average
  open: 4.5,         // Hz more per palm a second, above
  dead: 0.2,         // palms a second that count as rest
  speed: 4,          // Hz, how quickly the speed itself is believed
  lead: 0.1,         // share of the speed carried over from one picture to the next
  /** Look ahead: up to this many seconds, only from `from` palms a second, and gone at once when the hand brakes. */
  ahead: 0.07, from: 0.8, brake: 3,
  ease: 0.02,        // seconds; hides the camera's steps
  spike: 0.45,       // palms: one picture this far off is a mistake, two are the truth
  /** Exposure to page plus page to glass, which no clock in the page can see. A guess until it is measured. */
  unseen: 0.045,
} as const;

export class Calm {
  private x: number | null = null;
  private raw = 0;
  private v = 0;
  private vBefore = 0;
  private shot = 0;
  private odd = false;
  private out: number | null = null;
  private shown = 0;

  /** `t`, seconds: when the picture was taken. */
  add(value: number, t: number) {
    if (this.x === null) {
      this.x = value;
      this.raw = value;
      this.shot = t;
      return;
    }
    const dt = Math.max(0.004, t - this.shot);
    if (dt > 0.25) {
      this.reset();
      this.add(value, t);
      return;
    }
    if (!this.odd && Math.abs(value - this.x - this.v * dt) > CALM.spike) {
      this.odd = true;
      return;
    }
    this.odd = false;
    this.shot = t;
    const share = (hertz: number) => 1 - Math.exp(-2 * Math.PI * hertz * dt);
    this.vBefore = this.v;
    this.v += ((value - this.raw) / dt - this.v) * share(CALM.speed);
    this.raw = value;
    const guess = this.x + this.v * dt * CALM.lead;
    this.x = guess + (value - guess) * share(CALM.still + CALM.open * Math.max(0, Math.abs(this.v) - CALM.dead));
  }

  /** `t`, seconds, on the same clock: now. Null before anything is added. */
  at(t: number): number | null {
    if (this.x === null) return null;
    const speed = Math.abs(this.v);
    const go = Math.max(0, Math.min(1, (speed - CALM.from) / CALM.from));
    const brake = Math.max(0, Math.min(1, 1 + CALM.brake * (speed - Math.abs(this.vBefore)) / (speed + 0.2)));
    const goal = this.x + this.v * Math.min(CALM.ahead, Math.max(0, t - this.shot + CALM.unseen)) * go * brake;
    if (this.out === null) this.out = goal;
    else this.out += (goal - this.out) * (1 - Math.exp(-Math.max(0, t - this.shown) / CALM.ease));
    this.shown = t;
    return this.out;
  }

  reset() {
    this.x = null;
    this.out = null;
    this.v = 0;
    this.vBefore = 0;
    this.odd = false;
  }
}
