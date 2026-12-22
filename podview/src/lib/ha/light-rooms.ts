// Lys by room, as Home Assistant shows it: one model for the Lys page and Hjem's Lys widget. A room is an HA area
// with lights. A group light (Hue's room: `is_hue_group`; an HA light group: an `entity_id` member list) is the
// room's own power and brightness, never a lamp: it is left out of the lamp grid and of every count, and its state is
// the room's (»Tændt« also when the bulbs are unpowered). An unavailable lamp is shown as »Ikke forbundet« (dimmed,
// locked) but counts neither as on nor as off. Scenes are the area's `scene.*`; the active one
// is Hue's scene select (its state is the scene's name). Nothing is guessed: a scene without a brightness shows no %.
// A wish (a tap not yet confirmed by HA) is shown at once over HA's state (commands.ts).
import type {Room} from './catalog';
import {failed, inFlight} from './commands';
import type {Outcome, Wish} from './commands';
import type {HassEntityState} from './hass';
import {UNAVAILABLE} from './hass';
import {brightnessKey, lightModel, powerKey} from './lights';
import type {LightModel} from './lights';

export type Read = (entityId: string) => HassEntityState | null;
export type ReadWish = (key: string) => Wish | undefined;
export type ReadOutcome = (key: string) => Outcome | undefined;

// A group seen once stays a group, also when HA drops its attributes while it is unavailable.
const groups = new Set<string>();

export function isGroupLight(entity: HassEntityState | null): boolean {
  if (!entity) return false;
  const a = entity.attributes;
  if (a.is_hue_group === true || Array.isArray(a.entity_id)) groups.add(entity.entity_id);
  return groups.has(entity.entity_id);
}

export const sceneKey = (roomId: string) => `${roomId}:scene`;

const newest = (wishes: (Wish | undefined)[]) =>
  wishes.reduce<Wish | undefined>((last, wish) => wish && wish.seq > (last?.seq ?? 0) ? wish : last, undefined);

export interface LampView {
  entityId: string;
  name: string;
  /** HA reaches the lamp (not unavailable). */
  available: boolean;
  /** HA says on or off (an unavailable or unknown lamp does not). */
  known: boolean;
  on: boolean;
  dimmable: boolean;
  /** 1–100 while on and dimmable. */
  level: number | null;
  status: string;
  dot: 'on' | 'off' | 'unknown';
  /** The lamp's own tap that failed, while it is told. */
  failure: Wish | null;
}

export interface SceneView {
  entityId: string;
  name: string;
  /** Hue's own scene brightness in %, when the scene has one. */
  level: number | null;
}

export type RoomState = 'taendt' | 'slukket' | 'ukendt' | 'tom';

export interface RoomLights {
  id: string;
  name: string;
  /** This screen's own room. */
  own: boolean;
  /** The room's group light (its power and brightness), if HA has one. */
  group: string | null;
  lamps: LampView[];
  lampsOn: number;
  /** Lamps whose on/off HA knows. */
  lampsKnown: number;
  /** Every light of the room is known as a group or a lamp. Right after an HA restart HA holds a restored
   *  placeholder (`restored`) for a light whose integration has not loaded: it may be the room's Hue group, so no
   *  count is made from it. */
  resolved: boolean;
  state: RoomState;
  on: boolean;
  /** The room's level: the group's while it is on, else the brightest lit lamp's; null with nothing lit. */
  level: number | null;
  /** The room has something to dim (a dimmable group or lamp that is on). */
  dimmable: boolean;
  scenes: SceneView[];
  /** Hue's active-scene select, if HA has one for the room. */
  select: string | null;
  /** The active scene (the select's, or a scene tap on its way). */
  activeScene: string | null;
  /** A scene tap on its way (shown chosen before HA confirms it). */
  scenePending: boolean;
  /** A switch or level of the room or one of its lamps is on its way. */
  busy: boolean;
  /** The newest tap in the room that failed, on whichever control, while it is told. */
  failure: Wish | null;
}

const pct = (raw: unknown) => typeof raw === 'number' && raw >= 0 && raw <= 255
  ? Math.max(1, Math.round((raw / 255) * 100)) : null;

// A summary (Hjem's widget) reads only power and brightness; the colour modes that say whether a lamp dims are read
// for the page's controls alone, so a lamp HA describes oddly can only take down Lys, never Hjem.
function summary(entity: HassEntityState): LightModel {
  const name = entity.attributes.friendly_name;
  const on = entity.state === 'on';
  const level = on ? pct(entity.attributes.brightness) : null;
  return {entityId: entity.entity_id, name: typeof name === 'string' && name ? name.slice(0, 120) : entity.entity_id,
    available: !UNAVAILABLE.has(entity.state), on, dimmable: level !== null, brightness: level};
}

function lampView(entity: HassEntityState, wish: ReadWish, outcome: ReadOutcome, groupWish: Wish | undefined,
  detail: boolean): LampView {
  const model = detail ? lightModel(entity) : summary(entity);
  const unavailable = entity.state === 'unavailable';
  // Without a link to HA the last known state stays, in its own words (a tap then says it was not sent); the
  // screen dims its controls and K-Fresh says its age (Lights.tsx). Only a lamp HA itself does not know is unknown.
  const known = entity.state === 'on' || entity.state === 'off';
  const power = wish(powerKey(entity.entity_id));
  const level = wish(brightnessKey(entity.entity_id));
  // The room's switch (a group) speaks for every lamp it reaches until HA shows the result, except a lamp tapped
  // after it: the newest press wins, also once the lamp's own is confirmed. A chosen level is a lamp turned on.
  const mine = newest([power, level].filter(inFlight));
  const seq = Math.max(mine?.seq ?? 0, outcome(powerKey(entity.entity_id))?.seq ?? 0,
    outcome(brightnessKey(entity.entity_id))?.seq ?? 0);
  const spoken = inFlight(groupWish) && groupWish.seq > seq ? groupWish : mine;
  const on = !known ? false : spoken ? spoken.value !== false : model.on;
  const brightness = on && model.dimmable ? (inFlight(level) ? (level.value as number) : model.brightness) : null;
  return {
    entityId: entity.entity_id,
    name: model.name,
    available: !unavailable,
    known,
    on,
    dimmable: model.dimmable,
    level: brightness,
    status: unavailable ? 'Ikke forbundet' : !known ? 'Status ukendt' : on ? 'Tændt' : 'Slukket',
    dot: !known ? 'unknown' : on ? 'on' : 'off',
    failure: newest([power, level].filter(failed)) ?? null,
  };
}

function sceneName(entity: HassEntityState, room: string): string {
  const own = entity.attributes.name;
  if (typeof own === 'string' && own.trim()) return own.trim().slice(0, 80);
  let name = typeof entity.attributes.friendly_name === 'string' ? entity.attributes.friendly_name.trim() : '';
  while (room && name.toLocaleLowerCase('da-DK').startsWith(`${room.toLocaleLowerCase('da-DK')} `))
    name = name.slice(room.length + 1).trim();
  return (name || entity.entity_id).slice(0, 80);
}

// A Hue scene's `brightness` is 0–255 like a light's (Green: Alt lys 255, Slap af 143). 0 says nothing a family can use
// (»Aftenlys 0 %«), so a scene shows its level only from 1 % up; without one, nothing.
function sceneLevel(entity: HassEntityState): number | null {
  const raw = entity.attributes.brightness;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 255) return null;
  const level = Math.round((raw / 255) * 100);
  return level > 0 ? level : null;
}

const same = (a: string, b: string) => a.trim().toLocaleLowerCase('da-DK') === b.trim().toLocaleLowerCase('da-DK');

/** Without a link to HA the rooms are read from the last known states (they stay controllable: a tap says it was
 *  not sent). */
export function roomLights(room: Room, read: Read, wish: ReadWish, {own = false, detail = true,
  outcome = () => undefined}: {own?: boolean; detail?: boolean; outcome?: ReadOutcome} = {}): RoomLights {
  const entities = room.lights.map(read).filter((entity): entity is HassEntityState => !!entity);
  const groupEntities = entities.filter(isGroupLight);
  // The room's group: Hue's room group first, else a group whose members are this room's lamps.
  const group = groupEntities.find(entity => entity.attributes.hue_type === 'room') ?? groupEntities[0] ?? null;
  const groupWish = group ? wish(powerKey(group.entity_id)) : undefined;
  const lamps = entities.filter(entity => !isGroupLight(entity)).map(entity => lampView(entity, wish, outcome,
    groupWish, detail));
  const lampsKnown = lamps.filter(lamp => lamp.known).length;
  const lampsOn = lamps.filter(lamp => lamp.on).length;
  const resolved = entities.length === room.lights.length
    && entities.every(entity => isGroupLight(entity) || entity.attributes.restored !== true);
  // The room's own state is its group's when HA knows it (Hue's room group is on while its bulbs are unpowered):
  // the lamps then only add a lamp switched on that the group has not shown yet. Without a known group the lamps
  // HA reaches decide.
  const groupKnown = !!group && (group.state === 'on' || group.state === 'off');
  const groupOn = inFlight(groupWish) ? groupWish.value === true : group?.state === 'on';
  const known = groupKnown || lampsKnown > 0;
  const on = groupKnown ? groupOn || lampsOn > 0 : lampsOn > 0;
  const state: RoomState = !lamps.length && !group ? 'tom' : !known ? 'ukendt' : on ? 'taendt' : 'slukket';
  const groupModel = group ? (detail ? lightModel(group) : summary(group)) : null;
  const groupLevelWish = group ? wish(brightnessKey(group.entity_id)) : undefined;
  const groupLevel = group && groupModel?.dimmable && groupKnown
    ? inFlight(groupLevelWish) ? (groupLevelWish.value as number) : pct(group.attributes.brightness)
    : null;
  const lit = lamps.flatMap(lamp => (lamp.on && lamp.level !== null ? [lamp.level] : []));
  const level = state !== 'taendt' ? null
    : groupLevel !== null && (group?.state === 'on' || inFlight(groupLevelWish)) ? groupLevel
      : lit.length ? Math.max(...lit) : null;
  const dimmable = state === 'taendt' && (!!groupModel?.dimmable || lamps.some(lamp => lamp.on && lamp.dimmable));

  const scenes = (room.scenes ?? []).map(read).filter((entity): entity is HassEntityState => !!entity)
    .map(entity => ({entityId: entity.entity_id, name: sceneName(entity, room.name), level: sceneLevel(entity)}));
  const selects = (room.selects ?? []).map(read).filter((entity): entity is HassEntityState => !!entity)
    .filter(entity => Array.isArray(entity.attributes.options) && (entity.attributes.options as unknown[])
      .some(option => typeof option === 'string' && scenes.some(scene => same(scene.name, option))));
  const select = selects.find(entity => entity.entity_id.endsWith('_scene')) ?? selects[0] ?? null;
  const sceneWish = wish(sceneKey(room.id));
  const scenePending = inFlight(sceneWish) && scenes.some(scene => scene.entityId === sceneWish.value);
  const fromSelect = select ? scenes.find(scene => same(scene.name, select.state))?.entityId ?? null : null;
  return {
    id: room.id,
    name: room.name,
    own,
    group: group?.entity_id ?? null,
    lamps,
    lampsOn,
    lampsKnown,
    resolved,
    state,
    on: state === 'taendt',
    level,
    dimmable,
    scenes,
    select: select?.entity_id ?? null,
    activeScene: scenePending ? (sceneWish.value as string) : fromSelect,
    scenePending,
    busy: [groupWish, groupLevelWish, ...lamps.flatMap(lamp => [wish(powerKey(lamp.entityId)),
      wish(brightnessKey(lamp.entityId))])].some(inFlight),
    failure: newest([groupWish, groupLevelWish, sceneWish, ...lamps.map(lamp => lamp.failure ?? undefined)]
      .filter(failed)) ?? null,
  };
}

/** The rooms that have lights (a lamp or a group), this screen's room first. */
export function lightRooms(rooms: readonly Room[], ownId: string | null): Room[] {
  const lit = rooms.filter(room => room.lights.length > 0);
  return [...lit.filter(room => room.id === ownId), ...lit.filter(room => room.id !== ownId)];
}

/** Every entity a room's model reads (lights, scenes, selects). */
export function roomEntities(room: Room): string[] {
  return [...room.lights, ...(room.scenes ?? []), ...(room.selects ?? [])];
}

// The longest fact the S widget's context line shows whole (15 px in its 132 px): a longer scene name gives way to
// the count, never to an ellipsis.
export const FACT_CHARS = 16;

/** Hjem's Lys widget: ONE fact about this screen's room, never its name (the wall is that room's): the active scene,
 *  else how many of its lamps are on, else the room's level; off, whether the rest of the home is (»Stue tændt«,
 *  »2 rum tændt«, »Alt slukket«). Empty when the room's state is unknown, and lit while its lights are not
 *  resolved yet. */
export function roomFact(own: RoomLights, others: readonly RoomLights[]): string {
  if (own.state === 'ukendt' || own.state === 'tom') return '';
  if (own.on) {
    const scene = own.scenes.find(item => item.entityId === own.activeScene)?.name ?? '';
    if (scene && scene.length <= FACT_CHARS) return scene;
    // A count waits for the room's group to be known (an HA restart's placeholders): nothing rather than a guess.
    if (!own.resolved) return '';
    if (own.lampsKnown > 0) return `${String(own.lampsOn)} af ${String(own.lamps.length)} tændt`;
    return own.level === null ? 'Tændt' : `Lysstyrke ${String(own.level)} %`;
  }
  const lit = others.filter(room => room.on);
  if (!lit.length) return 'Alt slukket';
  const one = lit.length === 1 ? `${lit[0]?.name ?? ''} tændt` : '';
  return one && one.length <= FACT_CHARS ? one : `${String(lit.length)} rum tændt`;
}
