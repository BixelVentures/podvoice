// Robot on HA: the PodVoice integration's podvoice.robot_panel_state (custom_components/podvoice/robot_control.py)
// names the household's vacuums from HA's entity registry, with the transport actions HA's own state and feature
// bits admit, and the Roborock sensors on the robot and its dock. HA pushes the vacuum entity itself (watched here),
// so its state is live; the integration pushes the rest over podvoice/robot_subscribe whenever the vacuum or a sensor
// changes (lib/ha/pushed.ts), so nothing is polled. A command is podvoice.robot_command: sent once from the state the
// user saw, and the vacuum entity's next state is its proof.
import {UNKNOWN_TEXT} from './outcome';
import {cleaningMode} from '../../screens/robot/model';
import {queryFailure} from '../diagnostics/cause';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import type {QueryClient} from '@tanstack/react-query';
import {z} from 'zod';
import {useLast} from '../query/kept';
import type {CommandStore} from './commands';
import {commands as appCommands} from './commands';
import type {HassEntityState} from './hass';
import {usePushedState} from './pushed';
import type {PushedState} from './pushed';
import {haKeys, READ_RETRY_MS, readService, serviceResponse, watchDomains} from './transport';

watchDomains('vacuum');

const telemetryRow = z.looseObject({
  key: z.string().max(64),
  value: z.union([z.string().max(160), z.number(), z.boolean()]),
  unit: z.string().max(16).nullable().optional(),
  updatedAt: z.number(),
  stale: z.boolean().optional(),
});
export type RobotTelemetry = z.infer<typeof telemetryRow>;

const robotRow = z.looseObject({
  entityId: z.string().regex(/^vacuum\.[a-z0-9_]+$/),
  name: z.string().max(120),
  state: z.string().max(64),
  observedAt: z.number().nullable(),
  supportedFeatures: z.number().int().nullable(),
  actions: z.array(z.enum(['resume', 'pause', 'stop', 'return'])).max(4),
  telemetry: z.array(telemetryRow).max(32).default([]),
  // The dock's actions HA has (its Roborock dock switches) and what the dock admits now (robot_base.py's rule: one
  // at a time, a start only docked without a dock error). Pushed with the rest whenever a switch or the robot changes.
  dock: z
    .array(z.looseObject({key: z.enum(['empty', 'wash', 'dry']), entityId: z.string().regex(/^switch\.[a-z0-9_]+$/)}))
    .max(3)
    .default([]),
  dockActions: z
    .array(z.enum(['empty_start', 'empty_stop', 'wash_start', 'wash_stop', 'dry_start', 'dry_stop']))
    .max(3)
    .default([]),
  // The robot's own Forstyr ikke: its switch and its two times (absent when HA has no DND switch).
  dnd: z
    .looseObject({
      enabled: z.string().regex(/^switch\.[a-z0-9_]+$/),
      start: z.string().regex(/^time\.[a-z0-9_]+$/).nullable(),
      end: z.string().regex(/^time\.[a-z0-9_]+$/).nullable(),
    })
    .optional(),
  job: z
    .looseObject({
      scope: z.enum(['all', 'selected']),
      segmentIds: z.array(z.number()).max(32),
      roomIds: z.array(z.number()).max(32),
      repeat: z.number().int(),
    })
    .optional(),
});
export type RobotRow = z.infer<typeof robotRow>;

export const robotStateSchema = z.looseObject({robots: z.array(robotRow).max(12)});
export type RobotState = z.infer<typeof robotStateSchema>;

export type RobotAction = 'resume' | 'pause' | 'stop' | 'return';
export type DockRole = RobotRow['dock'][number]['key'];
export type DockOperation = RobotRow['dockActions'][number];

// The integration's (and the add-on's) transport table: an action needs its HA feature bit and one of these states.
// The screen offers from HA's live state with it; the integration checks the same again before it sends.
const TRANSPORT: readonly [RobotAction, number, readonly string[]][] = [
  ['resume', 8192, ['paused']],
  ['pause', 4, ['cleaning']],
  ['stop', 8, ['cleaning', 'paused', 'returning']],
  ['return', 16, ['cleaning', 'paused', 'idle']],
];
export function transportActions(state: string | null | undefined, features: number | null | undefined): RobotAction[] {
  if (typeof features !== 'number' || !Number.isInteger(features) || features < 0) return [];
  return TRANSPORT.filter(([, bit, states]) => (features & bit) !== 0 && states.includes(state ?? '')).map(
    ([action]) => action,
  );
}

export const robotKey = (generation: number) => [...haKeys.read, 'robot', generation] as const;

export const ROBOT_STATE: PushedState<RobotState> = {
  type: 'podvoice/robot_subscribe',
  service: 'robot_panel_state',
  key: robotKey,
  schema: robotStateSchema,
};

// Pushed by the integration when the vacuum or one of its sensors changes (lib/ha/pushed.ts); never polled.
export function useRobotState(generation: number) {
  return usePushedState(ROBOT_STATE, generation);
}

// What the vacuum shows once an action took effect. »Afslut« is offered from paused too, so paused is never its
// proof: only the robot leaving the job (idle, or docked) is.
export const ROBOT_EFFECT: Record<RobotAction, readonly string[]> = {
  pause: ['paused'],
  resume: ['cleaning'],
  stop: ['idle', 'docked'],
  return: ['returning', 'docked'],
};

export const robotWishKey = (entityId: string) => `${entityId}:transport`;

// One start or dock action in flight per robot: a second tap (a double tap) while one is on its way is not sent.
const IN_FLIGHT = new Set(['sending', 'awaiting', 'held']);
export function robotBusy(store: CommandStore, entityId: string): boolean {
  const wishes = store.store.getState().wishes;
  return [startWishKey(entityId), dockWishKey(entityId)].some(key => IN_FLIGHT.has(wishes[key]?.phase ?? ''));
}

// The integration's refusals, in the old Robot screen's words.
export const ROBOT_REASONS: Record<string, string> = {
  changed_observation: 'Du kan ikke ændre rengøringen her lige nu.',
  unsupported_action: 'Du kan ikke ændre rengøringen her lige nu.',
  state_unavailable: 'Robotten er ikke tilgængelig',
};

const commandReply = z.looseObject({
  outcome: z.enum(['accepted', 'rejected', 'unknown']),
  reason: z.string().optional(),
});

// One explicit tap → one podvoice.robot_command. The vacuum's next HA state is the proof; a refusal or an answer
// that never came is shown, never resent.
export function robotCommands(store: CommandStore = appCommands, client?: QueryClient) {
  type Robot = Pick<RobotRow, 'entityId' | 'supportedFeatures'>;
  return (robot: Robot, vacuum: HassEntityState | null, action: RobotAction) => {
    const expected = vacuum?.state ?? '';
    const features = robot.supportedFeatures ?? -1;
    store.send({
      key: robotWishKey(robot.entityId),
      entityId: robot.entityId,
      value: action,
      timeoutMs: 15_000,
      stands: true,
      confirm: entity => !!entity && ROBOT_EFFECT[action].includes(entity.state),
      observed: () => store.source.read(robot.entityId),
      call: async () => {
        const result = await serviceResponse(
          {
            domain: 'podvoice',
            service: 'robot_command',
            data: {entity_id: robot.entityId, action, expected_state: expected, expected_features: features},
            returnResponse: true,
          },
          commandReply,
          store.source,
        );
        void client?.invalidateQueries({queryKey: [...haKeys.read, 'robot']});
        if (!result.ok) return result;
        if (result.value.outcome === 'accepted') return {ok: true, response: result.value};
        const reason = result.value.reason ?? 'rejected';
        return {
          ok: false,
          outcome: result.value.outcome === 'unknown' ? 'unknown' : 'rejected',
          reason: ROBOT_REASONS[reason] ?? reason,
        };
      },
    });
  };
}

export function useRobotCommands() {
  const client = useQueryClient();
  return robotCommands(appCommands, client);
}

// ---- Rooms, settings, recipes and the journal (podvoice.robot_cleaning_state; robot_cleaning.py) ------------------

const settingRow = z.looseObject({
  key: z.enum(['cleaning_mode', 'mop_intensity', 'mop_mode', 'suction', 'map']),
  entityId: z.string().regex(/^(?:select|vacuum)\.[a-z0-9_]+$/),
  options: z.array(z.string().max(128)).min(1).max(64),
  current: z.string().max(128).nullable(),
});
export type RobotSetting = z.infer<typeof settingRow>;
export type SettingKey = RobotSetting['key'];

const journalItem = z.looseObject({
  id: z.string().regex(/^[a-f0-9]{32}$/),
  source: z.enum(['panel', 'addon']),
  recordedAt: z.number(),
  acceptedAt: z.number().nullable(),
  outcome: z.enum(['accepted', 'unknown']),
  mapName: z.string().max(128).nullable().optional(),
  areaIds: z.array(z.string().max(128)).min(1).max(32),
  areaNames: z.array(z.string().max(128).nullable()).max(32),
  repeat: z.number().int().min(1).max(3),
  settings: z.record(z.string(), z.string().max(128)),
  reusable: z.boolean(),
});
export type JournalItem = z.infer<typeof journalItem>;

export const cleaningSchema = z.looseObject({
  entityId: z.string(),
  status: z.enum(['observed', 'unknown']),
  state: z.string().max(64).optional(),
  revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  mapName: z.string().max(128).nullable().optional(),
  rooms: z.array(z.looseObject({id: z.string().max(128), name: z.string().max(128)})).max(32).default([]),
  repeat: z.looseObject({min: z.number().int(), max: z.number().int()}).default({min: 1, max: 1}),
  settings: z.array(settingRow).max(8).default([]),
  startable: z.boolean().default(false),
  reason: z.string().max(64).nullable().optional(),
  blocked: z.boolean().default(false),
  journal: z
    .looseObject({
      status: z.enum(['observed', 'unavailable']),
      addon: z.enum(['observed', 'unavailable', 'addon_unavailable', 'unreadable']),
      items: z.array(journalItem).max(12),
    })
    .default({status: 'unavailable', addon: 'unavailable', items: []}),
});
export type RobotCleaning = z.infer<typeof cleaningSchema>;

export const cleaningKey = (entityId: string, generation: number) =>
  [...haKeys.read, 'robot-cleaning', entityId, generation] as const;

// Read when the page starts and whenever the vacuum's state changes (the shell's RobotPrefetch, so Robot opens with
// it), after every command, and every minute while Robot is open; HA has no push for the area mapping, the add-on's
// journal or the panel's own. Kept for half an hour without a reader, so Robot never opens cold. A read that failed is
// tried again after READ_RETRY_MS, and what was read last stands meanwhile.
export function cleaningQuery(entityId: string, generation: number) {
  return {
    queryKey: cleaningKey(entityId, generation),
    staleTime: 2000,
    gcTime: 30 * 60_000,
    queryFn: async (): Promise<RobotCleaning> => {
      const result = await readService('robot_cleaning_state', {entity_id: entityId}, cleaningSchema);
      if (!result.ok) throw queryFailure(result);
      return result.value;
    },
  };
}

export function useRobotCleaning(entityId: string | null, generation: number, everyMs: number | false = 60_000) {
  const read = useQuery({...cleaningQuery(entityId ?? '', generation), enabled: !!entityId,
    refetchInterval: ({state}) => state.status === 'error' ? READ_RETRY_MS : everyMs});
  return {...read, data: useLast(`robot-cleaning:${entityId ?? ''}`, read.data)};
}

// The order the add-on applies settings in, and the order the old screen showed them (model.ts settingOrder).
export const SETTING_ORDER: readonly SettingKey[] = ['cleaning_mode', 'suction', 'mop_intensity', 'mop_mode'];

// The integration's refusals of a start or a setting, in the old Robot screen's and journal's words.
export const CLEANING_REASONS: Record<string, string> = {
  changed_observation: 'Du kan ikke ændre rengøringen her lige nu.',
  not_ready: 'Robotten er i gang med den forrige kommando · dine valg gemmes til næste start.',
  unknown_room: 'Dine tidligere valg kunne ikke genskabes. Vælg rum og indstillinger igen.',
  recipe_changed: 'Dine tidligere valg kunne ikke genskabes. Vælg rum og indstillinger igen.',
  unsupported_setting: 'De viste robotindstillinger kan ikke ændres i dette rengøringssetup.',
  unsupported_repeat: 'Du kan ikke ændre rengøringen her lige nu.',
  unsupported_action: 'Du kan ikke ændre rengøringen her lige nu.',
  previous_unknown: 'Tidligere start er uvis; kontrollér robotten, gentag ikke',
  journal_unavailable: 'Rengøringsjournalen kunne ikke gemmes; ingen ny start tilladt',
  setting_failed: UNKNOWN_TEXT,
  state_unavailable: 'Robotten er ikke tilgængelig',
};

const cleaningReply = z.looseObject({
  outcome: z.enum(['accepted', 'rejected', 'unknown']),
  reason: z.string().max(64).optional(),
});

export interface StartRequest {
  areaIds: string[];
  repeat: number;
  settings: Partial<Record<SettingKey, string>>;
  recipeId?: string;
}

export const startWishKey = (entityId: string) => `${entityId}:start`;
export const settingWishKey = (entityId: string, key: SettingKey) => `${entityId}:setting:${key}`;

function readReply(result: Awaited<ReturnType<typeof serviceResponse<z.infer<typeof cleaningReply>>>>) {
  if (!result.ok) return result;
  if (result.value.outcome === 'accepted') return {ok: true as const, response: result.value};
  const reason = result.value.reason ?? 'rejected';
  return {
    ok: false as const,
    outcome: result.value.outcome === 'unknown' ? ('unknown' as const) : ('rejected' as const),
    reason: CLEANING_REASONS[reason] ?? reason,
  };
}

// One Start tap → one podvoice.robot_start from the offer the user saw; the vacuum cleaning is its proof.
export function robotStart(store: CommandStore = appCommands, client?: QueryClient) {
  return (cleaning: RobotCleaning, vacuum: HassEntityState | null, request: StartRequest) => {
    const entityId = cleaning.entityId;
    if (robotBusy(store, entityId)) return;
    // The Qrevo stayed docked for 145 s after accepting a mop trip. Washing is not proof of cleaning.
    const expected = vacuum?.state ?? cleaning.state ?? '';
    const mode = cleaningMode(request.settings.cleaning_mode);
    const prewash = expected === 'docked' && (mode === 'mop' || mode === 'both');
    store.send({
      key: startWishKey(entityId),
      entityId,
      value: request,
      timeoutMs: 30_000,
      stands: true,
      ...(prewash ? {
        confirmationMs: 180_000,
        endsOnChange: entity => ['returning', 'paused', 'error'].includes(entity?.state ?? ''),
      } : {}),
      confirm: entity => entity?.state === 'cleaning',
      observed: () => store.source.read(entityId),
      call: async () => {
        const result = await serviceResponse(
          {
            domain: 'podvoice',
            service: 'robot_start',
            data: {
              entity_id: entityId,
              area_ids: request.areaIds,
              repeat: request.repeat,
              settings: Object.fromEntries(
                Object.entries(request.settings).filter((entry): entry is [string, string] => !!entry[1]),
              ),
              expected_state: expected,
              revision: cleaning.revision ?? '',
              ...(request.recipeId ? {recipe_id: request.recipeId} : {}),
            },
            returnResponse: true,
          },
          cleaningReply,
          store.source,
        );
        void client?.invalidateQueries({queryKey: [...haKeys.read]});
        return readReply(result);
      },
    });
  };
}

// One choice → one podvoice.robot_setting from the value the user saw; HA's select (or fan speed) is its proof.
export function robotSetting(store: CommandStore = appCommands, client?: QueryClient) {
  return (vacuumId: string, row: RobotSetting, value: string) => {
    const shows = (entity: HassEntityState | null) =>
      row.key === 'suction' ? entity?.attributes.fan_speed === value : entity?.state === value;
    store.send({
      key: settingWishKey(vacuumId, row.key),
      entityId: row.entityId,
      value,
      timeoutMs: 15_000,
      stands: true,
      confirm: shows,
      observed: () => store.source.read(row.entityId),
      call: async () => {
        const result = await serviceResponse(
          {
            domain: 'podvoice',
            service: 'robot_setting',
            data: {
              entity_id: vacuumId,
              key: row.key,
              setting_entity_id: row.entityId,
              value,
              expected_current: row.current,
            },
            returnResponse: true,
          },
          cleaningReply,
          store.source,
        );
        void client?.invalidateQueries({queryKey: [...haKeys.read, 'robot-cleaning', vacuumId]});
        return readReply(result);
      },
    });
  };
}

export function useRobotCleaningCommands() {
  const client = useQueryClient();
  return {start: robotStart(appCommands, client), setting: robotSetting(appCommands, client)};
}

// ---- The dock's actions and Forstyr ikke (podvoice.robot_dock / robot_dnd; robot_base.py) ------------------------

export const dockWishKey = (entityId: string) => `${entityId}:dock`;
export const dndWishKey = (entityId: string, part: 'enabled' | 'window') => `${entityId}:dnd:${part}`;

// The integration's refusals of a dock action or a DND change.
export const BASE_REASONS: Record<string, string> = {
  changed_observation: 'Robotten har skiftet tilstand · prøv igen.',
  unsupported_action: 'Basen kan ikke det lige nu.',
  unsupported_setting: 'Forstyr ikke kan ikke ændres lige nu.',
  state_unavailable: 'Robotten er ikke tilgængelig',
};

function baseReply(result: Awaited<ReturnType<typeof serviceResponse<z.infer<typeof cleaningReply>>>>) {
  if (!result.ok) return result;
  if (result.value.outcome === 'accepted') return {ok: true as const, response: result.value};
  const reason = result.value.reason ?? 'rejected';
  return {
    ok: false as const,
    outcome: result.value.outcome === 'unknown' ? ('unknown' as const) : ('rejected' as const),
    reason: BASE_REASONS[reason] ?? reason,
  };
}

// The dock's switch turns at HA's next Roborock poll: up to a minute when the robot is on the cloud.
export const DOCK_TIMEOUT_MS = 75_000;

// One tap → one podvoice.robot_dock from the robot state the user saw; the dock's switch turning is the proof (on
// for a start, off for a stop). A refusal or an answer that never came is shown, never resent.
export function robotDock(store: CommandStore = appCommands, client?: QueryClient) {
  return (robot: Pick<RobotRow, 'entityId' | 'dock'>, vacuum: HassEntityState | null, operation: DockOperation) => {
    const [role, verb] = operation.split('_') as [DockRole, 'start' | 'stop'];
    const target = robot.dock.find(item => item.key === role);
    if (!target || robotBusy(store, robot.entityId)) return;
    store.send({
      key: dockWishKey(robot.entityId),
      entityId: target.entityId,
      value: operation,
      timeoutMs: DOCK_TIMEOUT_MS,
      stands: true,
      confirm: entity => entity?.state === (verb === 'start' ? 'on' : 'off'),
      observed: () => store.source.read(target.entityId),
      call: async () => {
        const result = await serviceResponse(
          {
            domain: 'podvoice',
            service: 'robot_dock',
            data: {entity_id: robot.entityId, operation, expected_state: vacuum?.state ?? ''},
            returnResponse: true,
          },
          cleaningReply,
          store.source,
        );
        void client?.invalidateQueries({queryKey: [...haKeys.read, 'robot']});
        return baseReply(result);
      },
    });
  };
}

export interface DndView {
  enabled: boolean | null;
  start: string | null;
  end: string | null;
}

// HA's time state (»22:00:00«) as »22:00«; anything else is not a time.
export const clockOf = (state: string | null | undefined) =>
  state && /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(state) ? state.slice(0, 5) : null;

export type DndChange = {enabled: boolean} | {start: string; end: string};

// One change → one podvoice.robot_dnd from the values the user saw; HA's switch or times showing it is the proof.
export function robotDnd(store: CommandStore = appCommands, client?: QueryClient) {
  return (robot: Pick<RobotRow, 'entityId' | 'dnd'>, seen: DndView, change: DndChange) => {
    const dnd = robot.dnd;
    if (!dnd) return;
    const span = !('enabled' in change);
    if (span && (!dnd.start || !dnd.end)) return;
    const startId = dnd.start ?? '';
    const endId = dnd.end ?? '';
    const shows = () =>
      'enabled' in change
        ? store.source.read(dnd.enabled)?.state === (change.enabled ? 'on' : 'off')
        : clockOf(store.source.read(startId)?.state) === change.start &&
          clockOf(store.source.read(endId)?.state) === change.end;
    store.send({
      key: dndWishKey(robot.entityId, span ? 'window' : 'enabled'),
      // The end is set last: its change is the one that completes the window.
      entityId: 'enabled' in change ? dnd.enabled : change.end !== seen.end ? endId : startId,
      value: change,
      timeoutMs: 15_000,
      stands: true,
      confirm: () => shows(),
      call: async () => {
        const data =
          'enabled' in change
            ? {enabled: change.enabled, expected_enabled: seen.enabled}
            : {start: change.start, expected_start: seen.start, end: change.end, expected_end: seen.end};
        const result = await serviceResponse(
          {domain: 'podvoice', service: 'robot_dnd', data: {entity_id: robot.entityId, ...data}, returnResponse: true},
          cleaningReply,
          store.source,
        );
        void client?.invalidateQueries({queryKey: [...haKeys.read, 'robot']});
        return baseReply(result);
      },
    });
  };
}

export function useRobotBaseCommands() {
  const client = useQueryClient();
  return {dock: robotDock(appCommands, client), dnd: robotDnd(appCommands, client)};
}
