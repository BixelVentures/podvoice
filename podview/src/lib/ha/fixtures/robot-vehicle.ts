// Fake HA services and entities for Robot and Bil (installed by createFakeHass): a Roborock-like vacuum and a Tesla
// Fleet car, and the PodVoice integration's podvoice.robot_* / podvoice.vehicle_* services with the same rules as
// custom_components/podvoice/robot_control.py and vehicle_control.py (transport table, lock and the climate controls
// but climate on direct, a confirmation token for unlock, the trunk and climate on, overrides for earlier access or
// trunk requests the car has not reported yet (within two minutes); a lock never asks).
// The HA entity shows the effect a little later, unless the fake is silent.
import type {FakeHass} from '../ha-fixture';
import {entity} from '../ha-fixture';

const VACUUM = 'vacuum.qrevo';
const FEATURES = 4 | 8 | 16 | 8192;
// The car's charge cable and how current its read is: test knobs of the fake (patched like any entity).
const CHARGE = 'sensor.model_y_charging';
const FLEET = 'sensor.model_y_fleet_status';
const CAR = {
  locked: 'lock.model_y_lock',
  climate: 'climate.model_y_climate',
  defrost: 'switch.model_y_defrost',
  driverSeat: 'select.model_y_seat_heater_left',
  passengerSeat: 'select.model_y_seat_heater_right',
  trunk: 'cover.model_y_trunk',
};
const SEATS = ['off', 'low', 'medium', 'high'];
const EFFECT_MS = 60;

// action -> feature bit, the states that admit it, the state it leads to.
const TRANSPORT: Record<string, [number, string[], string]> = {
  resume: [8192, ['paused'], 'cleaning'],
  pause: [4, ['cleaning'], 'paused'],
  stop: [8, ['cleaning', 'paused', 'returning'], 'idle'],
  return: [16, ['cleaning', 'paused', 'idle'], 'returning'],
};
// action -> role, risk family, desired effect ('value' = from the arguments).
const ACTIONS: Record<string, [keyof typeof CAR, string, string]> = {
  lock: ['locked', 'access', 'locked'],
  unlock: ['locked', 'access', 'unlocked'],
  climateOn: ['climate', 'climate', 'on'],
  climateOff: ['climate', 'climate', 'off'],
  temperature: ['climate', 'temperature', 'value'],
  defrostOn: ['defrost', 'defrost', 'on'],
  defrostOff: ['defrost', 'defrost', 'off'],
  driverSeatHeat: ['driverSeat', 'driverSeat', 'value'],
  passengerSeatHeat: ['passengerSeat', 'passengerSeat', 'value'],
  rearTrunkToggle: ['trunk', 'trunk', 'actuate'],
};
const LABELS: Record<string, string> = {
  lock: 'Lås bilen',
  unlock: 'Lås op',
  climateOn: 'Tænd klima',
  climateOff: 'Sluk klima',
  temperature: 'Indstil temperatur',
  defrostOn: 'Tænd afrimning',
  defrostOff: 'Sluk afrimning',
  driverSeatHeat: 'Indstil førersæde',
  passengerSeatHeat: 'Indstil passagersæde',
};

interface Offer {
  action: string;
  args: string;
  effects: [string, string][];
  override: boolean;
  expiresAt: number;
}

export interface RobotVehicleFake {
  robot: boolean;
  vehicle: boolean;
  // A second vacuum / car in HA (the screens' segmented choice).
  secondRobot: boolean;
  secondCar: boolean;
  // The integration's journal of starts, newest last (podvoice.robot_cleaning_state's journal).
  journal: FakeJournal[];
  // The add-on's journal read: 'observed' or the honest addon_unavailable.
  addon: 'observed' | 'addon_unavailable';
  // The car's recorded changes (podvoice.vehicle_history); null: no recorder.
  history: {at: number; field: string; value: string}[] | null;
  // Every confirmed vehicle_command answer from now on (an integration error or an answer that never came).
  // `accepted` with alreadyAsWished: the integration's fresh read found the trunk as wished, nothing was moved.
  vehicleOutcome: null | {outcome: 'rejected' | 'unknown' | 'accepted'; reason?: string; vehicleError?: string;
    alreadyAsWished?: boolean};
  unresolved: Record<string, string[]>;
  // When each family's last send was settled (vehicle_control's since): the car's next report resolves it.
  since: Record<string, number>;
  offers: Map<string, Offer>;
  // When the car itself last reported (vehicle_control.read's reportedAt). null: the fake car reports every change HA
  // shows; a number (seconds): HA's changes are Tesla Fleet's optimistic writes and the car last reported then.
  carReportedAt: number | null;
  // Values the car reports over the fake's own (battery, range, gear): the screens draw a low battery and a drive.
  carOverride: Record<string, unknown>;
  // HA has the dock switches and the DND entities (false: an older HA or a dock without them).
  dock: boolean;
  dnd: boolean;
  /** The water is Extreme (custom water flow at the robot's distance 60), as robot_cleaning.py reads it. */
  extremeWater: boolean;
}

export interface FakeJournal {
  id: string;
  source: 'panel' | 'addon';
  recordedAt: number;
  outcome: 'accepted' | 'unknown';
  mapName: string;
  areaIds: string[];
  repeat: number;
  settings: Record<string, string>;
}

const controls = new WeakMap<FakeHass, RobotVehicleFake>();

// The Roborock-like robot's cleaning settings and floors (robot_cleaning.py reads the same from HA).
const SECOND_VACUUM = 'vacuum.s8';
const SELECTS = {
  cleaning_mode: 'select.qrevo_cleaning_mode',
  mop_intensity: 'select.qrevo_mop_intensity',
  mop_mode: 'select.qrevo_mop_mode',
  map: 'select.qrevo_selected_map',
} as const;
// The Qrevo on HA Green (30 Nov): its selects' and fan speed's own options. robot_cleaning.py adds »extreme« to the
// water (custom water flow at distance 60) where the robot reports custom water distance, as the Qrevo does.
const OPTIONS: Record<string, string[]> = {
  cleaning_mode: ['vacuum', 'vac_and_mop', 'mop', 'custom'],
  mop_intensity: ['off', 'low', 'medium', 'high', 'custom_water_flow', 'custom'],
  mop_mode: ['standard', 'deep', 'deep_plus', 'fast', 'custom'],
  suction: ['quiet', 'balanced', 'turbo', 'max', 'max_plus', 'off', 'custom'],
  map: ['Stueplan', '1. sal'],
};
const OFFERED: Record<string, string[]> = {...OPTIONS, mop_intensity: [...(OPTIONS.mop_intensity ?? []), 'extreme']};
const FLOORS: Record<string, {id: string; name: string}[]> = {
  Stueplan: [
    {id: 'entre', name: 'Entré'},
    {id: 'kokken', name: 'Køkkenalrum'},
    {id: 'stue', name: 'Stue'},
  ],
  '1. sal': [{id: 'kontor', name: 'Kontor'}],
};
const READY = ['idle', 'docked'];
// The dock's actions as HA 2026.11's Roborock dock switches, in the canvas order, and the robot's own Forstyr ikke
// (robot_base.py reads the same from HA).
const DOCK = {
  empty: 'switch.qrevo_dock_dust_emptying',
  wash: 'switch.qrevo_dock_mop_washing',
  dry: 'switch.qrevo_dock_mop_drying',
} as const;
const DND = {enabled: 'switch.qrevo_forstyr_ikke', start: 'time.qrevo_dnd_begin', end: 'time.qrevo_dnd_end'} as const;
const DOCK_ERROR = 'sensor.qrevo_dock_error';
const NO_ERROR = ['ok', 'none', 'no_error', '0'];
const revisionOf = (map: string) => (map === 'Stueplan' ? 'a' : 'b').repeat(64);

// The fake's switches for one createFakeHass (tests take the robot or the car away, or set the integration's answer).
export function robotVehicleFake(fake: FakeHass): RobotVehicleFake {
  const found = controls.get(fake);
  if (!found) throw new Error('robot-vehicle fake not installed');
  return found;
}

export function installRobotVehicleFake(fake: FakeHass): void {
  const state: RobotVehicleFake = {
    robot: true,
    vehicle: true,
    vehicleOutcome: null,
    carReportedAt: null,
    carOverride: {},
    unresolved: {access: [], climate: []},
    since: {},
    offers: new Map(),
    secondRobot: false,
    secondCar: false,
    dock: true,
    dnd: true,
    extremeWater: false,
    journal: [
      {
        id: '1'.repeat(32),
        source: 'addon',
        recordedAt: Date.now() / 1000 - 3600,
        outcome: 'accepted',
        mapName: 'Stueplan',
        areaIds: ['kokken', 'stue'],
        repeat: 2,
        settings: {cleaning_mode: 'vacuum', suction: 'turbo'},
      },
    ],
    addon: 'observed',
    history: [],
  };
  controls.set(fake, state);
  let serial = 0;
  const at = Date.now();
  const ids = [VACUUM, ...Object.values(CAR)];
  fake.addEntities(
    [
      entity(VACUUM, 'docked', {friendly_name: 'Qrevo', supported_features: FEATURES,
        fan_speed: 'balanced', fan_speed_list: OPTIONS.suction}, at),
      entity(SECOND_VACUUM, 'docked', {friendly_name: 'S8', supported_features: FEATURES}, at),
      entity(SELECTS.cleaning_mode, 'vac_and_mop', {options: OPTIONS.cleaning_mode}, at),
      entity(SELECTS.mop_intensity, 'medium', {options: OPTIONS.mop_intensity}, at),
      entity(SELECTS.mop_mode, 'standard', {options: OPTIONS.mop_mode}, at),
      entity(SELECTS.map, 'Stueplan', {options: OPTIONS.map}, at),
      entity(DOCK.empty, 'off', {}, at),
      entity(DOCK.wash, 'off', {}, at),
      entity(DOCK.dry, 'off', {}, at),
      entity(DOCK_ERROR, 'ok', {}, at),
      entity(DND.enabled, 'on', {}, at),
      entity(DND.start, '22:00:00', {}, at),
      entity(DND.end, '08:00:00', {}, at),
      entity(CAR.locked, 'locked', {friendly_name: 'Model Y Lås'}, at),
      entity(CAR.climate, 'off', {friendly_name: 'Model Y Klima', hvac_modes: ['off', 'heat_cool'],
        supported_features: 1 | 128 | 256, min_temp: 15, max_temp: 28, temperature: 21}, at),
      entity(CAR.defrost, 'off', {friendly_name: 'Model Y Afrimning'}, at),
      entity(CAR.driverSeat, 'off', {options: SEATS}, at),
      entity(CAR.passengerSeat, 'off', {options: SEATS}, at),
      entity(CAR.trunk, 'closed', {supported_features: 3}, at),
      entity(CHARGE, 'disconnected', {}, at),
      entity(FLEET, 'observed', {}, at),
    ],
    Object.fromEntries(
      ids.map(id => [
        id,
        id === VACUUM
          ? {entity_id: id, device_id: 'device-robot', platform: 'roborock'}
          : {entity_id: id, device_id: 'device-car', platform: 'tesla_fleet'},
      ]),
    ),
    {'device-robot': {id: 'device-robot', name: 'Qrevo'}, 'device-car': {id: 'device-car', name: 'Model Y'}},
  );
  const now = () => Date.now() / 1000;
  const current = (id: string) => fake.hass.states[id];
  const effect = (id: string, value: string | null, attributes: Record<string, unknown> = {}) => {
    if (fake.mode === 'silent') return;
    setTimeout(() => {
      fake.patch(id, value, attributes);
    }, EFFECT_MS);
  };

  // Pushed like the integration's panel_live.py: at subscribe, after each HA change and each service answer.
  fake.subscribers.set('podvoice/robot_subscribe', () => fake.answer('podvoice.robot_panel_state'));
  fake.subscribers.set('podvoice/vehicle_subscribe', () => fake.answer('podvoice.vehicle_panel_state'));
  fake.pushOnChange.add('podvoice/robot_subscribe');
  fake.pushOnChange.add('podvoice/vehicle_subscribe');

  // robot_base.py's dock rule: stop what runs, or start one action at rest in the dock without an error.
  const dockActions = () => {
    const vacuum = current(VACUUM);
    if (!state.dock || !vacuum) return [];
    const roles = Object.keys(DOCK) as (keyof typeof DOCK)[];
    const running = roles.filter(role => current(DOCK[role])?.state === 'on');
    if (running.length) return running.map(role => `${role}_stop`);
    if (vacuum.state !== 'docked' || !NO_ERROR.includes(current(DOCK_ERROR)?.state ?? '')) return [];
    return roles.filter(role => current(DOCK[role])?.state === 'off').map(role => `${role}_start`);
  };
  const clock = (id: string) => {
    const value = current(id)?.state ?? '';
    return /^\d\d:\d\d:\d\d$/.test(value) ? value.slice(0, 5) : null;
  };
  const latestStart = () => [...state.journal].reverse().find(item => item.outcome === 'accepted');
  fake.handle('podvoice.robot_panel_state', () => {
    const vacuum = current(VACUUM);
    if (!state.robot || !vacuum) return {response: {schema: 'podvoice.robot_panel.v1', robots: []}};
    const features = Number(vacuum.attributes.supported_features);
    const cleaning = vacuum.state === 'cleaning';
    const second = current(SECOND_VACUUM);
    const extra =
      state.secondRobot && second
        ? [
            {
              entityId: SECOND_VACUUM,
              name: 'S8',
              state: second.state,
              observedAt: Date.parse(second.last_updated) / 1000,
              supportedFeatures: FEATURES,
              actions: [],
              telemetry: [{key: 'battery', value: 64, unit: '%', updatedAt: now() - 10, stale: false}],
            },
          ]
        : [];
    return {
      response: {
        schema: 'podvoice.robot_panel.v1',
        robots: [
          {
            entityId: VACUUM,
            name: 'Qrevo',
            state: vacuum.state,
            observedAt: Date.parse(vacuum.last_updated) / 1000,
            supportedFeatures: features,
            actions: Object.entries(TRANSPORT)
              .filter(([, [bit, states]]) => (features & bit) !== 0 && states.includes(vacuum.state))
              .map(([action]) => action),
            telemetry: [
              {key: 'battery', value: 87, unit: '%', updatedAt: now() - 10, stale: false},
              {key: 'cleaning_area', value: 12.5, unit: 'm²', updatedAt: now() - 5, stale: false},
              {key: 'cleaning_time', value: 600, unit: 's', updatedAt: now() - 5, stale: false},
              {key: 'last_clean_end', value: now() - 7200, unit: null, updatedAt: now() - 7200, stale: false},
              {key: 'dock_error', value: current(DOCK_ERROR)?.state ?? 'ok', unit: null, updatedAt: now() - 60,
                stale: false},
              // The robot's consumable counters (A-Robot »Vedligehold«).
              {key: 'main_brush_time_left', value: 142, unit: 'h', updatedAt: now() - 60, stale: false},
              {key: 'side_brush_time_left', value: 64, unit: 'h', updatedAt: now() - 60, stale: false},
              {key: 'filter_time_left', value: 12, unit: 'h', updatedAt: now() - 60, stale: false},
              {key: 'sensor_time_left', value: 2, unit: 'h', updatedAt: now() - 60, stale: false},
              // The dock's counters, and the robot's own last start (also from the Roborock app).
              {key: 'cleaning_brush_time_left', value: 250, unit: 'h', updatedAt: now() - 60, stale: false},
              {key: 'strainer_time_left', value: -5, unit: 'h', updatedAt: now() - 60, stale: false},
              {key: 'last_clean_start', value: now() - 9000, unit: null, updatedAt: now() - 9000, stale: false},
              ...(cleaning
                ? [
                    {key: 'current_room', value: 'Køkken', unit: null, updatedAt: now() - 5, stale: false},
                    {key: 'clean_percent', value: 38, unit: '%', updatedAt: now() - 5, stale: false},
                  ]
                : []),
            ],
            dock: state.dock ? Object.entries(DOCK).map(([key, entityId]) => ({key, entityId})) : [],
            dockActions: dockActions(),
            ...(state.dnd ? {dnd: DND} : {}),
            // The Roborock cache's job while it works: the newest confirmed start's rooms and repeat.
            ...(['cleaning', 'paused', 'returning'].includes(vacuum.state) && latestStart()
              ? {job: {scope: 'selected', segmentIds: latestStart()?.areaIds.map((_, index) => 16 + index) ?? [],
                roomIds: latestStart()?.areaIds.map((_, index) => 16 + index) ?? [], repeat: latestStart()?.repeat ?? 1}}
              : {}),
          },
          ...extra,
        ],
      },
    };
  });

  fake.handle('podvoice.robot_command', data => {
    const vacuum = current(VACUUM);
    const rule = TRANSPORT[String(data.action)];
    if (!state.robot || !vacuum || !rule) return {response: {outcome: 'rejected', reason: 'state_unavailable'}};
    if (vacuum.state !== data.expected_state || vacuum.attributes.supported_features !== data.expected_features)
      return {response: {outcome: 'rejected', reason: 'changed_observation'}};
    const [bit, states, next] = rule;
    if ((FEATURES & bit) === 0 || !states.includes(vacuum.state))
      return {response: {outcome: 'rejected', reason: 'unsupported_action'}};
    effect(VACUUM, next);
    return {response: {outcome: 'accepted'}};
  });

  fake.handle('podvoice.robot_dock', data => {
    const vacuum = current(VACUUM);
    const operation = String(data.operation);
    const [role, verb] = operation.split('_') as [keyof typeof DOCK, string];
    if (!state.robot || !vacuum) return {response: {outcome: 'rejected', reason: 'state_unavailable'}};
    if (vacuum.state !== data.expected_state) return {response: {outcome: 'rejected', reason: 'changed_observation'}};
    if (!dockActions().includes(operation)) return {response: {outcome: 'rejected', reason: 'unsupported_action'}};
    effect(DOCK[role], verb === 'start' ? 'on' : 'off');
    return {response: {outcome: 'accepted'}};
  });

  fake.handle('podvoice.robot_dnd', data => {
    const vacuum = current(VACUUM);
    if (!state.robot || !vacuum || !state.dnd) return {response: {outcome: 'rejected', reason: 'unsupported_setting'}};
    const enabled = current(DND.enabled)?.state;
    const applied: string[] = [];
    if (typeof data.enabled === 'boolean') {
      if ((enabled === 'on') !== data.expected_enabled)
        return {response: {outcome: 'rejected', reason: 'changed_observation'}};
      if ((enabled === 'on') !== data.enabled) {
        effect(DND.enabled, data.enabled ? 'on' : 'off');
        applied.push('enabled');
      }
    }
    if (typeof data.start === 'string' && typeof data.end === 'string') {
      if (clock(DND.start) !== data.expected_start || clock(DND.end) !== data.expected_end)
        return {response: {outcome: 'rejected', reason: 'changed_observation'}};
      for (const part of ['start', 'end'] as const) {
        if (clock(DND[part]) === data[part]) continue;
        effect(DND[part], `${String(data[part])}:00`);
        applied.push(part);
      }
    }
    return {response: {outcome: 'accepted', applied}};
  });

  // ---- Rooms, settings, recipes and the journal (robot_cleaning.py's rules) ------------------------------------

  const settingRows = (entityId: string) => {
    if (entityId !== VACUUM) return [];
    const vacuum = current(VACUUM);
    const rows = (['cleaning_mode', 'mop_intensity', 'mop_mode'] as const).map(key => {
      const value = current(SELECTS[key])?.state ?? null;
      return {key, entityId: SELECTS[key], options: OFFERED[key] ?? [],
        current: key === 'mop_intensity' && value === 'custom_water_flow' && state.extremeWater ? 'extreme' : value};
    });
    return [
      ...rows,
      {key: 'suction', entityId: VACUUM, options: OPTIONS.suction ?? [],
        current: typeof vacuum?.attributes.fan_speed === 'string' ? vacuum.attributes.fan_speed : null},
      {key: 'map', entityId: SELECTS.map, options: OPTIONS.map ?? [], current: current(SELECTS.map)?.state ?? null},
    ];
  };
  const floor = () => current(SELECTS.map)?.state ?? 'Stueplan';
  const blocked = () => state.journal.some(item => item.outcome === 'unknown' && item.source === 'panel');
  const journalItems = (entityId: string) => {
    if (entityId !== VACUUM) return [];
    const rooms = FLOORS[floor()] ?? [];
    return [...state.journal]
      .filter(item => state.addon === 'observed' || item.source === 'panel')
      .reverse()
      .map(item => ({
        ...item,
        acceptedAt: item.outcome === 'accepted' ? item.recordedAt + 1 : null,
        areaNames: item.areaIds.map(id => rooms.find(room => room.id === id)?.name ?? null),
        reusable:
          item.outcome === 'accepted' &&
          item.mapName === floor() &&
          item.areaIds.every(id => rooms.some(room => room.id === id)) &&
          Object.entries(item.settings).every(([key, value]) => (OFFERED[key] ?? []).includes(value)),
      }));
  };

  fake.handle('podvoice.robot_cleaning_state', data => {
    const entityId = String(data.entity_id);
    const vacuum = current(entityId);
    if (!state.robot || !vacuum) return {response: {schema: 'podvoice.robot_cleaning.v1', entityId, status: 'unknown'}};
    const own = entityId === VACUUM;
    return {
      response: {
        schema: 'podvoice.robot_cleaning.v1',
        entityId,
        status: 'observed',
        state: vacuum.state,
        revision: own ? revisionOf(floor()) : 'c'.repeat(64),
        mapName: own ? floor() : null,
        rooms: own ? FLOORS[floor()] : [],
        repeat: {min: 1, max: own ? 2 : 1},
        settings: settingRows(entityId),
        startable: own,
        reason: own ? null : 'area_mapping_not_configured',
        blocked: own && blocked(),
        journal: {status: 'observed', addon: state.addon, items: journalItems(entityId)},
      },
    };
  });

  fake.handle('podvoice.robot_setting', data => {
    const vacuum = current(String(data.entity_id));
    const row = settingRows(String(data.entity_id)).find(item => item.key === data.key);
    if (!state.robot || !vacuum) return {response: {outcome: 'rejected', reason: 'state_unavailable'}};
    if (!row || row.entityId !== data.setting_entity_id || !row.options.includes(String(data.value)))
      return {response: {outcome: 'rejected', reason: 'unsupported_setting'}};
    if (row.key === 'map' && !READY.includes(vacuum.state))
      return {response: {outcome: 'rejected', reason: 'not_ready'}};
    if ((data.expected_current ?? null) !== row.current)
      return {response: {outcome: 'rejected', reason: 'changed_observation'}};
    if (row.key === 'suction') effect(VACUUM, null, {fan_speed: data.value});
    else if (row.key === 'mop_intensity') {
      state.extremeWater = data.value === 'extreme';
      effect(row.entityId, data.value === 'extreme' ? 'custom_water_flow' : String(data.value));
    } else effect(row.entityId, String(data.value));
    return {response: {outcome: 'accepted'}};
  });

  fake.handle('podvoice.robot_start', data => {
    const vacuum = current(String(data.entity_id));
    const reject = (reason: string) => ({response: {outcome: 'rejected', reason}});
    if (!state.robot || !vacuum || data.entity_id !== VACUUM) return reject('state_unavailable');
    if (vacuum.state !== data.expected_state) return reject('changed_observation');
    if (!READY.includes(vacuum.state)) return reject('not_ready');
    if (data.revision !== revisionOf(floor())) return reject('changed_observation');
    const rooms = FLOORS[floor()] ?? [];
    const areaIds = data.area_ids as string[];
    if (!areaIds.every(id => rooms.some(room => room.id === id))) return reject('unknown_room');
    const repeat = Number(data.repeat ?? 1);
    if (repeat < 1 || repeat > 2) return reject('unsupported_repeat');
    const chosen = (data.settings ?? {}) as Record<string, string>;
    if (!Object.entries(chosen).every(([key, value]) => key !== 'map' && (OFFERED[key] ?? []).includes(value)))
      return reject('unsupported_setting');
    if (blocked()) return reject('previous_unknown');
    if (typeof data.recipe_id === 'string') {
      const recipe = journalItems(VACUUM).find(item => item.id === data.recipe_id);
      if (
        !recipe?.reusable ||
        JSON.stringify(recipe.areaIds) !== JSON.stringify(areaIds) ||
        recipe.repeat !== repeat ||
        JSON.stringify(Object.entries(recipe.settings).sort()) !== JSON.stringify(Object.entries(chosen).sort())
      )
        return reject('recipe_changed');
    }
    for (const [key, value] of Object.entries(chosen)) {
      if (key === 'mop_intensity') state.extremeWater = value === 'extreme';
      if (key === 'suction') fake.patch(VACUUM, null, {fan_speed: value});
      else fake.patch(SELECTS[key as keyof typeof SELECTS], value === 'extreme' ? 'custom_water_flow' : value);
    }
    serial += 1;
    state.journal.push({
      id: String(serial).padStart(32, 'f'),
      source: 'panel',
      recordedAt: now(),
      outcome: fake.mode === 'silent' ? 'unknown' : 'accepted',
      mapName: floor(),
      areaIds,
      repeat,
      settings: chosen,
    });
    effect(VACUUM, 'cleaning');
    return {response: {outcome: 'accepted'}};
  });

  const seat = (id: string) => {
    const value = current(id)?.state;
    return value && SEATS.includes(value) ? {value} : {};
  };
  const carData = () => ({...ownCarData(), ...state.carOverride});
  const ownCarData = () => {
    const lock = current(CAR.locked)?.state;
    const climate = current(CAR.climate);
    const trunk = current(CAR.trunk)?.state;
    return {
      batteryPercent: 71,
      rangeKm: 320.4,
      ...(lock === 'locked' || lock === 'unlocked' ? {locked: lock === 'locked'} : {}),
      // Offline after a Tesla Fleet reload the cover renders the missing rt as open: the integration has no trunk.
      ...((trunk === 'open' || trunk === 'closed') && current(FLEET)?.state !== 'offline' ? {trunk} : {}),
      charging: current(CHARGE)?.state === 'charging'
        ? {status: 'charging', powerKw: 11, endsAt: now() + 2 * 3600}
        : {status: current(CHARGE)?.state ?? 'disconnected'},
      climate: {
        ...(climate?.state === 'off' || climate?.state === 'heat_cool' ? {status: climate.state} : {}),
        temperatureC: 9.5,
        targetTemperatureC: climate?.attributes.temperature,
        defrost: current(CAR.defrost)?.state === 'on',
        ...(seat(CAR.driverSeat).value ? {driverSeatHeat: seat(CAR.driverSeat).value} : {}),
        ...(seat(CAR.passengerSeat).value ? {passengerSeatHeat: seat(CAR.passengerSeat).value} : {}),
      },
    };
  };

  const updated = (...ids: string[]) =>
    Math.max(...ids.map(id => Date.parse(current(id)?.last_updated ?? '') / 1000).filter(Number.isFinite), 0);
  const reportedAt = () => state.carReportedAt === null
    ? {vehicle_state: updated(CAR.locked, CAR.trunk),
      climate_state: updated(CAR.climate, CAR.defrost, CAR.driverSeat, CAR.passengerSeat)}
    : {vehicle_state: state.carReportedAt, climate_state: state.carReportedAt};

  fake.handle('podvoice.vehicle_panel_state', () => {
    if (!state.vehicle) return {response: {schema: 'podvoice.vehicle_panel.v1', vehicles: []}};
    const second = state.secondCar
      ? [
          {
            deviceId: 'device-car-2',
            name: 'Model 3',
            modelName: 'Model 3',
            status: 'observed',
            observedAt: now() - 120,
            entities: {},
            controls: [],
            data: {batteryPercent: 44, rangeKm: 210, locked: true, charging: {status: 'charging', powerKw: 11}},
            fieldObservedAt: {},
            connection: {state: 'online', since: null},
            risk: {revision: 0, unresolved: {access: [], climate: []}, pending: false},
          },
        ]
      : [];
    return {
      response: {
        schema: 'podvoice.vehicle_panel.v1',
        vehicles: [
          ...second,
          {
            deviceId: 'device-car',
            name: 'Model Y',
            modelName: 'Model Y',
            // The fleet knob: 'stale' (an old read), 'offline' (away for 11 h, the climate seen 1,5 h before that),
            // 'online', else asleep.
            status: ['stale', 'offline'].includes(current(FLEET)?.state ?? '') ? 'stale' : 'observed',
            observedAt: current(FLEET)?.state === 'stale' ? now() - 7200
              : current(FLEET)?.state === 'offline' ? now() - 12.5 * 3600 : now() - 60,
            entities: {...CAR, batteryPercent: 'sensor.model_y_battery_level'},
            controls: Object.keys(ACTIONS).sort(),
            data: carData(),
            fieldObservedAt: current(FLEET)?.state === 'offline'
              ? {'climate.status': now() - 12.5 * 3600, locked: now() - 11 * 3600, batteryPercent: now() - 11 * 3600}
              : {},
            connection: current(FLEET)?.state === 'offline' ? {state: 'offline', since: now() - 11 * 3600}
              // A car whose climate runs or that charges is awake (Tesla sleeps only when neither does).
              : {state: current(FLEET)?.state === 'online' || current(CAR.climate)?.state === 'heat_cool'
                || current(CHARGE)?.state === 'charging' ? 'online' : 'asleep', since: null},
            temperatureRange: {min: 15, max: 28, step: 0.5},
            reportedAt: reportedAt(),
            risk: {revision: 0, unresolved: resolved(), pending: false},
          },
        ],
      },
    };
  });

  fake.handle('podvoice.vehicle_refresh', () => ({response: {status: 'current'}}));

  fake.handle('podvoice.vehicle_history', data => {
    if (!state.vehicle || !['device-car', 'device-car-2'].includes(String(data.device_id)))
      return {response: {status: 'unknown', items: []}};
    if (state.history === null) return {response: {status: 'unavailable', items: []}};
    // A page: the newest `limit` (the integration's default 20) and whether there are more.
    const limit = typeof data.limit === 'number' ? data.limit : 20;
    const items = [...state.history].sort((a, b) => b.at - a.at);
    return {response: {status: 'observed', items: items.slice(0, limit), more: items.length > limit}};
  });

  // vehicle_control._resolved: a family the car has reported since its send, or older than RESOLVE_SECONDS, is clear.
  const resolved = (): Record<string, string[]> => {
    const reports: Record<string, number> = reportedAt();
    return Object.fromEntries(Object.entries(state.unresolved).map(([family, values]) => {
      const sent = state.since[family];
      const report = reports[family === 'access' || family === 'trunk' ? 'vehicle_state' : 'climate_state'] ?? 0;
      return [family, sent !== undefined && now() <= sent + 120 && !(report > sent) ? values : []];
    }));
  };
  const remember = (family: string, desired: string) => {
    const known = new Set([...(resolved()[family] ?? []), desired]);
    state.unresolved = {...state.unresolved, [family]: [...known].sort()};
    state.since = {...state.since, [family]: now()};
  };
  const execute = (action: string, args: Record<string, unknown>, effects: [string, string][]) => {
    const answer = {retryAllowed: false, physicalResultVerified: false};
    if (state.vehicleOutcome) {
      if (state.vehicleOutcome.outcome === 'unknown') {
        for (const [family, desired] of effects) remember(family, desired);
      }
      return {response: {...answer, ...state.vehicleOutcome}};
    }
    for (const [family, desired] of effects) remember(family, desired);
    const id = CAR[ACTIONS[action]?.[0] ?? 'locked'];
    const next: Record<string, string | null> = {
      lock: 'locked',
      unlock: 'unlocked',
      climateOn: 'heat_cool',
      climateOff: 'off',
      defrostOn: 'on',
      defrostOff: 'off',
      rearTrunkToggle: args.direction === 'open' ? 'open' : 'closed',
      temperature: null,
    };
    if (action === 'temperature') effect(id, null, {temperature: args.temperature});
    else effect(id, next[action] ?? String(args.option));
    return {response: {...answer, outcome: 'accepted'}};
  };

  fake.handle('podvoice.vehicle_command', data => {
    const action = String(data.action);
    const args = (data.args ?? {}) as Record<string, unknown>;
    const token = typeof data.confirmation === 'string' ? data.confirmation : '';
    const rejected = (reason: string) => ({
      response: {outcome: 'rejected', reason, retryAllowed: false, physicalResultVerified: false},
    });
    const rule = ACTIONS[action];
    if (!state.vehicle || !rule) return rejected('vehicle_unavailable');
    if (token) {
      const offer = state.offers.get(token);
      state.offers.delete(token);
      if (offer?.action !== action || offer.args !== JSON.stringify(args)) return rejected('confirmation_unknown');
      if (now() > offer.expiresAt) return rejected('confirmation_expired');
      if (data.acknowledge_prior_unresolved !== offer.override) return rejected('acknowledgement_required');
      return execute(action, args, offer.effects);
    }
    const [, family, fixed] = rule;
    const desired = fixed === 'value' ? String(args.temperature ?? args.option) : fixed;
    const effects: [string, string][] = [[family, desired]];
    if (action.endsWith('SeatHeat') && desired !== 'off') effects.push(['climate', 'on']);
    if (action === 'defrostOn') effects.push(['climate', 'on']);
    if (action === 'defrostOff') effects.push(['climate', 'on'], ['climate', 'off']);
    const unresolved = resolved();
    const override = effects.some(
      ([name, value]) =>
        (name === 'trunk' || (name === 'access' && value !== 'locked')) &&
        ((unresolved[name] ?? []).some(item => item !== value) || (name === 'trunk' &&
          !!unresolved[name]?.length)),
    );
    if (!['unlock', 'rearTrunkToggle', 'climateOn'].includes(action) && !override) return execute(action, args, effects);
    serial += 1;
    const tokenId = String(serial).padStart(32, '0');
    const expiresAt = now() + 15;
    state.offers.set(tokenId, {action, args: JSON.stringify(args), effects, override, expiresAt});
    const label =
      action === 'rearTrunkToggle' ? (args.direction === 'open' ? 'Åbn bagagerum' : 'Luk bagagerum') : LABELS[action];
    return {
      response: {
        outcome: 'confirmation_required',
        confirmation: {
          token: tokenId,
          expiresAt,
          action,
          label,
          args,
          effects,
          requiresConfirmation: true,
          nativeWakePossible: true,
          priorUnresolved: unresolved,
          riskRevision: 0,
          requiresOverride: override,
        },
      },
    };
  });
}
