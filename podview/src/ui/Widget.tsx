// K-Widget, the kit's one widget (design canvas »PodView Retninger«, K-Widget and W-*): every domain in every state
// has the same anatomy: the head (22-px glyph, the name, a »+N« chip; owner 30 Nov: no chevron), one primary line,
// one context line, the domain's material in the middle, and for Vejr the big temperature and the hours. Sizes
// S 172×220, M 360×220 and L 360×456 (the grid gives the size; `size` sets the type). The primary line is the card's
// one large answer (answer.ts: a number at 40 px, words at about 30; owner, 22 Dec), and the material stands above or
// beside it, never behind it. The domain colour is the surface. Musik L shows suggestions or library rows. The whole
// widget is one press target (React Aria Button).
import {AiTag} from './AiTag';
import {answer, contextWidth, headWidth} from './answer';
import type {Answer} from './answer';
import {pressable, TapButton} from './Button';
import {ArcsMaterial, BulbMaterial, CarMaterial, CloudMaterial} from './DotMaterial';
import type {CarTone} from './DotMaterial';
import {ClockTime} from './ClockTime';
import {MusicArtwork} from './Cover';
import {Fresh} from './Fresh';
import {CheckMaterial, NotesMaterial} from './NotesMaterial';
import {Glyph} from './glyphs';
import {PlayKey} from './PlayKey';
import type {GlyphName} from './glyphs';
import {cx, tv} from './tv';

export type WidgetKind = 'vejr' | 'robot' | 'lys' | 'tesla' | 'musik' | 'radio' | 'opskrift' | 'timer' | 'svar'
  | 'pligter';
export type WidgetSize = 'S' | 'M' | 'L';

export const WIDGET_STATES = {
  vejr: ['sidstkendt', 'frisk', 'ukendt'],
  robot: ['oplader', 'rengoer', 'pause', 'tilbasen', 'fejl', 'ukendt'],
  lys: ['ikkeforbundet', 'taendt', 'slukket', 'ukendt'],
  tesla: ['sidstkendt', 'lader', 'klima', 'laast', 'ikkeforbundet'],
  // forslag (owner decision 25 Nov): while music plays, today's AI pick as the way to Find musik.
  musik: ['tom', 'ikketilg', 'forslag', 'playlister', 'seneste', 'soeg'],
  pligter: ['aktiv', 'tom', 'klar', 'ikketilg'],
  radio: ['vaelg', 'spiller', 'starter', 'ikketilg'],
  opskrift: ['igang', 'katalog', 'tom'],
  timer: ['start', 'startTom', 'koerer', 'pause', 'faerdig'],
  svar: ['seneste', 'tom'],
} as const satisfies Record<WidgetKind, readonly string[]>;

export type WidgetState<K extends WidgetKind = WidgetKind> = (typeof WIDGET_STATES)[K][number];

interface Look {
  /** The material: which, its colour (fill-*), opacity (opacity-*) and motion. */
  material?: 'cloud' | 'arcs' | 'arcsBroken' | 'bulb' | 'car';
  fill?: string;
  opacity?: string;
  animate?: string;
  /** Primary and context line colours (text-*), the big value's and the hours' colour. */
  prim?: string;
  ctx?: string;
  big?: string;
  hour?: string;
  /** The car's tone. */
  car?: CarTone;
  /** A grey foreground (a widget whose source is not there). */
  muted?: boolean;
}

const KIND: Record<WidgetKind, {label: string; glyph: GlyphName; size: WidgetSize; surface: string; base: Look}> = {
  vejr: {label: 'Vejr', glyph: 'cloud', size: 'L', surface: 'bg-pv-weather',
    base: {material: 'cloud', fill: 'fill-pv-weather-dot', ctx: 'text-pv-weather-line', hour: 'text-pv-weather-hour'}},
  robot: {label: 'Robotstøvsuger', glyph: 'robot', size: 'M', surface: 'bg-pv-robot',
    base: {material: 'arcs', fill: 'fill-pv-robot-dot', ctx: 'text-pv-robot-line'}},
  lys: {label: 'Lys', glyph: 'bulb', size: 'S', surface: 'bg-pv-light',
    base: {material: 'bulb', fill: 'fill-pv-light-dot'}},
  tesla: {label: 'Tesla', glyph: 'car', size: 'S', surface: 'bg-pv-tesla', base: {material: 'car'}},
  musik: {label: 'Musik', glyph: 'music', size: 'S', surface: 'bg-pv-entry', base: {}},
  pligter: {label: 'Pligter', glyph: 'check', size: 'S', surface: 'bg-pv-tasks', base: {}},
  radio: {label: 'Radio', glyph: 'radio', size: 'S', surface: 'bg-pv-entry', base: {}},
  opskrift: {label: 'Opskrifter', glyph: 'recipe', size: 'S', surface: 'bg-pv-entry', base: {}},
  timer: {label: 'Timer', glyph: 'timer', size: 'S', surface: 'bg-pv-dark',
    base: {material: 'arcs', fill: 'fill-pv-timer-accent', opacity: 'opacity-40', prim: 'text-pv-on-dark',
      ctx: 'text-pv-on-dark-3'}},
  svar: {label: 'Svar', glyph: 'answer', size: 'S', surface: 'bg-pv-entry', base: {}},
};

// Each state's look (K-Widget's state table): only what differs from the domain's own.
const LOOK: {[K in WidgetKind]: Record<WidgetState<K>, Look>} = {
  vejr: {
    sidstkendt: {},
    frisk: {},
    ukendt: {opacity: 'opacity-20', big: 'text-pv-grey', prim: 'text-pv-ink-3', ctx: 'text-pv-ink-3'},
  },
  robot: {
    oplader: {opacity: 'opacity-55'},
    rengoer: {animate: 'animate-pv-inward'},
    pause: {opacity: 'opacity-70'},
    tilbasen: {animate: 'animate-pv-inward', opacity: 'opacity-80'},
    fejl: {material: 'arcsBroken', fill: 'fill-pv-grey', opacity: 'opacity-45'},
    ukendt: {fill: 'fill-pv-grey', opacity: 'opacity-35', prim: 'text-pv-ink-3', ctx: 'text-pv-ink-3'},
  },
  lys: {
    ikkeforbundet: {prim: 'text-pv-muted', fill: 'fill-pv-light-dot-off', opacity: 'opacity-50'},
    taendt: {prim: 'text-pv-light-on', ctx: 'text-pv-light-on'},
    slukket: {fill: 'fill-pv-light-dot-off', opacity: 'opacity-35'},
    ukendt: {prim: 'text-pv-muted', fill: 'fill-pv-light-dot-off', opacity: 'opacity-30'},
  },
  tesla: {
    sidstkendt: {prim: 'text-pv-tesla-known', car: 'unknown'},
    // Black text everywhere (G7 ruling): the tint and the car carry the live state, never green words.
    lader: {car: 'charging'},
    klima: {car: 'climate'},
    laast: {car: 'parked'},
    ikkeforbundet: {prim: 'text-pv-ink-3', car: 'unknown'},
  },
  musik: {tom: {}, ikketilg: {}, forslag: {}, playlister: {}, seneste: {}, soeg: {}},
  pligter: {aktiv: {}, tom: {}, klar: {}, ikketilg: {prim: 'text-pv-ink-3'}},
  radio: {vaelg: {}, spiller: {}, starter: {}, ikketilg: {muted: true, prim: 'text-pv-grey', ctx: 'text-pv-grey'}},
  opskrift: {igang: {}, katalog: {}, tom: {prim: 'text-pv-ink-3'}},
  timer: {
    start: {},
    startTom: {},
    koerer: {animate: 'animate-pv-inward', opacity: 'opacity-60'},
    pause: {},
    // Done: the words stay on-dark over the full coral cells (never coral on coral); the ring and cells blink.
    faerdig: {animate: 'animate-pv-pulse', opacity: 'opacity-90'},
  },
  svar: {seneste: {}, tom: {prim: 'text-pv-ink-3'}},
};

export function widgetLook<K extends WidgetKind>(kind: K, state: WidgetState<K>): Look {
  return {...KIND[kind].base, ...(LOOK[kind] as Record<string, Look>)[state]};
}

export interface WidgetHour {
  time: string;
  value: string;
  glyph: GlyphName;
}

interface MusicRow {
  uri: string;
  name: string;
  artwork: string | null;
  /** Its start is on its way. */
  busy?: boolean;
  /** Nothing to play it on. */
  disabled?: boolean;
  /** Opens its page. */
  onOpen?: () => void;
  /** Starts it. */
  onPlay?: () => void;
}

export interface WidgetProps<K extends WidgetKind = WidgetKind> {
  kind: K;
  state: WidgetState<K>;
  /** The type size; the grid cell gives the box. Defaults to the domain's slot (Vejr L, Robot M, the rest S). */
  size?: WidgetSize;
  /** `hvid`: a calmer overview, the surface in paper white; the domain is carried by its material and glyph. */
  tone?: 'farve' | 'hvid';
  /** The head's name (defaults to the domain's). */
  label?: string;
  /** More units than the widget shows (»+N«). */
  more?: number;
  prim: string;
  ctx?: string;
  /** Music L: up to three shortcuts at its foot, each its own press; the rest of the widget opens Find musik. */
  musicRows?: readonly MusicRow[];
  /** A coloured dot before the context line (an alert is a dot, never coloured text): a fill-* or bg-* class. */
  alert?: 'warning' | 'error';
  /** Vejr: the big temperature and the five hours. */
  big?: string;
  hours?: WidgetHour[];
  /** Tesla: the battery level (0–1) the car's body is filled to. */
  level?: number;
  /** Recipe progress: one segment per step (done, current, ahead). */
  steps?: {total: number; current: number};
  /** The 64-px picture at right 20 / top 66: a cover or a logo, an icon tile, or Timer's ring (0–1 done). */
  cover?: string | null;
  logo?: string | null;
  tile?: GlyphName;
  ring?: number;
  /** The most lines the primary line may take: 3 lets it wrap (Musik's AI pick, titles up to 48 characters) at 16/20
   *  in the space the context line leaves (it is left out). Never an ellipsis. 2 (opt-in): two lines at the siblings'
   *  size with the context line kept; a longer title ends in an ellipsis. */
  primLines?: 1 | 2 | 3;
  /** Opt-in (Musik's AI pick while music plays, the owner 6 Dec: »som søskende«): the kit's AI tag after the context
   *  line, which then always stands. Use with primLines 2: the title in at most two lines at the siblings' size. */
  ctxAi?: boolean;
  /** Opt-in (only Radio uses it): 2 lets the context line wrap to a second line, balanced, so a list such as the
   *  station marks »P1 P3 P4 P6 P8« or a long speaker name stands whole. The default stays one line. */
  ctxLines?: 1 | 2;
  /** K-Fresh's words for data over 30 minutes old (»Opdateret 15.48«): a badge in the head, never inline text. */
  fresh?: string | null;
  /** A direct action beside the primary line (Robot's »Pause«/»Fortsæt«): its own press, never the widget's. */
  action?: {label: string; onPress: () => void};
  /** The screen the widget opens (data-opens, prewarm), its id and its accessible name's extra words. */
  opens?: string;
  id?: string;
  description?: string;
  onPress?: () => void;
  className?: string;
}

const surface = tv({
  base: [
    pressable,
    'relative flex size-full min-w-0 flex-col overflow-hidden rounded-pv-widget p-5 text-left font-pv shadow-pv-edge',
    'group-data-[link=offline]/host:opacity-55',
  ],
});

const TILE: Partial<Record<WidgetKind, string>> = {
  radio: 'bg-pv-radio',
  opskrift: 'bg-pv-recipe',
  musik: 'bg-pv-music',
};

// A picture already decoded when it is mounted (cached) fires no load event: it is marked at once.
export function markLoaded(image: HTMLImageElement | null) {
  if (image?.complete && image.naturalWidth > 0) image.dataset.loaded = '';
}

function Picture({kind, state, cover, logo, tile, ring}: Pick<WidgetProps, 'kind' | 'state' | 'cover' | 'logo' |
  'tile' | 'ring'>) {
  if (ring !== undefined) {
    const length = 2 * Math.PI * 26;
    return (
      <svg className="absolute top-[62px] right-5" width={52} height={52} viewBox="0 0 64 64" aria-hidden="true">
        <circle cx={32} cy={32} r={26} fill="none" className="stroke-pv-timer-track" strokeWidth={7} />
        <circle cx={32} cy={32} r={26} fill="none" strokeWidth={7} strokeLinecap="round" transform="rotate(-90 32 32)"
          className={cx('stroke-pv-timer-accent', state === 'faerdig' && 'animate-pv-pulse motion-reduce:animate-none')}
          strokeDasharray={`${(length * Math.max(0, Math.min(1, ring))).toFixed(1)} ${length.toFixed(1)}`} />
      </svg>
    );
  }
  // Above the large answer; Musik keeps its 64.
  const box = kind === 'musik' ? 'absolute top-[66px] right-5 size-16' : 'absolute top-[58px] right-5 size-12';
  if (cover) {
    // The kit's lift only once the picture is there: a cover still loading (or one that fails) lies flat.
    return <img className={cx(box, 'rounded-xl object-cover data-[loaded]:shadow-pv-lift')}
      src={cover} alt="" decoding="async" draggable={false} ref={markLoaded} onLoad={event => {
        event.currentTarget.dataset.loaded = '';
      }} />;
  }
  if (logo) {
    return <img className={cx(box, 'rounded-xl')} src={logo} alt="" draggable={false} />;
  }
  if (tile) {
    const muted = (kind === 'radio' && state === 'ikketilg') || (kind === 'opskrift' && state === 'tom');
    return (
      <span className={cx(box, 'grid place-items-center rounded-xl text-pv-ink',
        muted ? 'bg-pv-placeholder opacity-60' : TILE[kind] ?? 'bg-pv-music')} aria-hidden="true">
        <Glyph name={tile} size={kind === 'musik' ? 30 : 24} stroke={1.7} />
      </span>
    );
  }
  return null;
}

function MusicHead({prim, ctx, empty}: {prim: string; ctx: string; empty: boolean}) {
  return (
    <>
      {/* 156 wide: the words end where the note's dots begin; »Til torsdag eftermiddag« takes two lines. */}
      <span className="relative mt-9 flex w-[156px] flex-col">
        <span className="whitespace-nowrap text-[31px] leading-[34px] font-extrabold tracking-[-.035em]" data-widget-prim="">
          {prim}
        </span>
        <span className="mt-1 line-clamp-2 text-base font-medium text-pv-music-meta" data-widget-ctx="">{ctx}</span>
      </span>
      {empty ? <span className="relative mt-auto border-t border-pv-ink/10 pt-4 text-[17px] font-semibold">
        Søg i musik
      </span> : null}
    </>
  );
}

// The shortcuts lie over the widget's foot: siblings of its press. A row opens its page, its round key starts it.
function MusicShortcuts({rows, opens}: {rows: readonly MusicRow[]; opens: string | undefined}) {
  return (
    <div className="pointer-events-none z-3 col-start-1 row-start-1 flex flex-col gap-2 self-end p-5">
      {rows.map(row => (
        <div key={row.uri} className="pointer-events-auto relative">
          <TapButton aria-label={`Åbn ${row.name}`} data-opens={opens} {...(row.onOpen ? {onPress: row.onOpen} : {})}
            className={cx(pressable, 'flex h-[72px] w-full items-center gap-3 rounded-[18px] bg-pv-surface pr-[70px]',
              'pl-2.5 text-left text-pv-ink shadow-pv-edge')}>
            <span className="relative size-[52px] shrink-0 overflow-hidden rounded-xl bg-pv-surface-2">
              <MusicArtwork title={row.name} src={row.artwork} />
            </span>
            <span className="line-clamp-2 text-[17px] leading-5 font-bold tracking-[-.018em] break-words">
              {row.name}
            </span>
          </TapButton>
          <PlayKey name={row.name} size={48} busy={row.busy} isDisabled={row.disabled} data-widget-action=""
            onPress={() => { row.onPlay?.(); }} className="absolute top-3 right-2.5" />
        </div>
      ))}
    </div>
  );
}

export function Widget<K extends WidgetKind>(props: WidgetProps<K>) {
  const {kind, state, tone = 'farve', more = 0, prim, ctx = '', alert, big, hours, level = 0, steps, opens, id,
    description, onPress, className, action, fresh, primLines = 1, ctxLines = 1, ctxAi = false} = props;
  const wrap = primLines === 3;
  const two = primLines === 2;
  const meta = KIND[kind];
  const look = widgetLook(kind, state);
  const size = props.size ?? meta.size;
  const small = size === 'S';
  const label = props.label ?? meta.label;
  const white = tone === 'hvid' && kind !== 'timer';
  const unit = kind === 'robot' ? ['robot', 'robotter'] : kind === 'lys' ? ['rum', 'rum'] : ['enhed', 'enheder'];
  const moreLabel = more ? `, ${String(more)} ${more === 1 ? (unit[0] ?? '') : (unit[1] ?? '')} mere` : '';
  const rows = kind === 'musik' && size === 'L' ? props.musicRows : undefined;
  const name = [`${label}, ${prim}${moreLabel}`, description, fresh, ...(rows ? [ctx] : [])].filter(Boolean).join(' · ');
  const materialClass = cx(look.fill, look.opacity);
  // The text's width at the foot: the card less its padding, less the direct action's reserved place.
  const room = (small ? 132 : 320) - (action ? headWidth(action.label, 17) + 64 : 0);
  const said = kind === 'musik' ? null : answer(prim, room, small ? 30 : 32);
  const under = contextWidth(ctx) + (alert ? 14 : 0);
  const near = under <= room;
  // Where the words end (from the card's left edge): the material's dots start fading in there.
  const titleEnd = 50 + headWidth(label, small ? 16 : 17);
  // The cloud ends above the answer and its context line, so only the big number stands beside it.
  const foot = look.material === 'cloud' ? 0 : Math.max(said?.width ?? 0, Math.min(under, room));
  const clear = Math.max(titleEnd, 20 + Math.max(foot, big ? headWidth(big, 114) : 0));
  const widget = (
    <TapButton
      {...(id ? {id} : {})}
      className={cx(surface(), white ? 'bg-pv-entry' : rows ? 'bg-pv-music' : meta.surface,
        kind === 'timer' ? 'text-pv-on-dark' : look.muted ? 'text-pv-grey' : 'text-pv-ink', className)}
      aria-label={name}
      data-kind={kind}
      data-state={state}
      {...(kind === 'timer' ? {'data-darkest': ''} : {})}
      data-opens={opens}
      {...(action || rows ? {} : {'data-widget': ''})}
      {...(onPress ? {onPress} : {})}
    >
      {look.material === 'cloud' ? <CloudMaterial className={materialClass} clear={clear} /> : null}
      {look.material === 'arcs' || look.material === 'arcsBroken' ? (
        <ArcsMaterial className={materialClass} broken={look.material === 'arcsBroken'} lifted={small}
          clear={small ? titleEnd : clear}
          {...(look.animate ? {animate: look.animate} : {})} />
      ) : null}
      {look.material === 'bulb' ? <BulbMaterial className={materialClass} /> : null}
      {look.material === 'car' ? <CarMaterial level={level} tone={look.car ?? 'parked'} /> : null}
      {rows ? <NotesMaterial /> : kind === 'pligter' && small ? <CheckMaterial /> :
        <Picture kind={kind} state={state} {...pick(props)} />}
      <span className="relative z-2 flex h-[26px] items-center gap-2">
        <Glyph name={meta.glyph} size={22} stroke={1.7} />
        <span className={cx('min-w-0 truncate font-semibold', small ? 'text-base' : 'text-[17px]',
          more || fresh ? '' : 'flex-1')} data-widget-title="">{label}</span>
        {fresh ? <Fresh text={fresh} solid className="-my-[3px] ml-auto flex-none" /> : null}
        {more ? (
          <b className="ml-auto inline-flex h-[26px] min-w-[26px] flex-none items-center justify-center rounded-pv-pill
            bg-pv-ink/8 px-2 text-[15px] font-bold tabular-nums">{`+${String(more)}`}</b>
        ) : null}
      </span>
      {rows ? <MusicHead prim={prim} ctx={ctx} empty={!rows.length} /> : <>
      {big ? (
        <span className={cx('relative z-2 mt-[22px] text-[120px] leading-[.85] font-medium tracking-[-0.06em]',
          look.big ?? 'text-pv-ink')}>{big}</span>
      ) : null}
      {/* The fixed anatomy (K-Widget): the primary line and its context sit at the foot, over Vejr's hours, so the free
          height stands by the big number, never as a hole under »Højst · lavest« (owner, 29 Nov). */}
      <span className="mt-auto flex flex-col">
        <span className="flex items-end gap-4">
        <span className="relative z-2 flex min-w-0 flex-1 flex-col">
          {said ? <LargeAnswer said={said} text={prim} className={look.prim} /> : <span className={cx(
            'font-extrabold tracking-[-0.015em]', wrap ? 'max-h-[60px] overflow-hidden text-base leading-5 break-words'
              : two ? 'line-clamp-2 text-[17px] leading-5 break-words'
                : cx('h-[26px] truncate leading-[26px]', small ? 'text-lg' : 'text-xl'), look.prim)}
            data-widget-prim={wrap ? 'wrap' : two ? 'two' : ''}>{prim}</span>}
          {steps ? (
            // A recipe in progress (owner, 30 Nov): its steps as a thin bar at the end of the »Trin 2 af 5« line, so
            // nothing is jammed under the tile at S; done steps ink, the current one orange, the rest pale.
            <span className={cx('mt-1 flex h-5 items-center gap-3 text-[15px] leading-5', look.ctx ?? 'text-pv-ink-3')}
              data-widget-ctx="">
              <span className="min-w-0 truncate">{ctx}</span>
              <span className="ml-auto flex w-12 flex-none gap-0.5" role="img"
                aria-label={`Trin ${String(steps.current)} af ${String(steps.total)}`}>
                {Array.from({length: steps.total}, (_, index) => (
                  <i key={index} className={cx('block h-1 min-w-0 flex-1 rounded-full', index + 1 < steps.current
                    ? 'bg-pv-recipe-ink' : index + 1 === steps.current ? 'bg-pv-recipe-now' : 'bg-pv-recipe-ahead')} />
                ))}
              </span>
            </span>
          ) : (
            <span className={ctxLines === 2 && !near
              ? cx('mt-1 line-clamp-2 max-h-10 text-[15px] leading-5 text-balance break-words',
                look.ctx ?? 'text-pv-ink-3')
              : cx('mt-1 truncate', said && near ? 'h-[22px] text-[17px] leading-[22px]' : 'h-5 text-[15px] leading-5',
                look.ctx ?? 'text-pv-ink-3')}
              data-widget-ctx={ctxLines === 2 ? 'wrap' : ''} hidden={wrap}>
              {alert ? (
                <i className={cx('mr-1.5 inline-block size-2 rounded-full align-[1px]',
                  alert === 'error' ? 'bg-pv-danger' : 'bg-pv-alert')} />
              ) : null}
              {ctx}
              {ctxAi ? <AiTag className="ml-2 h-[18px] bg-pv-surface-2 text-[13px] leading-[18px]" /> : null}
            </span>
          )}
        </span>
        {action ? <span className={cx(ACTION, 'invisible')} aria-hidden="true">{action.label}</span> : null}
        </span>
      </span>
      {hours?.length ? (
        <span className="relative z-2 mt-5 grid grid-cols-5 border-t border-pv-ink/8 pt-[18px]">
          {hours.slice(0, 5).map(hour => (
            <span key={hour.time} className="flex flex-col items-center gap-2">
              <span className="text-[15px] text-pv-weather-line">{hour.time}</span>
              <Glyph name={hour.glyph} size={24} stroke={1.6} />
              <span className={cx('text-[19px] font-extrabold', look.hour)}>{hour.value}</span>
            </span>
          ))}
        </span>
      ) : null}
      </>}
    </TapButton>
  );
  // The same frame with and without shortcuts: a press begun while they arrive is not lost.
  if (rows) return (
    <div className="grid size-full" data-widget="">
      <div className="col-start-1 row-start-1 min-h-0 min-w-0">{widget}</div>
      <MusicShortcuts rows={rows} opens={opens} />
    </div>
  );
  if (!action) return widget;
  // The action lies over the reserved place at the bottom right: a sibling of the widget's press, not inside it.
  return (
    <div className="relative grid size-full" data-widget="">
      <div className="col-start-1 row-start-1 min-h-0 min-w-0">{widget}</div>
      <TapButton className={cx(pressable, ACTION, 'z-3 col-start-1 row-start-1 m-5 self-end justify-self-end',
        'data-[pressed]:brightness-[.92]')} data-widget-action="" onPress={action.onPress}>
        {action.label}
      </TapButton>
    </div>
  );
}

// The card's one large answer. The words are the caller's, whole: only their size and lines are chosen here.
function LargeAnswer({said, text, className}: {said: Answer; text: string; className?: string | undefined}) {
  return (
    <span className={cx('font-extrabold tracking-[-0.015em] [word-spacing:.1em]',
      said.lines === 2 ? '-mb-[.12em] line-clamp-2 pb-[.12em] leading-[1.06] text-balance'
        : 'h-10 truncate leading-10', className)}
      style={{fontSize: said.size}} data-widget-prim="">
      {said.parts ? said.parts.map((part, index) => (
        <span key={part.unit}>
          {index ? ' ' : ''}{part.unit ? part.value : <ClockTime time={part.value} />}
          {part.unit ? (
            <span className="font-semibold tracking-normal" style={{fontSize: said.unitSize}}>
              {part.space ? ' ' : ''}{part.unit}
            </span>
          ) : null}
        </span>
      )) : text}
    </span>
  );
}

const ACTION = 'flex h-14 shrink-0 items-center rounded-pv-pill bg-pv-ink px-6 text-[17px] font-semibold ' +
  'text-pv-on-dark';

function pick({cover, logo, tile, ring}: WidgetProps): Pick<WidgetProps, 'cover' | 'logo' | 'tile' | 'ring'> {
  return {
    ...(cover ? {cover} : {}),
    ...(logo ? {logo} : {}),
    ...(tile ? {tile} : {}),
    ...(ring !== undefined ? {ring} : {}),
  };
}

export const WIDGET_KINDS = Object.keys(KIND) as WidgetKind[];
export const widgetLabel = (kind: WidgetKind) => KIND[kind].label;
