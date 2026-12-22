// The kitchen clock on Ro (owner, 22 Dec): a timer under an hour as one large dark surface, read from the stove: the
// ring, the timer's name, its time at 150 px and when it is done. The whole surface is one press (it opens Timer).
// A timer Home Assistant no longer confirms counts on in grey and says so. Presentational: the words are the caller's.
import {pressable, TapButton} from './Button';
import {ClockTime} from './ClockTime';
import {cx} from './tv';

export interface KitchenTimerProps {
  name: string;
  /** »9:55«, or null when the time is up: `line` then says it, large. */
  time: string | null;
  /** »Færdig kl. 17.52«, »På pause«, »Tiden er gået«. */
  line: string;
  /** Remaining of the known total (0–1), or null when the total is not known: the ring stands empty. */
  share: number | null;
  /** The link is down: the time is the last known. */
  stale?: boolean;
  label: string;
  onOpen: () => void;
  [data: `data-${string}`]: string | undefined;
}

export function KitchenTimer({name, time, line, share, stale = false, label, onOpen, ...data}: KitchenTimerProps) {
  return (
    <div {...data} data-daylight="" className="h-[250px] w-[700px] font-pv"
      data-kitchen-timer={stale ? 'stale' : 'fresh'}>
      <TapButton aria-label={label} onPress={onOpen}
        className={cx(pressable, 'flex size-full items-center gap-9 rounded-[32px] bg-pv-dark/92 px-9 text-left',
          'text-pv-on-dark shadow-pv-overlay')}>
        <svg viewBox="0 0 150 150" className="size-[150px] flex-none -rotate-90" aria-hidden="true">
          <circle className="fill-none stroke-pv-dark-2" strokeWidth={14} cx="75" cy="75" r="68" />
          {share === null ? null : (
            <circle className={cx('fill-none [stroke-dasharray:100_100]',
              'stroke-pv-timer-accent', stale && 'opacity-55')} strokeWidth={14} strokeLinecap="round"
              cx="75" cy="75" r="68" pathLength={100} style={{strokeDashoffset: 100 - share * 100}} />
          )}
        </svg>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[26px] leading-8 font-semibold text-pv-on-dark-2">{name}</span>
          {time === null ? (
            <span className="mt-1 text-[60px] leading-[1.1] font-bold tracking-[-0.03em] whitespace-nowrap
              [word-spacing:.08em]">{line}</span>
          ) : (
            <>
              <ClockTime time={time} className={cx('-ml-1.5 text-[150px] leading-[132px] font-semibold',
                'tracking-[-0.05em]', stale && 'opacity-55')} />
              <span className="truncate text-[22px] leading-7 text-pv-on-dark-2">{line}</span>
            </>
          )}
        </span>
      </TapButton>
    </div>
  );
}
