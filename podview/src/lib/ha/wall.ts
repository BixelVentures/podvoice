// Skærm og enhed: what Home Assistant knows about the wall's own screen. The wall is an iPad running the Home
// Assistant Companion app in its kiosk mode; with kiosk mode on, the app reports the screen's brightness
// (sensor.<device>_kiosk_brightness, in %) and takes `kiosk_set_brightness` (level 0–100) as a notification command
// through its notify service (notify.mobile_app_<device>); its SSID sensor names the Wi-Fi. The panel cannot ask the
// browser which Companion device it runs in: the integration names it (podvoice.wall below: the signed-in user's own
// device); only without that answer is the wall the Companion device in kiosk mode (the first by name when there are
// several). The sheet names that device. Nothing here is guessed: a value HA does not report
// reads »Ikke oplyst«, and without kiosk mode there is no brightness control at all.
import {useQuery} from '@tanstack/react-query';
import {create, useStore} from 'zustand';
import type {QueryClient} from '@tanstack/react-query';
import {z} from 'zod';
import {callService, haKeys, serviceResponse, transport as appTransport} from './transport';
import type {HaTransport} from './transport';
import type {Hass, HassEntityState} from './hass';
import {UNAVAILABLE} from './hass';

export interface WallDevice {
  /** The Companion device's object id (»ipad_kokken«): its entities and notify service are named after it. */
  slug: string;
  brightness: string;
  kioskMode: string;
  ssid: string;
  /** notify.mobile_app_<slug>, when HA offers it. */
  notify: string | null;
  /** The device's name and model in HA's device registry (»iPad Air«, »Køkken-iPad«). */
  name: string | null;
  model: string | null;
}

const KIOSK = /^sensor\.([a-z0-9_]+)_kiosk_brightness$/;

// The level sent to the iPad, per device, with the sensor's report at that moment. The iPad acts on the command at
// once but reports its kiosk brightness sensor only now and then (Green, 30 Nov: the screen dimmed, the sensor kept
// its old value), so the slider shows the sent level until the sensor reports anything newer.
export const wallSent = create<Record<string, {level: number; stamp: string; failed: boolean} | undefined>>(() => ({}));

/** The level to show: the one sent, until the iPad's sensor reports anything after it; else the sensor's. */
export function useWallLevel(device: WallDevice | null, entity: HassEntityState | null): {level: number | null;
  failed: boolean} {
  const sent = useStore(wallSent, state => (device ? state[device.slug] : undefined));
  const stamp = entity?.last_updated ?? '';
  return sent?.stamp === stamp ? {level: sent.level, failed: sent.failed} : {level: brightnessOf(entity), failed: false};
}


// The Companion devices HA has with a kiosk brightness sensor, the one in kiosk mode first.
export function findWallDevices(hass: Hass | null): WallDevice[] {
  if (!hass) return [];
  const devices: WallDevice[] = [];
  for (const entityId of Object.keys(hass.states)) {
    const slug = KIOSK.exec(entityId)?.[1];
    if (!slug) continue;
    const entry = hass.entities?.[entityId];
    const device = entry?.device_id ? hass.devices?.[entry.device_id] : undefined;
    const service = `mobile_app_${slug}`;
    devices.push({
      slug,
      brightness: entityId,
      kioskMode: `binary_sensor.${slug}_kiosk_mode`,
      ssid: `sensor.${slug}_ssid`,
      notify: hass.services?.notify?.[service] ? service : null,
      name: device?.name_by_user ?? device?.name ?? null,
      model: device?.model ?? null,
    });
  }
  const kiosk = (device: WallDevice) => hass.states[device.kioskMode]?.state === 'on';
  return devices.sort((a, b) => Number(kiosk(b)) - Number(kiosk(a)) || a.slug.localeCompare(b.slug));
}

const known = (entity: HassEntityState | null) => !!entity && !UNAVAILABLE.has(entity.state);

/** The brightness HA reports, 0–100, or null. */
export function brightnessOf(entity: HassEntityState | null): number | null {
  if (!known(entity)) return null;
  const value = Number(entity?.state);
  return Number.isFinite(value) && value >= 0 && value <= 100 ? Math.round(value) : null;
}

/** The Wi-Fi the Companion app reports (»Hjemme«), »Ikke forbundet« without one, else »Ikke oplyst«. */
export function wifiOf(entity: HassEntityState | null): string {
  if (!known(entity) || !entity) return 'Ikke oplyst';
  return entity.state === 'Not Connected' ? 'Ikke forbundet' : entity.state;
}

export const brightnessKey = (slug: string) => `wall:${slug}:brightness`;

// One drag's end → one kiosk_set_brightness, sent once. HA refusing it is the only failure the sheet can know of.
export function wallCommands(source: HaTransport = appTransport) {
  return {
    brightness(device: WallDevice, percent: number) {
      const level = Math.round(Math.min(100, Math.max(0, percent)));
      const service = device.notify;
      if (!service) return;
      const stamp = source.read(device.brightness)?.last_updated ?? '';
      wallSent.setState({[device.slug]: {level, stamp, failed: false}});
      void Promise.resolve(callService({domain: 'notify', service, data: {message: 'kiosk_set_brightness',
        data: {level}}}, source)).then(result => {
        if (!result.ok) wallSent.setState({[device.slug]: {level, stamp, failed: true}});
      }, () => {
        wallSent.setState({[device.slug]: {level, stamp, failed: true}});
      });
    },
  };
}

export const wall = wallCommands();

// The wall, as the integration names it (podvoice.wall, wall_screen.py): the Companion device the signed-in Home
// Assistant user registered (the family iPad), not the first by name; the old rule only when that user has none.
// It also keeps the wall's screen settings server-side, where the night's dimming runs: Natskærm (on/off, its hours
// »HH:MM« and the night level) and the day level (the last level set with the slider). An older integration answers
// without the hours: they are 21:00 and 07:00 there.
const wallDeviceSchema = z.looseObject({
  slug: z.string().regex(/^[a-z0-9_]{1,80}$/),
  device_id: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  notify: z.string().nullable().optional(),
  brightness: z.string(),
  kiosk_mode: z.string(),
  source: z.enum(['user', 'rule']),
});
const wallSchema = z.looseObject({
  ok: z.literal(true),
  device: wallDeviceSchema.nullable(),
  auto_dim: z.boolean(),
  day_brightness: z.number().nullable(),
  night_brightness: z.number(),
  night_from: z.string().regex(/^\d{2}:\d{2}$/).catch('21:00'),
  night_until: z.string().regex(/^\d{2}:\d{2}$/).catch('07:00'),
  kiosk: z.boolean(),
  dims_screen: z.boolean(),
});
export type WallScreen = z.infer<typeof wallSchema>;
export const wallKey = [...haKeys.read, 'wall'] as const;

/** The settings podvoice.wall takes. */
export interface WallSettings {
  auto_dim?: boolean;
  day_brightness?: number;
  night_brightness?: number;
  night_from?: string;
  night_until?: string;
}

async function readWall(data: WallSettings & {sync?: boolean}, source: HaTransport) {
  const result = await serviceResponse({domain: 'podvoice', service: 'wall', data: {...data}, returnResponse: true},
    wallSchema, source);
  if (!result.ok) throw new Error(result.reason || result.outcome);
  return result.value;
}

/** The integration's wall (read once a session and when the sheet opens); null without it (an older integration). */
export function useWallScreen(fresh = false) {
  return useQuery({
    queryKey: wallKey,
    staleTime: fresh ? 0 : 5 * 60_000,
    refetchOnMount: fresh ? 'always' : true,
    gcTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: () => readWall({}, appTransport),
  });
}

/** Saves one wall setting in the integration; the answer is the new state. False when it could not be saved. */
export async function saveWall(client: QueryClient, data: WallSettings,
  source: HaTransport = appTransport): Promise<boolean> {
  try {
    client.setQueryData(wallKey, await readWall(data, source));
    return true;
  } catch {
    return false;
  }
}

// The wall's brightness has one rule, in the integration (wall_screen.py async_reconcile): the level wanted now
// (Natskærm's hours, the clock, the levels) is sent whenever it differs from the last one sent, again when the iPad's
// sensor does not follow, and once more on a sync. The panel asks for that sync whenever the iPad may have dropped a
// level on its own: the page loading, coming back to the foreground, HA reconnecting, Ro's night screen opening. At
// most one ask per SYNC_MS from here (the integration sends the same level at most once a minute).
export const SYNC_MS = 20_000;
export const wallSync = {last: -Infinity};

/** Asks the integration to send the wall the level it should have now (an older integration refuses: nothing). */
export function syncWall(client: QueryClient, source: HaTransport = appTransport, now = Date.now()): boolean {
  if (now - wallSync.last < SYNC_MS) return false;
  wallSync.last = now;
  void readWall({sync: true}, source).then(answer => {
    client.setQueryData(wallKey, answer);
  }, () => undefined);
  return true;
}

/** The wall device: the integration's choice when it answered, else the old rule (findWallDevices). */
export function wallDevice(hass: Hass | null, answer: WallScreen | undefined): WallDevice | null {
  const devices = findWallDevices(hass);
  const chosen = answer?.device;
  if (!chosen) return answer ? null : (devices[0] ?? null);
  const known = devices.find(device => device.slug === chosen.slug);
  if (known) return known;
  return {slug: chosen.slug, brightness: chosen.brightness, kioskMode: chosen.kiosk_mode,
    ssid: `sensor.${chosen.slug}_ssid`, notify: chosen.notify ?? null, name: chosen.name ?? null,
    model: chosen.model ?? null};
}

/** »21:30« as minutes after midnight, or null. */
export function minutesOf(time: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** Minutes after midnight (any, wrapped into the day) as »21:30«. */
export function clockOf(minutes: number): string {
  const day = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(day / 60)).padStart(2, '0')}:${String(day % 60).padStart(2, '0')}`;
}

/** »21:00« as the Danish clock reads it: »21.00«. */
export const clockText = (time: string) => time.replace(':', '.');
