// The iPad's own battery for the clock's pocket in the topbar. Only the iPad this page runs on, as the integration
// knows it (this Home Assistant user's own Companion device), and only while the app says it is not charging. What is
// not known for sure is not shown: another screen, another person's device, an old or missing reading is no battery.
import {useQueryClient, useQuery} from '@tanstack/react-query';
import {isIpadCompanion} from './health';
import {useScreenSettings} from './screen-settings';
import {useNow} from '../lib/hooks/clock';
import {transport, useEntity, useLink} from '../lib/ha/transport';
import {wallKey} from '../lib/ha/wall';
import type {WallScreen} from '../lib/ha/wall';

const FRESH_MS = 86_400_000;

function own(entityId: string, deviceId: string) {
  const entry = transport.current()?.entities?.[entityId];
  return entry?.device_id === deviceId && entry.platform === 'mobile_app';
}

/** How much is left (0–100) while this iPad runs on its battery, else null. */
export function useWallBattery(): number | null {
  const client = useQueryClient();
  const ipad = isIpadCompanion(globalThis.navigator);
  // The page's own reading of the wall (ScreenSettings): this asks for nothing itself.
  const {data: wall} = useQuery<WallScreen | undefined>({
    queryKey: wallKey, queryFn: () => client.getQueryData<WallScreen>(wallKey), enabled: false,
  });
  const bound = useScreenSettings(state => state.webDimDeviceId);
  const {connected} = useLink();
  const device = ipad && wall?.device?.source === 'user' ? wall.device : null;
  const id = device?.device_id && (!bound || bound === device.device_id) ? device.device_id : null;
  const stateId = id && device ? `sensor.${device.slug}_battery_state` : null;
  const levelId = id && device ? `sensor.${device.slug}_battery_level` : null;
  const state = useEntity(stateId);
  const level = useEntity(levelId);
  const now = useNow();
  if (!connected || !id || !stateId || !levelId || !state || !level) return null;
  if (!own(stateId, id) || !own(levelId, id) || state.attributes.restored || level.attributes.restored) return null;
  if (state.state.toLowerCase().replaceAll('_', ' ') !== 'not charging') return null;
  // A battery in use is reported again and again; a day of silence is an iPad that says nothing.
  const newest = Math.max(Date.parse(state.last_updated), Date.parse(level.last_updated));
  if (!(now - newest < FRESH_MS)) return null;
  const left = level.state.trim() ? Number(level.state) : NaN;
  return left >= 0 && left <= 100 ? Math.round(left) : null;
}
