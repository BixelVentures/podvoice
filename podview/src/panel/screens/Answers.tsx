// The room's answer stream feeds both the history and the card next to Chad.
// Only a fresh live presentation or a deliberate selection may switch the current answer.
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {useReducedMotion} from 'motion/react';
import {useAnswers} from '../../lib/ha/answers';
import {panelEndpoints} from '../../lib/ha/timers';
import {useCatalog, useEntity, useLink, usePanelConfig} from '../../lib/ha/transport';
import {svarNewLabel} from '../../screens/answers/today';
import type {Answer} from '../../screens/answers/types';
import {Notice, SvarCard, SvarStack} from '../../ui';
import {SvarNewer} from '../../ui/Svar';
import {AnswerHistory, LABELS} from './AnswerHistory';
import {answerArtKind} from './AnswerArt';
import {useScreenTitle} from '../titles';
import type {SvarPillState, VoicePhase} from '../../ui';
import {useNav} from '../nav';
import {useRoom} from '../room';
import {useAnswerCompanion} from '../answer-companion';
import {talking, tellAnswerUse, useWallTalk} from '../wall-talk';
import {AnswerCard} from './AnswerCard';
import {svarClock, svarKind, svarPill, svarThreadTitle, svarThreads, threadOf, voicePhase} from './svar-model';
import type {SvarThread} from './svar-model';
import type {AnswerCardProps} from './AnswerCard';
import {keepUses, toldChad, useSvarUse} from './svar-use';
import {SvarDetail} from './SvarDetail';
import {SvarList} from './SvarList';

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

const NO_ANSWERS: readonly Answer[] = [];

// The answers this panel knows for its room: the newest read, else the last one that succeeded.
function useKnownAnswers() {
  const link = useLink();
  const room = useAnswerRoom();
  const read = useAnswers(room, link.generation, link.connected);
  const data = read.data;
  // The saved answers as last read, also while a new link's first read of them fails.
  const history = data?.ok && !data.missing ? data.answers : null;
  const [saved, setSaved] = useState<{room: string | null; items: readonly Answer[]} | null>(null);
  if (history && (history !== saved?.items || room !== saved.room)) setSaved({room, items: history});
  const standing = history ?? (saved?.room === room ? saved.items : NO_ANSWERS);
  const fresh = useMemo(() => (data?.ok ? combinedAnswers(standing, data.live ?? []) : null), [data, standing]);
  const [known, setKnown] = useState<{room: string | null; items: Answer[]} | null>(null);
  if (fresh && (fresh !== known?.items || room !== known.room)) setKnown({room, items: fresh});
  // The look stands as the answers do: a new link that waits for the add-on, or finds it stopped, changes nothing.
  const [look, setLook] = useState(false);
  if (history && look !== (data?.ok === true && !!data.newAnswers)) setLook(!look);
  const live = new Set((data?.ok ? (data.live ?? []) : []).map(item => item.id));
  return {link, room, data, missing: data?.ok ? data.missing ?? null : data?.error ?? null,
    answers: fresh ?? (known?.room === room ? known.items : []), live,
    building: data?.ok === true && !!data.building, newAnswers: look,
    buildingSession: data?.ok ? data.buildingSession ?? null : null};
}

/** The Svar key's state: the add-on's voice phase for this room (no unread state: answers open Svar by themselves). */
export function useSvarPill(): {state: SvarPillState; voice?: VoicePhase} {
  const {room} = useKnownAnswers();
  const phase = voicePhase(useEntity(VOICE_PHASE_ENTITY), room);
  const {connected} = useLink();
  return svarPill(phase, connected);
}

// A row's identity in the list: its voice session, so the live row that stood for a conversation while its answer
// was being made is the same element as the conversation's row once the answer is there and once it is saved.
const rowKey = (thread: SvarThread) => (thread.main.sessionId ? `session:${thread.main.sessionId}` : thread.id);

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

function Session({thread, threads, selected, connected, failed, note, onOpen, checklist, speaking, expanded, onTurn}: {
  speaking: boolean; expanded: boolean; selected: Answer; onTurn: (answer: Answer) => void;
  thread: SvarThread; threads: readonly SvarThread[]; checklist: ReturnType<typeof useChecklists>;
  connected: boolean; failed: boolean; note: AnswerCardProps['note']; onOpen: AnswerCardProps['onOpen']}) {
  const reduced = useReducedMotion() ?? false;
  const answers = [thread.main, ...thread.followUps.slice().reverse()];
  const companion = useAnswerCompanion();
  const expand = useNav(state => state.expandAnswer);
  return (
    <SvarStack label="Svar" current={answerKey(selected)} expanded={expanded} companion={companion}
      session={rowKey(thread)} sessions={threads.map(item => ({
        id: rowKey(item), title: svarThreadTitle(item) || svarKind(item.main),
        time: item.observedAt > 0 ? svarClock(item.observedAt) : '', count: 1 + item.followUps.length,
      }))} onSession={id => {
        const target = threads.find(item => rowKey(item) === id);
        if (target) onTurn(target.main);
      }} onTurn={id => {
        const target = answers.find(item => answerKey(item) === id);
        if (target) onTurn(target);
      }} onExpand={expand} collapseLabel={speaking ? 'Vis med Chad' : 'Vis mindre'}>
      {reading => answers.map(answer => (
        <AnswerCard key={answerKey(answer)} connected={connected} {...(onOpen ? {onOpen} : {})} answer={answer}
          reading={reading(answerKey(answer))}
          {...(answer.kind === 'checklist' ? {checklist: checklist(answer.id)} : {})}
          enter={!reduced && answer === selected} failed={answer === selected && failed}
          note={answer === selected ? note : null} />
      ))}
    </SvarStack>
  );
}

// Chad is told what the family does with an answer while he listens, once the hand has rested on it. The talk that
// starts from the answer already brings it (Shell's press), and nobody is told when no talk is running.
const TELL_AFTER_MS = 700;
function useTellChad(answer: Answer | undefined, speaking: boolean) {
  const use = useSvarUse(state => (answer ? state.uses[answerKey(answer)] : undefined));
  const told = useRef(use?.at);
  useEffect(() => {
    if (!speaking) {
      told.current = use?.at;
      return;
    }
    const context = answer && contextOf(answer);
    const done = toldChad(use);
    if (!context || !done || use?.at === told.current) return;
    const handle = window.setTimeout(() => {
      told.current = use?.at;
      tellAnswerUse({...context, use: done});
    }, TELL_AFTER_MS);
    return () => { window.clearTimeout(handle); };
  }, [answer, speaking, use]);
}

function contextOf(answer: Answer) {
  const {receiptId, sessionId, turnId} = answer;
  return answer.historical && receiptId && sessionId
    ? {receiptId, sessionId, ...(turnId ? {turnId} : {})} : undefined;
}

export function AnswersScreen() {
  const {link, data, missing, answers, live, building, room, newAnswers} = useKnownAnswers();
  const phase = voicePhase(useEntity(VOICE_PHASE_ENTITY), room);
  const push = useNav(state => state.push);
  const route = useNav(state => state.stack.findLast(entry => entry.screen === 'answers'));
  const active = useNav(state => state.stack.at(-1)?.screen === 'answers');
  const open = useNav(state => state.openAnswer);
  const page = route?.answer;
  const threads = useMemo(() => svarThreads(answers), [answers]);
  const checklist = useChecklists(room, answers);
  const scroll = useRef(0);
  const [offset, setOffset] = useState(0);
  const selected = answers.find(a => answerKey(a) === page?.id);
  const thread = threadOf(threads, selected?.id);
  const speaking = useWallTalk(talking);
  const asBoard = (answer: Answer) => newAnswers || answer.kind === 'board';
  const board = !!selected && asBoard(selected);
  useTellChad(selected, speaking);
  const newest = threads[0]?.followUps[0] ?? threads[0]?.main;
  const expanded = !!selected && page?.expanded === answerKey(selected);
  const art = selected && answerArtKind(selected);
  const listName = newAnswers ? 'Samtaler' : 'Tidligere svar';
  useScreenTitle('answers', selected ? (art ? LABELS[art] : svarKind(selected)) : listName);
  // The list starts with the newest: what comes while its top is in sight has been seen.
  const [atTop, setAtTop] = useState(true);
  const [seen, setSeen] = useState<Set<string> | null>(null);
  const known = answers.map(answerKey);
  const fresh = seen ? known.filter(id => !seen.has(id)) : [];
  const [scope, setScope] = useState(room);
  if (room !== scope || (!route && (seen || offset))) {
    setScope(room);
    setOffset(0);
    setSeen(null);
  } else if (route && answers.length && !missing && (!seen || (selected && !seen.has(answerKey(selected))) ||
    (newAnswers && !selected && atTop && fresh.length))) {
    setSeen(new Set(known));
  }
  const receipts = known.join();
  useEffect(() => {
    if (data?.ok && !missing) keepUses(receipts.split(','));
  }, [data, missing, receipts]);
  // What was just used stands first in the list (SvarList.tsx): going back shows it, not the place it was found.
  useEffect(() => useSvarUse.subscribe(() => {
    if (useNav.getState().stack.at(-1)?.answer) setOffset(0);
  }), []);
  // The answer that stood here when the screen opened is simply there; the next one arrives.
  const [arrived, setArrived] = useState<{first: string | null; later: boolean}>({first: null, later: false});
  const openId = page?.id ?? null;
  if (openId !== arrived.first && !(arrived.later && openId)) {
    setArrived(openId ? {first: arrived.first ?? openId, later: !!arrived.first} : {first: null, later: false});
  }
  useLayoutEffect(() => {
    if (!active || !page) return;
    if (!selected) {
      if (data?.ok && !missing) open(null);
      return;
    }
    const context = contextOf(selected);
    if ((context && !page.context) || !!page.board !== board) {
      open(page.id, page.presented, context, board);
      if (page.expanded) useNav.getState().expandAnswer(page.expanded);
    }
  }, [active, page, selected, open, data, missing, board]);
  const choose = (answer: Answer, presented = false) => {
    if (!selected) setOffset(scroll.current);
    // Saved answers that arrive late were there all along: they are not news.
    if (!missing) setSeen(new Set(known));
    open(answerKey(answer), presented, contextOf(answer), asBoard(answer));
  };
  const back = [...(thread?.followUps ?? [])].reverse();
  const state = answersState({
    connected: link.connected, loading: !data, failure: null,
    error: missing, retained: answers.length > 0, empty: data?.ok === true && !answers.length,
  });
  const isLive = !!selected && (live.has(selected.id) || speaking || page?.presented);
  return (
    <section id="answers-view" data-screen-body="answers" data-live={!!isLive}
      className="relative flex min-h-0 flex-[1_1_0px] gap-6" aria-labelledby="answers-title">
      <header className="sr-only">
        <h1 id="answers-title">Svar</h1>
        {answers.length ? <p>{`${String(answers.length)} svar`}</p> : null}
      </header>
      {selected && thread && board ? (
        <SvarDetail answer={selected} thread={[thread.main, ...back]} connected={link.connected} enter={arrived.later}
          onTurn={answer => { choose(answer, page?.presented); }}
          failed={phase === 'error' && selected === newest}
          note={state ? <Notice compact level={link.connected ? 'fejl' : 'info'} title={state.title} /> : null} />
      ) : selected && thread ? (
        <Session threads={threads} thread={thread} selected={selected} connected={link.connected}
          checklist={checklist} expanded={expanded} speaking={speaking}
          onTurn={answer => { choose(answer, page?.presented); }}
          failed={phase === 'error' && selected === newest}
          note={state && !live.has(selected.id) ? <Notice compact level={link.connected ? 'fejl' : 'info'}
            title={state.title} /> : null}
          onOpen={screen => { push(screen); }} />
      ) : threads.length ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {state ? <Notice compact level={link.connected ? 'fejl' : 'info'} title={state.title} /> : null}
          {newAnswers ? (
            <SvarList threads={threads} scrollTop={offset} onScrollTop={value => {
              scroll.current = value;
              setAtTop(value < 60);
            }} building={building} onOpen={choose} />
          ) : (
            <AnswerHistory threads={threads} scrollTop={offset}
              onScrollTop={value => { scroll.current = value; }} building={building}
              onOpen={id => {
                const found = threadOf(threads, id);
                if (found) choose(found.main);
              }} />
          )}
        </div>
      ) : (
        <SvarCard className="h-[458px] w-full bg-pv-surface" icon="answer" kind={listName} time=""
          title={state?.title ?? 'Ingen svar endnu'} building={building}>
          {state?.detail ? <p className="max-w-[520px] text-[17px] leading-6 text-pv-ink-3" role="status">
            {state.detail}</p> : null}
        </SvarCard>
      )}
      <SvarNewer newer={fresh.length && newest !== selected ? svarNewLabel(fresh.length) : null}
        onNewer={() => { if (newest) choose(newest); }} />
    </section>
  );
}
