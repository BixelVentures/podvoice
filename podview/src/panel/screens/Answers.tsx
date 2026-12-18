// The room's answer stream feeds both the history and the card next to Chad.
// Only a fresh live presentation or a deliberate selection may switch the current answer.
import {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {useReducedMotion} from 'motion/react';
import {useAnswers} from '../../lib/ha/answers';
import {panelEndpoints} from '../../lib/ha/timers';
import {useCatalog, useEntity, useLink, usePanelConfig} from '../../lib/ha/transport';
import {svarNewLabel} from '../../screens/answers/today';
import type {Answer} from '../../screens/answers/types';
import {Notice, SvarCard, SvarStack} from '../../ui';
import {SvarNewer, SvarQuestions, SvarTurn} from '../../ui/Svar';
import {AnswerHistory, LABELS} from './AnswerHistory';
import {answerArtKind} from './AnswerArt';
import {useScreenTitle} from '../titles';
import type {SvarPillState, VoicePhase} from '../../ui';
import {useNav} from '../nav';
import {useRoom} from '../room';
import {useWithoutPlayer} from '../Shell';
import {talking, useWallTalk} from '../wall-talk';
import {AnswerCard} from './AnswerCard';
import {svarClock, svarKind, svarPill, svarThreads, threadOf, voicePhase} from './svar-model';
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
  const [known, setKnown] = useState<{room: string | null; items: Answer[]} | null>(null);
  if (fresh && (fresh !== known?.items || room !== known.room)) setKnown({room, items: fresh});
  const live = new Set((data?.ok ? (data.live ?? []) : []).map(item => item.id));
  return {link, room, data, answers: fresh ?? (known?.room === room ? known.items : []), live,
    building: data?.ok === true && !!data.building,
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

function Session({thread, selected, connected, failed, note, onOpen, checklist, speaking, expanded, onTurn}: {
  speaking: boolean; expanded: boolean; selected: Answer; onTurn: (answer: Answer) => void;
  thread: SvarThread; checklist: ReturnType<typeof useChecklists>;
  connected: boolean; failed: boolean; note: AnswerCardProps['note']; onOpen: AnswerCardProps['onOpen']}) {
  const reduced = useReducedMotion() ?? false;
  const stack = useRef<HTMLElement | null>(null);
  const answers = [thread.main, ...thread.followUps.slice().reverse()];
  const index = answers.indexOf(selected);
  const split = !expanded && answers.length > 1;
  const expand = useNav(state => state.expandAnswer);
  const position = useRef<number | null>(null);
  const key = answerKey(selected);
  useLayoutEffect(() => {
    const node = stack.current;
    if (!node) return;
    if (expanded) node.scrollTop = 0;
    else if (position.current !== null) {
      node.scrollTop = position.current;
      position.current = null;
    }
  }, [expanded]);
  useLayoutEffect(() => {
    position.current = null;
    if (stack.current) stack.current.scrollTop = 0;
  }, [key]);
  const titleOf = (answer: Answer) => answer.title?.trim() || answer.content?.summary?.trim() || svarKind(answer);
  const turn = (target: Answer | undefined, next: boolean) => target ? (
    <SvarTurn title={titleOf(target)} next={next}
      onPress={() => { onTurn(target); }} />
  ) : null;
  return (
    <>
      {split ? (
        <SvarQuestions current={key} turns={answers.map(answer => ({
          id: answerKey(answer), title: titleOf(answer), time: svarClock(answer.observedAt),
        }))} onChoose={id => {
          const answer = answers.find(item => answerKey(item) === id);
          if (answer) onTurn(answer);
        }} />
      ) : null}
      <SvarStack count={answers.length} split={split} label="Svar" stackRef={stack} expanded={expanded}>
        {answers.map(answer => (
          <AnswerCard key={answerKey(answer)} connected={connected} {...(onOpen ? {onOpen} : {})} answer={answer}
            reading={{expanded: expanded && answer === selected, hidden: answer !== selected,
              collapseLabel: speaking ? 'Vis med Chad' : 'Vis mindre',
              toggle: () => {
                if (!expanded) position.current = stack.current?.scrollTop ?? 0;
                expand(expanded ? null : key);
              }}}
            {...(answer.kind === 'checklist' ? {checklist: checklist(answer.id)} : {})}
            enter={!reduced && answer === selected} failed={answer === selected && failed}
            footer={expanded && answer === selected && answers.length > 1 ? <>
              {turn(answers[index - 1], false)}{turn(answers[index + 1], true)}
            </> : null}
            note={answer === selected ? note : null} />
        ))}
      </SvarStack>
    </>
  );
}

function contextOf(answer: Answer) {
  const {receiptId, sessionId, turnId} = answer;
  return answer.historical && receiptId && sessionId
    ? {receiptId, sessionId, ...(turnId ? {turnId} : {})} : undefined;
}

export function AnswersScreen() {
  const {link, data, answers, live, building, room} = useKnownAnswers();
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
  const newest = threads[0]?.followUps[0] ?? threads[0]?.main;
  const expanded = !!selected && page?.expanded === answerKey(selected);
  useWithoutPlayer('answers', expanded);
  const art = selected && answerArtKind(selected);
  useScreenTitle('answers', selected ? (art ? LABELS[art] : svarKind(selected)) : 'Tidligere svar');
  const [seen, setSeen] = useState<Set<string> | null>(null);
  const known = answers.map(answerKey);
  const fresh = seen ? known.filter(id => !seen.has(id)) : [];
  const [scope, setScope] = useState(room);
  if (room !== scope || (!route && (seen || offset))) {
    setScope(room);
    setOffset(0);
    setSeen(null);
  } else if (route && answers.length && (!seen || (selected && !seen.has(answerKey(selected))))) {
    setSeen(new Set(known));
  }
  useLayoutEffect(() => {
    if (!active || !page) return;
    if (!selected) {
      if (data?.ok) open(null);
      return;
    }
    const context = contextOf(selected);
    if (context && !page.context) {
      open(page.id, page.presented, context);
      if (page.expanded) useNav.getState().expandAnswer(page.expanded);
    }
  }, [active, page, selected, open, data]);
  const choose = (answer: Answer, presented = false) => {
    if (!selected) setOffset(scroll.current);
    setSeen(new Set(known));
    open(answerKey(answer), presented, contextOf(answer));
  };
  const state = answersState({
    connected: link.connected, loading: !data, failure: null,
    error: data && !data.ok ? data.error : null, retained: answers.length > 0,
    empty: data?.ok === true && !answers.length,
  });
  const isLive = !!selected && (live.has(selected.id) || speaking || page?.presented);
  return (
    <section id="answers-view" data-screen-body="answers" data-live={!!isLive}
      className="relative flex min-h-0 flex-[1_1_0px] gap-6" aria-labelledby="answers-title">
      <header className="sr-only">
        <h1 id="answers-title">Svar</h1>
        {answers.length ? <p>{`${String(answers.length)} svar`}</p> : null}
      </header>
      {selected && thread ? (
        <Session key={rowKey(thread)} thread={thread} selected={selected} connected={link.connected}
          checklist={checklist} expanded={expanded} speaking={speaking}
          onTurn={answer => {
            choose(answer, page?.presented);
            if (expanded) useNav.getState().expandAnswer(answerKey(answer));
          }}
          failed={phase === 'error' && selected === newest}
          note={state ? <Notice compact level={link.connected ? 'fejl' : 'info'} title={state.title} /> : null}
          onOpen={screen => { push(screen); }} />
      ) : threads.length ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {state ? <Notice compact level={link.connected ? 'fejl' : 'info'} title={state.title} /> : null}
          <AnswerHistory threads={threads} scrollTop={offset}
            onScrollTop={value => { scroll.current = value; }} building={building}
            onOpen={id => {
              const found = threadOf(threads, id);
              if (found) choose(found.main);
            }} />
        </div>
      ) : (
        <SvarCard className="h-[458px] w-full bg-pv-surface" icon="answer" kind="Tidligere svar" time=""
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
