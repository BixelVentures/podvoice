// A QR code as one SVG (Opskrifter's »Opsæt iPhone«: the iPhone's camera opens the setup page from the wall).
// qrcode-generator (MIT, no dependencies) makes the matrix; the code is drawn as one path of whole modules on its own
// light ground, with the standard's four-module quiet zone: dark on light by evening too, as a camera reads it. Its own
// file, so only the screens that show one (the Recipes chunk) carry the library.
import qrcode from 'qrcode-generator';
import {useMemo} from 'react';
import {cx} from './tv';

/** The dark modules of the code for `value` (byte mode), row by row. A lit screen has no dirt or tears to correct
 *  for, so error correction L: fewer and larger modules, read from farther away. */
export function qrMatrix(value: string): boolean[][] {
  const code = qrcode(0, 'L');
  code.addData(value, 'Byte');
  code.make();
  const count = code.getModuleCount();
  return Array.from({length: count}, (_, row) => Array.from({length: count}, (__, col) => code.isDark(row, col)));
}

// The standard asks for four light modules around the code.
const QUIET = 4;

export interface QrCodeProps {
  /** What the code holds (a link). */
  value: string;
  /** Its side in px (the quiet zone included). */
  size?: number;
  /** What it is, for assistive technology (»QR-kode til genvejen«). */
  'aria-label': string;
  className?: string;
  /** Light modules drawn around it (default 4): fewer only on a ground just as light, which gives the rest. */
  quiet?: number;
}

export function QrCode({value, size = 200, className, quiet = QUIET, ...props}: QrCodeProps) {
  const {count, path} = useMemo(() => {
    const matrix = qrMatrix(value);
    let d = '';
    matrix.forEach((row, y) => {
      row.forEach((dark, x) => {
        if (dark) d += `M${String(x + quiet)} ${String(y + quiet)}h1v1h-1z`;
      });
    });
    return {count: matrix.length + quiet * 2, path: d};
  }, [value, quiet]);
  return (
    <svg role="img" aria-label={props['aria-label']} width={size} height={size}
      viewBox={`0 0 ${String(count)} ${String(count)}`} shapeRendering="crispEdges" data-qr={value}
      className={cx('block shrink-0 rounded-xl bg-pv-code text-pv-code-ink', className)}>
      <path d={path} fill="currentColor" />
    </svg>
  );
}
