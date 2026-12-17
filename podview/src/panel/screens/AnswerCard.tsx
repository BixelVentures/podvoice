// Svar: one answer card (A-SvarKort), read-only towards the house. The content is admitted again here
// (lib/answers/content.ts), so the card draws only the closed shape of its family, each on the kit's own media
// (src/ui/Svar.tsx): facts, result, picture, timeline, diagram and points, choices, comparison, chart, steps,
// checklist and the text answer. Follow-ups of the same voice session stand in the same card, the newest on top.
// The card root carries the answer's identity (data-answer-card, data-answer-id, data-answer-family,
// data-answer-state). »Kilder« folds the sources out; »Se vejret« and »Åbn afspiller« open their screens. The steps
// and the checklist are stepped and ticked on the card itself; nothing on the card sends anything to the house.
import {useState} from 'react';
import type {ComponentProps, ReactNode} from 'react';
import {admit, AnswerArt, ART_HEADER, artFor, TOPICS} from './AnswerArt';
import type {Source, TypedContent, VisualContent} from '../../lib/answers/content';
import {weatherFacts} from '../../lib/answers/weather-display';
import type {Answer} from '../../screens/answers/types';
import {CoverPlaceholder, cx, Notice, SvarAction, SvarCard, SvarChart, SvarChecklist, SvarChoices, SvarComparison,
  SvarFacts, SvarHome, SvarImage, ScrollArea, SvarMedia, SvarNodes, SvarScore, SvarSteps, SvarTimeline} from '../../ui';
import {svarClock, svarGlyph, svarHomeDomain, svarKind, svarTitle, svarTone} from './svar-model';
import type {HomeDomain} from './svar-model';

// The home card's disc in its domain's widget colour (as the kit's gallery shows it).
const HOME_DISC: Record<HomeDomain, string> = {
  light: 'bg-[#F6C94E]', robot: 'bg-pv-robot', climate: 'bg-pv-weather', timer: 'bg-pv-answer', device: 'bg-pv-answer'};

// A saved answer never fetches a picture again, except the app's own illustration; a picture that fails keeps its
// caption and credit and says so.
function Picture({picture, historical}: {picture: NonNullable<VisualContent['image']>; historical: boolean}) {
  const [failed, setFailed] = useState(false);
  const shown = !historical || picture.url === 'assets/bicycle-drivetrain-illustration.webp';
  return (
    <>
      {shown && (
        <img src={picture.url} alt={picture.alt} decoding="async" referrerPolicy="no-referrer" width={1000}
          height={600} hidden={failed} onError={() => {
            setFailed(true);
          }} onLoad={event => {
            if (event.currentTarget.naturalWidth > 0) setFailed(false);
          }} />
      )}
      {/* An album's cover is never empty: the kit's CoverPlaceholder stands in its place, the reason for the eye
          of assistive technology. */}
      {picture.kind === 'album_cover' && !(shown && !failed) ? <CoverPlaceholder size={88} /> : null}
      <p className={cx('flex size-full items-center p-6 text-[17px] leading-6 text-pv-ink-2',
        picture.kind === 'album_cover' && 'sr-only')} hidden={shown && !failed}>
        {shown ? 'Billedet kunne ikke indlæses.' : 'Billedet hentes ikke igen i historikken.'}
      </p>
    </>
  );
}

const pictureKind = (kind: string | undefined) =>
  kind === 'album_cover' ? 'Omslag' : kind === 'illustration' ? 'Illustration' : 'Foto';

// The result's tag on its disc: the team's own name, its first three letters.
const tag = (name: string) => name.replace(/[^\p{L}]/gu, '').slice(0, 3).toLocaleUpperCase('da-DK');

function VisualBody({family, content, answer, compact}: {family: string; content: VisualContent; answer: Answer;
  compact: boolean}) {
  const historical = answer.historical === true;
  const home = svarHomeDomain(answer);
  const fact = content.facts?.[0];
  if (family === 'fact-card' && home && fact) {
    return <SvarHome glyph={svarGlyph(answer)} device={fact.label} state={fact.value} detail={fact.detail}
      disc={HOME_DISC[home]} />;
  }
  if (family === 'fact-card') {
    const facts = weatherFacts({
      live: answer.live === true,
      kind: family,
      presentation: answer.presentation,
      provenance: {kind: answer.provenance?.kind ?? ''},
      receiptId: answer.receiptId,
      ownerReceiptIds: answer.ownerReceiptIds ?? [],
      weatherDisplayFactIds: answer.weatherDisplayFactIds,
      facts: content.facts ?? [],
      sources: content.sources,
    });
    return <SvarFacts facts={facts.map(f => ({id: f.id, label: f.label, value: f.value, detail: f.detail}))} />;
  }
  if (family === 'sourced-image' && content.image) {
    return (
      <SvarImage image={<Picture picture={content.image} historical={historical} />} caption={content.image.caption}
        credit={`${pictureKind(content.image.kind)} · ${content.image.credit}`} />
    );
  }
  if (family === 'simple-diagram') {
    return (
      <SvarNodes nodes={(content.nodes ?? []).map(n => ({id: n.id, label: n.label, detail: n.detail}))}
        {...(content.illustration ? {image: <Picture picture={content.illustration} historical={historical} />}
          : {})} />
    );
  }
  if (family === 'key-points') {
    return <SvarMedia><SvarNodes nodes={(content.points ?? []).map(p => ({id: p.id, label: p.text}))} /></SvarMedia>;
  }
  if (family === 'answer-timeline') {
    const events = content.events ?? [];
    const planned = events.every(event => event.status === 'planned');
    return (
      <SvarMedia>
        {planned ? <p className="mb-4 text-[15px] font-semibold text-pv-ink-3">Planlagt forløb</p> : null}
        <SvarTimeline events={events.map(e => ({id: e.id, label: e.label, detail: e.detail,
          time: planned ? e.time : (
            <>
              {e.time}
              <small className="block font-pv text-[15px] font-normal text-pv-ink-3">
                {e.status === 'planned' ? 'Planlagt' : 'Registreret'}
              </small>
            </>
          )}))} />
      </SvarMedia>
    );
  }
  if (family === 'sport-result' && content.match) {
    const m = content.match;
    const scorers = content.scorers ?? [];
    // Each scorer once with all of their minutes (»Lewandowski 12', 58'«).
    const line = (team: 'home' | 'away') => {
      const names = new Map<string, string[]>();
      for (const r of scorers.filter(s => s.team === team)) {
        names.set(r.name, [...(names.get(r.name) ?? []), ...(r.minute ? [r.minute] : [])]);
      }
      return [...names].map(([name, minutes]) => (minutes.length ? `${name} ${minutes.join(', ')}` : name))
        .join(' · ');
    };
    return (
      <SvarScore compact={compact}
        home={{name: m.home, tag: tag(m.home), score: m.homeScore, scorers: line('home')}}
        away={{name: m.away, tag: tag(m.away), score: m.awayScore, scorers: line('away')}} />
    );
  }
  return null;
}

function TypedBody({family, content, step, checked, onCheck}: {family: string; content: TypedContent; step: number;
  checked: ReadonlySet<string>; onCheck: (id: string) => void}) {
  const items = content.items ?? [];
  if (family === 'choices') {
    return <SvarChoices items={items.map(item => ({id: item.id, title: item.label, detail: item.detail ?? ''}))} />;
  }
  if (family === 'checklist') {
    return (
      <SvarMedia>
        <SvarChecklist items={items.map(item => ({id: item.id, label: item.label, checked: checked.has(item.id)}))}
          onToggle={onCheck} />
      </SvarMedia>
    );
  }
  if (family === 'comparison') {
    return (
      <SvarMedia>
        <SvarComparison columns={content.columns ?? []}
          rows={items.map(row => ({id: row.id, label: row.label, values: row.values ?? []}))} />
      </SvarMedia>
    );
  }
  if (family === 'chart') {
    const unitFor = (value: number) =>
      new Intl.PluralRules('da').select(value) === 'one' ? (content.unitSingular ?? '') : (content.unit ?? '');
    return (
      <SvarMedia>
        <SvarChart unit={content.unit ?? ''} items={items.map(item => {
          const value = item.value ?? 0;
          return {id: item.id, label: item.label, value, text: `${String(value)} ${unitFor(value)}`};
        })} />
      </SvarMedia>
    );
  }
  if (family === 'steps') {
    return <SvarMedia><SvarSteps steps={(content.steps ?? []).map(s => s.text)} index={step} /></SvarMedia>;
  }
  return null;
}

function SourceList({sources}: {sources: readonly Source[]}) {
  return (
    <ScrollArea as="ul" className="mt-4 grid max-h-40 flex-none gap-2" aria-label="Kilder og grundlag">
      {sources.map(source => (
        <li key={source.id} className="text-[15px] leading-5 text-pv-ink-2">
          {'url' in source ? (
            <a className="font-semibold underline underline-offset-4" href={source.url} target="_blank"
              rel="noopener noreferrer">{source.label}</a>
          ) : <span className="font-semibold">{source.label}</span>}
          <span className="text-pv-ink-3">
            {` · ${'url' in source ? source.scope
              : source.scope === 'conversation_answer' ? 'AI-forklaring' : 'Modtaget værktøjsresultat'}`}
          </span>
        </li>
      ))}
    </ScrollArea>
  );
}

// What the card says about its own state, as a K-Notice (the voice's status lives in the Svar key; these are the
// card's own facts: cut off, offline, failed).
function stateNotice(state: string, failed: boolean): ReactNode {
  if (failed) return <Notice compact level="fejl" title="Svaret kom ikke frem" text="Prøv igen." />;
  if (state === 'offline') return <Notice compact level="info" title="Offline" />;
  if (state === 'interrupted') {
    return <Notice compact level="handling" title="Svaret blev afbrudt" />;
  }
  if (state === 'error') {
    return <Notice compact level="fejl" title="Grundlaget kunne ikke opdateres" />;
  }
  return null;
}

export interface AnswerCardProps {
  answer: Answer;
  /** Svar owns ticks across conversation changes. A standalone card keeps its own. */
  checklist?: {checked: ReadonlySet<string> | undefined; save: (next: ReadonlySet<string>) => void};
  /** The later answers of the same session, newest first. */
  followUps?: readonly Answer[];
  connected: boolean;
  /** The voice's last answer did not arrive (the add-on's phase is error) and this is the newest card. */
  failed?: boolean;
  /** »Se vejret« / »Åbn afspiller«. */
  onOpen?: (screen: 'weather' | 'music') => void;
  /** What the screen says about the history (the add-on stopped, the link lost), over the card's own state. */
  note?: ReactNode;
  /** Conversation navigation inside the same card, below the answer. */
  footer?: ReactNode;
  /** It replaces another card on the shown screen: it enters (SvarCard `enter`). */
  enter?: boolean;
  reading?: ComponentProps<typeof SvarCard>['reading'];
  /** Extra classes on the card. */
  className?: string;
}

export function AnswerCard({answer, checklist, followUps = [], connected, failed = false, onOpen, note, enter = false,
  className, reading, footer}: AnswerCardProps) {
  const admitted = admit(answer);
  const art = artFor(answer, admitted);
  const historical = answer.historical === true;
  const state = historical ? 'ready' : connected ? (answer.readStatus ?? answer.status ?? 'ready') : 'offline';
  const [sources, setSources] = useState(false);
  const [step, setStep] = useState(0);
  const [localChecks, setLocalChecks] = useState<ReadonlySet<string>>(() => new Set(
    (admitted?.typed ? admitted.content.items ?? [] : []).filter(item => item.checked).map(item => item.id)));
  const checked = checklist?.checked ?? localChecks;
  const tone = svarTone(answer);
  const {title, question} = svarTitle(answer);
  const header = art ? ART_HEADER[art.kind] : {tone, icon: svarGlyph(answer)};
  const steps = admitted?.typed && answer.kind === 'steps' ? admitted.content.steps ?? [] : [];
  const follow = followUps.map(item => ({id: item.id, question: item.title ?? '', time: svarClock(item.observedAt),
    answer: (item.content?.summary ?? '').trim() || (item.title ?? '')}));
  // The electricity graphic already displays these two measurements. Keep the unmodified breakdown
  // available on request, including in history where external source links stay closed.
  const energy = art?.kind === 'energy';
  const showSources = admitted && !historical && admitted.content.sources.length > 0;
  const sourceLabel = energy ? (sources ? 'Skjul grundlag' : 'Vis grundlag') : (sources ? 'Skjul kilder' : 'Kilder');
  const actions = [
    ...(steps.length > 1 ? [
      <SvarAction key="prev" label="Forrige trin" onPress={() => {
        setStep(at => Math.max(0, at - 1));
      }} />,
      <SvarAction key="next" label="Næste trin" variant="primaer" onPress={() => {
        setStep(at => Math.min(steps.length - 1, at + 1));
      }} />,
    ] : []),
    ...(tone === 'vejr' && onOpen ? [<SvarAction key="weather" label="Se vejret" variant="primaer" onPress={() => {
      onOpen('weather');
    }} />] : []),
    ...(tone === 'musik' && onOpen ? [<SvarAction key="music" label="Åbn afspiller" variant="primaer"
      onPress={() => {
        onOpen('music');
      }} />] : []),
    ...(showSources || energy ? [
      <SvarAction key="sources" label={sourceLabel} expanded={sources} onPress={() => {
        setSources(open => !open);
      }} />,
    ] : []),
  ];
  return (
    <SvarCard {...header} illustrated={!!art}
      kind={art ? TOPICS[art.kind] : svarKind(answer)} time={svarClock(answer.observedAt)}
      title={art && question ? question : title} question={art ? '' : question}
      long={!art && answer.kind === 'concise'} followUps={follow}
      notice={note ?? stateNotice(state, failed)} data-answer-id={answer.id} data-answer-family={answer.kind}
      data-answer-state={state} actions={actions.length ? actions : undefined} enter={enter}
      {...(reading ? {reading} : {})} {...(className ? {className} : {})}>
      {art ? (
        <div className="mb-6 flex flex-col gap-6 last:mb-0">
          {question ? (
            <p className="max-w-[900px] text-xl leading-7 font-medium tracking-[-.01em] text-pv-ink-2 wrap-break-word">
              {title}
            </p>
          ) : null}
          <AnswerArt key={JSON.stringify([answer.id, art])} art={art} />
        </div>
      ) : null}
      {!admitted ? (
        <p className="text-[17px] leading-6 text-pv-ink-2" role="status">Visningen kunne ikke læses.</p>
      ) : energy && !sources ? null : admitted.typed ? (
        <TypedBody family={answer.kind} content={admitted.content} step={step} checked={checked} onCheck={id => {
          const next = new Set(checked);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          if (checklist) checklist.save(next);
          else setLocalChecks(next);
        }} />
      ) : (
        <VisualBody family={answer.kind} content={admitted.content} answer={answer} compact={follow.length > 0} />
      )}
      {sources && showSources ? <SourceList sources={admitted.content.sources} /> : null}
      {footer}
    </SvarCard>
  );
}
