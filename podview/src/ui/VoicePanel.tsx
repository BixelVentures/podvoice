// The open conversation replaces the large player. Its music controls stay separate from the one voice action.
import {motion, useReducedMotion} from 'motion/react';
import type {ReactNode} from 'react';
import {TRANSITION} from '../lib/motion/tokens';
import {button, pressable, TapButton} from './Button';
import {Chad} from './Chad';
import type {ChadPhase} from './Chad';
import {Glyph} from './glyphs';
import {cx} from './tv';

interface VoicePanelProps {
  phase: ChadPhase;
  /** Latest microphone sample. This is never the level of Chad's reply. */
  level: number | null;
  error?: string;
  hint?: string;
  onDismiss?: () => void;
  onPress: () => void;
  children: ReactNode;
}

const captions: Record<ChadPhase, string> = {
  ready: 'Tryk for at tale',
  starting: 'Starter …',
  listening: 'Jeg lytter',
  thinking: 'Jeg tænker',
  speaking: 'Jeg svarer',
  interrupted: 'Jeg lytter igen',
  error: 'Samtalen kunne ikke starte',
};

const warmth: Record<ChadPhase, number> = {
  ready: .08, starting: .11, listening: .17, thinking: .13, speaking: .2, interrupted: .17, error: .05,
};

// A single measured level, spreading outwards from the middle. No oscillator, history or made-up frequencies.
const ticks = Array.from({length: 29}, (_, i) => i - 14);

function MicLevel({value}: {value: number}) {
  const strength = Math.sqrt(value);
  return (
    <span aria-hidden="true" data-mic-level={String(value)} className="flex items-center justify-center gap-1">
      {ticks.map(i => {
        const amount = Math.max(0, strength - Math.abs(i) / 15);
        return <span key={i} className="block w-1 rounded-pv-pill bg-pv-ink"
          style={{height: 4 + 28 * amount, opacity: .25 + .75 * Math.min(1, amount * 4)}} />;
      })}
    </span>
  );
}

export function VoicePanel({phase, level, error, hint, onDismiss, onPress, children}: VoicePanelProps) {
  const reduced = useReducedMotion() ?? false;
  const idle = phase === 'ready';
  const failed = phase === 'error';
  const live = !idle && !failed;
  const status = (failed && error?.trim()) || captions[phase];
  const dismiss = failed ? onDismiss : undefined;
  const action = dismiss ? 'Luk beskeden' : idle ? 'Tryk for at tale med Chad'
    : failed ? 'Prøv igen' : 'Stop samtalen med Chad';
  const mic = live && phase !== 'starting' && level !== null && level >= 0 && level <= 1 ? level : null;
  return (
    <section aria-label="Chad" data-voice-panel={phase}
      className="relative flex h-full min-h-0 w-full min-w-0 flex-1 flex-col gap-pv-s2 overflow-hidden
        rounded-pv-widget bg-pv-surface p-pv-s2 font-pv text-pv-ink">
      <motion.span aria-hidden="true" initial={false} animate={{opacity: warmth[phase]}}
        transition={reduced ? TRANSITION.reduced : TRANSITION.fade}
        className="pointer-events-none absolute inset-0 bottom-24
          [background:radial-gradient(var(--color-pv-music-dot)_1.2px,transparent_1.5px)_center/10px_10px]
          [mask-image:radial-gradient(ellipse_72%_68%_at_50%_46%,transparent_54%,black_95%)]" />
      <TapButton id="chad-panel-action" data-chad-phase={phase} aria-label={action}
        aria-description={idle ? undefined : failed && hint ? status + '. ' + hint : status}
        onPress={dismiss ?? onPress}
        className={cx(pressable, 'relative flex min-h-0 w-full flex-1 flex-col items-center justify-center',
          'rounded-pv-s text-center motion-reduce:transition-none motion-reduce:data-[pressed]:scale-100')}>
        <motion.span layout={reduced ? false : 'position'} layoutDependency={idle}
          transition={TRANSITION.quick} className="relative min-h-0 w-full max-w-[322px] flex-1 basis-[322px] grow-0">
          <Chad phase={phase} size={322} level={phase === 'listening' ? mic ?? 0 : 0}
            className="absolute inset-0 m-auto max-h-full max-w-full object-contain" />
        </motion.span>
        <span className={cx('flex w-full shrink-0 flex-col items-center justify-center gap-pv-s1',
          idle ? '-mt-3 pb-14' : '-mt-2')}>
          {live ? <span className="grid h-8 place-items-center">
            {mic !== null ? <MicLevel value={mic} /> : null}
          </span> : null}
          <span role="status" aria-atomic="true"
            className={cx('max-w-full text-balance wrap-anywhere',
              idle ? 'text-pv-body font-medium text-pv-ink-3' : 'text-pv-label font-semibold',
              failed && 'px-pv-s1 text-pv-body text-pv-danger')}>
            {status}
          </span>
          {failed && hint ? (
            <span className="px-pv-s2 text-balance text-pv-body font-medium text-pv-ink-3">{hint}</span>
          ) : null}
          {!idle ? (
            <span className={button({variant: 'primaer', size: 56, className: 'min-w-[122px]'})}>
              {dismiss ? 'Luk' : failed ? 'Prøv igen' : <><Glyph name="stop" />Stop</>}
            </span>
          ) : null}
        </span>
      </TapButton>
      <div className="relative flex h-[72px] w-full shrink-0 items-center">{children}</div>
    </section>
  );
}
