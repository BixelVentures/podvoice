// Svar on HA (A-SvarKort): the PodVoice add-on's answers through our integration (lib/ha/answers.ts, pushed over HA's
// websocket): the answer GPT-Live is giving right now, before it is saved, and the saved ones. One card per answer
// (AnswerCard.tsx), a session's cards in one column, newest on top; »Tidligere svar« stands in the player's column
// (the player steps aside while it shows) with its »↑ 1 nyt svar« key: an answer that arrives while an older one is read,
// or while the list is scrolled away from the top, is counted there, and the key jumps to the newest. Reading the
// newest answer, a new one simply takes its place. While the add-on builds a visual answer the card waits as
// »Svarkort · bygges«. A row opens another answer here; nothing is sent. The voice's own status lives only in the
// Svar key (useSvarPill, from the add-on's sensor.podvoice_voice_phase). The add-on being stopped or busy is said in
// PodView's own words, keeps the answers already read, and touches nothing else on the panel.
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {useReducedMotion} from 'motion/react';
import {useAnswers} from '../../lib/ha/answers';
import {panelEndpoints} from '../../lib/ha/timers';
import {useCatalog, useEntity, useLink, usePanelConfig} from '../../lib/ha/transport';
import {svarNewLabel, svarUnseenCount} from '../../screens/answers/today';
import type {Answer} from '../../screens/answers/types';
import {MotionList, MotionRow, Notice, SvarCard, SvarMini, SvarStack, SvarToday} from '../../ui';
import type {SvarPillState, VoicePhase} from '../../ui';
import {useNav} from '../nav';
import {useRoom} from '../room';
import {useWithoutPlayer} from '../Shell';
import {useSvarPresented} from '../svar-present';
import {talking, useWallTalk} from '../wall-talk';
import {AnswerCard} from './AnswerCard';
import {svarClock, svarPill, svarRowTime, svarThreads, svarThreadTitle, threadOf, voicePhase} from './svar-model';
import type {SvarThread} from './svar-model';
import type {AnswerCardProps} from './AnswerCard';

export const VOICE_PHASE_ENTITY = 'sensor.podvoice_voice_phase';

// The PodVoice endpoint of the page's room (its HA device's area), else the first one: the add-on's room id.
export function useAnswerRoom(): string | null {
  const endpoints = panelEndpoints(usePanelConfig());
  const {room} = useRoom();
  const {deviceAreas} = useCatalog();
  const inRoom = endpoints.find(item => room && deviceAreas[item.device_id] === room.id);
  return (inRoom ?? endpoints[0])?.endpoint ?? null;
}

export interface AnswersState {
  title: string;
  detail: string;
}

const UNAVAILABLE = 'PodVoice svarer ikke lige nu – prøv igen om et minut';

// The answer history's states, from this read.
export function answersState({
  connected,
  loading,
  failure,
  error,
  retained,
  empty,
}: {
  connected: boolean;
  loading: boolean;
  // HA itself refused or lost the call: 'rejected' (no such service, no access) or 'unknown'.
  failure: 'rejected' | 'unknown' | null;
  // The integration's answer about the add-on.
  error: string | null;
  retained: boolean;
  empty: boolean;
}): AnswersState | null {
  if (!connected)
    return {
      title: 'Forbindelsen mangler',
      detail: retained ? 'Viser de kendte svar.' : 'Tidligere svar kan ikke hentes lige nu.',
    };
  if (failure === 'rejected' || error === 'unknown_room' || error === 'service_unavailable')
    return {title: 'Tidligere svar er ikke tilgængelige', detail: 'Adgangen til historikken mangler.'};
  if (failure || error) {
    const known = 'Historikken opdateres, når forbindelsen er tilbage.';
    return {
      title: 'Tidligere svar kunne ikke hentes',
      detail: error === 'addon_unavailable' ? `${UNAVAILABLE}. ${known}` : known,
    };
  }
  if (loading && !retained) return {title: 'Henter tidligere svar…', detail: ''};
  if (empty)
    return {
      title: 'Ingen svar endnu',
      detail: 'Når du har talt med PodVoice i rummet, kan du finde svarene her.',
    };
  return null;
}

// The live answers first (GPT-Live's current turn), then the saved ones; an answer saved meanwhile is shown once.
export function combinedAnswers(saved: readonly Answer[], current: readonly Answer[]): Answer[] {
  const savedReceipts = new Set(saved.map(answer => answer.receiptId).filter(Boolean));
  return [...current.filter(answer => !answer.receiptId || !savedReceipts.has(answer.receiptId)), ...saved];
}

// The answers this panel knows for its room: the newest read, else the last one that succeeded.
function useKnownAnswers() {
  const link = useLink();
  const room = useAnswerRoom();
  const read = useAnswers(room, link.generation, link.connected);
  const data = read.data;
  const fresh = useMemo(() => (data?.ok ? combinedAnswers(data.answers, data.live ?? []) : null), [data]);
  const [known, setKnown] = useState<Answer[]>([]);
  if (fresh && fresh !== known) setKnown(fresh);
  const live = new Set((data?.ok ? (data.live ?? []) : []).map(item => item.id));
  return {link, room, data, answers: fresh ?? known, live, building: data?.ok === true && !!data.building,
    buildingSession: data?.ok ? data.buildingSession ?? null : null};
}

/** The Svar key's state: the add-on's voice phase for this room (no unread state: answers open Svar by themselves). */
export function useSvarPill(): {state: SvarPillState; voice?: VoicePhase; voiceOffline?: string} {
  const {room} = useKnownAnswers();
  const phase = voicePhase(useEntity(VOICE_PHASE_ENTITY), room);
  const {connected} = useLink();
  const wall = useRoom().room;
  const {voiceOffline, ...pill} = svarPill(phase, connected);
  // The footnote names the wall's room for VoiceOver (never on the key itself).
  return voiceOffline ? {...pill, voiceOffline: wall?.name ?? ''} : pill;
}

// The »↑ N nye svar« key (svar-today's): threads that were not on the list when the user last saw its top, or the
// thread being read, are counted; the ones seen stay seen.
function useNewer(ids: readonly string[], current: string | null) {
  const list = useRef<HTMLDivElement | null>(null);
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set(ids));
  const [scrolled, setScrolled] = useState(false);
  const reading = ids[0] === current && !scrolled;
  const add = ids.filter(id => !seen.has(id) && (reading || id === current));
  if (add.length) setSeen(new Set([...seen, ...add]));
  const all = new Set([...seen, ...add]);
  const count = svarUnseenCount(ids.map(id => ({id, current: id === current})), all);
  useEffect(() => {
    const node = list.current;
    if (!node) return;
    const moved = () => {
      setScrolled(node.scrollTop > 8);
    };
    node.addEventListener('scroll', moved, {passive: true});
    return () => {
      node.removeEventListener('scroll', moved);
    };
  }, []);
  const seeAll = () => {
    if (list.current) list.current.scrollTop = 0;
    setScrolled(false);
    setSeen(new Set(ids));
  };
  return {count, seeAll, list};
}

// A row's identity in the list: its voice session, so the live row that stood for a conversation while its answer
// was being made is the same element as the conversation's row once the answer is there and once it is saved.
const rowKey = (thread: SvarThread) => (thread.main.sessionId ? `session:${thread.main.sessionId}` : thread.id);

/** The list's rows, the live conversation on top: while a visual answer is being made for a session with no answer
 *  on the list yet, that session stands first as »Svarer…«; a conversation answering now is live. */
export function todayRows(threads: readonly SvarThread[], live: ReadonlySet<string>, building: string | null) {
  const rows = threads.map(thread => ({
    key: rowKey(thread), id: thread.id, title: svarThreadTitle(thread), observedAt: thread.observedAt,
    count: thread.followUps.length + 1,
    live: (building !== null && thread.main.sessionId === building) || live.has(thread.main.id) ||
      thread.followUps.some(item => live.has(item.id)),
  }));
  const placeholder = building !== null && !threads.some(thread => thread.main.sessionId === building);
  return placeholder
    ? [{key: `session:${building}`, id: `building:${building}`, title: 'Svarer…', observedAt: Date.now() / 1000,
      count: 1, live: true}, ...rows]
    : rows;
}

function TodayList({threads, current, live, building, hidden, onOpen}: {
  threads: readonly SvarThread[]; hidden: boolean;
  current: string | null; live: ReadonlySet<string>; building: string | null; onOpen: (id: string) => void}) {
  const ids = threads.map(thread => thread.id);
  const {count, seeAll, list} = useNewer(ids, current);
  const now = new Date();
  return (
    <SvarToday title="Tidligere svar" hidden={hidden} newer={count ? svarNewLabel(count) : null}
      listRef={list} onNewer={() => {
        const newest = threads[0];
        seeAll();
        if (newest && newest.id !== current) onOpen(newest.id);
      }}>
      {/* One row per conversation: its title, how many answers it holds, when it last answered. Rows come and go
          the kit's one way (MotionList): a new conversation opens at the top, the rest move down. */}
      <MotionList>
        {todayRows(threads, live, building).map(row => (
          <MotionRow key={row.key} className="shrink-0">
            <SvarMini id={row.id} title={row.title} time={svarRowTime(row.observedAt, now)}
              current={row.id === current || (current === null && row.id.startsWith('building:'))}
              count={row.count} live={row.live} onPress={() => {
                onOpen(row.id);
              }} />
          </MotionRow>
        ))}
      </MotionList>
    </SvarToday>
  );
}

// »Svarkort · bygges«: the question's turn is on its way; the time is when the wait began.
function BuildingCard({enter}: {enter: boolean}) {
  const [since] = useState(() => svarClock(Date.now() / 1000));
  return <SvarCard icon="answer" kind="Svarer…" time={since} title="" building enter={enter} />;
}

// A conversation change unmounts its cards. Keep ticks by receipt only while Svar still has that answer in this room.
function useChecklists(room: string | null, answers: readonly Answer[]) {
  const [ticks, setTicks] = useState(() => new Map<string, ReadonlySet<string>>());
  const [lastRoom, setLastRoom] = useState(room);
  if (lastRoom !== room) {
    setLastRoom(room);
    setTicks(new Map());
  } else if (ticks.size) {
    const kept = [...ticks].filter(([id]) => answers.some(answer => answer.id === id && answer.kind === 'checklist'));
    if (kept.length !== ticks.size) setTicks(new Map(kept));
  }
  return (id: string) => ({
    checked: ticks.get(id),
    save: (next: ReadonlySet<string>) => {
      setTicks(previous => new Map(previous).set(id, next));
    },
  });
}

// A live answer and its saved version share the same reading state.
const answerKey = (answer: Answer) => answer.receiptId ?? answer.id;

// One voice session (owner, 27 Nov: several visual answers in the same session; 30 Nov: each as tall as its content,
// clearly apart): its cards in the answer column, the newest on top, each keeping its own visual. The column scrolls
// when they outgrow it; an answer that joins the session while it is open glides it back to its top, where it enters.
function Session({thread, enter, connected, failed, note, onOpen, checklist, speaking, expanded, setExpanded}: {
  speaking: boolean; expanded: string | null; setExpanded: (id: string | null) => void;
  thread: SvarThread; enter: boolean; checklist: ReturnType<typeof useChecklists>;
  connected: boolean; failed: boolean; note: AnswerCardProps['note']; onOpen: AnswerCardProps['onOpen']}) {
  const reduced = useReducedMotion() ?? false;
  const stack = useRef<HTMLElement | null>(null);
  const answers = [...thread.followUps, thread.main];
  const top = answerKey(answers[0] ?? thread.main);
  const focus = expanded ?? (speaking ? top : null);
  const position = useRef<number | null>(null);
  useLayoutEffect(() => {
    const node = stack.current;
    if (!node) return;
    if (expanded) node.scrollTop = 0;
    else if (position.current !== null) {
      node.scrollTop = position.current;
      position.current = null;
    }
  }, [expanded]);
  useEffect(() => {
    stack.current?.scrollTo({top: 0, behavior: reduced ? 'auto' : 'smooth'});
  }, [top, reduced]);
  const own = {connected, ...(onOpen ? {onOpen} : {})};
  const label = !focus && answers.length > 1 ? `${String(answers.length)} svar i samme samtale` : 'Svar';
  return (
    <SvarStack count={focus ? 1 : answers.length} label={label} stackRef={stack} expanded={!!expanded}>
      {answers.map((answer, index) => (
        <AnswerCard key={answerKey(answer)} {...own} answer={answer}
          reading={{expanded: expanded === answerKey(answer), hidden: !!focus && focus !== answerKey(answer),
            collapseLabel: speaking ? 'Vis med Chad' : 'Vis mindre',
            toggle: () => {
              if (!expanded) position.current = stack.current?.scrollTop ?? 0;
              setExpanded(expanded ? null : answerKey(answer));
            }}}
          {...(answer.kind === 'checklist' ? {checklist: checklist(answer.id)} : {})}
          enter={index === 0 && enter} failed={index === 0 && failed} note={index === 0 ? note : null} />
      ))}
    </SvarStack>
  );
}

export function AnswersScreen() {
  const {link, data, answers, live, building, buildingSession, room} = useKnownAnswers();
  const phase = voicePhase(useEntity(VOICE_PHASE_ENTITY), room);
  const push = useNav(state => state.push);
  const threads = useMemo(() => svarThreads(answers), [answers]);
  const checklist = useChecklists(room, answers);
  const [chosen, setChosen] = useState<string | null>(null);
  // An answer the wall opened Svar for (svar-present.tsx) is the card, whatever was chosen before.
  const presented = useSvarPresented(state => state.shown?.at ?? null);
  const [lastPresented, setLastPresented] = useState(presented);
  if (presented !== lastPresented) {
    setLastPresented(presented);
    if (presented !== null) setChosen(null);
  }
  // A chosen answer no longer on the list (a live one that was replaced) gives way to the newest.
  const picked = threadOf(threads, chosen);
  const thread = picked ?? threads[0] ?? null;
  const speaking = useWallTalk(talking);
  const inStack = useNav(state => state.stack.some(route => route.screen === 'answers'));
  const [reading, setReading] = useState<{key: string; top: string} | null>(null);
  const session = thread ? [...thread.followUps, thread.main] : [];
  const top = thread ? answerKey(thread.followUps[0] ?? thread.main) : null;
  // A new turn must not hide behind an older expanded card, even in the same conversation.
  const expanded = reading?.key ?? null;
  if (reading && (!inStack || reading.top !== top || !session.some(item => answerKey(item) === expanded))) {
    setReading(null);
  }
  const setExpanded = (key: string | null) => { setReading(key && top ? {key, top} : null); };
  // Allow the live card to stay while its next turn is built.
  const waiting = building && !picked && !expanded && !session.some(item => live.has(item.id));
  const state = answersState({
    connected: link.connected,
    loading: !data,
    failure: null,
    error: data && !data.ok ? data.error : null,
    retained: answers.length > 0,
    empty: data?.ok === true && !answers.length,
  });
  const listed = threads.length > 0;
  useWithoutPlayer('answers', !!expanded || (listed && !speaking));
  // The card on the screen's first paint is simply there; a card that replaces it (a new answer, another one
  // chosen, the building card giving way) enters (Svar-Ny). Derived while rendering, from the previous card.
  const card = !listed ? 'empty' : waiting ? 'building' : thread ? (thread.followUps[0] ?? thread.main).id : 'none';
  const [lastCard, setLastCard] = useState(card);
  const [changed, setChanged] = useState(false);
  if (card !== lastCard) {
    setLastCard(card);
    setChanged(true);
  }
  return (
    <section id="answers-view" data-screen-body="answers" className="flex min-h-0 flex-[1_1_0px] items-start gap-6"
      aria-labelledby="answers-title">
      {/* The topbar's title is the screen's title (docs/PODVIEW-PARITY.md, decision 2): no page card of its own. */}
      <header className="sr-only">
        <h1 id="answers-title">Svar</h1>
        {answers.length ? <p>{`${String(answers.length)} svar`}</p> : null}
      </header>
      {!listed ? (
        <SvarCard className="h-[458px] w-full bg-pv-surface" icon="answer" kind="Tidligere svar" time="" enter={changed}
          title={state?.title ?? 'Ingen svar endnu'} building={waiting}>
          {state?.detail ? <p className="max-w-[520px] text-[17px] leading-6 text-pv-ink-3" role="status">
            {state.detail}</p> : null}
        </SvarCard>
      ) : waiting ? (
        <BuildingCard enter={changed} />
      ) : thread ? (
        <Session key={rowKey(thread)} thread={thread} enter={changed} connected={link.connected} checklist={checklist}
          expanded={expanded} setExpanded={setExpanded} speaking={speaking}
          failed={phase === 'error' && thread.id === threads[0]?.id}
          note={state ? <Notice compact level={link.connected ? 'fejl' : 'info'} title={state.title} /> : null}
          onOpen={screen => {
            push(screen);
          }} />
      ) : null}
      {listed ? (
        <TodayList threads={threads} current={waiting ? null : thread?.id ?? null} live={live}
          hidden={!!expanded || speaking}
          building={building ? buildingSession : null} onOpen={id => {
            setChosen(id.startsWith('building:') ? null : id);
          }} />
      ) : null}
    </section>
  );
}
