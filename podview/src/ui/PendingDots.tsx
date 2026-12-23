import {cx} from './tv';

/** Three dots that hop in turn while a choice is on its way. CSS keyframes: a motion/react loop never started for dots
 * that came into a title already standing in an AnimatePresence with initial={false} (owner, 23 Dec: they stood
 * still), and it froze whenever the page was busy, which is just when they show. Reduced motion: still dots. */
export function PendingDots({className, ...data}: {className?: string; [data: `data-${string}`]: string | undefined}) {
  return (
    <span {...data} className={cx('flex shrink-0 items-center gap-1', className)} aria-hidden="true">
      {[0, 0.15, 0.3].map(delay => (
        <i key={delay} className="block size-1.5 animate-pv-hop rounded-full bg-current motion-reduce:animate-none"
          style={{animationDelay: `${String(delay)}s`}} />
      ))}
    </span>
  );
}
