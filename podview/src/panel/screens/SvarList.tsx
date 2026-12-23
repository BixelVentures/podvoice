// »Samtaler« (»Nye svar« on): the one list of what the family has talked with Chad about. What someone is in the middle
// of stands first and says how far they are; the others stand by day, one row each: what it was about, what Chad
// concluded and when. A press opens the conversation as one picture, as it was left (SvarDetail.tsx, svar-use.ts).
import {useId, useLayoutEffect, useRef} from 'react';
import type {ReactNode} from 'react';
import type {Answer} from '../../screens/answers/types';
import {timerTime} from '../../screens/timer/timer-model';
import {cx, GlideGroup, GlideText, Glyph, pressable, ScrollArea, TapButton} from '../../ui';
import {ClockTime} from '../../ui/ClockTime';
import {TOPIC_TONE, TopicProp} from '../../ui/SvarScene';
import {svarClock, svarDay, svarOwnName, svarSubject} from './svar-model';
import type {SvarThread} from './svar-model';
import {sceneOf, timeOf} from './svar-scene';
import type {Scene} from './svar-scene';
import {inUse, useSvarUse} from './svar-use';
import type {Use} from './svar-use';
import {useBridgeTimers} from './timers-tile';

interface Going {
  thread: SvarThread;
  answer: Answer;
  use: Use;
  scene: Scene;
}

const keyOf = (answer: Answer) => answer.receiptId ?? answer.id;
/** How long something half done stands first: the evening it was begun. */
const GOING_MS = 12 * 60 * 60_000;

/** How far they are, in the fewest words. */
function progress({scene, use}: Going, running: number | null): string {
  if (running !== null) return `Timer ${timerTime(running)}`;
  const {hero} = scene;
  if (hero?.kind === 'steps' && use.step) return `Trin ${String(use.step + 1)} af ${String(hero.steps.length)}`;
  if (hero?.kind === 'quantity' && use.portions) return `${String(use.portions)} ${hero.of}`;
  if (hero?.kind === 'list' && use.ticks?.length) return `${String(use.ticks.length)} af ${String(hero.items.length)}`;
  return scene.headline;
}

function GoingCard({going, onOpen}: {going: Going; onOpen: (answer: Answer) => void}) {
  const {timers} = useBridgeTimers();
  const {answer, use, scene, thread} = going;
  const mine = timers.find(timer => timer.status === 'running' && use.timers?.some(item => item.name === timer.name));
  const tone = TOPIC_TONE[scene.topic];
  const title = svarOwnName(answer) || svarSubject(thread).name;
  const far = progress(going, mine?.remaining ?? null);
  return (
    <TapButton data-answer-row="" data-answer-id={thread.id} data-thread={thread.id}
      aria-label={`Fortsæt ${title}, ${far}`} {...(tone.dark ? {'data-daylight': ''} : {})} onPress={() => { onOpen(answer); }}
      className={cx(pressable, 'relative flex h-[172px] w-full items-center overflow-hidden rounded-[28px] pr-7',
        'pl-[232px] text-left', tone.table, tone.ink)}>
      <span aria-hidden="true" className="absolute bottom-5 left-6">
        <TopicProp topic={scene.topic} dot={4} /></span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="line-clamp-1 text-[34px] leading-10 font-bold tracking-[-.025em]">{title}</span>
        <span className={cx('line-clamp-2 text-[24px] leading-8 font-semibold tabular-nums', tone.accent)}>{far}</span>
      </span>
      <span aria-hidden="true" className={cx('grid size-16 flex-none place-items-center rounded-full',
        tone.dark ? 'bg-pv-surface text-pv-ink' : 'bg-pv-ink text-pv-on-dark')}>
        <Glyph name="chevron" size={28} stroke={2} /></span>
    </TapButton>
  );
}

const plain = (text: string) => text.trim().replace(/[.!]$/, '').toLocaleLowerCase('da-DK');

function Row({thread, onOpen}: {thread: SvarThread; onOpen: (answer: Answer) => void}) {
  const {id, observedAt, followUps} = thread;
  const {name, answer} = svarSubject(thread);
  const scene = sceneOf(answer);
  const topic = scene?.topic ?? 'viden';
  const tone = TOPIC_TONE[topic];
  const said = scene && plain(scene.headline) !== plain(name) ? scene.headline : '';
  const time = observedAt > 0 ? svarClock(observedAt) : '';
  const count = followUps.length ? `${String(followUps.length + 1)} svar` : '';
  return (
    <TapButton data-answer-row="" data-answer-id={id} data-thread={id} onPress={() => { onOpen(answer); }}
      aria-label={[name, count, time].filter(Boolean).join(', ')}
      className={cx(pressable, 'relative flex h-[108px] w-full items-center gap-[18px] pr-6 pl-3 text-left',
        'before:absolute before:top-0 before:right-5 before:left-[120px] before:h-px before:bg-pv-ink/8',
        'first:before:hidden data-[focus-visible]:-outline-offset-4')}>
      <span aria-hidden="true" {...(tone.dark ? {'data-daylight': ''} : {})}
        className={cx('grid h-[84px] w-[92px] flex-none place-items-center overflow-hidden rounded-[20px]',
          tone.table)}>
        <TopicProp topic={topic} dot={1.6} time={scene && timeOf(scene)} /></span>
      <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <GlideText className="text-[24px] leading-[29px] font-bold tracking-[-.02em]">{name}</GlideText>
        {said ? <span className="truncate text-[18px] leading-6 text-pv-ink-3">{said}</span> : null}
      </span>
      <span className="flex flex-none flex-col items-end gap-[3px]">
        <ClockTime time={time} className="text-[20px] leading-[26px] font-semibold" />
        {count ? <span className="text-[17px] leading-6 text-pv-ink-3">{count}</span> : null}
      </span>
    </TapButton>
  );
}

function Day({name, children}: {name: string; children: ReactNode}) {
  const title = useId();
  return (
    <section aria-labelledby={title} className="mb-[26px]">
      <h2 id={title} className="mb-2.5 ml-1 text-[20px] leading-[26px] font-bold tracking-[-.01em]">{name}</h2>
      {children}
    </section>
  );
}

export function SvarList({threads, onOpen, scrollTop, onScrollTop, building}: {threads: readonly SvarThread[];
  onOpen: (answer: Answer) => void; scrollTop: number; onScrollTop: (top: number) => void; building: boolean}) {
  const list = useRef<HTMLElement>(null);
  const uses = useSvarUse(state => state.uses);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = scrollTop;
  }, [scrollTop]);
  const now = new Date();
  const going = threads.flatMap((thread): Going[] => {
    const half = [thread.main, ...thread.followUps].flatMap(answer => {
      const use = uses[keyOf(answer)];
      const scene = use && inUse(use) && now.getTime() - use.at < GOING_MS ? sceneOf(answer) : null;
      return use && scene ? [{thread, answer, use, scene}] : [];
    }).sort((a, b) => b.use.at - a.use.at)[0];
    return half ? [half] : [];
  }).sort((a, b) => b.use.at - a.use.at);
  const days = new Map<string, SvarThread[]>();
  for (const thread of threads.filter(item => !going.some(row => row.thread === item))) {
    const day = svarDay(thread.observedAt, now);
    days.set(day, [...(days.get(day) ?? []), thread]);
  }
  return (
    <ScrollArea ref={list} data-answer-list="" role="region" aria-label="Samtaler"
      className="min-h-0 flex-1 pb-6" onScroll={event => { onScrollTop(event.currentTarget.scrollTop); }}>
      {building ? <p role="status" className="my-3 text-[20px] text-pv-ink-2">Svarer…</p> : null}
      {going.length ? (
        <Day name="Det er I i gang med">
          <div className="grid gap-3">
            {going.map(item => <GoingCard key={item.thread.id} going={item} onOpen={onOpen} />)}
          </div>
        </Day>
      ) : null}
      <GlideGroup>
        {[...days].map(([day, rows]) => (
          <Day key={day} name={day}>
            <div className="overflow-hidden rounded-[28px] bg-pv-surface">
              {rows.map(thread => <Row key={thread.id} thread={thread} onOpen={onOpen} />)}
            </div>
          </Day>
        ))}
      </GlideGroup>
    </ScrollArea>
  );
}
