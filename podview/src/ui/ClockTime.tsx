// A time read as one word (»16.24«, »9:55«, »1:04:05«): every digit keeps the same width, so nothing moves when
// it changes, and only the mark between them has its own natural width (a tabular one floats in a
// digit-wide hole). The caller gives the size, the weight and the tracking.
import {cx} from './tv';

const TIME = /^\d+(?:[.:]\d+)+$/;

export function ClockTime({time, className, id}: {time: string; className?: string; id?: string}) {
  const parts = TIME.test(time) ? time.split(/([.:])/) : [time];
  return (
    <span {...(id ? {id} : {})} className={cx('tabular-nums whitespace-nowrap', className)} data-clock-time="">
      {parts.map((part, index) => index % 2
        ? (
          <span key={index} className="mx-[.02em] tracking-normal [font-variant-numeric:proportional-nums]">
            {part}</span>
        ) : part)}
    </span>
  );
}
