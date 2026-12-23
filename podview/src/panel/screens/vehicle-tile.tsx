// Tesla's model and its Hjem tile (VehicleTile, useVehicleWidget): what Hjem and Ro read, apart from the Tesla screen
// (Vehicle.tsx), so the screen's code is its own chunk (panel/screen-chunks.ts).

import {create} from 'zustand';
import {useNow} from '../../lib/hooks/clock';
import {updatedLabel} from '../../lib/format/updated-label';
import type {Wish} from '../../lib/ha/commands';
import type {HassEntityState} from '../../lib/ha/hass';
import {useEntities, useLink} from '../../lib/ha/transport';
import {useShown} from '../../lib/motion/shown';
import {useReadWhileSeen, useVehicleState, vehicleConfirms, vehicleRole} from '../../lib/ha/vehicle';
import type {VehicleAction, VehicleArgs, VehicleData, VehicleRow} from '../../lib/ha/vehicle';
import {freshAgo, freshText, Segment, segmentSlots, Widget} from '../../ui';
import type {WidgetState} from '../../ui';
import {useNav} from '../nav';

export const SEAT_NAMES: Record<string, string> = {off: 'Fra', low: 'Lav', medium: 'Mellem', high: 'Høj'};
export const SEAT_LEVELS = ['off', 'low', 'medium', 'high'] as const;
export const UNLOCK_TITLE = 'Lås bilen op?';
export const UNLOCK_CONSEQUENCE = 'Den låses ikke automatisk igen herfra.';
// A low battery (the owner, 2 Dec v4: one threshold for the hero and Klima) and a critical one, on the shown
// (rounded) percent.
export const LOW_BATTERY_PERCENT = 20;
export const CRITICAL_BATTERY_PERCENT = 10;
export const DONE_MS = 3000;
// What the car did not do (the old Bil screen's vehicleNotDone): only on HA's refusal or a fresh observation that
// contradicts the command. Otherwise the outcome is unknown (UNKNOWN_OUTCOME).
export const CLIMATE_NOT_DONE: Partial<Record<VehicleAction, string>> = {
  climateOn: 'Bilen tændte ikke klimaet',
  climateOff: 'Bilen slukkede ikke klimaet',
  temperature: 'Bilen ændrede ikke temperaturen',
  defrostOn: 'Bilen tændte ikke afrimningen',
  defrostOff: 'Bilen slukkede ikke afrimningen',
  driverSeatHeat: 'Bilen ændrede ikke sædevarmen',
  passengerSeatHeat: 'Bilen ændrede ikke sædevarmen',
};
// The car's confirmation, ✓ for DONE_MS (the old screen's liveVehicleEffects).
export function climateDone(action: VehicleAction, args: VehicleArgs): string {
  switch (action) {
    case 'climateOn':
      return 'Klimaet er tændt.';
    case 'climateOff':
      return 'Klimaet er slukket.';
    case 'temperature':
      return `Måltemperaturen er ${typeof args.temperature === 'number' ? da(args.temperature) : ''} °C.`;
    case 'defrostOn':
      return 'Afrimningen er tændt.';
    case 'defrostOff':
      return 'Afrimningen er slukket.';
    case 'driverSeatHeat':
      return 'Førerens sædevarme er opdateret.';
    case 'passengerSeatHeat':
      return 'Passagerens sædevarme er opdateret.';
    default:
      return '';
  }
}
// How long −/+ waits after the last tap before the temperature is sent (one command for a run of taps).
export const TEMPERATURE_SETTLE_MS = 700;
export function da(value: number, digits = 1) {
  return value.toLocaleString('da-DK', {maximumFractionDigits: digits});
}
export const waiting = (wish: Wish | undefined) => wish?.phase === 'sending' || wish?.phase === 'awaiting';
export const wishedAction = (wish: Wish | undefined) =>
  (wish?.value as {action?: VehicleAction; args?: VehicleArgs} | undefined) ?? {};

// How a family's wish ended: »notDone« on HA's refusal, or when the car, reporting now, showed its entity anew after
// HA answered without the wished effect (a contradicting observation); »unknown« otherwise. Never resent.
export function wishOutcome(wish: Wish | undefined, entity: HassEntityState | null, car: VehicleRow,
  connected: boolean): 'notDone' | 'unknown' | null {
  if (wish?.phase === 'rejected') return 'notDone';
  if (wish?.phase !== 'unknown') return null;
  const {action, args} = wishedAction(wish);
  const seen = entity ? Date.parse(entity.last_updated) : Number.NaN;
  const reported = !!action && !!entity && wish.answeredAt > 0 && Number.isFinite(seen) && seen > wish.answeredAt;
  // The car's report after the answer settles it either way: it shows the wish (the owner, 6 Dec: »Udfald ukendt«
  // stood on a car that had locked) or it does not.
  if (reported && vehicleConfirms(action, args ?? {})(entity)) return null;
  return reported && reportsNow(car, connected) ? 'notDone' : 'unknown';
}

export function wishEntity(car: VehicleRow, wish: Wish | undefined, live: Record<string, HassEntityState | null>) {
  const {action} = wishedAction(wish);
  const id = action ? car.entities[vehicleRole(action)] : undefined;
  return id ? (live[id] ?? null) : null;
}

// The recorded charge changes in the old words (Seneste hændelser).
export const CHARGE_STATUS: Record<string, string> = {
  charging: 'Lader',
  starting: 'Starter opladning',
  stopped: 'Tilsluttet · lader ikke',
  complete: 'Opladet',
};
const DRIVING = new Set(['d', 'r', 'n']);
// The car is driving (a gear while online, when HA has Tesla Fleet's gear): nothing on the screen may act on it.
export const driving = (car: VehicleRow) =>
  car.connection?.state === 'online' && DRIVING.has(car.data?.shiftState ?? '');

// How long an offline car is said as its last known state (with the one »Opdateret« line) before the headline is
// »Offline«, as the Tesla app says it.
export const OFFLINE_AFTER_S = 6 * 3600;

// The headline in the Tesla app's words for what the car IS (the owner's rulings, 29–30 Nov; the Tesla redesign v2,
// 2 Dec): »Kører« (a gear while online), »Lader«, »Tilsluttet« (the cable in, not charging), »Opladet« (the cable in,
// full), »Klima tændt« (reported now), »Sover« (Tesla's own sleep), »Parkeret«. Connectivity is never the headline:
// a car without fresh data keeps its last known state, and the card's one »Opdateret 10.23« line says how old it is.
// Only a car unreachable for OFFLINE_AFTER_S is »Offline«. The lock is the hero foot's fact, never this. Hjem's tile
// says it; the Tesla screen's title is carState (the charge is its status line there).
export function vehicleHeadline(car: VehicleRow, now: number = Date.now()): string {
  const plug = car.data?.charging?.status;
  const state = carState(car, now);
  if (!['Parkeret', 'Sover', 'Klima tændt'].includes(state)) return state;
  if (plug === 'charging' || plug === 'starting') return 'Lader';
  if (plug === 'stopped') return 'Tilsluttet';
  if (plug === 'complete') return 'Opladet';
  return state;
}

// The Tesla screen's title (the owner, 2 Dec: »Parkeret« stays the title; the charge is said under it, in the status
// lines): what the car itself is doing, never the cable. »Status ukendt«, »Offline« (away for OFFLINE_AFTER_S),
// »Kører«, »Klima tændt« (reported now), »Sover«, »Parkeret«.
export function carState(car: VehicleRow, now: number = Date.now()): string {
  const data = car.data;
  if (car.status === 'unavailable' || !data) return 'Status ukendt';
  const state = car.connection?.state;
  if (state === 'offline') {
    const since = awayAt(car, now);
    if (since === null || now / 1000 - since > OFFLINE_AFTER_S) return 'Offline';
  }
  if (driving(car)) return 'Kører';
  if (state === 'online' && car.status === 'observed' && data.climate?.status === 'heat_cool') return 'Klima tændt';
  if (state === 'asleep') return 'Sover';
  return 'Parkeret';
}

// The car reports now: HA is linked, the integration's read is current and the car is online. Otherwise every value
// shown is the last known one, and nothing (the climate above all) reads as live.
export function reportsNow(car: VehicleRow, connected: boolean): boolean {
  return connected && car.status === 'observed' && (car.connection ? car.connection.state === 'online' : true);
}

// Commands can reach the car unless HA's link is lost, the integration cannot read the car, or HA's own link to it is
// down (Tesla Fleet's status sensor unavailable). An asleep or offline car, one HA has not heard from since a restart
// (its entities unknown) or one whose read is old shows its last known values with the one »Opdateret« line, and a
// tap still sends: Tesla Fleet's own services wake the car for that command, as the Tesla app does (the owner's
// rules, 30 Nov). PodView never wakes it otherwise (the owner's ruling, 29 Nov).
export function reachable(car: VehicleRow, connected: boolean): boolean {
  return connected && car.status !== 'unavailable' && car.connection?.state !== 'unavailable';
}

// The climate's dependants (the temperature, the seats, defrost) show only while the car reports now that the
// climate is on (the owner, 3 Dec: hidden until it is turned on). A climate HA has not heard since a restart (its
// entity unknown), one last seen on by a car that does not report now, or one reported off hides them.
export function climateAdmits(car: VehicleRow, connected: boolean): boolean {
  return reachable(car, connected) && car.data?.climate?.status === 'heat_cool' && reportsNow(car, connected);
}

// The card's one age for a car that is away: since it went offline (the integration dates no value later), else the
// newest field it last reported.
export function awayAt(car: VehicleRow, now: number): number | null {
  const since = car.connection?.since;
  return typeof since === 'number' && Number.isFinite(since) && since > 0 ? since : lastReported(car, now);
}

// The climate as the Tesla app says it: »Slukket«, »Tændt · 21 °C«. No time in it (the card's one »Opdateret« line
// says how old the values are). A climate last seen on by a car that does not report now is never said as on (the
// owner, 29 Nov: a stale »Tændt«): »Sidst tændt« (the owner, 3 Dec; after an HA restart the integration's last_known
// fills it from HA's recorder, Green 1 Dec), its age the card's »Opdateret« line. »Ukendt« only when no climate state
// is known at all.
export function climateWords(car: VehicleRow, connected: boolean): string {
  const climate = car.data?.climate;
  if (climate?.status === 'off') return 'Slukket';
  if (climate?.status !== 'heat_cool') return 'Ukendt';
  if (!reportsNow(car, connected)) return 'Sidst tændt';
  const target = climate.targetTemperatureC;
  return `Tændt${typeof target === 'number' ? ` · ${da(target)} °C` : ''}`;
}

const CHARGE_OLD_S = 5 * 60;
// The card's one age line, its age in hours from an hour on (freshAgo, the owner 2 Dec v4: »Opdateret 16.23«,
// »Opdateret for 2 timer siden«, »Opdateret i går 11.02«) whenever the car does not report now; a car that reports
// now only after K-Fresh's 30 minutes. Null: nothing to say.
export function vehicleFresh(car: VehicleRow, connected: boolean, now: number): string | null {
  const at = car.connection?.state === 'offline' ? awayAt(car, now) : lastReported(car, now);
  if (at === null) return null;
  // The charge is reported apart from the climate and the lock: a newer change there never makes an old »ikke
  // tilsluttet« look current (owner, 23 Dec).
  const charge = car.fieldObservedAt['charging.status'];
  if (reportsNow(car, connected) && charge && now / 1000 - charge > CHARGE_OLD_S) return freshAgo(charge * 1000, now);
  if (reportsNow(car, connected) && freshText(at * 1000, now) === null) return null;
  return freshAgo(at * 1000, now);
}

// The status line (Hjem widget, the sticky line): the headline. `short` is kept for the callers' one signature.
export function vehicleStatus(car: VehicleRow, {now}: {short?: boolean; now: number}): string {
  return vehicleHeadline(car, now);
}

// The sticky line's title: the hero's title (carState); what is open is its sub line's.
export function heroStatus(car: VehicleRow, now: number): string {
  return carState(car, now);
}

// When the shown values were last reported by the car: »Opdateret: 17.40« (vehicle-model.js vehicleUpdatedLabel).
export function vehicleUpdated(car: VehicleRow, now: Date): string {
  const at = lastReported(car, now.getTime());
  return at === null ? '' : updatedLabel(at * 1000, now);
}
export function lastReported(car: VehicleRow, now: number): number | null {
  const times = [car.observedAt, ...Object.values(car.fieldObservedAt)].filter(
    (at): at is number => typeof at === 'number' && Number.isFinite(at) && at > 0 && at * 1000 <= now + 60_000,
  );
  return times.length ? Math.max(...times) : null;
}

const LIVE_ROLES = ['locked', 'trunk', 'climate', 'defrost', 'driverSeat', 'passengerSeat'] as const;

// HA pushes the car's own entities (lock, cover, climate, switch, select); what they show now replaces the last
// read's value for that field, as the integration's own read does with newer HA changes.
export function withLiveEntities(car: VehicleRow, states: Record<string, HassEntityState | null>): VehicleRow {
  if (!car.data) return car;
  const live = (role: (typeof LIVE_ROLES)[number]) => {
    const id = car.entities[role];
    return id ? (states[id] ?? null) : null;
  };
  const data: VehicleData = {...car.data, climate: {...car.data.climate}};
  const climate = data.climate ?? {};
  const lock = live('locked')?.state;
  if (lock === 'locked' || lock === 'unlocked') data.locked = lock === 'locked';
  // Tesla Fleet's rear cover shows a missing rt as »open« (at every HA restart while the car is away): the live cover
  // counts only while the car reports (online) and where the integration has the trunk as a fact
  // (vehicle_control.read); otherwise the trunk is the integration's value: its last known one, or unknown.
  const trunk = live('trunk')?.state;
  const reporting = !car.connection || car.connection.state === 'online';
  if (reporting && car.data.trunk !== undefined && (trunk === 'open' || trunk === 'closed')) data.trunk = trunk;
  const cabin = live('climate');
  if (cabin?.state === 'off' || cabin?.state === 'heat_cool') climate.status = cabin.state;
  const target = cabin?.attributes.temperature;
  if (typeof target === 'number' && Number.isFinite(target)) climate.targetTemperatureC = target;
  const defrost = live('defrost')?.state;
  if (defrost === 'on' || defrost === 'off') climate.defrost = defrost === 'on';
  for (const [role, field] of [['driverSeat', 'driverSeatHeat'], ['passengerSeat', 'passengerSeatHeat']] as const) {
    const value = live(role)?.state;
    if (value === 'off' || value === 'low' || value === 'medium' || value === 'high') climate[field] = value;
  }
  return {...car, data};
}

export function useVehicle() {
  const link = useLink();
  const read = useVehicleState(link.generation);
  const chosen = useVehicleChoice(state => state.deviceId);
  const cars = read.data?.vehicles ?? [];
  const row = cars.find(car => car.deviceId === chosen) ?? cars[0] ?? null;
  const ids = LIVE_ROLES.map(role => row?.entities[role]).filter((id): id is string => !!id);
  const states = useEntities(ids);
  const live = Object.fromEntries(ids.map((id, index) => [id, states[index] ?? null]));
  const car = row ? withLiveEntities(row, live) : null;
  return {link, read, car, cars, live};
}

// The car shown: the one chosen on the screen, else the first (the integration sorts by name).
export const useVehicleChoice = create<{deviceId: string | null}>(() => ({deviceId: null}));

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

// The Home widget's content (K-Widget tesla, the W-tesla boards), in canvas copy that fits the S widget whole (the
// status is vehicleStatus: the headline, never the lock; an offline car says »Ikke forbundet« under its last battery):
// - ikkeforbundet: no known value at all (no data, the integration's row unavailable, or neither a battery level nor
//   a lock or charge state): »Ikke forbundet« · »Kræver tilslutning«, the grey car, no dot;
// - sidstkendt: the values are not current (the integration marks them stale, HA's link is lost, or the car is
//   offline): the last known battery, and under it what is open (with the amber dot), else how old it is in
//   K-Fresh's words (»Opdateret 11.02«, G7 #8, never »Ikke opdateret«), else the lock. After an HA restart while the
//   car sleeps, the integration fills the unknown entities from HA's recorder (vehicle_control.last_known), so the
//   widget shows the last known values here instead of »Status ukendt«;
// - lader, klima, laast: the battery, and under it what is open (with the dot), else the car's own status.
// Without a battery level the status is the primary line. An open car (unlocked, or the trunk open) is an amber dot
// before the words that say so: never a dot without text. '' while the first read runs, and null when HA has no
// Tesla Fleet car or the integration cannot be read: hide the tile then.
export const VEHICLE_OFFLINE = {prim: 'Ikke forbundet', ctx: 'Kræver tilslutning'} as const;

export interface VehicleWidgetContent {
  state: WidgetState<'tesla'>;
  prim: string;
  ctx: string;
  level: number;
  open: boolean;
}

export function vehicleWidgetContent(car: VehicleRow, connected: boolean, now: number): VehicleWidgetContent {
  const data = car.data;
  const battery = typeof data?.batteryPercent === 'number' ? Math.max(0, Math.min(100, data.batteryPercent)) : null;
  const offline = car.connection?.state === 'offline';
  const status = vehicleStatus(car, {short: true, now});
  const known = battery !== null || data?.locked !== undefined || data?.charging?.status !== undefined;
  if (!data || car.status === 'unavailable' || !known) {
    return {state: 'ikkeforbundet', ...VEHICLE_OFFLINE, level: 0, open: false};
  }
  const stale = car.status === 'stale' || !connected || offline;
  const state: WidgetState<'tesla'> = stale ? 'sidstkendt' : data.charging?.status === 'charging' ? 'lader'
    : data.climate?.status === 'heat_cool' && reportsNow(car, connected) ? 'klima' : 'laast';
  const unlocked = data.locked === false;
  const trunk = data.trunk === 'open';
  // The canvas's »Ulåst · bagagerum åbent« is cut in the S widget (172 px, on the canvas too): the unlocked car is
  // said first and alone, an open trunk on its own.
  const openText = unlocked ? 'Ulåst' : trunk ? 'Bagagerum åbent' : '';
  const at = car.status === 'stale' ? lastReported(car, now) : null;
  const fresh = at === null ? '' : freshText(at * 1000, now) ?? '';
  const level = battery === null ? 0 : battery / 100;
  if (battery === null) {
    // The status leads; under it what is open with the dot, else how old it is.
    return {state, prim: status, ctx: openText || fresh, level, open: !!openText};
  }
  const ctx = openText || (offline ? status : stale ? fresh || status : status);
  return {state, prim: `${String(Math.round(battery))} %`, ctx, level, open: !!openText};
}

export function useVehicleWidget() {
  const {link, read, car} = useVehicle();
  const now = useNow();
  if (!car) return read.isPending && link.connected ? {state: 'ikkeforbundet' as const, prim: '', ctx: '', level: 0,
    open: false} : null;
  return vehicleWidgetContent(car, link.connected, now);
}

export function VehicleTile() {
  const widget = useVehicleWidget();
  const {link, car} = useVehicle();
  useReadWhileSeen(car, useShown() && link.connected);
  const push = useNav(state => state.push);
  if (widget === null) return null;
  return (
    <Widget
      id="home-vehicle"
      kind="tesla"
      state={widget.state}
      opens="vehicle"
      prim={widget.prim}
      ctx={widget.ctx}
      level={widget.level}
      {...(widget.open && widget.ctx ? {alert: 'warning' as const} : {})}
      onPress={() => {
        push('vehicle');
      }}
    />
  );
}
