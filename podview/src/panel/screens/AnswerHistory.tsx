import {useLayoutEffect, useRef} from 'react';
import {ScrollArea} from '../../ui';
import {SvarHistoryDay, SvarHistoryRow} from '../../ui/Svar';
import {AnswerThumbnail, answerArtKind, TOPICS} from './AnswerArt';
import {svarClock, svarGlyph, svarKind, svarRowTime, svarThreadTitle, svarTone} from './svar-model';
import type {SvarThread} from './svar-model';

export const LABELS = {
  orbit: 'Månens bane', quantity: 'Mængder', clock: 'Klokken', breakdown: 'Fordeling', bars: 'Sammenlign',
};

interface HistoryProps {
  threads: readonly SvarThread[];
  onOpen: (id: string) => void;
  scrollTop: number;
  onScrollTop: (top: number) => void;
  building: boolean;
}

export function AnswerHistory({threads, onOpen, scrollTop, onScrollTop, building}: HistoryProps) {
  const list = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = scrollTop;
  }, [scrollTop]);
  const now = new Date();
  const days = new Map<string, SvarThread[]>();
  for (const thread of threads) {
    const when = svarRowTime(thread.observedAt, now);
    const day = when.startsWith('I dag') ? 'I dag' : when || 'Uden dato';
    const group = days.get(day);
    if (group) group.push(thread);
    else days.set(day, [thread]);
  }
  return (
    <ScrollArea ref={list} data-answer-list="" role="region" aria-label="Tidligere svar"
      className="min-h-0 flex-1 pb-6" onScroll={event => { onScrollTop(event.currentTarget.scrollTop); }}>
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
    </ScrollArea>
  );
}
