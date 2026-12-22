// Svar's passive illustrations and reversible controls only change their own local view.
import {useId, useState} from 'react';
import {useReducedMotion} from 'motion/react';
import type {Interaction} from '../lib/answers/content';
import {Button, pressable, TapToggle} from './Button';
import {Stepper} from './Domain';
import {cx} from './tv';
import './SvarArt.css';

export const TOPICS = {
  orbit: 'Rummet',
  quantity: 'Mængder',
  clock: 'Lær klokken',
  breakdown: 'Del og helhed',
  bars: 'Sammenligning',
};
export const ART_HEADER = {
  orbit: {tone: 'vejr', icon: 'moon'},
  quantity: {tone: 'lys', icon: 'recipe'},
  clock: {tone: 'musik', icon: 'clock'},
  breakdown: {tone: 'svar', icon: 'info'},
  bars: {tone: 'vejr', icon: 'info'},
} as const;

const hours = ['tolv', 'et', 'to', 'tre', 'fire', 'fem', 'seks', 'syv', 'otte', 'ni', 'ti', 'elleve'];
const fmt = (n: number) => n.toLocaleString('da-DK',
  n !== 0 && Math.abs(n) < 0.001 ? {maximumSignificantDigits: 3} : {maximumFractionDigits: 3},
);

// One token per portion, independent of the subject or unit. Scales from one to twenty-four.
function Portions({count}: {count: number}) {
  const columns = Math.ceil(Math.sqrt(count * 1.4));
  const rows = Math.ceil(count / columns);
  const size = Math.min(42, 116 / columns, 80 / rows);
  return (
    <g>
      {Array.from({length: count}, (_, i) => {
        const row = Math.floor(i / columns);
        const width = Math.min(count - row * columns, columns);
        const x = 60 + (i % columns - (width - 1) / 2) * size;
        const y = 40 + (row - (rows - 1) / 2) * size;
        return (
          <g key={i} transform={`translate(${String(x)} ${String(y)}) scale(${String(size / 40)})`}>
            <ellipse cy="12" rx="17" ry="5" fill="#ab661b" opacity=".14" />
            <path d="M-16 -6L0 1 16 -6V8L0 16 -16 8Z" fill="#db7532" />
            <path d="M0 1L16 -6V8L0 16Z" fill="#f3a342" />
            <path d="M-16 -6L0 -14 16 -6 0 2Z" fill="#ffce6f" />
            <path d="M-10 -6L0 -11 8 -7" fill="none" stroke="#ffe0a2" strokeWidth="1.5" />
          </g>
        );
      })}
    </g>
  );
}

export function SvarThumbnail({art}: {art: Interaction}) {
  const colors = {
    orbit: '#1a2c50', clock: '#f7ddcb', quantity: '#fae6c6', bars: '#dceafa', breakdown: '#d6ecdf',
  };
  return (
    <svg width="100%" height="100%" viewBox="0 0 76 76" aria-hidden="true">
      <rect width="76" height="76" fill={colors[art.kind]} />
      {art.kind === 'orbit' ? (
        <>
          <g fill="#ffefbf">
            {[
              [13, 9],
              [39, 17],
              [61, 54],
              [18, 26],
              [63, 10],
              [35, 43],
              [45, 65],
              [8, 43],
            ].map(([x, y]) => (
              <circle key={x} cx={x} cy={y} r={1.2} />
            ))}
          </g>
          <circle cx={15} cy={69} r={31} fill="#82b5df" />
          <path d="M-1 48Q9 38 20 40L28 50 21 55 15 68 4 66Z" fill="#9ad5b9" />
          <circle cx={15} cy={69} r={54} fill="none" stroke="#f8e4ba" strokeDasharray="3 4" />
          <circle cx="53" cy="30" r="13" fill="#ffe5ae" />
          <circle cx="48" cy="28" r="4" fill="#eac787" />
          <circle cx="56" cy="35" r="3" fill="#eac787" />
        </>
      ) : art.kind === 'quantity' ? (
        <g transform="translate(-1 12) scale(.65)">
          <Portions count={art.portions} />
        </g>
      ) : art.kind === 'clock' ? (
        <g>
          <circle cx="38" cy="38" r="29" fill="#fffcf4" stroke="#d58657" strokeWidth="4" />
          {Array.from({length: 12}, (_, i) => (
            <circle cx="38" cy="16" r="1.5" transform={'rotate(' + String(i * 30) + ' 38 38)'} key={i} />
          ))}
          <path
            d="M38 24V38"
            transform={'rotate(' + String(art.hour * 30 + art.minute * 0.5) + ' 38 38)'}
            fill="none"
            stroke="#443329"
            strokeWidth="4"
            strokeLinecap="round"
          />
          <path
            d="M38 20V38"
            stroke="#443329"
            strokeWidth="3"
            strokeLinecap="round"
            transform={'rotate(' + String(art.minute * 6) + ' 38 38)'}
          />
          <circle cx="38" cy="38" r="3" fill="#f17443" />
        </g>
      ) : art.kind === 'breakdown' ? (
        <g transform="rotate(-90 38 38)" fill="none" strokeWidth="14">
          <circle cx="38" cy="38" r="21" stroke="#208067" />
          <circle cx="38" cy="38" r="21" stroke="#e68449" pathLength="1"
            strokeDasharray={String(art.total ? art.part / art.total : 0) + ' 1'} />
        </g>
      ) : (
        <g>
          {art.items.map((row, i) => {
            const width = 54 / art.items.length;
            const max = Math.max(...art.items.map(item => item.value));
            const height = max ? (row.value / max) * 46 : 0;
            return <rect key={i} x={13 + i * width} y={61 - height} width={width - 4} height={height}
              rx="2" fill={i % 2 ? '#f29260' : '#4a75b5'} />;
          })}
          <path d="M10 62h56" stroke="#253958" strokeWidth="2" />
        </g>
      )}
    </svg>
  );
}

const dots = Array.from({length: 156}, (_, i) => (
  <circle
    key={i}
    cx={(i * 343.81 + 19) % 650}
    cy={(i * 83.27 + i * i * 7.7) % 300}
    r={0.35 + (i % 6) / 6}
    fill="#fbf8dc"
    opacity={0.22 + (i % 7) * 0.09}
  />
));
const spark = 'M0 -7 Q.8 -1 6 0Q1 1 0 7Q-1 1 -6 0Q-1 -1 0 -7';
// A newly inserted SMIL animation otherwise starts at SVG time zero, before a delayed user tap.
function beginOrbit(node: (SVGElement & {beginElement?: () => void}) | null) {
  node?.beginElement?.();
}

function Orbit({off}: {off: boolean}) {
  const [gravity, setGravity] = useState(!off);
  const [acted, setActed] = useState(false);
  const id = 'orb' + useId().replace(/[^a-z0-9]/gi, '');
  const paint = (name: string) => 'url(#' + id + name + ')';
  const reduce = useReducedMotion();
  const move = acted && !reduce;
  const path = 'M244 55 A194 104 0 0 1 244 263 A194 104 0 0 1 244 55';
  return (
    <>
      <svg
        viewBox="0 0 650 300"
        role="img"
        aria-label={
          gravity
            ? 'Tyngdekraften bøjer Månens bane omkring Jorden'
            : 'Uden Jordens tyngdekraft fortsætter Månen lige frem'
        }
      >
        <defs>
          <radialGradient id={id + 'earth'} cx=".26" cy=".2" r=".82">
            <stop stopColor="#adeafd" />
            <stop offset=".45" stopColor="#62c2ed" />
            <stop offset="1" stopColor="#3075c3" />
          </radialGradient>
          <radialGradient id={id + 'light'} cx=".32" cy=".24" r=".7">
            <stop offset=".52" stopColor="#173067" stopOpacity="0" />
            <stop offset=".86" stopColor="#0d294c" stopOpacity=".22" />
            <stop offset="1" stopColor="#0a214b" stopOpacity=".6" />
          </radialGradient>
          <radialGradient id={id + 'moon'} cx=".35" cy=".29" r=".82">
            <stop stopColor="#fffce9" />
            <stop offset=".68" stopColor="#eee4ce" />
            <stop offset="1" stopColor="#a4a4b9" />
          </radialGradient>
          <clipPath id={id + 'clip'}>
            <circle r="61" />
          </clipPath>
          <pattern id={id + 'dots'} width="4" height="4" patternUnits="userSpaceOnUse">
            <circle cx="2" cy="2" r=".96" fill="#132a65" opacity=".22" />
          </pattern>
        </defs>
        {dots}
        {[
          [45, 70],
          [127, 258],
          [61, 223],
          [560, 105],
          [604, 181],
          [369, 135],
          [501, 200],
          [403, 26],
          [135, 141],
        ].map(([x, y], i) => (
          <path
            key={i}
            d={spark}
            transform={
              'translate(' + String(x) + ' ' + String(y) + ') scale(' + String(0.52 + (i % 4) * 0.19) + ')'
            }
            fill="#fff3bd"
          />
        ))}
        <path d="M512 159L541 144L570 155L592 124" stroke="#99b7f4" strokeWidth="1" fill="none" opacity=".3" />
        {[
          [512, 159],
          [541, 144],
          [570, 155],
          [592, 124],
        ].map(([x, y]) => (
          <circle key={x} cx={x} cy={y} r="2" fill="#dae5ff" />
        ))}
        <path
          d={path}
          fill="none"
          stroke="#ceebff"
          opacity={gravity ? 0.68 : 0.22}
          strokeWidth="1.7"
          strokeDasharray="4 6"
        />
        <path
          d="M245 55h322m-10 -7l10 7-10 7"
          fill="none"
          stroke="#ffcf89"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={gravity ? '7 7' : undefined}
        />
        <text x="434" y="25" fontWeight="600" fontSize="16" fill="#ffe2ad">
          {gravity ? 'Fart fremad' : 'Lige frem'}
        </text>
        {gravity && (
          <path
            d="M392 92q33 18 42 46m-9 -6 9 6 2 -11"
            fill="none"
            stroke="#dfebff"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        )}
        <g transform="translate(244 159)">
          {[80, 73, 67].map((r) => (
            <circle key={r} r={r} fill="#7edbff" opacity=".055" />
          ))}
          <circle r="62" fill="#c6f7ff" />
          <g clipPath={paint('clip')}>
            <circle r="61" fill={paint('earth')} />
            <path
              fill="#92d7ac"
              d="M-59 -50l29 -13 9 10 18 -4 9 13 -15 5 -3 10 -11 4 -8 15 1 8 8 10 -6 3 -8 -9 -6 -16 -12 -3 -12 -13z
            M-24 8l12 -7 8 6 11 4 -2 9 -9 8 -7 15 -2 12 -5 -5 -1 -16 -6 -10 -4 -9z
            M10 -49l19 -11 30 9 -2 15 -14 5 -7 10 -12 -7 -12 4 3 -9 -5 -4 6 -5z
            M20 -19l15 -4 9 7 11 1 3 12 -7 9 -3 12 -9 10 -5 -2 -1 -13 -10 -5 -8 2 -5 -13z"
            />
            <path
              fill="#d2e99c"
              d="M15 -7l6 -11 13 -3 9 8 8 1 6 9 -18 -3 -10 3z M-50 -43l14 4 9 9 -14 7 -9 -6z
                M-18 17l6 -9 15 4 -8 6 -5 8z"
            />
            <path
              fill="#fff"
              opacity=".8"
              d="M-35 -56q16 12 30 3l12 1 12 -10zm5 111q24 -12 35 -6l29 2 -10 17z
            M-57 -21q4 -10 14 -6 7 -7 18 1l17 3-32 1z M-10 -37q5 -7 13 -3 5 -6 11 -1l12 4z
            M3 19q8 -5 13 -4 6 -6 12 0l11 3z M-6 -6q9 -8 18 -4l13 3z M-58 18q10 -4 17 1l8 3z"
            />
            <circle r="61" fill={paint('dots')} />
            <circle r="61" fill={paint('light')} />
          </g>
        </g>
        <g key={String(gravity)} transform={move ? '' : gravity ? 'translate(244 55)' : 'translate(517 55)'}>
          {move && (
            <animateMotion
              ref={beginOrbit}
              begin="indefinite"
              path={gravity ? path : 'M244 55H517'}
              dur={gravity ? '2.4s' : '1.2s'}
              fill="freeze"
              calcMode="paced"
            />
          )}
          <circle r="29" fill="#f3edc5" opacity=".06" />
          <circle r="21.5" fill={paint('moon')} />
          {[
            [5, 7, 5],
            [-10, 1, 3],
            [6, -10, 3.8],
            [-4, -9, 2],
            [-5, 12, 2],
            [13, -1, 2.6],
          ].map(([x, y, r]) => (
            <circle key={x} cx={x} cy={y} r={r} fill="#aba89e" opacity=".5" />
          ))}
        </g>
      </svg>

      <Button
        variant="lys"
        size={44}
        className="absolute right-5 bottom-5"
        onPress={() => {
          setActed(true);
          setGravity(!gravity);
        }}
      >
        {gravity ? 'Fjern tyngdekraften' : 'Genskab tyngdekraften'}
      </Button>
    </>
  );
}
function LearnClock({time}: {time: number}) {
  const [t, setTime] = useState(time);
  const h = Math.floor(t / 60),
    m = t % 60,
    q = m / 15;
  return (
    <>
      <svg viewBox="0 0 650 300" aria-hidden="true">
        <g transform="translate(155 150)">
          <circle r="132" fill="#ed9764" />
          <circle r="123" fill="#fffaf2" />
          {Array.from({length: 60}, (_, i) => (
            <path
              key={i}
              transform={'rotate(' + String(i * 6) + ')'}
              d={'M0 -114V-' + String(i % 5 ? 111 : 105)}
              stroke={i % 5 ? '#b4b1a7' : '#292526'}
              strokeWidth={i % 5 ? 1.8 : 3.3}
              strokeLinecap="round"
            />
          ))}
          {hours.map((_, i) => (
            <text
              key={i}
              textAnchor="middle"
              x={Math.sin((i * Math.PI) / 6) * 88}
              y={Math.cos((i * Math.PI) / 6) * -88 + 7}
              fontSize="22"
              fontWeight="700"
              fill="#17171a"
            >
              {i || 12}
            </text>
          ))}
          <path
            d="M0 8V-59"
            stroke="#17171a"
            strokeWidth="11"
            strokeLinecap="round"
            transform={'rotate(' + String(t * 0.5) + ')'}
          />
          <path
            d="M0 13V-72"
            stroke="#d55029"
            strokeWidth="6"
            strokeLinecap="round"
            transform={'rotate(' + String(m * 6) + ')'}
          />
          <circle r="9" fill="#17171a" />
          <circle r="3" fill="#fffaf2" />
        </g>
      </svg>

      <div className="pva-right">
        <div aria-live="polite">
          <div className="pva-digits">
            {String(h).padStart(2, '0')}.{String(m).padStart(2, '0')}
          </div>
          {m % 15 === 0 ? (
            <div className="mt-2">
              {['Klokken er ', 'Kvart over ', 'Halv ', 'Kvart i '][q]}
              {hours[(h + (q > 1 ? 1 : 0)) % 12]}
            </div>
          ) : null}
        </div>
        <div className="flex gap-2">
          <Button variant="lys" size={44} onPress={() => { setTime((t + 1425) % 1440); }}>
            −15 min.
          </Button>
          <Button variant="primaer" size={44} onPress={() => { setTime((t + 15) % 1440); }}>
            +15 min.
          </Button>
        </div>
      </div>
    </>
  );
}

function Breakdown({total, part, unit, label}: Extract<Interaction, {kind: 'breakdown'}>) {
  const [include, setInclude] = useState(true);
  const rest = total - part;
  return (
    <div className="flex flex-col justify-center gap-6 p-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <strong aria-live="polite" className="text-[36px] tracking-[-.03em] wrap-anywhere">
          {fmt(include ? total : rest)} {unit}
        </strong>
        <Button variant="primaer" size={44} className="h-auto min-h-11 py-2 whitespace-normal wrap-anywhere"
          onPress={() => { setInclude(!include); }}>
          {include ? 'Vis uden ' : 'Vis med '}{label}
        </Button>
      </div>
      <div className="flex h-16 overflow-hidden rounded-xl bg-pv-ink/5" aria-hidden="true">
        <div className="bg-[#208067]" style={{width: String(total ? (rest / total) * 100 : 0) + '%'}} />
        {include && part > 0 ? <div className="flex-1 bg-[#e68449]" /> : null}
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-lg font-semibold wrap-anywhere">
        <span>
          <span className="mr-2 inline-block size-3 rounded-full bg-[#208067]" />
          Øvrigt · {fmt(rest)} {unit}
        </span>
        {include ? (
          <span>
            <span className="mr-2 inline-block size-3 rounded-full bg-[#e68449]" />
            {label} · {fmt(part)} {unit}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function Quantity({portions, items}: Extract<Interaction, {kind: 'quantity'}>) {
  const [count, setCount] = useState(portions);
  return (
    <div className="pva-quantity grid items-center gap-6 p-6">
      <div className="flex flex-col items-center gap-4">
        <svg viewBox="0 0 120 80" className="w-full max-w-[264px]" aria-hidden="true">
          <Portions count={count} />
        </svg>
        <Stepper
          size={44}
          value={count}
          format={n => 'Antal ' + String(n)}
          onDecrement={() => { setCount(count - 1); }}
          onIncrement={() => { setCount(count + 1); }}
          canDecrement={count > 1}
          canIncrement={count < 24}
          decrementLabel="Sænk antal"
          incrementLabel="Øg antal"
        />
      </div>
      <dl aria-live="polite" aria-atomic="true"
        className="divide-y divide-pv-line text-lg font-semibold wrap-anywhere">
        {items.map(({label, amount, unit}, index) => (
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 py-2" key={index}>
            <dt>{label}</dt>
            <dd className="text-xl font-bold tabular-nums">{fmt(amount * count / portions)} {unit}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Bars({items, unit}: Extract<Interaction, {kind: 'bars'}>) {
  const [selected, setSelected] = useState<number | null>(null);
  const baseline = selected === null ? null : items[selected];
  const max = Math.max(...items.map(item => item.value));
  const id = useId();
  return (
    <div className="flex flex-col gap-2 p-6">
      <p className="mb-2 text-lg leading-6 font-semibold wrap-anywhere" aria-live="polite">
        {baseline ? 'Forskel fra ' + baseline.label : 'Tryk på en række for at sammenligne'} · {unit}
      </p>
      {items.map(({label, value}, index) => {
        const diff = value - (baseline?.value ?? 0);
        const description = id + String(index);
        return (
          <TapToggle key={index} aria-label={label} aria-describedby={description} isSelected={index === selected}
            onChange={on => { setSelected(on ? index : null); }}
            className={cx(pressable, 'pva-bar grid min-h-11 items-center gap-x-4 rounded-xl px-4 py-2',
              'bg-pv-surface text-left text-base font-semibold wrap-anywhere data-[selected]:bg-pv-ink',
              'data-[selected]:text-pv-on-dark')}>
            <span>{label}</span>
            <span aria-hidden="true" className="h-4 overflow-hidden rounded-pv-pill bg-pv-ink/10">
              <span className={cx('block h-full rounded-pv-pill', index === selected ? 'bg-[#f29260]' : 'bg-[#4a75b5]')}
                style={{width: String(max ? value / max * 100 : 0) + '%'}} />
            </span>
            <span className="text-right tabular-nums" id={description}>
              {fmt(value)}<span className="sr-only"> {unit}</span>
              {baseline ? <span> ({diff > 0 ? '+' : ''}{fmt(diff)})</span> : null}
            </span>
          </TapToggle>
        );
      })}
    </div>
  );
}

export function AnswerArt({art}: {art: Interaction}) {
  return (
    <div data-answer-art={art.kind} data-daylight="">
      {art.kind === 'orbit' && <Orbit off={!art.gravity} />}
      {art.kind === 'clock' && <LearnClock time={art.hour * 60 + art.minute} />}
      {art.kind === 'quantity' && <Quantity {...art} />}
      {art.kind === 'breakdown' && <Breakdown {...art} />}
      {art.kind === 'bars' && <Bars {...art} />}
    </div>
  );
}
