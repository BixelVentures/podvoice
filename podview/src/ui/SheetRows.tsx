// The rows of a kit Sheet (Modal.tsx; the room key's »Vælg rum« and »Afspil på«, docs/PODVIEW-PARITY.md decision 1):
// rows of 96 (an icon, the name, a line of detail, a status at the end), and `SheetBody`, the scrolling content. A chosen row is filled dark (the shared fill moves on the quick spring, as Choices does); a row that
// cannot be chosen fades and says why in its detail. `SheetChoice` is one choice among the rows (a radio group);
// `SheetRow` is an action row (aria-pressed marks the chosen one). `SheetMenu` is what one thing can do (a song's
// »…«): one card of equal rows with thin lines, one icon and a few words each, a name at the end where it leads to one.
import {motion, useReducedMotion} from 'motion/react';
import type {ReactNode} from 'react';
import {TRANSITION} from '../lib/motion/tokens';
import {pressable, TapButton} from './Button';
import {Chip, Choices} from './Choices';
import type {ChoicesProps} from './Choices';
import {Glyph} from './glyphs';
import type {FilledName, GlyphName} from './glyphs';
import {ScrollArea} from './ScrollArea';
import {cx} from './tv';
import type {Key} from 'react-aria-components';

/** A sheet's content when it may outgrow the screen: many rooms scroll inside it (a finger here scrolls; the sheet's
 *  own surface still pulls it down). */
export function SheetBody({children, foot}: {children: ReactNode;
  /** What stands under the rows and never covers one: the rows give it room and scroll. */
  foot?: ReactNode}) {
  if (foot !== undefined) {
    return (
      <div className="flex max-h-[min(600px,calc(100vh-200px))] flex-col">
        <ScrollArea className="-ml-1 flex min-h-0 touch-pan-y flex-col gap-pv-s3 pl-1" data-no-drag="">
          {children}
        </ScrollArea>
        <div className="shrink-0">{foot}</div>
      </div>
    );
  }
  return (
    <ScrollArea className="-ml-1 flex max-h-[min(600px,calc(100vh-200px))] touch-pan-y flex-col gap-pv-s3 pl-1"
      data-no-drag="">
      {children}
    </ScrollArea>
  );
}

/** A small heading over a group of rows in a sheet. */
export function SheetSection({title, children, id}: {title: string; children: ReactNode; id: string}) {
  return (
    <section className="flex flex-col gap-pv-s2" aria-labelledby={id}>
      <h3 id={id} className="pt-pv-s1 text-[15px] font-semibold text-pv-ink-3">{title}</h3>
      {children}
    </section>
  );
}

const ROW = 'min-h-24 w-full justify-start gap-pv-s2 rounded-pv-l px-pv-s2 text-left';

// A row's answer at its end: three dots while it is on its way, a ✓ that pops once it is done (G7: »Afspil på«).
function Answer({pending, done}: {pending: boolean; done: boolean}) {
  const reduced = useReducedMotion() ?? false;
  if (done) {
    return (
      <motion.span className="flex size-6 shrink-0 items-center justify-center" data-row-done=""
        initial={reduced ? {opacity: 0} : {scale: 0.4, opacity: 0}} animate={{scale: 1, opacity: 1}}
        transition={reduced ? TRANSITION.reduced : TRANSITION.snappy}>
        <Glyph name="check" size={22} stroke={2.4} />
      </motion.span>
    );
  }
  if (!pending) return null;
  return <PendingDots data-row-pending="" />;
}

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

function Copy({icon, mark, name, detail, status, pending = false, done = false}: {icon: GlyphName;
  mark?: ReactNode; name: string; detail: string; status?: string; pending?: boolean; done?: boolean}) {
  return (
    <>
      {mark ?? <Glyph name={icon} size={28} stroke={1.6} className="mx-1" />}
      <span className="grid min-w-0 flex-1 gap-pv-s1">
        <strong className="truncate text-pv-label font-semibold">{name}</strong>
        {/* A row with its own picture and nothing more to say has its name alone, in the middle. */}
        {mark && !detail ? null : <small className="truncate text-pv-meta opacity-75">{detail}</small>}
      </span>
      {status ? <span className="shrink-0 text-pv-meta font-semibold">{status}</span> : null}
      <Answer pending={pending} done={done} />
    </>
  );
}

export interface SheetItem<K extends Key> {
  id: K;
  name: string;
  detail: string;
  status?: string;
  icon?: GlyphName;
  disabled?: boolean;
  label?: string;
}

/** Rows as one choice (a radio group): the chosen row is filled dark. */
export function SheetChoice<K extends Key>({items, value, onChange, ...props}: {items: SheetItem<K>[]} &
  Pick<ChoicesProps<K>, 'value' | 'onChange'> & {'aria-label': string}) {
  return (
    <Choices aria-label={props['aria-label']} className="grid gap-pv-s2" value={value} onChange={onChange}>
      {items.map(item => (
        <Chip key={item.id} id={item.id} className={ROW} aria-label={item.label ?? item.name}
          isDisabled={item.disabled ?? false}>
          <Copy icon={item.icon ?? 'speaker'} name={item.name} detail={item.detail}
            {...(item.status ? {status: item.status} : {})} />
        </Chip>
      ))}
    </Choices>
  );
}

export interface SheetRowProps {
  icon?: GlyphName;
  /** A picture in the icon's place (a Spotify profile). */
  mark?: ReactNode;
  name: string;
  detail: string;
  status?: string;
  chosen?: boolean;
  /** The row's choice is on its way (three dots after the status). */
  pending?: boolean;
  /** The row's choice is done (a ✓ pops). */
  done?: boolean;
  isDisabled?: boolean;
  onPress: () => void;
  label?: string;
  [data: `data-${string}`]: string | undefined;
}

/** An action row (aria-pressed: the chosen one is filled dark). */
export function SheetRow({icon = 'speaker', mark, name, detail, status, chosen = false, pending = false, done = false,
  isDisabled = false, onPress, label, ...data}: SheetRowProps) {
  return (
    <TapButton {...data}
      className={cx(pressable, 'flex items-center bg-pv-surface-2 font-pv text-pv-ink', ROW,
        'aria-pressed:bg-pv-dark aria-pressed:text-pv-on-dark')}
      aria-pressed={chosen}
      aria-label={label ?? [name, status].filter(Boolean).join(' · ')}
      isDisabled={isDisabled}
      onPress={onPress}>
      <Copy icon={icon} mark={mark} name={name} detail={detail} pending={pending} done={done}
        {...(status ? {status} : {})} />
    </TapButton>
  );
}

export function SheetMenu({children}: {children: ReactNode}) {
  return (
    <div className={cx('flex flex-col overflow-hidden rounded-[24px] bg-pv-surface-2 font-pv text-pv-ink',
      '[&>*]:relative [&>*]:before:absolute [&>*]:before:inset-x-5 [&>*]:before:top-0 [&>*]:before:h-px',
      '[&>*:nth-child(n+2)]:before:bg-pv-ink/8')}>
      {children}
    </div>
  );
}

export interface SheetMenuRowProps {
  icon: GlyphName | FilledName;
  name: string;
  /** Where it leads (a playlist's name, an artist). */
  detail?: string;
  /** What the press started is on its way (three dots), or done (a ✓ that pops). */
  pending?: boolean;
  done?: boolean;
  onPress: () => void;
}

export function SheetMenuRow({icon, name, detail, pending = false, done = false, onPress}: SheetMenuRowProps) {
  return (
    <div>
      <TapButton className={cx(pressable, 'flex h-[68px] w-full items-center gap-[18px] px-5 text-left',
        'data-[pressed]:bg-pv-ink/5 data-[focus-visible]:-outline-offset-2')}
        aria-label={[name, detail].filter(Boolean).join(' · ')} onPress={onPress}>
        <Glyph name={icon} size={24} stroke={2} />
        <span className="flex-none text-lg font-semibold">{name}</span>
        <span className="min-w-0 flex-1 truncate text-right text-base text-pv-ink-3">{detail}</span>
        <Answer pending={pending} done={done} />
      </TapButton>
    </div>
  );
}
