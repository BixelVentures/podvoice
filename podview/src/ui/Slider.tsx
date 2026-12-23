// A level (volume, brightness) on React Aria Components' Slider. The knob follows the finger locally. A `live` level
// (the player's volume: owner, 2 Dec, »like iOS, AirPlay and Spotify«) also acts while the finger moves: the newest
// level is sent at most every LIVE_MS during the drag (one still waiting is replaced, never queued) and the exact
// level when the finger lifts. Any other level is sent once, when the gesture ends (onChangeEnd, also when the gesture
// is cancelled). A change without a gesture (assistive technology setting the value) sends at once. So a draft never
// outlives its gesture; while no gesture runs the slider shows `value` (the wish, else what Home Assistant reports).
// `null` is a level HA does not report.
// A level with a `tapStep` (the volume) never jumps to the finger: taken hold of anywhere on its rail it moves with the
// finger from where it stands, and a tap on the rail moves it at most that far towards the tap.
// A finger that turns out to be one of three (panel/three-fingers.ts) never moved the level: it is as it was before.
import {useContext, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {RefObject} from 'react';
import {
  Label, Slider as AriaSlider, SliderOutput, SliderStateContext, SliderThumb, SliderTrack,
} from 'react-aria-components';
import {animate, motion, useMotionValue, useReducedMotion, useTransform} from 'motion/react';
import {TRANSITION} from '../lib/motion/tokens';
import {touchesHeld} from './tap';
import {cx} from './tv';

export interface SliderProps {
  label: string;
  value: number | null;
  min?: number;
  max?: number;
  isDisabled?: boolean;
  format: (value: number) => string;
  onCommit: (value: number) => void;
  /** The level acts while the finger moves (sent at most every LIVE_MS during a drag, and exactly on release). */
  live?: boolean;
  /** How far one tap on the rail may move the level; without it a tap moves the level to the finger. */
  tapStep?: number;
  className?: string;
  /** `player`: A-Player's volume (no visible label or value; a 4-px rail, an 18-px knob ringed in the surface).
   * `kit`: Kit-Kontroller's slider (an 8-px track in the domain's `tone`, a white 28 knob, the level in mono). */
  variant?: 'default' | 'player' | 'kit';
  /** kit: the track's colour, the domain's (Kit-Kontroller: lys is amber); default ink. */
  tone?: SliderTone;
  /** kit: the visible label left of the track (A-Lys »Lysstyrke«); else the label is for assistive technology. */
  showLabel?: boolean;
  /** kit: a lamp's own slider (a 24 knob, the level in 15 px mono). */
  compact?: boolean;
  [data: `data-${string}`]: string | undefined;
}

export const UNKNOWN_LEVEL = 'Ikke oplyst';

export type SliderTone = 'ink' | 'lys' | 'robot' | 'tesla' | 'vejr';
const TONE: Record<SliderTone, string> = {
  ink: 'bg-pv-ink', lys: 'bg-pv-light-track', robot: 'bg-pv-robot-dot', tesla: 'bg-pv-ok', vejr: 'bg-pv-weather-dot',
};

type Dragging = RefObject<(() => boolean) | null>;

// Tells the slider whether its thumb is in a gesture right now.
function DragProbe({draggingRef}: {draggingRef: Dragging}) {
  const state = useContext(SliderStateContext);
  useLayoutEffect(() => {
    draggingRef.current = state ? () => state.isThumbDragging(0) : null;
  }, [state, draggingRef]);
  return null;
}

// At most one live send per this many ms while a drag runs.
export const LIVE_MS = 200;

// The slider's one sending rule (both looks): the draft the knob shows during a gesture, and what is sent when.
function useLevel(onCommit: (value: number) => void, live: boolean, shownNow: number, tapStep?: number) {
  const [draft, setDraft] = useState<number | null>(null);
  const draggingRef: Dragging = useRef(null);
  const commitRef = useRef(onCommit);
  useLayoutEffect(() => {
    commitRef.current = onCommit;
  });
  // The gesture's last sent level and when (a level already sent is not sent again as the gesture ends).
  const gestureRef = useRef(false);
  const sentRef = useRef<{value: number; at: number} | null>(null);
  const beforeRef = useRef(shownNow);
  const waitingRef = useRef<{value: number; timer: ReturnType<typeof setTimeout>} | null>(null);
  useEffect(() => () => {
    if (waitingRef.current) clearTimeout(waitingRef.current.timer);
  }, []);
  const stopWaiting = () => {
    if (waitingRef.current) clearTimeout(waitingRef.current.timer);
    waitingRef.current = null;
  };
  const send = (value: number) => {
    stopWaiting();
    sentRef.current = {value, at: performance.now()};
    commitRef.current(value);
  };
  // A finger landing on the rail (not on the knob): React Aria reports the level under it from the track's own
  // pointerdown handler, which runs between these two.
  const landingRef = useRef(false);
  const landing = {
    onPointerDownCapture: (event: React.PointerEvent) => {
      landingRef.current = !(event.target instanceof Element && event.target.closest('[data-pv-thumb]'));
    },
    onPointerDown: () => {
      landingRef.current = false;
    },
  };
  // With a tapStep: where the level stood and where the finger landed, until the finger moves the level.
  const tapRef = useRef<{from: number; to: number} | null>(null);
  const onChange = (next: number) => {
    if (touchesHeld()) return;
    if (!gestureRef.current && !sentRef.current) beforeRef.current = shownNow;
    if (landingRef.current && tapStep !== undefined) {
      tapRef.current = {from: shownNow, to: next};
      setDraft(shownNow);
      return;
    }
    // A resting finger's tremble is still the tap.
    if (tapRef.current?.from === next) return;
    tapRef.current = null;
    // A finger landing on the rail is a gesture (React Aria has not drawn it yet): the level waits for its end.
    if (!landingRef.current && draggingRef.current?.() === false) {
      setDraft(null);
      send(next);
      return;
    }
    if (!gestureRef.current) {
      gestureRef.current = true;
      sentRef.current = null;
    }
    setDraft(next);
    if (!live) return;
    const wait = sentRef.current ? sentRef.current.at + LIVE_MS - performance.now() : 0;
    if (wait <= 0) {
      send(next);
      return;
    }
    if (waitingRef.current) {
      waitingRef.current.value = next;
      return;
    }
    const waiting = {value: next, timer: setTimeout(() => {
      if (waitingRef.current === waiting) send(waiting.value);
    }, wait)};
    waitingRef.current = waiting;
  };
  const onChangeEnd = (end: number) => {
    stopWaiting();
    setDraft(null);
    const tap = tapRef.current;
    tapRef.current = null;
    const step = tapStep ?? 0;
    const next = tap ? tap.from + Math.max(-step, Math.min(step, tap.to - tap.from)) : end;
    const sent = sentRef.current;
    const before = beforeRef.current;
    gestureRef.current = false;
    sentRef.current = null;
    if (touchesHeld()) {
      if (sent && sent.value !== before) commitRef.current(before);
      return;
    }
    if (sent?.value !== next) commitRef.current(next);
  };
  return {draft, draggingRef, landing, onChange, onChangeEnd};
}

type PlainProps = Omit<SliderProps, 'tone' | 'showLabel' | 'compact'>;
type KitProps = Omit<SliderProps, 'variant' | 'tapStep'>;

export function Slider({variant, tone, showLabel, compact, tapStep, ...props}: SliderProps) {
  if (variant === 'kit') {
    return <KitSlider {...props} {...(tone ? {tone} : {})} {...(showLabel === undefined ? {} : {showLabel})}
      {...(compact === undefined ? {} : {compact})} />;
  }
  return <PlainSlider {...props} {...(variant ? {variant} : {})} {...(tapStep === undefined ? {} : {tapStep})} />;
}

function PlainSlider({label, value, min = 0, max = 100, isDisabled = false, format, onCommit, live = false,
  tapStep, className, variant = 'default', ...data}: PlainProps) {
  const player = variant === 'player';
  const {draft, draggingRef, landing, onChange, onChangeEnd} = useLevel(onCommit, live, value ?? min, tapStep);
  const known = value !== null || draft !== null;
  const shown = draft ?? value ?? min;
  return (
    <AriaSlider
      {...data}
      className={cx('grid grid-cols-[minmax(0,1fr)_auto] font-pv text-pv-body', className)}
      minValue={min}
      maxValue={max}
      step={1}
      value={shown}
      isDisabled={isDisabled}
      data-known={known ? 'true' : 'false'}
      onChange={onChange}
      onChangeEnd={onChangeEnd}
    >
      <DragProbe draggingRef={draggingRef} />
      <Label className={player ? 'sr-only' : 'min-w-0 truncate font-medium text-pv-ink-2'}>{label}</Label>
      <SliderOutput className={player ? 'sr-only' : 'text-right font-semibold text-pv-ink tabular-nums'}>
        {() => (known ? format(shown) : UNKNOWN_LEVEL)}
      </SliderOutput>
      {/* The thumb's centre travels between half a thumb from either end, as a native range's does. */}
      {player ? (
        <SliderTrack className="relative col-span-2 h-11 touch-none data-[disabled]:opacity-45" {...landing}>
          {({state}) => (
            <>
              <span className="absolute inset-x-0 top-5 h-1 rounded-xs bg-pv-ink/12" />
              <span className="absolute top-5 left-0 h-1 rounded-xs bg-pv-ink"
                style={{width: `${String(state.getThumbPercent(0) * 100)}%`}} hidden={!known} />
              <SliderThumb
                data-pv-thumb=""
                className={cx(
                  'top-[22px] size-[18px] rounded-pv-pill bg-pv-ink shadow-[0_0_0_4px_var(--color-pv-surface)]',
                  'outline-none data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-4',
                  'data-[focus-visible]:outline-pv-ink', known ? '' : 'opacity-0',
                )}
              />
            </>
          )}
        </SliderTrack>
      ) : (
      <SliderTrack className="relative col-span-2 mx-3 h-pv-hit touch-none" {...landing}>
        {({state}) => (
          <>
            <span className="absolute -inset-x-3 top-1/2 h-1.5 -translate-y-1/2 rounded-pv-pill bg-pv-line" />
            <span
              className="absolute top-1/2 -left-3 h-1.5 -translate-y-1/2 rounded-pv-pill bg-pv-ink"
              style={{width: `calc(${String(state.getThumbPercent(0) * 100)}% + 12px)`}}
              hidden={!known}
            />
            <SliderThumb
              data-pv-thumb=""
              className={cx(
                'top-1/2 size-6 rounded-pv-pill bg-pv-ink outline-none data-[focus-visible]:outline-2',
                'data-[focus-visible]:outline-offset-4 data-[focus-visible]:outline-pv-ink',
                known ? '' : 'opacity-0',
              )}
            />
          </>
        )}
      </SliderTrack>
      )}
    </AriaSlider>
  );
}

// Kit-Kontroller's slider. A drag moves the knob 1:1 with the finger; a change from outside (HA's state, a scene, the
// room's switch) glides the knob and the fill there on the quick spring (in place with reduced motion). RAC's own
// thumb is the invisible hit and focus target; the drawn knob follows one motion value.
function KitSlider({label, value, min = 0, max = 100, isDisabled = false, format, onCommit, live = false,
  className, tone = 'ink', showLabel = false, compact = false, ...data}: KitProps) {
  // A change without a gesture (a key) is sent at once; React Aria ends it with onChangeEnd for the same value,
  // which does not send it twice (useLevel).
  const {draft, draggingRef, onChange, onChangeEnd} = useLevel(onCommit, live, value ?? min);
  const reduced = useReducedMotion() ?? false;
  const known = value !== null || draft !== null;
  const shown = draft ?? value ?? min;
  const percent = known ? Math.min(100, Math.max(0, ((shown - min) / Math.max(1, max - min)) * 100)) : 0;
  const at = useMotionValue(percent);
  useLayoutEffect(() => {
    if (draft !== null || reduced) {
      at.jump(percent);
      return;
    }
    const controls = animate(at, percent, TRANSITION.quick);
    return () => {
      controls.stop();
    };
  }, [at, percent, draft, reduced]);
  const knob = compact ? 24 : 28;
  const width = useTransform(at, v => `${String(v)}%`);
  const left = useTransform(at, v => `calc(${String(v)}% - ${String(knob / 2)}px)`);
  return (
    <AriaSlider
      {...data}
      className={cx('flex h-11 min-w-0 items-center font-pv', compact ? 'gap-3' : 'gap-4',
        'data-[disabled]:opacity-40', className)}
      minValue={min}
      maxValue={max}
      step={1}
      value={shown}
      isDisabled={isDisabled}
      data-known={known ? 'true' : 'false'}
      onChange={onChange}
      onChangeEnd={onChangeEnd}
    >
      <DragProbe draggingRef={draggingRef} />
      <Label className={showLabel ? 'w-24 shrink-0 text-[17px] leading-6 font-semibold text-pv-ink' : 'sr-only'}>
        {label}
      </Label>
      <SliderTrack className="relative h-11 min-w-0 flex-1 touch-none">
        <span className="absolute inset-x-0 top-[18px] h-2 rounded-[4px] bg-pv-ink/12" />
        <motion.span className={cx('absolute top-[18px] left-0 h-2 rounded-[4px]', TONE[tone])}
          style={{width}} hidden={!known} />
        <motion.span aria-hidden="true" hidden={!known}
          className="absolute rounded-full bg-pv-surface shadow-pv-lift inset-ring-2 inset-ring-pv-ink-3"
          style={{left, top: 22 - knob / 2, width: knob, height: knob}} />
        <SliderThumb
          className={cx('top-1/2 rounded-full outline-none data-[focus-visible]:outline-2',
            'data-[focus-visible]:outline-offset-4 data-[focus-visible]:outline-pv-ink')}
          style={{width: knob, height: knob}}
        />
      </SliderTrack>
      <SliderOutput className={cx('shrink-0 text-right font-medium text-pv-ink tabular-nums',
        compact ? 'w-14 text-[15px]' : 'w-16 text-[17px]')}>
        {() => (known ? format(shown) : '—')}
      </SliderOutput>
    </AriaSlider>
  );
}
