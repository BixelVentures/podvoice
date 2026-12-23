// Kit-Kontroller (design canvas): the controls that used to live inside the pages, at the same measures everywhere.
// Segment 44 in a grey pill (the chosen one a dark pill), section title 24/800, icon key 44 round, and the K-Switch
// as a key of its own (56×34 visible in a 44+ hit area). React Aria Components carry the behaviour; a press is a tap,
// never a drag's release (tap.ts).
import {LayoutGroup, motion, useReducedMotion} from 'motion/react';
import {useId, useRef} from 'react';
import type {ComponentPropsWithoutRef, ReactNode, RefObject} from 'react';
import {Input, SwitchButton, SwitchField, TextField, ToggleButtonGroup as AriaToggleButtonGroup}
  from 'react-aria-components';
import type {Key} from 'react-aria-components';
import {TRANSITION} from '../lib/motion/tokens';
import {pressable, TapButton, TapToggle} from './Button';
import {Glyph} from './glyphs';
import type {GlyphName} from './glyphs';
import {SwitchMark} from './Switch';
import {tapOnly} from './tap';
import {cx, tv} from './tv';

// ---- Segment -----------------------------------------------------------------------------------------------------

export interface SegmentOption<K extends Key> {
  id: K;
  label: ReactNode;
  /** Today stays marked when a different date is selected. */
  currentDate?: boolean;
  isDisabled?: boolean;
}

interface SegmentBase<K extends Key> {
  options: readonly SegmentOption<K>[];
  /** The chosen option, or null for none yet. */
  value: K | null;
  onChange: (value: K) => void;
  /** A press on the option that is chosen already. */
  onAgain?: ((value: K) => void) | undefined;
  /** 44 (Kit-Kontroller) or 56 (a main choice, A-Robot »Type«). */
  size?: 44 | 56;
  /** The width rule: the most options any segmented row on this card or screen has (segmentSlots). This row takes
   *  options/slots of the width, left-aligned, so every segment on the card is equally wide. Its own count when left
   *  out (the only row: the full width). */
  slots?: number;
  isDisabled?: boolean;
  /** Asked for and on its way (a choice the device confirms before the pill moves): the chosen pill pulses. */
  isPending?: boolean;
  className?: string;
  [data: `data-${string}`]: string | undefined;
}

/** The group must be named, by its own label or the visible title it sits under. */
export type SegmentProps<K extends Key> = SegmentBase<K> &
  ({'aria-label': string; 'aria-labelledby'?: never} | {'aria-labelledby': string; 'aria-label'?: never});

/** The slots of a card or screen: its longest segmented row's option count. */
export const segmentSlots = (...counts: number[]) => Math.max(1, ...counts);

/** A row of `count` options in `slots` takes count/slots of the width; the track's 4-px padding and gaps are part of
 *  each slot, so a segment is as wide in every row. */
export const segmentWidth = (count: number, slots: number) =>
  count >= slots ? '100%' : `calc((100% - 4px) * ${String(count)} / ${String(slots)} + 4px)`;

const segmentItem = tv({
  base: [
    pressable,
    'relative isolate flex min-w-0 flex-1 items-center justify-center rounded-pv-pill px-2 font-pv font-semibold',
    'whitespace-nowrap text-pv-ink data-[selected]:text-pv-on-dark data-[pressed]:brightness-[.92]',
  ],
  variants: {
    size: {44: 'h-11 text-base', 56: 'h-14 text-[15px]'},
  },
});

/** One choice among a few, as a radiogroup: arrow keys move, the dark pill glides to the new choice (quick spring).
 *  Every Segment follows the one width rule (`slots`): equal segments, options/slots of the width, left-aligned. */
export function Segment<K extends Key>({options, value, onChange, onAgain, size = 44, slots, isDisabled,
  isPending = false,
  className, ...rest}: SegmentProps<K>) {
  const reduced = useReducedMotion() ?? false;
  const of = Math.max(options.length, slots ?? 0);
  return (
    <LayoutGroup id={useId()}>
      <AriaToggleButtonGroup
        {...rest}
        isDisabled={isDisabled ?? false}
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={value === null ? [] : [value]}
        onSelectionChange={tapOnly((keys: Set<Key>) => {
          const [next] = keys;
          if (next === undefined) return;
          if (next !== value) onChange(next as K);
          else onAgain?.(next as K);
        })}
        data-slots={`${String(options.length)}/${String(of)}`}
        data-pending={isPending ? 'true' : undefined}
        style={{width: segmentWidth(options.length, of)}}
        className={cx('flex max-w-full gap-1 rounded-pv-pill bg-pv-line p-1', className)}
      >
        {options.map(option => (
          <TapToggle key={option.id} id={option.id} isDisabled={option.isDisabled ?? false}
            aria-current={option.currentDate ? 'date' : undefined} className={segmentItem({size})}>
            {({isSelected}) => (
              <>
                {isSelected ? (
                  <motion.span layoutId="segment" aria-hidden="true"
                    className={cx('absolute inset-0 -z-1 rounded-[inherit] bg-pv-ink',
                      isPending && 'animate-pv-pulse motion-reduce:animate-none')}
                    transition={reduced ? {duration: 0} : TRANSITION.quick} />
                ) : null}
                <span className="truncate">{option.label}</span>
              </>
            )}
          </TapToggle>
        ))}
      </AriaToggleButtonGroup>
    </LayoutGroup>
  );
}

/** All slots share one selected track. Each opens its column, so these are actions, not seven checked radios. */
export function SegmentLinks<K extends Key>({options, onChange, 'aria-label': label}:
  Pick<SegmentBase<K>, 'options' | 'onChange'> & {'aria-label': string}) {
  return (
    <div role="group" aria-label={label} className="flex w-full rounded-pv-pill bg-pv-ink py-1">
      {options.map(option => (
        <TapButton key={option.id} isDisabled={option.isDisabled ?? false}
          aria-current={option.currentDate ? 'date' : false}
          className={cx(segmentItem({size: 44}), 'text-pv-on-dark data-[pressed]:bg-pv-on-dark/15')}
          onPress={() => { onChange(option.id); }}>
          <span className="truncate">{option.label}</span>
        </TapButton>
      ))}
    </div>
  );
}

// ---- Section title -------------------------------------------------------------------------------------------------

/** A section's title: 24/800, as Kit-Kontroller's »Rengøringsvalg« and A-Lys's »Rum«. */
export function SectionTitle({as: Tag = 'h2', className, ...props}: ComponentPropsWithoutRef<'h2'> &
  {as?: 'h2' | 'h3' | 'span'}) {
  return <Tag {...props} className={cx('m-0 font-pv text-2xl leading-[30px] font-extrabold tracking-[-0.015em]',
    '[word-spacing:.08em] text-pv-ink', className)} />;
}

/** A section's quiet label above its content (A-Lys »Scener«, A-Skaerm »Om skærmen«): 15/600 grey. */
export function SectionLabel({className, ...props}: ComponentPropsWithoutRef<'span'>) {
  return <span {...props} className={cx('font-pv text-[15px] leading-5 font-semibold text-pv-ink-3', className)} />;
}

// ---- Icon key ------------------------------------------------------------------------------------------------------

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

// ---- Switch key ----------------------------------------------------------------------------------------------------

export interface SwitchKeyProps {
  /** What it switches, and what a press does (»Sluk alle lys i Køkkenalrum«). */
  'aria-label': string;
  isSelected: boolean;
  onChange: (next: boolean) => void;
  isDisabled?: boolean;
  /** The source is not current: the switch fades (K-Switch »dim«); a disabled one fades by itself. */
  dim?: boolean;
  /** Asked for and on its way (a switch the device confirms before the knob moves, as Segment's): the mark pulses. */
  isPending?: boolean;
  className?: string;
  [data: `data-${string}`]: string | undefined;
}

/** K-Switch as a control of its own: the 56×34 mark in a 44+ hit area with 5 px of air (K-Kit »Kontakt«). */
export function SwitchKey({isSelected, onChange, isDisabled = false, dim = false, isPending = false, className,
  ...props}: SwitchKeyProps) {
  return (
    <SwitchField {...props} isSelected={isSelected} isDisabled={isDisabled} onChange={tapOnly(onChange)}
      className="contents">
      <SwitchButton data-pending={isPending ? 'true' : undefined} className={cx(pressable,
        'inline-flex shrink-0 rounded-pv-pill px-1.5', isPending && 'animate-pv-pulse motion-reduce:animate-none',
        className)}>
        <SwitchMark on={isSelected} dim={dim && !isDisabled} />
      </SwitchButton>
    </SwitchField>
  );
}

// ---- Link field ----------------------------------------------------------------------------------------------------

export interface LinkFieldProps {
  /** The field's name (»Opskriftens link«). */
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** While what it holds is on its way: the text stays, and it cannot be edited. */
  isReadOnly?: boolean;
  autoFocus?: boolean;
  /** The input itself (to select its text after an answer). */
  inputRef?: RefObject<HTMLInputElement | null>;
  [data: `data-${string}`]: string | undefined;
}

/** A link to paste (Opskrifter's »Tilføj opskrift«): the 56-px pill of SearchBox's field, a web address keyboard
 *  (no capitals, no corrections, »Gå« on the return key, which submits the form around it) and the kit's × »Ryd«
 *  while it holds text. Paste is the system's own (a tap on the field, then »Indsæt«). */
export function LinkField({label, value, onChange, placeholder, isReadOnly = false, autoFocus = false, inputRef,
  ...data}: LinkFieldProps) {
  const own = useRef<HTMLInputElement>(null);
  const input = inputRef ?? own;
  return (
    <TextField {...data} className="relative min-w-0 flex-1" aria-label={label} value={value} onChange={onChange}
      type="url" inputMode="url" autoCorrect="off" spellCheck="false" enterKeyHint="go" maxLength={2048}
      isReadOnly={isReadOnly} autoFocus={autoFocus}>
      <Input ref={input} autoCapitalize="none"
        className={cx('h-14 w-full rounded-pv-pill bg-pv-surface pr-16 pl-6 text-[17px] text-pv-ink shadow-pv-edge',
          'outline-none placeholder:text-pv-ink-3 focus-visible:shadow-[inset_0_0_0_2px_var(--color-pv-ink)]',
          'read-only:text-pv-ink-2')}
        {...(placeholder ? {placeholder} : {})} />
      {value && !isReadOnly ? (
        <IconKey icon="close" aria-label="Ryd" className="absolute top-1.5 right-1.5" onPress={() => {
          onChange('');
          input.current?.focus();
        }} />
      ) : null}
    </TextField>
  );
}

/** The same two-way Segment on the 52 px header rail. Creation and search stay outside it. */
export function ViewSelector<K extends Key>({screen, options, value, onChange, onAgain}: {
  screen: 'recipes' | 'tasks' | 'music';
  options: readonly [SegmentOption<K>, SegmentOption<K>];
  value: K | null;
  onChange: (next: K) => void;
  /** A press on the view that is chosen already: back to it from a page that was opened in it. */
  onAgain?: ((value: K) => void) | undefined;
}) {
  return (
    <div className="w-[208px] shrink-0" data-view-selector={screen}>
      <Segment aria-label="Visning" options={options} value={value} onChange={onChange} onAgain={onAgain} />
    </div>
  );
}
