// A QR code as one SVG (Opskrifter's »Genvej til iPhone«: the iPhone's camera opens the shortcut from the wall).
// qrcode-generator (MIT, no dependencies) makes the matrix; the code is drawn as one path of whole modules on its own
// light ground, with the standard's four-module quiet zone: dark on light by evening too, as a camera reads it. Its own
// file, so only the screens that show one (the Recipes chunk) carry the library.
import qrcode from 'qrcode-generator';
import {useMemo} from 'react';
import {cx} from './tv';

/** The dark modules of the code for `value` (byte mode, error correction M), row by row. */
export function qrMatrix(value: string): boolean[][] {
  const code = qrcode(0, 'M');
  code.addData(value, 'Byte');
  code.make();
  const count = code.getModuleCount();
  return Array.from({length: count}, (_, row) => Array.from({length: count}, (__, col) => code.isDark(row, col)));
}

const QUIET = 4;

export interface QrCodeProps {
  /** What the code holds (a link). */
  value: string;
  /** Its side in px (the quiet zone included). */
  size?: number;
  /** What it is, for assistive technology (»QR-kode til genvejen«). */
  'aria-label': string;
  className?: string;
}

export function QrCode({value, size = 200, className, ...props}: QrCodeProps) {
  const {count, path} = useMemo(() => {
    const matrix = qrMatrix(value);
    let d = '';
    matrix.forEach((row, y) => {
      row.forEach((dark, x) => {
        if (dark) d += `M${String(x + QUIET)} ${String(y + QUIET)}h1v1h-1z`;
      });
    });
    return {count: matrix.length + QUIET * 2, path: d};
  }, [value]);
  return (
    <svg role="img" aria-label={props['aria-label']} width={size} height={size}
      viewBox={`0 0 ${String(count)} ${String(count)}`} shapeRendering="crispEdges" data-qr={value}
      className={cx('block shrink-0 rounded-xl bg-pv-code text-pv-code-ink', className)}>
      <path d={path} fill="currentColor" />
    </svg>
  );
}
