// The open conversation replaces the large player. Its music controls stay separate from the one voice action.
import {AnimatePresence, motion, useIsPresent, useReducedMotion} from 'motion/react';
import {useLayoutEffect, useRef} from 'react';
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

// Words, a level or a key that takes another's place: the one fades in over the other, and what is on its way out is no
// longer said.
function Fading({children, className}: {children: ReactNode; className: string}) {
  const present = useIsPresent();
  return <motion.span aria-hidden={present ? undefined : true}
    className={className} initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0}}
    transition={TRANSITION.reduced}>
    {children}
  </motion.span>;
}

function MicControl({mic}: {mic: WallMicrophone}) {
  const present = useIsPresent();
  return <motion.div inert={!present} aria-hidden={present ? undefined : true}
    className={present ? 'pointer-events-auto' : 'pointer-events-none'}
    initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0}} transition={TRANSITION.reduced}>
    <MicKey mic={mic} />
  </motion.div>;
}

function MicKey({mic}: {mic: WallMicrophone}) {
  const label = mic.muted ? 'Slå mikrofon til' : 'Slå mikrofon fra';
  return (
    <TapToggle aria-label={label} isSelected={mic.muted} onChange={mic.toggle}
      className={button({size: 44, variant: mic.muted ? 'primaer' : 'kant',
        className: cx('relative self-center w-[196px]',
          'motion-reduce:transition-none motion-reduce:data-[pressed]:scale-100')})}>
      <Glyph name={mic.muted ? 'microphoneOff' : 'microphone'} size={20} stroke={2} />
      {label}
    </TapToggle>
  );
}

interface VoicePanelProps {
  microphone?: WallMicrophone;
  /** Built ahead, out of sight and reach (panel/Shell.tsx): it is not yet the page's Chad. */
  waiting?: boolean;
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

export const VOICE_CAPTION: Record<ChadPhase, string> = {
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
  // Only an open microphone has a level.
  const present = useIsPresent();
  return (
    <span aria-hidden="true" data-mic-level={present ? String(value) : undefined} className="flex items-center justify-center gap-1">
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
  phase, level, outputLevel, error, hint, onDismiss, onPress, microphone, waiting = false, children,
}: VoicePanelProps) {
  const reduced = useReducedMotion() ?? false;
  // React Aria keeps the id a button was born with, so the one that waits is given its name when it is shown.
  const key = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (key.current) key.current.id = waiting ? '' : 'chad-panel-action';
  }, [waiting]);
  const idle = phase === 'ready';
  const failed = phase === 'error';
  const live = !idle && !failed;
  const muted = live && microphone?.muted;
  const listening = phase === 'listening' || phase === 'interrupted' || phase === 'followup';
  const status = listening && muted ? 'Mikrofon slukket' : (failed && error?.trim()) || VOICE_CAPTION[phase];
  const dismiss = failed ? onDismiss : undefined;
  const action = dismiss ? 'Luk beskeden' : idle ? 'Tryk for at tale med Chad'
    : failed ? 'Prøv igen' : 'Stop samtalen med Chad';
  const mic = live && !muted && phase !== 'starting' && level !== null && level >= 0 && level <= 1 ? level : null;
  const open = listening && !muted;
  const faceLevel = open ? mic : phase === 'speaking' ? outputLevel : null;
  const tint = open ? 'bg-pv-voice-open' : phase === 'thinking' ? 'bg-pv-ai-tint'
    : phase === 'speaking' ? 'bg-pv-music' : failed ? 'bg-pv-danger-tint' : 'bg-pv-voice-warm';
  const dots = open ? 'fill-pv-voice-ink' : phase === 'thinking' ? 'fill-pv-ai-ink' : 'fill-pv-music-dot';
  const closed = listening ? 'Chad kan ikke høre dig' : 'Mikrofon slukket';
  // One tint enters over the old one. The state and available action change immediately.
  return (
    <section aria-label="Chad" data-voice-panel={phase}
      className="relative flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden
        rounded-pv-widget bg-pv-surface p-pv-s2 font-pv text-pv-ink
        [clip-path:inset(0_round_var(--radius-pv-widget))]">
      <AnimatePresence initial={false}>
        <motion.div key={tint} aria-hidden="true" initial={{opacity: 0}} exit={{opacity: 0}}
          animate={{opacity: idle ? .5 : phase === 'starting' ? .26 : 1}}
          transition={reduced ? TRANSITION.reduced : TRANSITION.fade}
          className={cx('pointer-events-none absolute inset-0', tint,
            '[mask-image:linear-gradient(#000c,#0009_24%,transparent_82%)]')} />
      </AnimatePresence>
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-4/5
        [mask-image:linear-gradient(black_72%,transparent)]">
        <motion.div aria-hidden="true" initial={false}
          animate={{opacity: open ? .38 : live ? .25 : .16, scale: reduced ? 1 : open ? 1 : 1.14}}
          transition={{...(reduced ? TRANSITION.reduced : TRANSITION.smooth), opacity: TRANSITION.fade}}
          className="pointer-events-none absolute inset-0">
          <AnimatePresence initial={false}>
            <Fading key={dots} className={cx('absolute inset-0', dots)}>
              <ArcsMaterial className="-scale-y-100
                [mask-image:radial-gradient(ellipse_at_bottom_right,black,transparent_64%)]" />
              <ArcsMaterial className="top-auto right-auto bottom-0 left-0 -scale-x-100
                [mask-image:radial-gradient(ellipse_at_bottom_right,black,transparent_60%)]" />
            </Fading>
          </AnimatePresence>
        </motion.div>
      </div>
      {/* Split extra height equally above the face group and around the microphone.
          Its centre stays halfway between the stop hint and music, even when the face shrinks. */}
      <div aria-hidden="true" className="flex-1" />
      <TapButton ref={key} id="chad-panel-action" data-chad-phase={phase} aria-label={action}
        aria-description={idle ? undefined : failed && hint ? status + '. ' + hint : status}
        onPress={dismiss ?? onPress}
        className={cx(pressable, 'relative flex min-h-0 w-full basis-auto flex-col items-center justify-center',
          'rounded-pv-s text-center data-[pressed]:scale-100 motion-reduce:transition-none')}>
        {/* One fixed baseline from idle through stop. Each caption keeps its own metrics during the fade. */}
        <span role="status" aria-atomic="true" className="relative flex h-14 w-full shrink-0 items-center justify-center">
          <AnimatePresence initial={false}>
            {/* He arrives with his own words: what the panel would have said out of sight is not faded away first. */}
            {waiting ? null : <Fading key={status} className={cx(
              'absolute inset-0 flex items-center justify-center gap-pv-s1 text-balance wrap-anywhere',
              idle ? 'text-pv-label font-medium text-pv-ink-2' : 'text-pv-title font-bold tracking-tight',
              open && 'text-pv-voice-ink', open && phase === 'listening' && 'text-pv-value',
              failed && 'px-pv-s1 text-pv-label text-pv-danger')}>
              {open ? <Glyph name="microphone" size={phase === 'listening' ? 36 : 26} stroke={2} /> : null}
              {status}
            </Fading>}
          </AnimatePresence>
        </span>
        <span className="relative min-h-0 w-full max-w-[322px] flex-1 basis-[322px] grow-0">
          <Chad phase={muted && listening ? 'ready' : phase} size={322} level={faceLevel ?? 0}
            className="absolute inset-0 m-auto max-h-full max-w-full object-contain" />
        </span>
        <span className="relative flex h-[72px] w-full shrink-0 flex-col items-center">
          <motion.span aria-hidden={!live} initial={false} animate={{opacity: live ? 1 : 0}}
            transition={TRANSITION.reduced}
            className="pointer-events-none absolute inset-0 flex flex-col items-center gap-pv-s2">
            <span className="grid h-8 place-items-center *:[grid-area:1/1]">
              <AnimatePresence initial={false}>
                {muted ? <Fading key={closed} className="text-pv-body font-medium text-pv-ink-2">{closed}</Fading>
                  : mic !== null ? <Fading key={open ? 'open' : 'level'} className={open ? 'text-pv-voice-ink' : ''}>
                    <MicLevel value={mic} reduced={reduced} /></Fading> : null}
              </AnimatePresence>
            </span>
            <span className="text-pv-body font-medium text-pv-ink-2">Tryk på Chad for at stoppe</span>
          </motion.span>
          <AnimatePresence initial={false}>{failed ? (
            <Fading key="failed" className="absolute inset-0 flex flex-col items-center gap-pv-s2">
              {hint ? <span className="px-pv-s2 text-balance text-pv-body font-medium text-pv-ink-2">{hint}</span> : null}
              <span className={button({variant: 'primaer', size: 56, className: 'min-w-[122px] shrink-0'})}>
                {dismiss ? 'Luk' : 'Prøv igen'}
              </span>
            </Fading>
          ) : null}</AnimatePresence>
        </span>
      </TapButton>
      <div className="pointer-events-none relative my-pv-s2 flex flex-[1_0_44px] items-center justify-center">
        <AnimatePresence initial={false}>
          {live && microphone ? <MicControl key="mic" mic={microphone} /> : null}
        </AnimatePresence>
      </div>
      <div className="relative flex h-[72px] w-full shrink-0 items-center">{children}</div>
    </section>
  );
}
