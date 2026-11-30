// The »AI« tag (A-Vejr): what the AI wrote or chose ends in it. One look everywhere it stands: on Vejr after the
// advice's last word, on Find musik after the AI shelf's title.
import {cx} from './tv';

type Data = Partial<Record<`data-${string}`, string>>;

/**
 * »AI« after the last word, 10 px from it; the word joiner (U+2060) forbids a break before it, so the tag never wraps
 * alone onto a line of its own: it travels with that word. Hidden from assistive technology (the words around it say
 * what it is); an `id` lets a tile name it in its description.
 */
export function AiTag({id, className, ...data}: {id?: string; className?: string} & Data) {
  return (
    // The joiner and the tag are hidden from assistive technology together (a heading's name stays its words).
    <span className="whitespace-nowrap" aria-hidden="true">
      {'\u2060'}
      <span id={id} {...data} className={cx('mt-0.5 ml-2.5 inline-flex h-5 rounded-pv-pill',
        'bg-pv-surface px-2 align-top text-[15px] leading-5 font-semibold tracking-normal text-pv-weather-ink',
        className)}>AI</span>
    </span>
  );
}
