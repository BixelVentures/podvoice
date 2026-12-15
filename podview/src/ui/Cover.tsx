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

// A result belongs to one visit to the picture. An exiting A may still answer after A → B → A.
// A re-render of the same failed visit keeps the disc without repeatedly requesting the picture.
export function useCover(src: string | null | undefined) {
  const [image, setImage] = useState({src, status: 'waiting'});
  if (src !== image.src) setImage({src, status: 'waiting'});
  const settle = (status: 'loaded' | 'failed') => {
    setImage(current => current === image && current.status === 'waiting' ? {src, status} : current);
  };
  return {
    src: src && image.status !== 'failed' ? src : null,
    loaded: image.status === 'loaded',
    onLoad: () => { settle('loaded'); },
    onError: () => { settle('failed'); },
  };
}
