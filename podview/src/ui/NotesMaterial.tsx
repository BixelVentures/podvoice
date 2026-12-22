import {roundedCellPath} from './cell-path';

// The same 9 px grid as the other K-Widget materials. The artwork is static across state changes.
function dots(columns: number, rows: number, distance: (x: number, y: number) => number, note: boolean) {
  const solid: string[] = [], faded: string[] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const x = 4.5 + column * 9;
      const y = 4.5 + row * 9;
      const d = distance(x, y);
      const size = Math.min(6.6, note ? 6.4 - d * .145 : 7.8 - d * .22);
      if (size <= .75) continue;
      const cells = note && d >= 0 ? faded : solid;
      cells.push(roundedCellPath(x - size / 2, y - size / 2, size, size, note ? 1.15 : 1));
    }
  }
  return <><path d={solid.join('')} />{faded.length ? <path d={faded.join('')} opacity={.56} /> : null}</>;
}

const notes = dots(27, 27, (x, y) => {
  const u = x - 14;
  const v = y - 3;
  const ellipse = (a: number, b: number) => Math.hypot((u - a) * .8, v - b + .27 * (u - a)) - 21;
  const box = (dx: number, dy: number, w: number, h: number) => Math.max(Math.abs(dx) - w, Math.abs(dy) - h);
  return Math.min(ellipse(67, 175), ellipse(148, 155), box(u - 85, v - 125, 8, 49),
    box(u - 166, v - 105, 8, 49), box(u - 125, v - 68 + (u - 125) * .25, 48, 14));
}, true);

const check = dots(16, 10, (x, y) => {
  const arm = (dx: number, dy: number) => {
    const t = Math.min(1, Math.max(0, ((x - 57) * dx + (y - 72) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(x - 57 - t * dx, y - 72 - t * dy);
  };
  return Math.min(arm(-34, -29), arm(62, -62));
}, false);

export function NotesMaterial() {
  return <svg data-material="notes" viewBox="0 0 243 243" aria-hidden="true"
    className="pointer-events-none absolute -top-5 -right-7 size-[242px] fill-pv-music-dot
      [mask-image:linear-gradient(90deg,transparent_48px,#0006_76px,#000_104px)]">{notes}</svg>;
}

export function CheckMaterial() {
  return <svg data-material="check" viewBox="0 0 144 88" aria-hidden="true"
    className="pointer-events-none absolute top-[56px] right-4 h-[60px] w-[98px] fill-pv-tasks-dot">{check}</svg>;
}
