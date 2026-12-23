// Tesla (the design canvas's A-Tesla, Tesla-Lader/Klima/Parkeret, Tesla-Handling*; DECISIONS §12; the Tesla redesign
// v2, 2 Dec): the household's Tesla from the PodVoice integration (podvoice.vehicle_panel_state; lib/ha/vehicle.ts).
// The hero (L 458, Robot's L anatomy: the kit's hero rules, v4) is the car as a dot silhouette: the body is the
// battery, filled to the level (amber under 20 %, red under 10 %) and flowing only while it charges; the cabin glows
// orange while the climate heats. Its title is what the car is doing (»Parkeret«), under it the charge and the range,
// or the one notice. Lock and the trunk are used often: the foot is two K-Btn 56 at the right (the trunk's outline key,
// the lock's primary last), each carrying its state in its glyph and its action in its words, and the command's
// feedback; repeated on the sticky line. Then Klima (its switch in the card's head; while it is on the temperature, the
// seats and »Afrim ruder«), and »Seneste hændelser« last (only with events). Every control sends
// podvoice.vehicle_command: the integration keeps the add-on's risk model. Lock and, once the climate is on, the
// reversible, low-risk climate controls go at once (the owner's rulings; −/+ is debounced into one command); unlock
// and the trunk are held until the key is full (the owner, 23 Dec; ui/key-hold.ts): the hold is the confirmation the
// integration asks for. Turning the climate on, a key pressed by VoiceOver or a keyboard, and a car with an earlier
// unresolved request come back as a confirmation the kit's dialog shows (the question, at most one short line, the
// action; the outline fare key when it opens the car) before they are sent once. The car's own HA
// entity is the proof; an answer that never came is said, never resent. A field the car has not reported is »Ukendt«,
// never guessed. Nothing here wakes the car by itself (only the user's own confirmed tap may, as in the Tesla app): the
// screen shows what Tesla Fleet knows on its own polling, with its age (the owner's ruling, 29 Nov: no »Opdater«).
import {useEffect, useId, useRef, useState} from 'react';
import type {MouseEvent} from 'react';
import {NOT_SENT_TEXT, OUTCOME, rejectedText} from '../../lib/ha/outcome';
import {commands as appCommands} from '../../lib/ha/commands';
import {createPortal} from 'react-dom';
import {motion, useReducedMotion} from 'motion/react';
import {useShown} from '../../lib/motion/shown';
import {TRANSITION} from '../../lib/motion/tokens';
import {useStore} from 'zustand';
import {useNow} from '../../lib/hooks/clock';
import {updatedWhen} from '../../lib/format/updated-label';
import {failed} from '../../lib/ha/commands';
import type {Wish} from '../../lib/ha/commands';
import type {HassEntityState} from '../../lib/ha/hass';
import {useLink} from '../../lib/ha/transport';
import {
  CONFIRM_WINDOW_MS, ERROR_TEXTS, heldVehicle, HISTORY_PAGE, isHeldAction, offerVehicle, PENDING_TEXT, SETUP_FAILED,
  UNKNOWN_OUTCOME, useVehicleAlready,
  useVehicleCommands,
  useReadWhileSeen, useVehicleConfirm, useVehicleHistory, vehicleConfirms, vehicleRole, vehicleWishKey,
} from '../../lib/ha/vehicle';
import type {
  HeldAction, PendingConfirmation, VehicleAction, VehicleArgs, VehicleOffer, VehicleRow,
} from '../../lib/ha/vehicle';
import {
  AccessGlyph, Button, cx, Dialog, EventList, Fresh, Glyph, Hero, HeroBig, HeroCar, HeroFooter,
  KEY_HELD, KeyFill, MotionList, MotionRow, NoticeSlot, OptionsCard, RollingText, SectionTitle, Segment,
  segmentSlots, SettingRow, Spinner, StatusHero, Stepper, StickyLine, SwitchKey, useKeyHold,
} from '../../ui';
import type {ActionTone, CarTone, ShownNotice} from '../../ui';
import {useStickyFollow, useStickyHero} from '../sticky';
import {refusalReason} from '../ui';
import {
  CHARGE_STATUS, CLIMATE_NOT_DONE, carState, climateAdmits, CRITICAL_BATTERY_PERCENT, DONE_MS, driving,
  LOW_BATTERY_PERCENT, SEAT_LEVELS,
  SEAT_NAMES, TEMPERATURE_SETTLE_MS, UNLOCK_CONSEQUENCE, UNLOCK_TITLE, climateDone, climateWords, da,
  heroStatus, reachable, reportsNow, useVehicle, useVehicleChoice, vehicleFresh, waiting, wishEntity, wishOutcome,
  wishedAction,
} from './vehicle-tile';
export * from './vehicle-tile';

// With more than one car in HA: a segmented choice of the car shown (nothing extra with one).
export function VehicleChoice({cars, shown}: {cars: VehicleRow[]; shown: string}) {
  if (cars.length < 2) return null;
  return (
    // The Tesla screen's width rule: its longest row is Klima's four seat levels.
    <Segment aria-label="Tesla" value={shown} slots={segmentSlots(cars.length, SEAT_LEVELS.length)}
      options={cars.map(car => ({id: car.deviceId, label: car.name}))}
      onChange={deviceId => {
        useVehicleChoice.setState({deviceId});
      }} />
  );
}

export interface ConfirmContent {
  title: string;
  description: string;
  cancelLabel: string;
  acceptLabel: string;
  acceptVariant: 'primaer' | 'fare';
  acceptDisabled: boolean;
}

// The actions the integration always asks about (vehicle_control.CONFIRM); any other asks only for an earlier
// request the car has not confirmed (requiresOverride).
const ALWAYS_CONFIRMED: ReadonlySet<string> = new Set(['unlock', 'rearTrunkToggle', 'climateOn']);
export const PRIOR_TEXT = 'En tidligere anmodning er endnu ikke bekræftet af bilen.';

// The dialog's words for the integration's confirmation, one rule for all (Proposal v2): the question as the title,
// at most one short line, and the action as the key. The line is unlocking's consequence, closing the trunk's safety,
// or why a usually direct action asks; an offline car without such a line says it may not work. The key is the kit's
// outline warning key (fare, the owner's decision 2 Dec) when the action opens the car to others; else primaer.
export function confirmContent(pending: PendingConfirmation, canSend: boolean, offline = false): ConfirmContent {
  const c = pending.confirmation;
  const args = pending.args;
  const requested =
    c.action === 'temperature'
      ? `${c.label}: ${String(args.temperature).replace('.', ',')} °C`
      : ['driverSeatHeat', 'passengerSeatHeat'].includes(c.action)
        ? `${c.label}: ${SEAT_NAMES[String(args.option)] ?? ''}`
        : c.label;
  const unlocking = c.action === 'unlock';
  const trunk = c.action === 'rearTrunkToggle';
  const opens = unlocking || (trunk && args.direction === 'open');
  const title = unlocking ? UNLOCK_TITLE
    : trunk ? (args.direction === 'open' ? 'Åbn bagagerummet?' : 'Luk bagagerummet?') : `${requested}?`;
  const line = unlocking ? UNLOCK_CONSEQUENCE
    : trunk && args.direction === 'close' ? TRUNK_CLOSE_LINE
      : !ALWAYS_CONFIRMED.has(c.action) && c.requiresOverride ? PRIOR_TEXT : '';
  return {
    title,
    description: line || (offline ? OFFLINE_LINE : ''),
    cancelLabel: 'Annuller',
    acceptLabel: c.label,
    acceptVariant: opens ? 'fare' : 'primaer',
    // The user's explicit confirm may wake an asleep or offline car, or one whose read is old (the integration's
    // admit() checks HA's state again); only a lost link to HA or to the car cannot be reached (reachable).
    acceptDisabled: !canSend,
  };
}

function useFamilyWish(car: VehicleRow, action: VehicleAction) {
  return useStore(appCommands.store, state => state.wishes[vehicleWishKey(car.deviceId, action)]);
}

// The action a family's wish carries while it waits, and a short ✓ once HA shows its effect (Tesla-Handling: the
// confirmed surface pops green for 3 s). Tesla Fleet answers a command only after the car ran it (a refusal is an
// error), so the effect HA then writes is the car's: the ✓ comes at once. It never waits for the car's next report: a
// parked car falls asleep after the command and reports nothing more (the owner, 6 Dec: »Låser op…« never ended). A
// confirmation step (nothing sent yet) ends the wish without an effect.
interface Sent {action: VehicleAction; args: VehicleArgs; seq: number}
const showsOn = (car: VehicleRow, live: Record<string, HassEntityState | null>, was: Sent) => {
  const id = car.entities[vehicleRole(was.action)];
  return vehicleConfirms(was.action, was.args)(id ? (live[id] ?? null) : null);
};
function useFeedback(car: VehicleRow, family: VehicleAction, live: Record<string, HassEntityState | null>) {
  const wish = useFamilyWish(car, family);
  const sending = waiting(wish) ? (wish?.value as Omit<Sent, 'seq'>) : null;
  const seq = wish?.seq ?? 0;
  const last = useRef<Sent | null>(null);
  // The wish that ended with HA showing its effect: ✓ for DONE_MS.
  const [fed, setFed] = useState<Sent | null>(null);
  useEffect(() => {
    if (sending) {
      last.current = {...sending, seq};
      return;
    }
    const was = last.current;
    last.current = null;
    if (!was || wish || !showsOn(car, live, was)) return;
    setFed(was);
  }, [sending, seq, wish, live, car]);
  useEffect(() => {
    if (!fed) return;
    const handle = setTimeout(() => {
      setFed(null);
    }, DONE_MS);
    return () => {
      clearTimeout(handle);
    };
  }, [fed]);
  const done = fed && showsOn(car, live, fed) ? fed : null;
  // A new wish replaces the ✓ at once.
  return {wish, sending, done: wish ? null : done};
}

// ---- The car's two keys (the hero's foot and the sticky line) ----------------------------------------------------
// The hero's foot (the kit's hero rules; the lead, 2 Dec v4c): the two keys at the right (K-Btn 56: the trunk's
// outline key, then the lock's primary, the primary last), and nothing at the left but a drive's reason. The keys
// carry the state: the glyph is the lock or the trunk as the car reports it (the kit's amber alert dot on it when
// open), the words the action, VoiceOver says both (»Bilen er låst. Lås op«). One stable look per key at rest. The
// feedback is in the key, as on the sticky line: while a command is on its way a spinner and
// »Låser op…«, then ✓ and the state the car confirmed for DONE_MS, then the new action. What the car did not do, or an
// outcome nobody knows, is the hero's notice (never resent); the key is live again. Asleep or offline while HA
// reaches the car, the keys are live (a press may wake it); HA cannot reach it, a solid grey key; driving, none. One
// command at a time: the other key waits, unchanged (a press does nothing).
// The glyph's state and the action are read from ONE observation (carKeys): a key never offers what its glyph says
// is done (an open padlock never stands with »Lås op«).
// What opens the car, and the heavy lid both ways, are held (KEY_HOLD_MS); »Lås« is a plain tap.

export const KEY_TEXT = {
  unlock: 'Lås op',
  lock: 'Lås',
  open: 'Åbn bagagerum',
  close: 'Luk bagagerum',
  unlocking: 'Låser op…',
  locking: 'Låser…',
  opening: 'Åbner…',
  closing: 'Lukker…',
  waking: 'Vækker bilen…',
} as const;
export const DRIVING_TEXT = 'Kan ikke betjenes mens bilen kører.';
export const OFFLINE_LINE = 'Bilen er offline, så det lykkes måske ikke.';
export const TRUNK_CLOSE_LINE = 'Sørg for at ingen står ved bilen.';

const LID_NOTICE: ShownNotice = {id: 'lid', level: 'handling', title: TRUNK_CLOSE_LINE};
// The wish is still only the question (nothing sent to the car).
const preparing = (wish: Wish | undefined) => !!(wish?.value as {preparing?: boolean} | undefined)?.preparing;

export interface AccessWords {
  name: string;
  open: string;
  closed: string;
  unknown: string;
  opening: string;
  closing: string;
  // The actions in the hero's key (short: the key's name says what) and on the sticky line (whole).
  offerOpen: string;
  offerClose: string;
  stickyOpen: string;
  stickyClose: string;
  // The car did not do it: the key's short word, and the hero's notice.
  notOpened: string;
  notClosed: string;
  notOpenedNotice: string;
  notClosedNotice: string;
}
export const DOOR_WORDS: AccessWords = {name: 'Døre', open: 'Ulåst', closed: 'Låst', unknown: 'Ukendt',
  opening: KEY_TEXT.unlocking, closing: KEY_TEXT.locking, offerOpen: KEY_TEXT.unlock, offerClose: KEY_TEXT.lock,
  stickyOpen: KEY_TEXT.unlock, stickyClose: KEY_TEXT.lock, notOpened: 'Låste ikke op', notClosed: 'Låste ikke',
  notOpenedNotice: 'Bilen låste ikke op', notClosedNotice: 'Bilen låste ikke'};
export const TRUNK_WORDS: AccessWords = {name: 'Bagagerum', open: 'Åbent', closed: 'Lukket', unknown: 'Ikke meldt',
  opening: KEY_TEXT.opening, closing: KEY_TEXT.closing, offerOpen: 'Åbn', offerClose: 'Luk',
  stickyOpen: KEY_TEXT.open, stickyClose: KEY_TEXT.close, notOpened: 'Åbnede ikke', notClosed: 'Lukkede ikke',
  notOpenedNotice: 'Bagagerummet åbnede ikke', notClosedNotice: 'Bagagerummet lukkede ikke'};
export const CONFIRMED_TEXT = 'Bekræftet af bilen';
export const WAITING_TEXT = 'Venter på bilen';
export const SENDING_TEXT = 'Sender til bilen';
export const ALREADY_TEXT = {open: 'Var allerede åbent', close: 'Var allerede lukket'};

export type CarKeyId = 'door' | 'trunk';
export interface CarKey {
  id: CarKeyId;
  // What a press sends (null: nothing to offer, e.g. a lock HA has not reported, or HA cannot reach the car).
  action: VehicleAction | null;
  args: VehicleArgs;
  name: string;
  // The state as the car reports it, or the action on its way (»Låser op…«).
  value: string;
  // The state as the car reports it (the hero's metric), and whether that is open (its amber dot).
  state: string;
  alert: boolean;
  // The hero key's words: its action (»Lås op«, »Åbn bagagerum«), »Låser op…« on its way, the confirmed state (✓).
  label: string;
  // The quiet line: the step on its way, the car's ✓, what it did not do.
  detail: string;
  // What a press does in the hero (»Lås op«, »Åbn«) and on the sticky line (»Åbn bagagerum«); null: nothing now.
  offer: string | null;
  sticky: string;
  tone: ActionTone;
  // The glyph: the lock or the trunk as it is (or is becoming) now.
  open: boolean;
  keyVariant: 'primaer' | 'kant';
  disabled: boolean;
  // The other key's command is on its way: a press does nothing (one command at a time), but the key looks as it
  // is, so nothing but the running key changes.
  waits: boolean;
  // The ended command the key says »did not« for (its wish), so the red shows once, for DONE_MS.
  failId: string | null;
}

export interface Family {
  wish: Wish | undefined;
  done: {action: VehicleAction; args: VehicleArgs} | null;
  // How the wish ended (wishOutcome).
  outcome?: 'notDone' | 'unknown' | null;
  // The trunk the integration found as wished already (its direction).
  already?: 'open' | 'close' | null;
}

// One key from the observed state (true: open, false: closed, null: unknown) and its family.
function shownKey(car: VehicleRow, family: Family, observed: boolean | null, words: AccessWords) {
  const word = observed === null ? words.unknown : observed ? words.open : words.closed;
  const wished = wishedAction(family.wish);
  const opening = wished.action === 'unlock' || wished.args?.direction === 'open';
  if (waiting(family.wish)) {
    const {waking} = (family.wish?.value as {waking?: boolean} | undefined) ?? {};
    const detail = waking && car.connection?.state !== 'online' ? KEY_TEXT.waking
      : family.wish?.phase === 'sending' ? SENDING_TEXT : WAITING_TEXT;
    return {tone: 'busy' as const, value: opening ? words.opening : words.closing, detail, open: opening,
      busy: true, state: word, alert: observed === true};
  }
  if (family.wish?.phase === 'not_sent') {
    return {tone: 'error' as const, value: word, detail: OUTCOME.not_sent, open: observed === true, busy: false,
      state: word, alert: observed === true};
  }
  if (family.outcome) {
    return {tone: 'error' as const, value: word, open: observed === true, busy: false, state: word,
      alert: observed === true,
      detail: family.outcome === 'unknown' ? OUTCOME.unknown : opening ? words.notOpened : words.notClosed};
  }
  if (family.already) {
    // The integration's fresh read found it as wished: that is its state now.
    const opened = family.already === 'open';
    const now = opened ? words.open : words.closed;
    return {tone: 'done' as const, value: now, detail: ALREADY_TEXT[family.already], open: opened, busy: false,
      done: true, state: now, alert: opened};
  }
  if (family.done) {
    return {tone: 'done' as const, value: word, detail: CONFIRMED_TEXT, open: observed === true, busy: false,
      done: true, state: word, alert: observed === true};
  }
  return {tone: 'calm' as const, value: word, detail: '', open: observed === true, busy: false, state: word,
    alert: observed === true};
}

export function carKeys(car: VehicleRow, connected: boolean, door: Family, trunk: Family): CarKey[] {
  if (driving(car)) return [];
  const live = reachable(car, connected);
  const locked = car.data?.locked;
  const doorShown = shownKey(car, door, locked === undefined ? null : !locked, DOOR_WORDS);
  const keys: CarKey[] = [];
  const lockAction: VehicleAction = locked === true ? 'unlock' : 'lock';
  // A lock state not known (HA restarted while the car slept) still offers »Lås«: locking is safe and idempotent, the
  // one action the owner wants at all times (3 Dec). Unlocking is never offered from unknown (lockAction is 'lock').
  const doorAction = !car.controls.includes(lockAction) || !live ? null : lockAction;
  let trunkShown: ReturnType<typeof shownKey> | null = null;
  if (car.entities.trunk) {
    const state = car.data?.trunk;
    trunkShown = shownKey(car, trunk, state === undefined ? null : state === 'open', TRUNK_WORDS);
  }
  const offer = (shown: ReturnType<typeof shownKey>, action: unknown, opens: boolean, words: AccessWords) =>
    action && shown.tone !== 'busy' && shown.tone !== 'done' ? (opens ? words.offerOpen : words.offerClose) : null;
  keys.push({
    id: 'door',
    action: doorAction,
    args: {},
    name: DOOR_WORDS.name,
    value: doorShown.value,
    detail: doorShown.detail,
    offer: offer(doorShown, doorAction, lockAction === 'unlock', DOOR_WORDS),
    sticky: doorShown.busy ? doorShown.value : lockAction === 'unlock' ? KEY_TEXT.unlock : KEY_TEXT.lock,
    state: doorShown.state,
    alert: doorShown.alert,
    label: doorShown.busy || doorShown.tone === 'done' ? doorShown.value
      : lockAction === 'unlock' ? KEY_TEXT.unlock : KEY_TEXT.lock,
    tone: doorShown.tone,
    open: doorShown.open,
    keyVariant: 'primaer',
    disabled: !doorAction,
    waits: !!trunkShown?.busy,
    failId: doorShown.tone === 'error' && door.wish ? `${door.wish.key}:${String(door.wish.seq)}` : null,
  });
  if (trunkShown) {
    const open = car.data?.trunk === 'open';
    const direction = open ? 'close' : 'open';
    const can = car.controls.includes('rearTrunkToggle') && live;
    keys.push({
      id: 'trunk',
      action: can ? 'rearTrunkToggle' : null,
      args: {direction},
      name: TRUNK_WORDS.name,
      value: trunkShown.value,
      detail: trunkShown.detail,
      offer: offer(trunkShown, can, direction === 'open', TRUNK_WORDS),
      sticky: trunkShown.busy ? trunkShown.value : open ? KEY_TEXT.close : KEY_TEXT.open,
      state: trunkShown.state,
      alert: trunkShown.alert,
      label: trunkShown.busy || trunkShown.tone === 'done' ? trunkShown.value : open ? KEY_TEXT.close : KEY_TEXT.open,
      tone: trunkShown.tone,
      open: trunkShown.open,
      keyVariant: 'kant',
      disabled: !can,
      waits: doorShown.busy,
      failId: trunkShown.tone === 'error' && trunk.wish ? `${trunk.wish.key}:${String(trunk.wish.seq)}` : null,
    });
  }
  return keys;
}

// The hero's status line (the owner, 2 Dec v3): the charge and the range, in the integration's own charge states
// (vehicle_snapshot.py: starting, charging, stopped, complete, disconnected) and the Tesla app's words:
// »Lader · 11 kW · færdig 18.24 · 320 km«, »Tilsluttet · lader ikke · 320 km« (the cable in while the charger does
// not charge), »Opladet · 320 km«, »Ikke tilsluttet · 320 km«.
// A charge state the car has not reported says only the range. No cabin temperature here (the owner: it is the Klima
// card's).
export const CHARGE_LINE: Record<string, string> = {...CHARGE_STATUS, disconnected: 'Ikke tilsluttet'};
export function chargeLine(car: VehicleRow): string {
  const data = car.data ?? {};
  const km = typeof data.rangeKm === 'number' ? `${da(data.rangeKm, 0)} km` : '';
  const status = data.charging?.status;
  const word = status ? (CHARGE_LINE[status] ?? '') : '';
  if (status === 'charging' || status === 'starting') {
    const power = typeof data.charging?.powerKw === 'number' ? `${da(data.charging.powerKw)} kW` : '';
    const ends = typeof data.charging?.endsAt === 'number' ? `færdig ${new Date(data.charging.endsAt * 1000)
      .toLocaleTimeString('da-DK', {hour: '2-digit', minute: '2-digit'})}` : '';
    return [word, power, ends, km].filter(Boolean).join(' · ');
  }
  if (!word) return km ? `${km} rækkevidde` : '';
  return [word, km].filter(Boolean).join(' · ');
}

export const LOW_CLIMATE_TEXT = 'Klimaet tænder måske ikke ved lavt batteri';

// A command on its way to a car that sleeps: waking it takes the time, and that is said at once.
const wakingCar = (car: VehicleRow, wish: Wish | undefined) => waiting(wish) && car.connection?.state !== 'online' &&
  !!(wish?.value as {waking?: boolean} | undefined)?.waking;
const doingNotice = (wish: Wish, title: string): ShownNotice =>
  ({id: `${wish.key}:${String(wish.seq)}:doing`, level: 'info', title});
export const WAKING_CAR = 'Vækker bilen …';
export const TELLING_CAR = 'Sender til bilen …';

// The hero's one notice: a command that ended badly, said whole (the key says it short): what the car did not do, the
// honest unknown, »Ikke sendt«; and »Vækker bilen …« while it does. Otherwise a running command is said by its key.
export function heroNotice({car, connected, live, door, trunk}: {car: VehicleRow; connected: boolean;
  live: Record<string, HassEntityState | null>; door: Wish | undefined; trunk: Wish | undefined}): ShownNotice | null {
  const ended = [door, trunk].filter((wish): wish is Wish => !!wish).sort((a, b) => b.seq - a.seq);
  for (const wish of ended) {
    const id = `${wish.key}:${String(wish.seq)}`;
    if (wakingCar(car, wish)) return doingNotice(wish, WAKING_CAR);
    if (wish.phase === 'not_sent') return {id, level: 'info', title: NOT_SENT_TEXT};
    const outcome = wishOutcome(wish, wishEntity(car, wish, live), car, connected);
    if (!outcome) continue;
    const reason = wish.reason && !['rejected', 'timeout', SETUP_FAILED, PENDING_TEXT].includes(wish.reason)
      ? wish.reason : '';
    if (outcome === 'notDone') {
      const {action, args} = wishedAction(wish);
      const words = action === 'rearTrunkToggle' ? TRUNK_WORDS : DOOR_WORDS;
      const opening = action === 'unlock' || args?.direction === 'open';
      return {id, level: 'fejl', title: opening ? words.notOpenedNotice : words.notClosedNotice,
        ...(reason ? {text: reason} : {})};
    }
    // No answer (the integration's 50 s, or none at all): check the car before a new command.
    return reason ? {id, level: 'fejl', title: UNKNOWN_OUTCOME, text: reason}
      : {id, level: 'fejl', title: PENDING_TEXT};
  }
  return null;
}

// One car key, as K-Btn: 56 in the hero's foot (fixed widths, so a changing word never moves the other key), 44 on
// the sticky line (its status line is plain text, as its key's words). At rest it keeps its one look (the lock the
// dark primary, the trunk the outline). While its own command runs it takes the old Adgang card's tones (the kit's
// ActionRow tokens; the lead, 2 Dec): dark with the spinner and »Låser op…«, green with a ✓ and the state
// the car confirmed for DONE_MS, red with the short word for DONE_MS when it did not happen (the notice says it
// whole); then its resting look again. The other key is untouched. No pulse.
const HERO_KEY_WIDTH: Record<CarKeyId, string> = {door: 'w-[168px]', trunk: 'w-[208px]'};
const KEY_TONE = {
  busy: 'bg-pv-ink text-pv-on-dark shadow-none',
  done: 'bg-pv-ok text-pv-on-danger shadow-none',
  error: 'bg-pv-danger-tint text-pv-notice-error-ink shadow-[inset_0_0_0_2px_var(--color-pv-danger)]',
} as const;

// True for DONE_MS after `id` first shows (null: nothing to show).
function useShownFor(id: string | null, ms: number): boolean {
  const [over, setOver] = useState<string | null>(null);
  useEffect(() => {
    if (id === null) return;
    const timer = setTimeout(() => {
      setOver(id);
    }, ms);
    return () => {
      clearTimeout(timer);
    };
  }, [id, ms]);
  return id !== null && over !== id;
}

// What VoiceOver says first: the state the key's glyph shows (»Bilen er låst«), then the key's words.
const STATE_SAID: Record<string, string> = {Låst: 'Bilen er låst', Ulåst: 'Bilen er ulåst',
  Ukendt: 'Låsen er ukendt', Lukket: 'Bagagerummet er lukket', Åbent: 'Bagagerummet er åbent',
  'Ikke meldt': 'Bagagerummet er ikke meldt'};

// What the car's keys do: a press (»Lås«, VoiceOver, a keyboard), and a hold's three steps. »Lås« is never held:
// locking is safe, and wanted at once.
interface KeyWork {
  // Whose keys they are (a hold never outlives a change of car).
  carId: string;
  press: (key: CarKey) => void;
  // The finger went down: the integration's confirmation is asked for (nothing reaches the car).
  ask: (action: HeldAction, args: VehicleArgs) => Promise<VehicleOffer>;
  // The key is full.
  send: (action: HeldAction, args: VehicleArgs, offer: VehicleOffer) => void;
  // The key under the finger (null: none).
  holding: (id: CarKeyId | null) => void;
}

function CarKeyButton({carKey: key, size, work, quiet}: {carKey: CarKey; size: 56 | 44; work: KeyWork;
  quiet: boolean}) {
  const reduced = useReducedMotion() ?? false;
  const still = key.tone === 'busy' || key.tone === 'done' || key.waits || key.disabled;
  const {action, args} = key;
  const hold = useKeyHold({
    holds: isHeldAction(action),
    what: `${work.carId} ${String(key.action)} ${String(key.args.direction)} ${String(still)}`,
    begin: () => {
      if (still || !isHeldAction(action)) return null;
      let offer: VehicleOffer | null = null;
      void work.ask(action, args).then(answer => {
        offer = answer;
      });
      work.holding(key.id);
      return {
        ready: () => offer !== null,
        full: () => {
          work.holding(null);
          if (offer) work.send(action, args, offer);
        },
        gaveUp: () => {
          work.holding(null);
        },
      };
    },
  });
  const failing = useShownFor(key.failId, DONE_MS);
  const look = key.tone === 'busy' || key.tone === 'done' ? key.tone : hold.held ? 'held'
    : failing && !hold.hint ? 'error' : 'rest';
  const glyph = size === 56 ? 20 : 18;
  const hint = look === 'rest' ? hold.hint : null;
  const words = hint ?? (look === 'error' ? key.detail : size === 56 ? key.label : key.sticky);
  // Nothing in the key is a target of its own: what the finger went down on is there until it lifts.
  const classes = cx('relative [&_*]:pointer-events-none', size === 56 && HERO_KEY_WIDTH[key.id],
    look === 'held' ? KEY_HELD : look !== 'rest' && KEY_TONE[look]);
  const access = <AccessGlyph kind={key.id === 'door' ? 'lock' : 'trunk'} open={key.open} size={glyph} />;
  // A car that is open (unlocked, the trunk open): the kit's amber alert dot on the glyph, at rest.
  const alert = key.alert && !quiet && look === 'rest';
  return (
    <span className="contents" onPointerDownCapture={hold.onPointerDownCapture} onContextMenu={noMenu}>
      <Button variant={key.keyVariant} size={size} disabledLook="solid" className={classes}
        isDisabled={key.disabled || !key.action} data-car-key={key.id} data-tone={key.tone} data-look={look}
        data-label={words} data-state={key.state} data-vehicle-action={key.action ?? undefined}
        aria-label={`${STATE_SAID[key.state] ?? key.state}. ${words}`}
        onPress={({pointerType}) => {
          const assistive = pointerType === 'keyboard' || pointerType === 'virtual';
          if (!assistive && hold.tookPress()) return;
          if (key.tone !== 'busy' && !key.waits) work.press(key);
        }}>
        {look === 'error' || hint ? null : (
          <motion.span key={look === 'done' ? 'done' : 'glyph'} className="relative inline-flex" aria-hidden="true"
            initial={look === 'done' ? {scale: 0.6, opacity: 0} : false} animate={{scale: 1, opacity: 1}}
            transition={reduced ? TRANSITION.reduced : TRANSITION.snappy}>
            {look === 'busy' ? <Spinner size={glyph} />
              : look === 'done' ? <Glyph name="check" size={glyph} stroke={2.6} />
                : access}
            {alert ? (
              <i className="absolute -top-1 -right-1.5 block size-2.5 rounded-full bg-pv-warning" data-alert="" />
            ) : null}
          </motion.span>
        )}
        {/* The glyph is the state, the words the action, both from one observation; in the hero the words roll in
            as the glyph turns, so they never disagree on screen. */}
        {size === 56 ? <RollingText text={words} /> : words}
        {look === 'held' ? <KeyFill fill={hold.fill}>{access}{words}</KeyFill> : null}
      </Button>
    </span>
  );
}
// A finger that rests opens no menu.
const noMenu = (event: MouseEvent) => {
  event.preventDefault();
};
function carKey(key: CarKey, size: 56 | 44, work: KeyWork, quiet = false) {
  return <CarKeyButton key={key.id} carKey={key} size={size} work={work} quiet={quiet} />;
}

// ---- Klima -------------------------------------------------------------------------------------------------------

// The climate card's ending of a wish: the honest unknown, HA's refusal, »Ikke sendt«.
function familyNotice(wish: Wish | undefined): ShownNotice | null {
  if (!wish) return null;
  const id = `${wish.key}:${String(wish.seq)}`;
  if (wish.phase === 'unknown') {
    if (wish.reason === ERROR_TEXTS.low_power_mode_low_soc && wishedAction(wish).action === 'climateOn') {
      return {id, level: 'fejl', title: 'Klimastart er ikke bekræftet', text: wish.reason};
    }
    return {id, level: 'fejl', title: UNKNOWN_OUTCOME, ...(wish.reason && wish.reason !== 'timeout'
      ? {text: wish.reason} : {text: PENDING_TEXT})};
  }
  if (wish.phase === 'rejected') {
    return {id, level: 'fejl', title: rejectedText(refusalReason(wish))};
  }
  if (wish.phase === 'not_sent') return {id, level: 'info', title: NOT_SENT_TEXT};
  return null;
}

// The newest climate choice on its way, when it takes time: a car being woken, or the climate itself turning on or off.
function climateDoing(car: VehicleRow, wishes: (Wish | undefined)[], ended: Wish | undefined): ShownNotice | null {
  const newest = wishes.filter((wish): wish is Wish => waiting(wish)).sort((a, b) => b.seq - a.seq)
    .find(wish => wakingCar(car, wish) || ['climateOn', 'climateOff'].includes(wishedAction(wish).action ?? ''));
  if (!newest || newest.seq < (ended?.seq ?? 0)) return null;
  return doingNotice(newest, wakingCar(car, newest) ? WAKING_CAR : TELLING_CAR);
}

// The climate card's message: what the car did not do (with a low battery, Tesla's likely reason), the honest
// unknown, »Ikke sendt«, or the car's ✓ for DONE_MS.
export function climateNotice({wish, outcome, done, battery}: {wish: Wish | undefined;
  outcome: 'notDone' | 'unknown' | null; done: {action: VehicleAction; args: VehicleArgs} | null;
  battery: number | null}): ShownNotice | null {
  if (wish && outcome === 'notDone') {
    const {action} = wishedAction(wish);
    const words = action ? CLIMATE_NOT_DONE[action] : undefined;
    const reason = wish.reason && !['rejected', 'timeout'].includes(wish.reason) ? wish.reason : '';
    if (words) {
      return {id: `${wish.key}:${String(wish.seq)}`, level: 'fejl',
        title: battery === null ? words : `${words} · batteri ${String(battery)} %`, ...(reason ? {text: reason} : {})};
    }
  }
  const notice = familyNotice(wish);
  if (notice) return notice;
  if (!done) return null;
  return {id: `done:${done.action}`, level: 'ok', title: climateDone(done.action, done.args)};
}

// Klima (the owner, 2 Dec v3: after the hero, before »Seneste hændelser«): the card's head is its title, the state
// under it (»Slukket«; on, »Tændt · kabine 9,5°«: the cabin is said here, not in the hero) and the kit's switch at
// the right (»Tænd« asks first; the knob moves only when the car shows it, pulsing while it is on its way). What
// depends on the climate (the temperature, the seats, defrost) opens under it only while the climate is on
// (MotionRow), never greyed; the stepper is the segments' twin (Stepper 44: as wide and high as »Afrim ruder«'s
// Fra/Til, its value in their words' size). The card's outcome under it (NoticeSlot).
function Climate({car, connected, live}: {car: VehicleRow; connected: boolean;
  live: Record<string, HassEntityState | null>}) {
  const send = useVehicleCommands();
  const climate = car.data?.climate ?? {};
  const power = useFeedback(car, 'climateOn', live);
  const temperature = useFeedback(car, 'temperature', live);
  const driver = useFeedback(car, 'driverSeatHeat', live);
  const passenger = useFeedback(car, 'passengerSeatHeat', live);
  const defrost = useFeedback(car, 'defrostOn', live);
  // The card has one line: the newest press that failed, else the newest the car confirmed.
  const all = [power, temperature, driver, passenger, defrost];
  const wish = all.flatMap(item => failed(item.wish) ? [item.wish] : []).sort((a, b) => b.seq - a.seq)[0];
  const done = all.flatMap(item => item.done ? [item.done] : []).sort((a, b) => b.seq - a.seq)[0] ?? null;
  const can = (action: VehicleAction) => car.controls.includes(action);
  // Only a car that reports now has its climate on (climateWords).
  const on = climate.status === 'heat_cool' && reportsNow(car, connected);
  const enabled = reachable(car, connected);
  // Temperature, seats and defrost show only while the car reports now that the climate is on (the owner, 3 Dec).
  const dependent = climateAdmits(car, connected);
  const range = car.temperatureRange;
  const target = climate.targetTemperatureC;
  const titleId = useId();
  const driverId = useId();
  const passengerId = useId();
  const defrostId = useId();
  const temperatureId = useId();
  // −/+ is reversible and low-risk (the owner's ruling): no confirmation, and a run of taps is one command. Each tap
  // moves the shown target at once (the draft); TEMPERATURE_SETTLE_MS after the last tap the draft is sent once.
  // Leaving the screen sends a waiting draft at once.
  const [draft, setDraft] = useState<number | null>(null);
  const flush = useRef<(() => void) | null>(null);
  const latest = useRef({car, send});
  useEffect(() => {
    latest.current = {car, send};
  });
  useEffect(() => () => {
    flush.current?.();
  }, []);
  useEffect(() => {
    if (draft === null) return;
    const deliver = () => {
      flush.current = null;
      latest.current.send({car: latest.current.car, action: 'temperature', args: {temperature: draft}});
      setDraft(null);
    };
    flush.current = deliver;
    const timer = setTimeout(deliver, TEMPERATURE_SETTLE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [draft]);
  const wished = temperature.sending?.args.temperature ?? target;
  const shownTarget = draft ?? wished;
  const step = (delta: number) => {
    if (typeof shownTarget !== 'number' || !range) return;
    const value = shownTarget + delta * 0.5;
    if (value < range.min || value > range.max) return;
    setDraft(value);
  };
  const battery = car.data?.batteryPercent;
  // The hero's one battery rule (the shown percent under 20, never while it charges).
  const low = batteryWarning(car, connected) !== null && typeof battery === 'number';
  const cabin = typeof climate.temperatureC === 'number' ? `kabine ${da(climate.temperatureC)}°` : '';
  const words = climateWords(car, connected);
  // »Slukket · kabine 9,5°«, »Tændt · kabine 9,5°«: the cabin with the state (the hero does not say it).
  const state = on ? ['Tændt', cabin].filter(Boolean).join(' · ')
    : words === 'Slukket' ? [words, cabin].filter(Boolean).join(' · ') : words;
  const notice = climateDoing(car, all.map(item => item.wish), wish)
    ?? climateNotice({wish, outcome: wishOutcome(wish, wishEntity(car, wish, live), car, connected), done,
      battery: low ? Math.round(battery) : null})
    ?? (low && can('climateOn') && !on ? {id: 'low-battery', level: 'info' as const, title: LOW_CLIMATE_TEXT} : null);
  // The card's width rule: the seats' four levels are its longest row; Fra/Til and the stepper take half of it.
  const slots = segmentSlots(SEAT_LEVELS.length, 2);
  const seats = (['driver', 'passenger'] as const).filter(seat =>
    can(seat === 'driver' ? 'driverSeatHeat' : 'passengerSeatHeat'));
  return (
    <section className="flex min-w-0 flex-col gap-4" aria-labelledby={titleId}>
      <OptionsCard role="group" aria-label="Klimaindstillinger">
        <div className={cx('flex items-center gap-4 py-3.5', dependent && 'border-b border-pv-ink/7')}>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <SectionTitle id={titleId}>Klima</SectionTitle>
            <p className="m-0 text-[15px] text-pv-ink-3" role="status">{state}</p>
          </div>
          {can('climateOn') && climate.status ? (
            <SwitchKey aria-label={on ? 'Sluk klima' : 'Tænd klima'} isSelected={on} isDisabled={!enabled}
              isPending={!!power.sending} data-climate-switch=""
              onChange={next => {
                send({car, action: next ? 'climateOn' : 'climateOff'});
              }} />
          ) : null}
        </div>
        <MotionList>
          {dependent ? (
            <MotionRow key="dependent">
              {can('temperature') && range ? (
                <SettingRow label="Temperatur" labelId={temperatureId}>
                  <Stepper size={44} slots={slots} value={typeof shownTarget === 'number' ? shownTarget : null}
                    format={value => `${da(value)}°`}
                    isPending={draft !== null || !!temperature.sending}
                    decrementLabel="Sænk temperatur" incrementLabel="Hæv temperatur"
                    canDecrement={typeof shownTarget === 'number' && shownTarget - 0.5 >= range.min}
                    canIncrement={typeof shownTarget === 'number' && shownTarget + 0.5 <= range.max}
                    onDecrement={() => {
                      step(-1);
                    }}
                    onIncrement={() => {
                      step(1);
                    }} />
                </SettingRow>
              ) : null}
              {seats.map(seat => {
                const action = seat === 'driver' ? 'driverSeatHeat' : 'passengerSeatHeat';
                const value = seat === 'driver' ? climate.driverSeatHeat : climate.passengerSeatHeat;
                const asked = (seat === 'driver' ? driver : passenger).sending?.args.option;
                const labelId = seat === 'driver' ? driverId : passengerId;
                return (
                  <SettingRow key={seat} label={seat === 'driver' ? 'Førersæde' : 'Passager'} labelId={labelId}>
                    <Segment aria-labelledby={labelId} slots={slots} value={asked ?? value ?? null}
                      isPending={asked !== undefined}
                      options={SEAT_LEVELS.map(level => ({id: level, label: SEAT_NAMES[level] ?? level}))}
                      onChange={level => {
                        send({car, action, args: {option: level}});
                      }} />
                  </SettingRow>
                );
              })}
              {can('defrostOn') ? (
                <SettingRow label="Afrim ruder" labelId={defrostId}>
                  <Segment aria-labelledby={defrostId} slots={slots}
                    isPending={!!defrost.sending}
                    value={defrost.sending ? (defrost.sending.action === 'defrostOn' ? 'on' : 'off')
                      : typeof climate.defrost === 'boolean' ? (climate.defrost ? 'on' : 'off') : null}
                    options={[{id: 'off', label: 'Fra'}, {id: 'on', label: 'Til'}]}
                    onChange={next => {
                      send({car, action: next === 'on' ? 'defrostOn' : 'defrostOff'});
                    }} />
                </SettingRow>
              ) : null}
            </MotionRow>
          ) : null}
        </MotionList>
      </OptionsCard>
      <NoticeSlot compact notice={notice} />
    </section>
  );
}

// ---- The confirmation the integration asks for -------------------------------------------------------------------

function Confirmation({car, connected}: {car: VehicleRow | null; connected: boolean}) {
  const pending = useVehicleConfirm(state => state.pending);
  const send = useVehicleCommands();
  const close = () => {
    useVehicleConfirm.setState({pending: null});
  };
  // The integration's confirmation expires after 15 s: the dialog closes before that, and a new tap asks again.
  useEffect(() => {
    if (!pending) return;
    const left = CONFIRM_WINDOW_MS - (globalThis.performance.now() - pending.receivedAt);
    const timer = setTimeout(() => {
      if (useVehicleConfirm.getState().pending === pending) useVehicleConfirm.setState({pending: null});
    }, Math.max(0, left));
    return () => {
      clearTimeout(timer);
    };
  }, [pending]);
  const shown = pending && pending.deviceId === car?.deviceId ? pending : null;
  const content = shown && car
    ? confirmContent(shown, reachable(car, connected), car.connection?.state === 'offline') : null;
  // Closed, the dialog keeps its last words while it fades out (AnimatePresence holds the leaving element).
  const words = content;
  return (
    <Dialog isOpen={content !== null} title={words?.title ?? ''} description={words?.description ?? ''}
      cancelLabel={words?.cancelLabel ?? 'Annuller'} confirmLabel={words?.acceptLabel ?? ''}
      confirmVariant={words?.acceptVariant ?? 'primaer'} confirmDisabled={words?.acceptDisabled ?? true}
      onCancel={close}
      onConfirm={() => {
        if (!shown || !car) return;
        close();
        send({car, action: shown.action, args: shown.args, confirmation: shown.confirmation});
      }} />
  );
}

// ---- Seneste hændelser -------------------------------------------------------------------------------------------
// Only when there is something to show, at most 3 rows (Proposal v2): the newest recorded changes, no »Vis flere«.

const EVENT_TEXT: Record<string, Record<string, string>> = {
  locked: {locked: 'Låst', unlocked: 'Ulåst'},
  trunk: {open: 'Bagagerum · Åbent', closed: 'Bagagerum · Lukket'},
  climate: {off: 'Klima · Slukket', heat_cool: 'Klima · Varme/køling'},
  charging: CHARGE_STATUS,
};
export const eventText = (field: string, value: string) => EVENT_TEXT[field]?.[value] ?? '';
export const HISTORY_ROWS = 3;

function History({car}: {car: VehicleRow}) {
  const link = useLink();
  const read = useVehicleHistory(car.deviceId, link.generation, HISTORY_PAGE);
  const history = read.data;
  if (history?.status !== 'observed') return null;
  const rows = history.items
    .map(item => ({...item, text: eventText(item.field, item.value)}))
    .filter(item => item.text)
    .slice(0, HISTORY_ROWS)
    .map(item => ({key: `${item.field}-${String(item.at)}`, time: updatedWhen(item.at * 1000), title: item.text}));
  if (!rows.length) return null;
  return (
    <section className="flex flex-col gap-3.5 rounded-pv-widget bg-pv-surface p-6 shadow-pv-edge"
      aria-labelledby="vehicle-history-title">
      <SectionTitle id="vehicle-history-title">Seneste hændelser</SectionTitle>
      <EventList rows={rows} more={false} onMore={noop} />
    </section>
  );
}
const noop = () => undefined;

// ---- The hero ----------------------------------------------------------------------------------------------------

type Look = 'lader' | 'klima' | 'parkeret' | 'ukendt';

// What the hero looks like: unknown (muted, no colour claims) when there is nothing to trust: no values, HA's link or
// HA's link to the car lost, the car »Offline« or »Status ukendt«; the live looks only from a read that is current;
// else parked. An asleep car whose read is hours old keeps its last values in ink (they only fall while it sleeps),
// with the chip's age.
export function carLook(car: VehicleRow, connected: boolean, now: number = Date.now()): Look {
  const data = car.data;
  if (!data || car.status === 'unavailable' || !connected || car.connection?.state === 'unavailable'
    || ['Offline', 'Status ukendt'].includes(carState(car, now))) return 'ukendt';
  if (car.status === 'observed' && car.connection?.state !== 'offline' && data.charging?.status === 'charging') {
    return 'lader';
  }
  if (data.climate?.status === 'heat_cool' && reportsNow(car, connected)) return 'klima';
  return 'parkeret';
}

const TONE: Record<Look, CarTone> = {lader: 'charging', klima: 'climate', parkeret: 'parked', ukendt: 'unknown'};

// The battery as the hero warns of it (the owner, 2 Dec v4), on the shown (rounded) percent: low under 20, critical
// under 10; never while it charges (or starts to), never for an unknown car.
export type BatteryWarning = 'low' | 'critical' | null;
export function batteryWarning(car: VehicleRow, connected: boolean, now: number = Date.now()): BatteryWarning {
  const battery = car.data?.batteryPercent;
  const plug = car.data?.charging?.status;
  if (typeof battery !== 'number' || plug === 'charging' || plug === 'starting') return null;
  if (carLook(car, connected, now) === 'ukendt') return null;
  const shown = Math.round(Math.max(0, Math.min(100, battery)));
  return shown < CRITICAL_BATTERY_PERCENT ? 'critical' : shown < LOW_BATTERY_PERCENT ? 'low' : null;
}

// Its notice in the sub line's place: »Lavt batteri · 26 km · ikke tilsluttet« (handling), »Meget lavt batteri · …«
// (fejl); »… · lader ikke« with the cable in, nothing about the cable when the car has not said.
const PLUG_WORDS: Record<string, string> = {disconnected: 'ikke tilsluttet', stopped: 'lader ikke',
  complete: 'lader ikke'};
export function batteryNotice(car: VehicleRow, connected: boolean, now: number = Date.now()): ShownNotice | null {
  const warning = batteryWarning(car, connected, now);
  if (!warning) return null;
  const data = car.data ?? {};
  const km = typeof data.rangeKm === 'number' ? `${da(data.rangeKm, 0)} km` : '';
  const plug = PLUG_WORDS[data.charging?.status ?? ''] ?? '';
  const title = [warning === 'critical' ? 'Meget lavt batteri' : 'Lavt batteri', km, plug].filter(Boolean)
    .join(' · ');
  return {id: `battery-${warning}`, level: warning === 'critical' ? 'fejl' : 'handling', title};
}

// The hero (A-Robot's L anatomy, the kit's hero rules; the Tesla redesign v4): the eyebrow is the car's model, K-Fresh
// at the right (»Opdateret for 2 timer siden«); the title what the car is doing (carState: »Parkeret«, »Sover«; the
// charge is a status, not the title); under it the charge and the range, or the one notice in its place (a failed
// command beats the battery); the battery in mono on the title's line, 32 from the right (red when critical); the
// car as a silhouette (the kit's scale .92) with at least 40 px of air above the foot's keys and clear of the notice,
// filled to the level (amber when low, red when critical); the foot the two keys (HeroFooter).
// Nothing in it moves while a command runs but the key that runs it; the car answers when the real one has: its lights
// blink (twice unlocked, once locked) and its lid goes up or down.
function Hero458({car, connected, notice, keys, work, blinks, lidOpen, heroRef}: {car: VehicleRow; connected: boolean;
  notice: ShownNotice | null; keys: CarKey[]; work: KeyWork; blinks: 0 | 1 | 2; lidOpen: boolean;
  heroRef: (node: HTMLElement | null) => void}) {
  const now = useNow();
  const data = car.data ?? {};
  const look = carLook(car, connected, now);
  const quiet = look === 'ukendt';
  const warning = batteryWarning(car, connected, now);
  const battery = typeof data.batteryPercent === 'number' ? Math.max(0, Math.min(100, data.batteryPercent)) : null;
  const fresh = vehicleFresh(car, connected, now);
  const tone: CarTone = warning ?? TONE[look];
  return (
    <StatusHero ref={heroRef} variant="robot" size="L" surface={look === 'lader' || look === 'klima' ? 'teslaLive'
      : 'tesla'} aria-label="Bilens status" data-car-tone={tone}
      data-car-level={String(battery === null ? 0 : battery / 100)}
      art={<HeroCar level={battery === null ? 0 : battery / 100} tone={tone} warm={look === 'klima'} clearFoot
        silhouette scale={0.92} blinks={blinks} lidOpen={lidOpen && !quiet} className="bottom-[126px]" />}
      eyebrow={car.modelName ?? car.name}
      corner={fresh ? <Fresh text={fresh} /> : null}
      // Black text everywhere (G7 ruling): the live states are carried by the surface and the car, not green ink.
      title={carState(car, now)} titleTone={quiet ? 'muted' : 'ink'} sub={car.data ? chargeLine(car) : ''}
      notice={notice ?? batteryNotice(car, connected, now)}
      big={battery === null ? null : <HeroBig size="L" value={String(Math.round(battery))}
        tone={quiet ? 'muted' : warning === 'critical' ? 'danger' : 'ink'} />}
      footer={(
        <HeroFooter
          // The keys carry the state (the lead, 2 Dec): only a drive says something at the left.
          lead={driving(car) ? <p className="m-0 flex h-14 items-center text-[17px] text-pv-ink-2">{DRIVING_TEXT}</p>
            : null}
          actions={keys.length ? <>{[...keys].reverse().map(key => carKey(key, 56, work, quiet))}</> : null} />
      )} />
  );
}

function CarView({car, cars, connected, live}: {car: VehicleRow; cars: VehicleRow[]; connected: boolean;
  live: Record<string, HassEntityState | null>}) {
  const send = useVehicleCommands();
  const follow = useStickyFollow();
  const shown = useShown();
  const {heroRef, past, main} = useStickyHero();
  useReadWhileSeen(car, shown && connected, true);
  const now = useNow();
  const door = useFeedback(car, 'lock', live);
  const trunk = useFeedback(car, 'rearTrunkToggle', live);
  const outcome = (wish: Wish | undefined) => wishOutcome(wish, wishEntity(car, wish, live), car, connected);
  const already = useVehicleAlready(state => state.last);
  // »… var allerede åbent« for DONE_MS, then it is gone.
  useEffect(() => {
    if (!already) return;
    const timer = setTimeout(() => {
      if (useVehicleAlready.getState().last === already) useVehicleAlready.setState({last: null});
    }, Math.max(0, DONE_MS - (Date.now() - already.at)));
    return () => {
      clearTimeout(timer);
    };
  }, [already]);
  const alreadyNow = already?.deviceId === car.deviceId && now - already.at < DONE_MS
    ? (already.args.direction === 'close' ? 'close' : 'open') : null;
  const keys = carKeys(car, connected, {...door, outcome: outcome(door.wish)},
    {...trunk, outcome: outcome(trunk.wish), already: alreadyNow});
  const [holding, setHolding] = useState<CarKeyId | null>(null);
  // The lid is heavy: while it is held, and until the car has moved it, the words stand where the eye is.
  const moving = waiting(trunk.wish) && !preparing(trunk.wish);
  const beware = holding === 'trunk' || moving;
  const said = heroNotice({car, connected, live, door: door.wish, trunk: trunk.wish});
  const notice = beware && (holding === 'trunk' || !said) ? LID_NOTICE : said;
  const look = carLook(car, connected, now);
  const open = car.data?.locked === false || car.data?.trunk === 'open';
  // Locking is safe and goes at once; unlocking and the trunk are held, or (VoiceOver, a keyboard) come back as the
  // integration's confirmation.
  const work: KeyWork = {
    carId: car.deviceId,
    press: key => {
      if (key.action) send({car, action: key.action, args: key.args});
    },
    ask: (action, args) => offerVehicle({car, action, args}),
    send: (action, args, offer) => {
      send(heldVehicle({car, action, args, offer}));
    },
    holding: setHolding,
  };
  // The drawn lid is the car's own: it stands as it was until the car has moved it.
  const lidOpen = waiting(trunk.wish) ? wishedAction(trunk.wish).args?.direction === 'close'
    : car.data?.trunk === 'open';
  return (
    <>
      <VehicleChoice cars={cars} shown={car.deviceId} />
      <Hero458 car={car} connected={connected} notice={notice} keys={keys} work={work}
        blinks={door.done ? (door.done.action === 'unlock' ? 2 : 1) : 0} lidOpen={lidOpen} heroRef={heroRef} />
      {car.entities.climate ? <Climate car={car} connected={connected} live={live} /> : null}
      <History key={car.deviceId} car={car} />
      <Confirmation car={car} connected={connected} />
      {main ? createPortal(
        <motion.div style={follow} className="pointer-events-none absolute top-0 left-0 z-[3] w-[736px]">
          <StickyLine isShown={past && shown} surface="tesla" label="Tesla, handlinger" className="pointer-events-auto"
            dot={open ? 'amber' : look === 'ukendt' ? 'grey' : 'ok'} title={heroStatus(car, now)}
            // The keys carry the lock and the trunk here too (v4c): the battery and the hero's charge line.
            sub={beware ? TRUNK_CLOSE_LINE
              : [typeof car.data?.batteryPercent === 'number' ? `${String(Math.round(car.data.batteryPercent))} %` : '',
                car.data ? chargeLine(car) : ''].filter(Boolean).join(' · ')}
            primary={keys.length ? (
              <div className="flex shrink-0 items-center gap-3">
                {[...keys].reverse().map(key => carKey(key, 44, work, look === 'ukendt'))}
              </div>
            ) : null} />
        </motion.div>, main) : null}
    </>
  );
}

export function VehicleScreen() {
  const {link, read, car, cars, live} = useVehicle();
  if (!car) {
    const loading = read.isPending && link.connected;
    return (
      <section id="vehicle-view" className="flex flex-col gap-4 pb-6" aria-labelledby="vehicle-title">
        <h1 id="vehicle-title" className="sr-only">Tesla</h1>
        {loading ? (
          <p className="m-0 px-1 text-[15px] text-pv-ink-3" role="status">afventer svar…</p>
        ) : (
          <Hero tone="tesla" eyebrow="Tesla" title={read.isError ? 'Status ukendt' : 'Ikke forbundet'}
            text={read.isError ? 'Status kunne ikke hentes' : 'Forbind bilen i Home Assistant for at se status her.'} />
        )}
      </section>
    );
  }
  return (
    <section id="vehicle-view" className="flex flex-col gap-8 pb-6" aria-labelledby="vehicle-title"
      data-vehicle-mode="observed">
      <h1 id="vehicle-title" className="sr-only">Tesla</h1>
      <CarView car={car} cars={cars} connected={link.connected} live={live} />
    </section>
  );
}

