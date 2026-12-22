// »Tidligere svar« with »Nye svar« on: a calm shelf. What someone is in the middle of stands first and says how far
// they are; the other answers stand in their topic's colour with the thing Chad sat on. A press takes one up again, as
// it was left (svar-use.ts). Every answer the add-on still has is here; a conversation is one thing on the shelf.
import {useLayoutEffect, useRef} from 'react';
import type {Answer} from '../../screens/answers/types';
import {timerTime} from '../../screens/timer/timer-model';
import {cx, Glyph, pressable, ScrollArea, TapButton} from '../../ui';
import {TOPIC_TONE, TopicProp} from '../../ui/SvarScene';
import {svarClock, svarKind, svarRowTime, svarThreadTitle} from './svar-model';
import type {SvarThread} from './svar-model';
import {clockOf, gistOf, sceneOf} from './svar-scene';
import type {Scene} from './svar-scene';
import {inUse, useSvarUse} from './svar-use';
import type {Use} from './svar-use';
import {useBridgeTimers} from './Timers';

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
  const title = scene.title || svarThreadTitle(thread) || svarKind(answer);
  const far = progress(going, mine?.remaining ?? null);
  return (
    <TapButton data-answer-row="" data-answer-id={thread.id} data-thread={thread.id} aria-label={`Fortsæt ${title}, ${far}`}
      {...(tone.dark ? {'data-daylight': ''} : {})} onPress={() => { onOpen(answer); }}
      className={cx(pressable, 'relative flex h-[172px] w-full items-center overflow-hidden rounded-pv-widget pr-7 pl-[232px]',
        'text-left', tone.table, tone.ink)}>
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

function ShelfItem({thread, onOpen}: {thread: SvarThread; onOpen: (answer: Answer) => void}) {
  const {main, id, observedAt, followUps} = thread;
  const scene = sceneOf(main);
  const topic = scene?.topic ?? 'viden';
  const tone = TOPIC_TONE[topic];
  const gist = scene && gistOf(scene);
  const title = scene?.title || svarThreadTitle(thread) || svarKind(main);
  const time = observedAt > 0 ? svarClock(observedAt) : '';
  const count = followUps.length + 1;
  return (
    <TapButton data-answer-row="" data-answer-id={id} data-thread={id} onPress={() => { onOpen(main); }}
      aria-label={[title, count > 1 ? `${String(count)} svar` : '', time].filter(Boolean).join(', ')}
      className={cx(pressable, 'flex w-full flex-col gap-3 rounded-pv-widget text-left')}>
      <span {...(tone.dark ? {'data-daylight': ''} : {})}
        className={cx('relative flex h-[172px] w-full overflow-hidden rounded-pv-widget', tone.table, tone.ink)}>
        {gist ? <span className={cx('absolute top-3.5 left-4 font-extrabold tracking-[-.04em] whitespace-nowrap',
          gist.length <= 6 ? 'text-[44px] leading-[48px]' : gist.length <= 11 ? 'text-[32px] leading-[48px]'
            : 'text-[22px] leading-8')}>{gist}</span> : null}
        <span aria-hidden="true" className={cx('absolute', gist ? 'right-3 bottom-3' : 'bottom-3.5 left-1/2 -translate-x-1/2')}>
          <TopicProp topic={topic} dot={gist ? 3 : 4}
            time={gist ? clockOf(gist) : null} /></span>
      </span>
      <span className="flex w-full flex-col gap-0.5 px-1.5">
        <span className="line-clamp-2 text-[21px] leading-[26px] font-semibold tracking-[-.012em]">{title}</span>
        <span className="text-[17px] leading-6 text-pv-ink-3">
          {[time, count > 1 ? `${String(count)} svar` : ''].filter(Boolean).join(' · ')}</span>
      </span>
    </TapButton>
  );
}

const Heading = ({children}: {children: string}) => (
  <h2 className="mb-3 text-[18px] leading-6 font-semibold text-pv-ink-2">{children}</h2>
);

export function SvarShelf({threads, onOpen, scrollTop, onScrollTop, building}: {threads: readonly SvarThread[];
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
    const when = svarRowTime(thread.observedAt, now);
    const day = when.startsWith('I dag') ? 'I dag' : when || 'Uden dato';
    days.set(day, [...(days.get(day) ?? []), thread]);
  }
  return (
    <ScrollArea ref={list} data-answer-list="" role="region" aria-label="Tidligere svar"
      className="min-h-0 flex-1 pb-6" onScroll={event => { onScrollTop(event.currentTarget.scrollTop); }}>
      {building ? <p role="status" className="my-3 text-[20px] text-pv-ink-2">Svarer…</p> : null}
      {going.length ? (
        <section className="mb-8">
          <Heading>Det er I i gang med</Heading>
          <div className="grid gap-3">{going.map(item => <GoingCard key={item.thread.id} going={item} onOpen={onOpen} />)}
          </div>
        </section>
      ) : null}
      {[...days].map(([day, rows]) => (
        <section key={day} className="mb-8">
          <Heading>{day}</Heading>
          <div className="grid grid-cols-3 gap-x-4 gap-y-6">
            {rows.map(thread => <ShelfItem key={thread.id} thread={thread} onOpen={onOpen} />)}
          </div>
        </section>
      ))}
    </ScrollArea>
  );
}
