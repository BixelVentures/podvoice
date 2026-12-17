// A music card can show local artwork until its own image arrives. An empty player stays neutral.
import {useState} from 'react';
import {Glyph} from './glyphs';
import {cx} from './tv';

// Print colours belong to the illustration only. No title, listening data or image request leaves the panel.
const inks = [
  ['#f9d39a', '#fff4d3', '#ef8343', '#bc4240', '#3c203e'],
  ['#102441', '#ffdfa0', '#729fbb', '#246684', '#092035'],
  ['#ffb2a3', '#fff1bc', '#ff664d', '#9a365f', '#362349'],
  ['#dde9c5', '#ff764b', '#83b5a4', '#257778', '#103541'],
  ['#433472', '#ffd479', '#ec807c', '#995791', '#251b48'],
  ['#f7e6c4', '#eb5333', '#fdac30', '#478790', '#1c3236'],
] as const;

/** Stable across visits and shelves, with no external resources or shared SVG ids. */
export function CoverArt({title}: {title: string}) {
  let seed = 2166136261;
  for (let i = 0; i < title.length; i++) seed = Math.imul(seed ^ title.charCodeAt(i), 16777619) >>> 0;
  const [paper, sun, far, near, ink] = inks[seed % inks.length] ?? inks[0];
  const motif = (seed >>> 8) % 3;
  const x = 30 + (seed >>> 16) % 41;
  return (
    <svg aria-hidden="true" data-cover="art" className="pointer-events-none absolute inset-0 size-full"
      viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice">
      <rect width="100" height="100" fill={paper} />
      <g transform={seed & 0x8000 ? 'translate(100 0) scale(-1 1)' : undefined}>
        {motif === 0 ? (
          <>
            <circle cx={x} cy="39" r="23" fill={sun} />
            <path fill={far} d="M0 42Q23 39 55 54T100 47V100H0Z" />
            <path fill={near} d="M0 82C33 78 52 42 100 40V100H0Z" />
            <path fill={ink} d="M0 58C47 58 62 93 100 79V100H0Z" />
          </>
        ) : motif === 1 ? (
          <>
            <circle cx={x} cy="46" r="34" fill={sun} />
            <path fill={far} d="M0 47H100V100H0Z" />
            <path fill={near} d="M0 58H100V60H0ZM0 64H100V69H0ZM0 74H100V100H0Z" />
            <path fill={ink} d="M0 70L18 64L36 68L51 81L100 86V100H0Z" />
            <path fill={sun} transform={`translate(${String(x)} 0)`} d="M-27 50H27L18 53H-20ZM-15 57H15L10 59H-10Z" />
          </>
        ) : (
          <>
            <circle cx={x} cy="39" r="30" fill={sun} />
            <path fill={ink} d="M0 0H22V32A46 46 0 0 0 68 78H100V100H68A68 68 0 0 1 0 32Z" />
            <path fill={near} d="M0 0H15V32A53 53 0 0 0 68 85H100V100H68A68 68 0 0 1 0 32Z" />
            <path fill={far} d="M0 0H8V32A60 60 0 0 0 68 92H100V100H68A68 68 0 0 1 0 32Z" />
          </>
        )}
      </g>
    </svg>
  );
}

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
// A re-render of the same failed visit keeps its fallback without repeatedly requesting the picture.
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

/** Keep the art underneath until the actual image has loaded, even on slow or offline visits. */
export function MusicArtwork({title, src}: {title: string; src: string | null | undefined}) {
  const cover = useCover(src);
  return (
    <>
      {!cover.loaded ? <CoverArt title={title} /> : null}
      {cover.src ? (
        <img key={cover.src} className={cx('pointer-events-none absolute inset-0 size-full object-cover',
          !cover.loaded && 'opacity-0')} src={cover.src} alt="" loading="lazy" decoding="async"
          draggable={false} onLoad={cover.onLoad} onError={cover.onError} />
      ) : null}
    </>
  );
}
