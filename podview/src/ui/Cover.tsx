// A cover's one fallback (never an empty cover): the item's own picture while it loads, else the calm grey disc
// that the player's and the shelves' empty covers have always drawn, on the cover's own surface. Every place that
// shows a music cover (Find musik's tiles, the queue, the player, Svar's album cover) falls back to it, also when a
// picture that was named does not load.
import {useState} from 'react';
import {Glyph} from './glyphs';
import {cx} from './tv';

/** The disc in the middle of a cover's box (the box gives the surface and the rounding). */
export function CoverPlaceholder({size, className}: {size: number; className?: string}) {
  return (
    <span className={cx('flex size-full items-center justify-center text-pv-grey', className)} aria-hidden="true"
      data-cover="placeholder">
      <Glyph name="disc" size={size} stroke={size >= 64 ? 1.3 : 1.4} />
    </span>
  );
}

/** A cover's picture, or null once that picture failed to load (a new picture is tried again). */
export function useCover(src: string | null | undefined): {src: string | null; onError: () => void} {
  const [failed, setFailed] = useState<string | null>(null);
  const shown = src && src !== failed ? src : null;
  return {src: shown, onError: () => {
    setFailed(src ?? null);
  }};
}
