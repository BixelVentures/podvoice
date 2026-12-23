// The »AI« tag (A-Vejr): what the AI wrote or chose ends in it. One look everywhere it stands: on Vejr after the
// advice's last word, on Find musik after the AI shelf's title.
import {motion} from 'motion/react';
import {cx} from './tv';

type Data = Partial<Record<`data-${string}`, string>>;

/**
 * »AI« after the last word, 10 px from it; the word joiner (U+2060) forbids a break before it, so the tag never wraps
 * alone onto a line of its own: it travels with that word. Hidden from assistive technology (the words around it say
 * what it is); an `id` lets a tile name it in its description.
 */
export function AiTag({id, className, busy, still = false, ...data}: {id?: string; className?: string;
  /** What is under way (»Opdaterer«), in place of »AI«, with three dots that move unless `still`. */
  busy?: string; still?: boolean} & Data) {
  return (
    // The joiner and the tag are hidden from assistive technology together (a heading's name stays its words).
    <span className="whitespace-nowrap" aria-hidden="true">
      {'\u2060'}
      <span id={id} {...data} className={cx('mt-0.5 ml-2.5 inline-flex h-5 rounded-pv-pill',
        'bg-pv-surface px-2 align-top text-[15px] leading-5 font-semibold tracking-normal text-pv-weather-ink',
        className)}>{busy ? (
          <>
            {busy}
            <span className="ml-1.5 inline-flex items-center gap-[3px]">
              {[0, 1, 2].map(dot => (
                <motion.i key={dot} className="size-1 rounded-full bg-current" {...(still ? {} : {
                  animate: {opacity: [0.25, 1, 0.25]},
                  transition: {duration: 1.2, ease: 'easeInOut' as const, repeat: Infinity, delay: dot * 0.18}})} />
              ))}
            </span>
          </>
        ) : 'AI'}</span>
    </span>
  );
}
