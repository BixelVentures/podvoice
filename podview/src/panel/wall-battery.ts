// The iPad's own battery, for the clock's pocket in the topbar and for »Batteri« under »Om skærmen«. Only the iPad this
// page runs on: this Home Assistant user's iPad, with the sensors the integration names (wall_screen.py `batteries`).
// What is not known for sure is not shown in the topbar; »Om skærmen« says why.
//
// The Companion app reads the battery itself and sends »Charging«, »Not Charging« or »Full«, never translated. It sends
// when it opens, when the charger comes or goes, and every 5 minutes on screen (0–60, »Periodisk opdatering«); never
// while iOS has it asleep. After a restart Home Assistant shows the last value as if it were new until the app sends
// again, at most that interval later.
import {useQueryClient, useQuery} from '@tanstack/react-query';
import {isIpadCompanion} from './health';
import {useScreenSettings} from './screen-settings';
import {useNow} from '../lib/hooks/clock';
import {updatedWhen} from '../lib/format/updated-label';
import {transport, useEntity, useLink} from '../lib/ha/transport';
import {wallKey} from '../lib/ha/wall';
import type {WallScreen} from '../lib/ha/wall';

// The app's longest interval is an hour. One that has been silent longer than that sends nothing by itself, and an
// iPad in use is somewhere else by now.
const FRESH_MS = 75 * 60_000;

export type WallBattery =
  | {known: true; left: number; charging: boolean}
  /** Not the iPad app, no answer yet, no iPad, several of them, no battery sensor, or silent since `at`. */
  | {known: false; why: 'screen' | 'unread' | 'none' | 'several' | 'sensor'}
  | {known: false; why: 'silent'; at: number};

interface Source {state: string | null; level: string | null; reported: number}
type Unknown = 'none' | 'several';

function own(entityId: string, deviceId: string) {
  const entry = transport.current()?.entities?.[entityId];
  return entry?.device_id === deviceId && entry.platform === 'mobile_app' ? entityId : null;
}

// An older integration does not name the sensors: they are guessed from the wall device's object id.
function guess({device}: WallScreen, bound: string | null): Source | Unknown {
  const id = device?.source === 'user' && device.device_id;
  if (!id || (bound && bound !== id)) return 'none';
  return {state: own(`sensor.${device.slug}_battery_state`, id),
    level: own(`sensor.${device.slug}_battery_level`, id), reported: 0};
}

// The page cannot tell which iPad it runs on: it is the bound one (»Dæmp iPad i Ro«), else this user's only one. A
// binding to a registration that is gone (the app was installed again) says nothing.
function sourceOf(wall: WallScreen, bound: string | null): Source | Unknown {
  const ipads = wall.batteries;
  if (!ipads) return guess(wall, bound);
  const ipad = ipads.find(item => item.device_id === bound) ?? (ipads.length === 1 ? ipads[0] : undefined);
  if (!ipad) return ipads.length ? 'several' : 'none';
  return {state: ipad.state, level: ipad.level, reported: Date.parse(ipad.reported_at ?? '') || 0};
}

const CHARGING: Partial<Record<string, boolean>> = {'not charging': false, charging: true, full: true};

export function useBatteryReading(): WallBattery {
  const client = useQueryClient();
  const ipad = isIpadCompanion(globalThis.navigator);
  // The page's own reading of the wall (ScreenSettings, Rest): this asks for nothing itself.
  const {data: wall} = useQuery<WallScreen | undefined>({
    queryKey: wallKey, queryFn: () => client.getQueryData<WallScreen>(wallKey), enabled: false,
  });
  const bound = useScreenSettings(state => state.webDimDeviceId);
  const {connected} = useLink();
  const source = ipad && wall ? sourceOf(wall, bound) : null;
  const ids = typeof source === 'object' ? source : null;
  const state = useEntity(ids?.state);
  const level = useEntity(ids?.level);
  const now = useNow();
  if (!ipad) return {known: false, why: 'screen'};
  if (!connected || !source) return {known: false, why: 'unread'};
  if (typeof source === 'string') return {known: false, why: source};
  const says = (state?.state ?? '').toLowerCase().replaceAll('_', ' ');
  const charging = state?.attributes.restored ? undefined : CHARGING[says];
  const left = level?.state.trim() && !level.attributes.restored ? Number(level.state) : NaN;
  if (!state || !level || charging === undefined || !(left >= 0 && left <= 100)) return {known: false, why: 'sensor'};
  // The page sees only changes; the integration also knows when the app last sent the same again.
  const at = Math.max(Date.parse(state.last_updated), Date.parse(level.last_updated), source.reported);
  if (!(now - at < FRESH_MS)) return {known: false, why: 'silent', at};
  return {known: true, left: Math.round(left), charging};
}

/** How much is left (0–100) while this iPad runs on its battery, else null. */
export function useWallBattery(): number | null {
  const battery = useBatteryReading();
  return battery.known && !battery.charging ? battery.left : null;
}

const WHY = {
  screen: 'Vises kun i Home Assistant-appen på en iPad',
  unread: 'Ikke oplyst',
  none: 'Ingen iPad på denne bruger i Home Assistant',
  several: 'Flere iPads på samme bruger i Home Assistant',
  sensor: 'iPad\'en sender ikke batteri til Home Assistant',
};

/** »84 % · på batteri«, »84 % · i strøm«, or why it is not known. */
export function batteryText(battery: WallBattery): string {
  if (battery.known) return `${String(battery.left)} % · ${battery.charging ? 'i strøm' : 'på batteri'}`;
  if (battery.why !== 'silent') return WHY[battery.why];
  const when = updatedWhen(battery.at);
  return when ? `Intet nyt fra iPad'en siden ${when}` : WHY.sensor;
}
