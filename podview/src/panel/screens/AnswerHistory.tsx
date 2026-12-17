// Browse only what this room already knows. The query stays on the panel, including while offline.
import {useLayoutEffect, useRef} from 'react';
import type {Interaction} from '../../lib/answers/content';
import {Button, ScrollArea} from '../../ui';
import {SearchBox} from '../../ui/Shelf';
import {SvarHistoryDay, SvarHistoryRow} from '../../ui/Svar';
import type {Answer} from '../../screens/answers/types';
import {admit, AnswerThumbnail, answerArtKind, artFor, TOPICS} from './AnswerArt';
import {svarClock, svarGlyph, svarKind, svarRowTime, svarThreadTitle, svarTone} from './svar-model';
import type {SvarThread} from './svar-model';

export const LABELS = {
  orbit: 'Månens bane', quantity: 'Mængder', clock: 'Klokken', breakdown: 'Fordeling', bars: 'Sammenlign',
};
const SEARCH = 'Søg i tidligere svar';
const normalize = (text: string) => text.normalize().trim().toLocaleLowerCase('da-DK');

// Search the same validated, visible fields as the detail. Never index internal IDs or raw interaction JSON.
function interactionTerms(data: Interaction | null): string[] {
  switch (data?.kind) {
    case 'bars':
      return [data.unit, ...data.items.map(item => item.label)];
    case 'breakdown':
      return [data.label, data.unit];
    case 'quantity':
      return data.items.flatMap(item => [item.label, item.unit]);
    default:
      return [];
  }
}

/** Return the matching turn so detail opens where the requested words actually occur. */
export function matchingAnswer(thread: SvarThread, query: string): Answer | undefined {
  const term = normalize(query);
  if (!term) return thread.main;
  return [thread.main, ...thread.followUps].find(answer => {
    const data = answer.content;
    const interaction = artFor(answer, admit(answer));
    const art = interaction?.kind;
    const rows = [data?.facts, data?.items, data?.events, data?.nodes, data?.steps].flatMap(items => items ?? []);
    const words = [answer.title, data?.summary, data?.image?.caption, data?.illustration?.caption,
      art ? TOPICS[art] : svarKind(answer), art ? LABELS[art] : '', ...interactionTerms(interaction),
      ...rows.flatMap(row => [row.label, row.value, row.text, row.detail, row.time, ...(row.values ?? [])])];
    return normalize(words.filter(word => typeof word === 'string' || typeof word === 'number').join(' '))
      .includes(term);
  });
}

interface HistoryProps {
  threads: readonly SvarThread[];
  query: string;
  onQuery: (query: string) => void;
  onOpen: (id: string) => void;
  scrollTop: number;
  onScrollTop: (top: number) => void;
  building: boolean;
}

export function AnswerHistory({threads, query, onQuery, onOpen, scrollTop, onScrollTop, building}: HistoryProps) {
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = scrollTop;
  }, [scrollTop]);
  const change = (value: string) => {
    if (list.current) list.current.scrollTop = 0;
    onScrollTop(0);
    onQuery(value);
  };
  const clear = () => { change(''); };
  const blur = () => { field.current?.blur(); };
  const now = new Date();
  const days = new Map<string, SvarThread[]>();
  for (const thread of threads) {
    if (!matchingAnswer(thread, query)) continue;
    const when = svarRowTime(thread.observedAt, now);
    const day = when.startsWith('I dag') ? 'I dag' : when || 'Uden dato';
    const group = days.get(day);
    if (group) group.push(thread);
    else days.set(day, [thread]);
  }
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col gap-2">
      <h2 className="sr-only">Tidligere svar</h2>
      <div className="flex shrink-0">
        <SearchBox label={SEARCH} placeholder={SEARCH} value={query} onChange={change} onSubmit={blur} onClear={clear}
          inline={{input: field, active: !!query, enter: () => undefined, leave: query ? clear : blur}} />
      </div>
      <ScrollArea ref={list} data-answer-list="" className="min-h-0 flex-1 pb-6"
        onScroll={event => { onScrollTop(event.currentTarget.scrollTop); }}>
        {building ? <p role="status" className="my-3 text-pv-ink-3">Svarer…</p> : null}
        {[...days].map(([day, rows]) => (
          <SvarHistoryDay key={day} day={day}>
            {rows.map(thread => {
              const {main, id, observedAt} = thread;
              const art = answerArtKind(main);
              return (
                <SvarHistoryRow key={id} id={id} title={svarThreadTitle(thread) || svarKind(main)}
                  topic={art ? TOPICS[art] : svarKind(main)} count={thread.followUps.length + 1}
                  tone={svarTone(main)} icon={svarGlyph(main)} time={observedAt > 0 ? svarClock(observedAt) : ''}
                  illustration={art ? <AnswerThumbnail answer={main} /> : null}
                  onPress={() => { onOpen(id); }} />
              );
            })}
          </SvarHistoryDay>
        ))}
        {!days.size && query.trim() ? (
          <div className="flex flex-col items-center gap-3 pt-[100px]">
            <h2 role="status" className="m-0 text-[23px] font-bold tracking-[-.03em]">Ingen svar fundet</h2>
            <Button variant="lys" size={44} onPress={clear}>Vis alle svar</Button>
          </div>
        ) : null}
      </ScrollArea>
    </div>
  );
}
