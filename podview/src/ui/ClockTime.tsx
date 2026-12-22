// A time of day read as one word (»16.24«): every digit keeps the same width, so nothing moves when the minute
// changes, and only the full stop has its own natural width (a tabular one floats in a digit-wide hole). The caller
// gives the size, the weight and the tracking.
import {cx} from './tv';

export function ClockTime({time, className, id}: {time: string; className?: string; id?: string}) {
  const [hours, minutes] = time.split('.');
  return (
    <span {...(id ? {id} : {})} className={cx('tabular-nums whitespace-nowrap', className)} data-clock-time="">
      {hours}
      {minutes === undefined ? null
        : <span className="mx-[.02em] tracking-normal [font-variant-numeric:proportional-nums]">.</span>}
      {minutes}
    </span>
  );
}
