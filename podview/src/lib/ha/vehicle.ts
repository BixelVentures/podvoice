// Bil on HA: the PodVoice integration's podvoice.vehicle_panel_state (custom_components/podvoice/vehicle_control.py)
// names the household's Tesla Fleet cars from HA's registries and gives what each car last reported, every field
// with its own timestamp, plus the car's unresolved earlier requests. The integration pushes it over
// podvoice/vehicle_subscribe when one of the car's entities changes and after each command (lib/ha/pushed.ts); nothing
// is polled. A command is podvoice.vehicle_command, with the add-on's risk model kept
// by the integration. Unlock, trunk and climate on ask for confirmation within 15 s (the car's keys that are held ask
// when the finger goes down: offerVehicle); the other actions normally go directly. Only the integration can decide
// whether a send is allowed or an override is required.
// The car's own HA entity (lock, climate, cover, switch, select) is the proof; nothing is resent.
import {UNKNOWN_CAR_TEXT} from './outcome';
import {queryFailure} from '../diagnostics/cause';
import {keepPreviousData, useQuery, useQueryClient} from '@tanstack/react-query';
import type {QueryClient} from '@tanstack/react-query';
import {useEffect} from 'react';
import {z} from 'zod';
import {useLast} from '../query/kept';
import {create} from 'zustand';
import type {CommandStore} from './commands';
import {commands as appCommands} from './commands';
import type {HaFailure} from './errors';
import type {HassEntityState} from './hass';
import {usePushedState} from './pushed';
import type {PushedState} from './pushed';
import {haKeys, READ_RETRY_MS, readService, serviceResponse, watchDomains} from './transport';

watchDomains('lock', 'climate', 'cover');

export type VehicleAction =
  | 'lock'
  | 'unlock'
  | 'climateOn'
  | 'climateOff'
  | 'temperature'
  | 'defrostOn'
  | 'defrostOff'
  | 'driverSeatHeat'
  | 'passengerSeatHeat'
  | 'rearTrunkToggle';
export interface VehicleArgs {
  temperature?: number;
  option?: string;
  direction?: 'open' | 'close';
}

const finiteNumber = z.number().refine(Number.isFinite);
const seat = z.enum(['off', 'low', 'medium', 'high']);
const vehicleData = z.looseObject({
  batteryPercent: finiteNumber.optional(),
  rangeKm: finiteNumber.optional(),
  locked: z.boolean().optional(),
  trunk: z.enum(['open', 'closed']).optional(),
  // Tesla Fleet's gear (p/d/r/n), optional: it is disabled in HA by default.
  shiftState: z.enum(['p', 'd', 'r', 'n']).optional(),
  charging: z
    .looseObject({
      status: z.enum(['starting', 'charging', 'stopped', 'complete', 'disconnected']).optional(),
      powerKw: finiteNumber.optional(),
      endsAt: finiteNumber.optional(),
    })
    .optional(),
  climate: z
    .looseObject({
      status: z.enum(['off', 'heat_cool']).optional(),
      temperatureC: finiteNumber.optional(),
      targetTemperatureC: finiteNumber.optional(),
      minTemperatureC: finiteNumber.optional(),
      maxTemperatureC: finiteNumber.optional(),
      defrost: z.boolean().optional(),
      driverSeatHeat: seat.optional(),
      passengerSeatHeat: seat.optional(),
    })
    .optional(),
});
export type VehicleData = z.infer<typeof vehicleData>;

const vehicleRow = z.looseObject({
  deviceId: z.string().max(128),
  name: z.string().max(120),
  // HA's device model (Tesla Fleet), e.g. »Model Y«: the old screen's artwork and context are for a known model only.
  modelName: z.string().max(80).optional(),
  status: z.enum(['observed', 'stale', 'unavailable']),
  observedAt: finiteNumber.nullable().optional(),
  entities: z.record(z.string(), z.string()).default({}),
  controls: z.array(z.string()).max(16).default([]),
  data: vehicleData.nullable().optional(),
  fieldObservedAt: z.record(z.string(), finiteNumber).default({}),
  // When the car itself last reported each Tesla block (vehicle_state, climate_state, charge_state), in seconds: the
  // coordinator's own timestamps, never HA's optimistic write after a command (vehicle_control.read).
  reportedAt: z.record(z.string(), finiteNumber).optional(),
  connection: z
    // »unavailable«: HA's own link to the car is down (Tesla Fleet's status sensor unavailable): nothing can reach it.
    .looseObject({
      state: z.enum(['online', 'asleep', 'offline', 'unavailable']),
      since: finiteNumber.nullable().optional(),
    })
    .optional(),
  temperatureRange: z.looseObject({min: finiteNumber, max: finiteNumber, step: finiteNumber}).optional(),
  risk: z
    .looseObject({
      revision: z.number().int(),
      unresolved: z.record(z.string(), z.array(z.string())),
      pending: z.boolean(),
    })
    .nullable()
    .optional(),
});
export type VehicleRow = z.infer<typeof vehicleRow>;
export const vehicleStateSchema = z.looseObject({vehicles: z.array(vehicleRow).max(8)});
export type VehicleState = z.infer<typeof vehicleStateSchema>;

export const vehicleKey = (generation: number) => [...haKeys.read, 'vehicle', generation] as const;

export const VEHICLE_STATE: PushedState<VehicleState> = {
  type: 'podvoice/vehicle_subscribe',
  service: 'vehicle_panel_state',
  key: vehicleKey,
  schema: vehicleStateSchema,
};

// Tesla Fleet reads the car every ten minutes, so a cable just put in still said »ikke tilsluttet« (owner, 23 Dec).
// Someone looks at the car: the integration reads an awake car now (vehicle_control.refresh), and every minute while
// its own page stays open (`every`). It never wakes one, and what it read is pushed as any other change, so there is
// nothing to say here, whatever the answer.
const refreshSchema = z.looseObject({status: z.string()});
export const CAR_READ_MS = 61_000;
export function useReadWhileSeen(car: VehicleRow | null, seen: boolean, every = false) {
  const awake = seen && car?.connection?.state === 'online';
  const deviceId = car?.deviceId ?? '';
  useEffect(() => {
    if (!awake || !deviceId) return;
    const read = () => void readService('vehicle_refresh', {device_id: deviceId}, refreshSchema);
    read();
    if (!every) return;
    const timer = setInterval(read, CAR_READ_MS);
    return () => { clearInterval(timer); };
  }, [awake, deviceId, every]);
}

// Pushed by the integration when one of the car's entities changes or a command was answered (lib/ha/pushed.ts).
export function useVehicleState(generation: number) {
  return usePushedState(VEHICLE_STATE, generation);
}

// ---- Seneste hændelser: the car's recorded lock, trunk, climate and charging changes (podvoice.vehicle_history) ----

// Read in pages: the screen asks for the newest HISTORY_PAGE, and HISTORY_PAGE more per »Vis flere«.
export const HISTORY_PAGE = 5;
const historySchema = z.looseObject({
  status: z.enum(['observed', 'unavailable', 'unknown']),
  more: z.boolean().default(false),
  items: z
    .array(
      z.looseObject({
        at: finiteNumber,
        field: z.enum(['locked', 'trunk', 'climate', 'charging']),
        value: z.string().max(32),
      }),
    )
    .max(50)
    .default([]),
});
export type VehicleHistory = z.infer<typeof historySchema>;

export function useVehicleHistory(deviceId: string | null, generation: number, limit = HISTORY_PAGE) {
  const read = useQuery({
    queryKey: [...haKeys.read, 'vehicle-history', deviceId ?? '', generation, limit],
    enabled: !!deviceId,
    // A longer page keeps the rows already shown until it arrives (no empty moment, no blink).
    placeholderData: keepPreviousData,
    staleTime: 2000,
    gcTime: 60_000,
    refetchInterval: ({state}) => state.status === 'error' ? READ_RETRY_MS : 60_000,
    queryFn: async (): Promise<VehicleHistory> => {
      const result = await readService('vehicle_history', {device_id: deviceId ?? '', limit}, historySchema);
      if (!result.ok) throw queryFailure(result);
      return result.value;
    },
  });
  return {...read, data: useLast(`vehicle-history:${deviceId ?? ''}`, read.data)};
}

// ---- The confirmation the integration asks for ------------------------------------------------------------------

const confirmationSchema = z.looseObject({
  token: z.string().regex(/^[a-f0-9]{32}$/),
  expiresAt: finiteNumber,
  action: z.string(),
  label: z.string().max(80),
  args: z.record(z.string(), z.unknown()).default({}),
  effects: z.array(z.tuple([z.string(), z.string()])).max(3).default([]),
  nativeWakePossible: z.boolean().default(true),
  priorUnresolved: z.record(z.string(), z.array(z.string())).default({}),
  requiresOverride: z.boolean().default(false),
});
export type VehicleConfirmation = z.infer<typeof confirmationSchema>;

const commandReply = z.looseObject({
  outcome: z.enum(['accepted', 'rejected', 'unknown', 'confirmation_required']),
  reason: z.string().max(64).optional(),
  // The integration may be newer than the panel. Keep its outcome, never an unfamiliar error string.
  vehicleError: z.string().max(32).transform(code => Object.hasOwn(ERROR_TEXTS, code) ? code : undefined).optional(),
  confirmation: confirmationSchema.optional(),
  // The trunk the integration's fresh read showed as wished already: nothing was moved (vehicle_control._execute).
  alreadyAsWished: z.boolean().optional(),
});

export interface PendingConfirmation {
  deviceId: string;
  action: VehicleAction;
  args: VehicleArgs;
  confirmation: VehicleConfirmation;
  // performance.now() when it arrived: the dialog closes before the integration's 15 s run out.
  receivedAt: number;
}

export const useVehicleConfirm = create<{pending: PendingConfirmation | null}>(() => ({pending: null}));

// The last command the car did not need: the trunk was as wished already when the integration read it (»Bagagerummet
// var allerede åbent«). `at` is Date.now() when it was answered.
export interface VehicleAlready {
  deviceId: string;
  action: VehicleAction;
  args: VehicleArgs;
  at: number;
}
export const useVehicleAlready = create<{last: VehicleAlready | null}>(() => ({last: null}));
export const CONFIRM_WINDOW_MS = 14_000;

// HA's explicit service error (the integration's closed code) in the old Bil screen's words.
export const ERROR_TEXTS: Record<string, string> = {
  access_denied: 'Home Assistant afviste adgangen til bilen.',
  missing_scope: 'Tesla-forbindelsen mangler tilladelse til kommandoer.',
  vehicle_offline: 'Tesla melder, at bilen er offline.',
  wake_failed: 'Bilen kunne ikke vækkes.',
  no_response: 'Bilen svarede ikke.',
  low_power_mode_low_soc: 'Lavt batteri. Bilen er i strømsparetilstand.',
  rate_limited: 'Tesla afviser flere kommandoer lige nu · prøv igen senere.',
  refused: 'Bilen afviste kommandoen.',
  // The integration's own: the fresh read still did not say whether the trunk is open; nothing reached it.
  trunk_unknown: 'Bilen meldte ikke, om bagagerummet er åbent. Intet er sendt.',
};
export const UNKNOWN_OUTCOME = UNKNOWN_CAR_TEXT;
export const PENDING_TEXT = 'Svar mangler · Kontrollér bilen før en ny kommando.';
export const SETUP_FAILED = 'Betjeningen kunne ikke hentes.';

const ROLE: Record<VehicleAction, string> = {
  lock: 'locked',
  unlock: 'locked',
  climateOn: 'climate',
  climateOff: 'climate',
  temperature: 'climate',
  defrostOn: 'defrost',
  defrostOff: 'defrost',
  driverSeatHeat: 'driverSeat',
  passengerSeatHeat: 'passengerSeat',
  rearTrunkToggle: 'trunk',
};
// The car's own entity that shows an action's effect (its role in VehicleRow.entities).
export const vehicleRole = (action: VehicleAction) => ROLE[action];
export const actionFamily = (action: VehicleAction) =>
  action === 'rearTrunkToggle' ? 'trunk'
    : action === 'lock' || action === 'unlock' ? 'lock' : 'climate';
// The Tesla block whose own report proves an action's effect.
export const vehicleBlock = (action: VehicleAction) =>
  actionFamily(action) === 'climate' ? 'climate_state' : 'vehicle_state';
// One wish per setting, so the temperature, a seat and the defrost never replace each other's on the screen.
export const vehicleWishKey = (deviceId: string, action: VehicleAction) =>
  `vehicle:${deviceId}:${action === 'temperature' ? action : ROLE[action]}`;

// HA shows the action's effect on the car's own entity.
export function vehicleConfirms(action: VehicleAction, args: VehicleArgs) {
  return (entity: HassEntityState | null): boolean => {
    if (!entity) return false;
    const state = entity.state;
    switch (action) {
      case 'lock':
        return state === 'locked';
      case 'unlock':
        return state === 'unlocked';
      case 'climateOn':
        return !['off', 'unknown', 'unavailable'].includes(state);
      case 'climateOff':
        return state === 'off';
      case 'temperature':
        return entity.attributes.temperature === args.temperature;
      case 'defrostOn':
        return state === 'on';
      case 'defrostOff':
        return state === 'off';
      case 'driverSeatHeat':
      case 'passengerSeatHeat':
        return state === args.option;
      case 'rearTrunkToggle':
        return state === (args.direction === 'open' ? 'open' : 'closed');
    }
  };
}

const reasonText = (reason: string | undefined, vehicleError: string | undefined) =>
  vehicleError
    ? (ERROR_TEXTS[vehicleError] ?? ERROR_TEXTS.refused ?? '')
    : reason === 'command_pending'
      ? PENDING_TEXT
      : SETUP_FAILED;

// A typed vehicle_command response with an uncertain effect is different from the wall losing
// HA's response. A cause supplied by the integration does not make an unknown effect a refusal.
function vehicleFault({outcome, reason, vehicleError}: z.infer<typeof commandReply>): HaFailure['fault'] {
  if (outcome === 'unknown') {
    switch (vehicleError) {
      case 'low_power_mode_low_soc': return 'unknown_low_soc';
      case 'no_response': return 'unknown_no_response';
      case 'vehicle_offline': return 'unknown_vehicle_offline';
      case 'wake_failed': return 'unknown_wake_failed';
      case 'rate_limited': return 'unknown_rate_limited';
      case 'access_denied': case 'missing_scope': return 'unknown_policy';
      default: return 'unknown_service';
    }
  }
  if (vehicleError === 'access_denied' || vehicleError === 'missing_scope') return 'policy';
  if (vehicleError === 'rate_limited' || reason === 'too_many_confirmations') return 'rate_limited';
  if (reason === 'command_pending') return 'conflict';
  if (reason === 'vehicle_unavailable' || reason === 'setup_unavailable') return 'unavailable';
  return undefined;
}

type Reply = Awaited<ReturnType<typeof serviceResponse<z.infer<typeof commandReply>>>>;

// The integration's answer to »may I?« (its first step: HA's own state and the stored risk row; nothing reaches or
// wakes the car). A key that is held asks when the finger goes down and has the answer when it is full.
export interface VehicleOffer {
  reply: Reply;
  // performance.now() when it arrived (PendingConfirmation).
  receivedAt: number;
}

export interface VehicleSend {
  // `connection`: a car that is not online at the tap is woken by this command (»Vækker bilen…« until it is).
  car: Pick<VehicleRow, 'deviceId' | 'entities'> & Partial<Pick<VehicleRow, 'connection'>>;
  action: VehicleAction;
  args?: VehicleArgs;
  confirmation?: VehicleConfirmation;
  // The first step's answer, asked for already (offerVehicle): it is not asked for again.
  offer?: VehicleOffer;
}

// The actions whose first step is always a question (vehicle_control.CONFIRM) and whose key is held.
export type HeldAction = 'unlock' | 'rearTrunkToggle';
export const isHeldAction = (action: VehicleAction | null): action is HeldAction =>
  action === 'unlock' || action === 'rearTrunkToggle';

export async function offerVehicle({car, action, args = {}}: VehicleSend & {action: HeldAction},
  store: CommandStore = appCommands): Promise<VehicleOffer> {
  const reply = await serviceResponse(
    {domain: 'podvoice', service: 'vehicle_command', returnResponse: true,
      data: {device_id: car.deviceId, action, args: {...args}}},
    commandReply,
    store.source,
  );
  return {
    // A lost answer to the question is no unknown outcome: nothing was sent to the car.
    reply: !reply.ok && reply.outcome === 'unknown' ? {...reply, outcome: 'not_sent'} : reply,
    receivedAt: globalThis.performance.now(),
  };
}

// The key was held until it was full: the hold is the confirmation, so the offer's token goes to the car, once. An
// earlier request the car has not confirmed is a question a hold never answers: the dialog opens (nothing sent). No
// token, nothing sent: the refusal is told as after a tap.
export function heldVehicle({car, action, args, offer}: VehicleSend & {action: HeldAction; offer: VehicleOffer}):
  VehicleSend {
  const confirmation = offer.reply.ok && offer.reply.value.outcome === 'confirmation_required'
    ? offer.reply.value.confirmation : undefined;
  const request = {car, action, ...(args ? {args} : {})};
  return confirmation && !confirmation.requiresOverride ? {...request, confirmation} : {...request, offer};
}

// One explicit tap (or the dialog's confirm) → one podvoice.vehicle_command. A confirmation answer opens the dialog
// and ends the wish (nothing was sent to the car); a confirmed send waits for the car's entity, up to a minute
// because HA may have to wake the car.
export function vehicleCommands(store: CommandStore = appCommands, client?: QueryClient) {
  return ({car, action, args = {}, confirmation, offer}: VehicleSend) => {
    const key = vehicleWishKey(car.deviceId, action);
    const entityId = car.entities[ROLE[action]] ?? null;
    const data: Record<string, string | number | boolean | Record<string, string | number>> = {
      device_id: car.deviceId,
      action,
      args: {...args},
    };
    if (confirmation) {
      data.confirmation = confirmation.token;
      data.acknowledge_prior_unresolved = confirmation.requiresOverride;
    }
    const confirm = vehicleConfirms(action, args);
    // Diagnostics only. A failed request for an offer must not count as a car command.
    const preparing = !confirmation && ['unlock', 'rearTrunkToggle', 'climateOn'].includes(action);
    const waking = !!car.connection && car.connection.state !== 'online';
    store.send({
      key,
      entityId,
      value: {action, args, waking, preparing},
      timeoutMs: 60_000,
      stands: true,
      confirm,
      ...(entityId ? {observed: () => store.source.read(entityId)} : {}),
      call: async () => {
        const result = offer ? offer.reply : await serviceResponse(
          {domain: 'podvoice', service: 'vehicle_command', data, returnResponse: true},
          commandReply,
          store.source,
        );
        void client?.invalidateQueries({queryKey: [...haKeys.read, 'vehicle']});
        if (!result.ok) return result;
        const reply = result.value;
        if (reply.outcome === 'confirmation_required' && reply.confirmation) {
          useVehicleConfirm.setState({
            pending: {
              deviceId: car.deviceId,
              action,
              args,
              confirmation: reply.confirmation,
              receivedAt: offer?.receivedAt ?? globalThis.performance.now(),
            },
          });
          // Nothing reached the car: the tap's wish ends here; the dialog is the next step.
          store.settle(key, true);
          return {ok: true, response: reply};
        }
        if (reply.outcome === 'accepted' && reply.alreadyAsWished) {
          useVehicleAlready.setState({last: {deviceId: car.deviceId, action, args, at: Date.now()}});
          // Nothing was moved: no effect to wait for.
          store.settle(key, true);
          return {ok: true, response: reply};
        }
        if (reply.outcome === 'accepted') return {ok: true, response: reply};
        const fault = vehicleFault(reply);
        return {
          ok: false,
          outcome: reply.outcome === 'unknown' ? 'unknown' : 'rejected',
          reason: reasonText(reply.reason, reply.vehicleError),
          ...(fault ? {fault} : {}),
        };
      },
    });
  };
}

export function useVehicleCommands() {
  const client = useQueryClient();
  return vehicleCommands(appCommands, client);
}
