// The open conversation replaces the large player. Its music controls stay separate from the one voice action.
import {AnimatePresence, motion, useReducedMotion} from 'motion/react';
import type {ReactNode} from 'react';
import {TRANSITION} from '../lib/motion/tokens';
import {button, pressable, TapButton, TapToggle} from './Button';
import {Chad} from './Chad';
import type {ChadPhase} from './Chad';
import {ArcsMaterial} from './DotMaterial';
import {Glyph} from './glyphs';
import {cx} from './tv';

export interface WallMicrophone {
  muted: boolean;
  toggle: () => void;
}

export function MicKey({mic, compact = false}: {mic: WallMicrophone; compact?: boolean}) {
  const label = mic.muted ? 'Slå mikrofon til' : 'Slå mikrofon fra';
  return (
    <TapToggle aria-label={label} isSelected={mic.muted} onChange={mic.toggle}
      className={button({size: compact ? 'round' : 44, variant: mic.muted ? 'primaer' : compact ? 'quiet' : 'kant',
        className: cx('relative self-center motion-reduce:transition-none motion-reduce:data-[pressed]:scale-100',
          !compact && 'w-[196px]')})}>
      <Glyph name={mic.muted ? 'microphoneOff' : 'microphone'} size={compact ? 24 : 20} stroke={2} />
      {compact ? null : label}
    </TapToggle>
  );
}

interface VoicePanelProps {
  microphone?: WallMicrophone;
  phase: ChadPhase;
  /** Latest microphone sample. This is never the level of Chad's reply. */
  level: number | null;
  /** Remote receiver sample. Never infer output from local input or elapsed time. */
  outputLevel?: number | null;
  error?: string;
  hint?: string;
  onDismiss?: () => void;
  onPress: () => void;
  children: ReactNode;
}

const captions: Record<ChadPhase, string> = {
  ready: 'Tryk for at tale',
  starting: 'Starter …',
  listening: 'Tal nu',
  followup: 'Jeg lytter igen',
  thinking: 'Jeg tænker',
  speaking: 'Jeg svarer',
  interrupted: 'Jeg lytter igen',
  error: 'Samtalen kunne ikke starte',
};

// A single measured level, spreading outwards from the middle. No oscillator, history or made-up frequencies.
const ticks = Array.from({length: 29}, (_, i) => i - 14);

function MicLevel({value, reduced}: {value: number; reduced: boolean}) {
  const strength = Math.sqrt(value);
  return (
    <span aria-hidden="true" data-mic-level={String(value)} className="flex items-center justify-center gap-1">
      {ticks.map(i => {
        const amount = Math.max(0, strength - Math.abs(i) / 15);
        return <motion.span key={i} className="block h-8 w-1 rounded-pv-pill bg-current" initial={false}
          animate={{scaleY: reduced ? .125 : .125 + .875 * amount, opacity: .24 + .76 * Math.min(1, amount * 5)}}
          transition={reduced ? TRANSITION.reduced : TRANSITION.quick} />;
      })}
    </span>
  );
}

export function VoicePanel({
  phase, level, outputLevel, error, hint, onDismiss, onPress, microphone, children,
}: VoicePanelProps) {
  const reduced = useReducedMotion() ?? false;
  const idle = phase === 'ready';
  const failed = phase === 'error';
  const live = !idle && !failed;
  const muted = live && microphone?.muted;
  const listening = phase === 'listening' || phase === 'interrupted' || phase === 'followup';
  const status = listening && muted ? 'Mikrofon slukket' : (failed && error?.trim()) || captions[phase];
  const dismiss = failed ? onDismiss : undefined;
  const action = dismiss ? 'Luk beskeden' : idle ? 'Tryk for at tale med Chad'
    : failed ? 'Prøv igen' : 'Stop samtalen med Chad';
  const mic = live && !muted && phase !== 'starting' && level !== null && level >= 0 && level <= 1 ? level : null;
  const open = listening && !muted;
  const faceLevel = open ? mic : phase === 'speaking' ? outputLevel : null;
  const tint = open ? 'bg-pv-voice-open' : phase === 'thinking' ? 'bg-pv-ai-tint'
    : phase === 'speaking' ? 'bg-pv-music' : failed ? 'bg-pv-danger-tint' : 'bg-pv-voice-warm';
  // One tint enters over the old one. The state and available action change immediately.
  return (
    <section aria-label="Chad" data-voice-panel={phase}
      className="relative flex h-full min-h-0 w-full min-w-0 flex-1 flex-col gap-pv-s2 overflow-hidden
        rounded-pv-widget bg-pv-surface p-pv-s2 font-pv text-pv-ink
        [clip-path:inset(0_round_var(--radius-pv-widget))]">
      <AnimatePresence initial={false}>
        <motion.div key={tint} aria-hidden="true" initial={{opacity: 0}} exit={{opacity: 0}}
          animate={{opacity: idle ? .5 : phase === 'starting' ? .26 : 1}}
          transition={reduced ? TRANSITION.reduced : TRANSITION.fade}
          className={cx('pointer-events-none absolute inset-0', tint,
            '[mask-image:linear-gradient(#000c,#0009_24%,transparent_82%)]')} />
      </AnimatePresence>
      <motion.div aria-hidden="true" initial={false}
        animate={{opacity: open ? .38 : live ? .25 : .16, scale: reduced ? 1 : open ? 1 : 1.14}}
        transition={{...(reduced ? TRANSITION.reduced : TRANSITION.smooth), opacity: TRANSITION.fade}}
        className={cx('pointer-events-none absolute inset-0',
          open ? 'fill-pv-voice-ink' : phase === 'thinking' ? 'fill-pv-ai-ink' : 'fill-pv-music-dot')}>
        <ArcsMaterial className="-scale-y-100 [mask-image:radial-gradient(ellipse_at_bottom_right,black,transparent_64%)]" />
        <ArcsMaterial className="top-auto right-auto bottom-0 left-0 -scale-x-100
          [mask-image:radial-gradient(ellipse_at_bottom_right,black,transparent_60%)]" />
      </motion.div>
      <TapButton id="chad-panel-action" data-chad-phase={phase} aria-label={action}
        aria-description={idle ? undefined : failed && hint ? status + '. ' + hint : status}
        onPress={dismiss ?? onPress}
        className={cx(pressable, 'relative flex min-h-0 w-full flex-1 flex-col items-center justify-center',
          'rounded-pv-s text-center motion-reduce:transition-none motion-reduce:data-[pressed]:scale-100')}>
        <span role="status" aria-atomic="true"
          className={cx('flex w-full shrink-0 items-center justify-center gap-pv-s1 text-balance wrap-anywhere',
            idle ? 'order-2 -mt-2 text-pv-label font-medium text-pv-ink-2'
              : 'min-h-12 text-pv-title font-bold tracking-tight',
            open && 'text-pv-voice-ink', open && phase === 'listening' && 'text-pv-value',
            failed && 'px-pv-s1 text-pv-label text-pv-danger')}>
          {open ? <Glyph name="microphone" size={phase === 'listening' ? 36 : 26} stroke={2} /> : null}
          {status}
        </span>
        <motion.span layout={reduced ? false : 'position'} layoutDependency={idle || failed}
          transition={TRANSITION.smooth} className="relative min-h-0 w-full max-w-[322px] flex-1 basis-[322px] grow-0">
          <Chad phase={muted && listening ? 'ready' : phase} size={322} level={faceLevel ?? 0}
            className="absolute inset-0 m-auto max-h-full max-w-full object-contain" />
        </motion.span>
        {live ? (
          <span className="flex w-full shrink-0 flex-col items-center gap-pv-s2">
            <span className={cx('grid h-8 place-items-center', open && 'text-pv-voice-ink')}>
              {muted ? <span className="text-pv-body font-medium text-pv-ink-2">
                {listening ? 'Chad kan ikke høre dig' : 'Mikrofon slukket'}
              </span> : phase === 'starting' ? <span className="text-pv-label font-medium">Vent et øjeblik</span>
                : mic !== null ? <MicLevel value={mic} reduced={reduced} /> : null}
            </span>
            <span className="text-pv-body font-medium text-pv-ink-2">Tryk på Chad for at stoppe</span>
          </span>
        ) : failed ? (
          <span className="flex shrink-0 flex-col items-center gap-pv-s2">
            {hint ? <span className="px-pv-s2 text-balance text-pv-body font-medium text-pv-ink-2">{hint}</span> : null}
            <span className={button({variant: 'primaer', size: 56, className: 'min-w-[122px]'})}>
              {dismiss ? 'Luk' : 'Prøv igen'}
            </span>
          </span>
        ) : null}
      </TapButton>
      {live && microphone ? <MicKey mic={microphone} /> : null}
      <div className="relative flex h-[72px] w-full shrink-0 items-center">{children}</div>
    </section>
  );
}
