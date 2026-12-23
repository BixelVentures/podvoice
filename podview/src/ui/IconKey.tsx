import {pressable, TapButton} from './Button';
import {Glyph} from './glyphs';
import type {GlyphName} from './glyphs';
import {cx} from './tv';

export interface IconKeyProps {
  icon: GlyphName;
  'aria-label': string;
  onPress?: () => void;
  isDisabled?: boolean;
  className?: string;
  [data: `data-${string}`]: string | undefined;
}

/** A round 44 key with one glyph (a sheet's »Luk«, a list's menu). It names itself. */
export function IconKey({icon, onPress, className, ...props}: IconKeyProps) {
  return (
    <TapButton {...props} {...(onPress ? {onPress} : {})}
      className={cx(pressable, 'inline-flex size-11 shrink-0 items-center justify-center rounded-pv-pill',
        'bg-pv-surface-2 text-pv-ink data-[pressed]:brightness-[.92]', className)}>
      <Glyph name={icon} size={20} stroke={icon === 'close' ? 2.2 : 1.8} />
    </TapButton>
  );
}
