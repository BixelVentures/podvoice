// Reuse a single SVG path for non-overlapping static cells of one ink. WebKit otherwise
// recalculates inherited styles for hundreds of SVG elements on every screen's inert change.
export function roundedCellPath(x: number, y: number, w: number, h: number, radius: number) {
  if (w <= 0 || h <= 0) return '';
  const rx = Math.min(radius, w / 2);
  const ry = Math.min(rx, h / 2);
  const n = (value: number) => String(Math.round(value * 1000) / 1000);
  return `M${n(x + rx)} ${n(y)}h${n(w - 2 * rx)}a${n(rx)} ${n(ry)} 0 0 1 ${n(rx)} ${n(ry)}v${n(h - 2 * ry)}` +
    `a${n(rx)} ${n(ry)} 0 0 1 ${n(-rx)} ${n(ry)}h${n(-(w - 2 * rx))}a${n(rx)} ${n(ry)} 0 0 1 ${n(-rx)} ${n(-ry)}` +
    `v${n(-(h - 2 * ry))}a${n(rx)} ${n(ry)} 0 0 1 ${n(rx)} ${n(-ry)}z`;
}
