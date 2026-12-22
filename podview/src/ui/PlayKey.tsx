// The round play key on a cover or a shortcut that otherwise opens a page (owner, 22 Dec): one tap starts what it
// lies on. It is a sibling of the press that opens, never inside it. While its start is on its way it pulses.
import {TapButton, pressable} from './Button';
import {Glyph} from './glyphs';
import {cx} from './tv';

const SIZE = {
  44: {box: 'size-11', glyph: 20},
  48: {box: 'size-12', glyph: 22},
  64: {box: 'size-16', glyph: 28},
} as const;

export interface PlayKeyProps {
  /** What it starts: its accessible name is »Afspil <name>«. */
  name: string;
  size: keyof typeof SIZE;
  /** `light`: white, on a picture. */
  tone?: 'dark' | 'light';
  /** Its start is on its way. */
  busy?: boolean | undefined;
  isDisabled?: boolean | undefined;
  onPress: () => void;
  className?: string;
  [data: `data-${string}`]: string | undefined;
}

export function PlayKey({name, size, tone = 'dark', busy = false, isDisabled = false, className, ...props}:
  PlayKeyProps) {
  const {box, glyph} = SIZE[size];
  return (
    <TapButton {...props} isDisabled={isDisabled} aria-label={`Afspil ${name}`}
      {...(busy ? {'aria-description': 'Starter'} : {})}
      data-play-key="" data-busy={busy ? 'true' : undefined}
      className={cx(pressable, 'grid shrink-0 place-items-center rounded-full data-[pressed]:brightness-[.92]', box,
        tone === 'light' ? 'bg-pv-surface text-pv-ink shadow-pv-lift' : 'bg-pv-ink text-pv-on-dark',
        'data-[busy]:animate-pv-pulse motion-reduce:data-[busy]:animate-none motion-reduce:data-[busy]:opacity-60',
        className)}>
      <Glyph name="play" size={glyph} className="translate-x-px" />
    </TapButton>
  );
}
