// K-Fresh: how old shown data is, as a chip with a clock (»Opdateret 11.02«). Data under 30 minutes old
// has no chip; older data shows its time, never the words »Sidst kendt«. Solid sits on a picture: flat, as a
// notice (the kit's three shadows are for what stands on or over a page).
import {Glyph} from './glyphs';
import {cx} from './tv';

export function Fresh({text, solid = false, className}: {text: string; solid?: boolean; className?: string}) {
  return (
    <span className={cx('inline-flex h-8 items-center gap-2 rounded-pv-pill px-3 font-pv text-[15px] font-semibold',
      'whitespace-nowrap text-pv-ink-2',
      solid ? 'bg-pv-surface shadow-pv-edge' : 'bg-pv-ink/8', className)}>
      <Glyph name="clock" size={16} stroke={2.2} />
      {text}
    </span>
  );
}

const FRESH_MS = 30 * 60_000;

const ZONE = 'Europe/Copenhagen';
const dayKey = (ms: number) => new Date(ms).toLocaleDateString('sv-SE', {timeZone: ZONE});

/** The chip's words for data read at `at` (ms): none under 30 minutes, else »Opdateret 11.02« (today), »Opdateret i
 *  går 11.02« or »Opdateret 9. nov. 11.02«, in Copenhagen time: one wording on every screen (G7 #8). */
export function freshText(at: number, now: number): string | null {
  if (!Number.isFinite(at) || now - at < FRESH_MS) return null;
  return `Opdateret ${freshWhen(at, now).join(' ')}`;
}

/** The same time in Copenhagen as [day, clock]: ['', '11.02'] today, ['i går', '11.02'], ['9. nov.', '11.02']. */
export function freshWhen(at: number, now: number): string[] {
  const time = new Date(at).toLocaleTimeString('da-DK', {hour: '2-digit', minute: '2-digit', timeZone: ZONE});
  const day = new Date(at).toLocaleDateString('da-DK', {day: 'numeric', month: 'short', timeZone: ZONE});
  return dayKey(at) === dayKey(now) ? [time] : dayKey(at) === dayKey(now - 86_400_000) ? ['i går', time]
    : [day, time];
}

const HOUR_MS = 3_600_000;

/** The chip's words with the age said in hours (Tesla, the owner 2 Dec): under an hour »Opdateret 16.23«, from an
 *  hour on the same day »Opdateret for 1 time siden« / »Opdateret for 2 timer siden«, another day as freshText
 *  (»Opdateret i går 11.02«). Always words, also under 30 minutes: the caller decides when there is a chip. */
export function freshAgo(at: number, now: number): string {
  const when = freshWhen(at, now);
  const hours = Math.floor((now - at) / HOUR_MS);
  if (when.length > 1 || hours < 1) return `Opdateret ${when.join(' ')}`;
  return `Opdateret for ${String(hours)} ${hours === 1 ? 'time' : 'timer'} siden`;
}
