// Local, reversible illustrations. Both history and detail only see the same closed, validated content.
// Never infer a consumption split, portions or a live reading from the question alone.
import {useId, useState} from 'react';
import {useReducedMotion} from 'motion/react';
import {
  isTypedFamily,
  isVisualFamily,
  validateTypedAnswerContent,
  validateVisualContent,
} from '../../lib/answers/content';
import type {TypedContent, VisualContent} from '../../lib/answers/content';
import type {Answer} from '../../screens/answers/types';
import {Button, Stepper} from '../../ui';
import './AnswerArt.css';

type Admitted = {typed: false; content: VisualContent} | {typed: true; content: TypedContent} | null;

export function admit(answer: Answer): Admitted {
  const options = {
    ownerReceiptIds: answer.ownerReceiptIds ?? [],
    allowConversation: answer.provenance?.kind === 'ai_explanation',
  };
  try {
    if (isVisualFamily(answer.kind)) {
      return {typed: false, content: validateVisualContent(answer.kind, answer.content, options)};
    }
    if (isTypedFamily(answer.kind)) {
      return {typed: true, content: validateTypedAnswerContent(answer.kind, answer.content, options)};
    }
  } catch {
    return null;
  }
  return null;
}

type Art =
  | {kind: 'moon'; off: boolean}
  | {kind: 'food'; portions: number; milk: number; butter: number}
  | {kind: 'clock'; time: number}
  | {kind: 'energy'; total: number; car: number};

export const TOPICS = {moon: 'Rummet', energy: 'Hjemmet', food: 'I køkkenet', clock: 'Lær klokken'};
export const ART_HEADER = {
  moon: {tone: 'vejr', icon: 'moon'},
  food: {tone: 'lys', icon: 'recipe'},
  energy: {tone: 'svar', icon: 'bulb'},
  clock: {tone: 'musik', icon: 'clock'},
} as const;

const hours = ['tolv', 'et', 'to', 'tre', 'fire', 'fem', 'seks', 'syv', 'otte', 'ni', 'ti', 'elleve'];
const fmt = (n: number) => n.toLocaleString('da-DK', {maximumFractionDigits: 3});
function clock(text: string): number | null {
  const values = [...text.matchAll(/\b([01]?\d|2[0-3])[.:]([0-5]\d)\b/g)];
  if (values.length > 0) {
    const val = values[0];
    return values.length === 1 && val ? Number(val[1]) * 60 + Number(val[2]) : null;
  }
  const phrases = [
    ...text.matchAll(/\b(kvart over|kvart i|halv) (tolv|et|to|tre|fire|fem|seks|syv|otte|ni|ti|elleve)\b/g),
  ];
  const value = phrases[0];
  if (phrases.length !== 1 || !value) return null;
  const h = hours.indexOf(value[2] ?? '');
  return (h === 0 ? 12 : h) * 60 + (value[1] === 'kvart over' ? 15 : value[1] === 'kvart i' ? -15 : -30);
}
function power(data: Admitted): Art | null {
  if (!data) return null;
  const entries = data.typed
    ? data.content.items?.map((i) => ({label: i.label, kwh: i.value}))
    : data.content.facts?.map((f) => ({
        label: f.label,
        kwh: quantity(/^(\d+(?:[.,]\d+)?)\s*kwh$/i, f.value.trim()),
      }));
  if (entries?.length !== 2 || (data.typed && data.content.unit?.toLowerCase() !== 'kwh')) return null;
  const read = (name: RegExp) => entries.find((row) => name.test(row.label.trim()))?.kwh;
  const car = read(/^(?:el)?bil(?:en)?$|^(?:bilopladning|opladning af (?:el)?bil(?:en)?)$/i);
  const rest = read(/^(?:uden bil(?:en)?|resten af (?:huset|hjemmet)|øvrigt forbrug)$/i);
  const total =
    read(/^(?:i alt|samlet(?: forbrug)?|total(?:t forbrug)?|døgnforbrug)$/i) ??
    (rest !== undefined && car !== undefined ? rest + car : undefined);
  return car !== undefined && total !== undefined && Number.isFinite(total) && total > 0 && car >= 0 && car <= total
    ? {kind: 'energy', car, total}
    : null;
}
function quantity(pattern: RegExp, text: string) {
  const n = pattern.exec(text)?.[1];
  return n ? Number(n.replace(',', '.')) : undefined;
}
export function artFor(answer: Answer, data: Admitted): Art | null {
  if (
    !data ||
    answer.hidden ||
    answer.exampleOnly ||
    answer.provenance?.kind === 'home_result' ||
    answer.provenance?.kind === 'ha_weather' ||
    answer.weatherPresentation?.kind === 'local-weather'
  )
    return null;
  if (answer.kind === 'chart' || answer.kind === 'fact-card') {
    const energy = power(data);
    if (energy) return energy;
  }
  if (!['concise', 'fact-card', 'key-points', 'simple-diagram'].includes(answer.kind)) return null;
  if (!data.typed && data.content.illustration) return null;
  const question = (answer.title ?? '').toLocaleLowerCase('da-DK');
  const body = [
    data.content.summary,
    ...(data.typed
      ? []
      : [
          ...(data.content.facts?.map((f) => f.label + ' ' + f.value) ?? []),
          ...(data.content.nodes?.map((n) => n.label + ' ' + n.detail) ?? []),
          ...(data.content.points?.map((p) => p.text) ?? []),
        ]),
  ]
    .join(' ')
    .toLocaleLowerCase('da-DK');
  const context = question + ' ' + body;
  if (
    /\bmånen(?:s)?\b/.test(context) &&
    /\b(?:tyngdekraft|kredsløb|kredser|bane\b|falder.*(?:jorden|forbi))/.test(body)
  ) {
    return {kind: 'moon', off: /uden (?:jordens )?(?:tyngdekraft|træk)/.test(body)};
  }
  if (/\b(?:klokken|uret|viseren?|minutviseren|timeviseren|kvart over|kvart i)\b/.test(context)) {
    const time = clock(body) ?? (/hvordan ser|vis mig|vis på/.test(question) ? clock(question) : null);
    if (time !== null) return {kind: 'clock', time};
  }
  if (context.includes('fløde') && !/\b(?:ikke|aldrig|undgå)\b/.test(body)) {
    const portions = quantity(/(?:^|\s)(\d{1,2})\s*(?:person(?:er)?|portion(?:er)?)\b/, body);
    const milk =
      quantity(/(?:^|\s)(\d+(?:[.,]\d+)?)\s*ml\s+mælk\b/, body) ??
      100 * (quantity(/(?:^|\s)(\d+(?:[.,]\d+)?)\s*dl\s+mælk\b/, body) ?? 0);
    const butter = quantity(/(?:^|\s)(\d+(?:[.,]\d+)?)\s*(?:g|gram)\s+smør\b/, body);
    if (portions && portions <= 24 && milk > 0 && milk <= 5000 && butter && butter <= 3000) {
      return {kind: 'food', portions, milk, butter};
    }
  }
  return null;
}
export const answerArtKind = (answer: Answer) => artFor(answer, admit(answer))?.kind ?? null;

export function AnswerThumbnail({answer}: {answer: Answer}) {
  const art = artFor(answer, admit(answer));
  if (!art) return null;
  const moon = art.kind === 'moon',
    clock = art.kind === 'clock',
    food = art.kind === 'food';
  return (
    <svg width="100%" height="100%" viewBox="0 0 76 76" aria-hidden="true">
      <rect width="76" height="76" fill={moon ? '#1a2c50' : food ? '#fae6c6' : clock ? '#f7ddcb' : '#d6ecdf'} />
      {moon ? (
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
      ) : food ? (
        <g transform="translate(11 10)">
          <path d="M6 3H25V9L32 19V53H0V19L6 10Z" fill="#fffdf7" />
          <path d="M25 10L32 19V53H24V19L19 10Z" fill="#aac4de" />
          <rect x="5" y="2" width="21" height="7" rx="2" fill="#5683ac" />
          <path d="M0 24H24V46H0Z" fill="#729dc8" />
          <path d="M16 36Q16 42 11 42Q3 41 11 29Z" fill="#fff" />
          <path d="M22 40 33 32 59 35 48 43Z" fill="#fff2a1" />
          <path d="M22 40 48 43 48 56 22 53Z" fill="#ffcb5b" />
          <path d="M48 43 59 35 59 48 48 56Z" fill="#e4a344" />
        </g>
      ) : clock ? (
        <g>
          <circle cx="38" cy="38" r="29" fill="#fffcf4" stroke="#d58657" strokeWidth="4" />
          {Array.from({length: 12}, (_, i) => (
            <circle cx="38" cy="16" r="1.5" transform={'rotate(' + String(i * 30) + ' 38 38)'} key={i} />
          ))}
          <path
            d="M38 24V38"
            transform={'rotate(' + String(art.time * 0.5) + ' 38 38)'}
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
            transform={'rotate(' + String(art.time * 6) + ' 38 38)'}
          />
          <circle cx="38" cy="38" r="3" fill="#f17443" />
        </g>
      ) : (
        <g>
          {[art.total - art.car, art.car].map((n, i) => (
            <rect
              key={i}
              x={16 + i * 25}
              y={62 - (n / art.total) * 50}
              width="19"
              height={(n / art.total) * 50}
              rx="4"
              fill={i ? '#ed965e' : '#307466'}
            />
          ))}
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

function Energy({total, car}: {total: number; car: number}) {
  const [include, setInclude] = useState(true);
  const rest = total - car;
  return (
    <div className="flex h-full flex-col justify-center gap-6 p-8">
      <div className="flex items-center justify-between gap-2">
        <strong aria-live="polite" className="text-[36px] tracking-[-.03em]">
          {fmt(include ? total : rest)} kWh
        </strong>
        <Button variant="primaer" size={44} onPress={() => { setInclude(!include); }}>
          {include ? 'Vis uden bil' : 'Vis med bil'}
        </Button>
      </div>
      <div className="flex h-16 overflow-hidden rounded-xl bg-pv-ink/5" aria-hidden="true">
        <div className="bg-[#208067]" style={{width: String((rest / total) * 100) + '%'}} />
        {include ? <div className="flex-1 bg-[#e68449]" /> : null}
      </div>
      <div className="flex gap-6 text-lg font-semibold">
        <span>
          <span className="mr-2 inline-block size-3 rounded-full bg-[#208067]" />
          Øvrigt · {fmt(rest)} kWh
        </span>
        {include ? (
          <span>
            <span className="mr-2 inline-block size-3 rounded-full bg-[#e68449]" />
            Bil · {fmt(car)} kWh
          </span>
        ) : null}
      </div>
    </div>
  );
}

function Food({portions, milk, butter}: {portions: number; milk: number; butter: number}) {
  const [people, set] = useState(portions);
  return (
    <>
      <svg viewBox="0 0 650 300" aria-hidden="true">
        <ellipse cx="152" cy="244" rx="129" ry="15" fill="#bd7930" opacity=".18" />
        <g transform="translate(78 36) rotate(-5 50 98)">
          <path d="M29 0H107V23L133 60V210H0V60L29 23Z" fill="#fbfcf8" />
          <path d="M29 0H107V23H29ZM0 61H87V210H0Z" fill="#77b9cc" />
          <path d="M87 61L107 23L133 60V210H87Z" fill="#4387a7" />
          <path d="M107 23L133 60H88Z" fill="#daedef" />
          <path d="M94 55L106 32L124 55Z" fill="#a3c6d4" />
          <circle cx="43" cy="113" r="33" fill="#f9faf3" />
          <path d="M43 90Q22 115 31 125A16 16 0 0 0 55 125Q63 115 43 90Z" fill="#3981a4" />
          <path d="M13 163h56M13 173h36M13 183h19" stroke="#dcf3fa" strokeWidth="4" strokeLinecap="round" />
          <path d="M33 8H100M33 14H100" stroke="#bce2ef" strokeWidth="2" />
        </g>
        <path d="M126 233L233 212L286 229L278 245L171 263L124 247Z" fill="#b9a784" />
        <path d="M120 231L226 210L286 227L172 250Z" fill="#fffdf3" />
        <path d="M148 189L233 174L266 187V227L182 242L148 230Z" fill="#f6bd3b" />
        <path d="M148 189L233 174L266 187L182 203Z" fill="#fff19e" />
        <path d="M148 189L182 203V242L148 230Z" fill="#df9429" />
        <path d="M170 185L204 199V238" stroke="#bd7720" opacity=".6" strokeWidth="2" fill="none" />
        <path d="M237 78H267M252 63V93" stroke="#a47440" strokeWidth="5" strokeLinecap="round" />
      </svg>

      <div className="pva-right">
        <div aria-live="polite" className="text-[25px] leading-8 font-bold">
          <div>{fmt((milk * people) / portions)} ml mælk</div>
          <div>{fmt((butter * people) / portions)} g smør</div>
        </div>
        <Stepper
          size={44}
          value={people}
          format={(n) => String(n) + (n === 1 ? ' person' : ' personer')}
          onDecrement={() => { set(people - 1); }}
          onIncrement={() => { set(people + 1); }}
          canDecrement={people > 1}
          canIncrement={people < 24}
          decrementLabel="En person mindre"
          incrementLabel="En person mere"
        />
      </div>
    </>
  );
}

export function AnswerArt({art}: {art: Art}) {
  return (
    <div data-answer-art={art.kind}>
      {art.kind === 'moon' ? (
        <Orbit off={art.off} />
      ) : art.kind === 'energy' ? (
        <Energy {...art} />
      ) : art.kind === 'food' ? (
        <Food {...art} />
      ) : (
        <LearnClock time={art.time} />
      )}
    </div>
  );
}
