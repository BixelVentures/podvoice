// Robot on HA, below the hero (A-Robot): »Rum« (the floor's rooms as chips with a dot, »Vælg alle«, the plan picker;
// while the robot works the same chips, locked, with the trip's rooms chosen), »Rengøringsvalg« (Type as the main
// choice, then Sugeevne, Vandmængde, Rute and Antal gange, each Type with the old screen's choices), and »Seneste
// ture« (one line per trip) beside »Vedligehold« (the tasks). The data is podvoice.robot_cleaning_state
// (lib/ha/robot.ts) and the vacuum's own HA entities. At rest the choices are the next start's draft (UI state, per
// robot); the hero's Start sends it once to the integration, which checks rooms, settings and recipe again against
// what HA shows, and the vacuum cleaning is its proof. While the robot works the same rows set the setting directly,
// one tap one podvoice.robot_setting, HA's select its proof. »Vælg igen« fills the draft from a journal entry, and the
// next start names that recipe. Nothing is locked or resent.
import {useEffect, useId, useRef, useState} from 'react';
import {create, useStore} from 'zustand';
import {OUTCOME} from '../../lib/ha/outcome';
import {choiceLabel, cleaningMode, irrelevantSetting, settingConcept, settingLabel, visibleSettingChoices}
  from '../../screens/robot/model';
import {commands} from '../../lib/ha/commands';
import type {Wish} from '../../lib/ha/commands';
import type {HassEntityState} from '../../lib/ha/hass';
import {SETTING_ORDER, settingWishKey, useRobotCleaning, useRobotCleaningCommands} from '../../lib/ha/robot';
import type {JournalItem, RobotCleaning, RobotRow, RobotSetting, SettingKey, StartRequest} from '../../lib/ha/robot';
import {robotValue} from '../../lib/robot/observation';
import type {TelemetryRow} from '../../lib/robot/observation';
import {useEntities} from '../../lib/ha/transport';
import {
  Button, CareRow, ChoiceTile, cx, DotChip, EventList, Notice, OptionsCard, SectionTitle, Segment, segmentSlots,
  SettingRow, Sheet, useEventPages,
} from '../../ui';
import type {GlyphName} from '../../ui';
import {wishNotice} from '../ui';

export const READY = new Set(['idle', 'docked']);
export const UNKNOWN_START = 'Tidligere start er uvis; kontrollér robotten, gentag ikke';
const pending = (wish: Wish | undefined) => wish?.phase === 'sending' || wish?.phase === 'awaiting';

// ---- The draft: what the user picked for the next start, per robot (UI state only) -------------------------------

type Settings = Partial<Record<SettingKey, string>>;

export interface Draft {
  areaIds: string[];
  repeat: number | null;
  settings: Settings;
  // The journal entry the draft was filled from, while it is unchanged.
  recipeId: string | null;
  // Each Type's own choices, kept when the user switches Type and back (the old screen's mode drafts).
  types?: Partial<Record<string, {settings: Settings; repeat: number | null}>>;
}
const EMPTY: Draft = {areaIds: [], repeat: null, settings: {}, recipeId: null};

export const useRobotDraft = create<{drafts: Record<string, Draft | undefined>}>(() => ({drafts: {}}));
const setDraft = (entityId: string, next: (draft: Draft) => Draft) => {
  useRobotDraft.setState(state => ({
    drafts: {...state.drafts, [entityId]: next(state.drafts[entityId] ?? EMPTY)},
  }));
};
// A hand edit: the draft no longer is the recipe it was filled from.
const edit = (entityId: string, next: (draft: Draft) => Draft) => {
  setDraft(entityId, current => ({...next(current), recipeId: null}));
};

// The settings a draft starts from: what HA shows now, unless the user chose otherwise.
function draftSettings(cleaning: RobotCleaning, live: Record<string, string | null>, draft: Draft) {
  const result: Settings = {};
  for (const row of cleaning.settings) {
    if (row.key === 'map') continue;
    const chosen = draft.settings[row.key] ?? live[row.key] ?? row.current;
    if (chosen && row.options.includes(chosen)) result[row.key] = chosen;
  }
  return result;
}

// The newest journal entry that can still be started as it was.
export const latestRecipe = (cleaning: RobotCleaning): JournalItem | null =>
  cleaning.journal.items.find(item => item.reusable) ?? null;

/** »Vælg igen«: the draft becomes a journal entry's rooms, repeat and settings, and the next start names it. */
export function chooseRecipe(entityId: string, recipe: JournalItem) {
  setDraft(entityId, () => ({areaIds: [...recipe.areaIds], repeat: recipe.repeat, settings: {...recipe.settings},
    recipeId: recipe.id}));
}

const descriptor = (row: Pick<RobotSetting, 'key'>) => ({settingKey: row.key === 'suction' ? 'suction' : row.key});
const times = (count: number) => `${String(count)} ${count === 1 ? 'gang' : 'gange'}`;

// A setting's value as the old screen words it (model.ts choiceLabel), or the value itself.
export function valueLabel(key: SettingKey, value: string): string {
  if (key === 'map') return value;
  return choiceLabel(descriptor({key}), {id: value, label: value});
}

function settingChoices(row: RobotSetting) {
  const d = descriptor(row);
  const offered = row.options.map(option => ({id: option, label: option}));
  return visibleSettingChoices(d, offered).map(choice => ({id: choice.id, label: choiceLabel(d, choice)}));
}

// ---- The old screen's choices per Type (robot-control-panel.js productModeChoices, its presets and mode drafts) ----

// What a Type does not offer of what the robot has: Støvsug og vask has no Maks.+, and neither it nor Støvsug has the
// mop's Grundig and Grundig+ routes. Vask has every route; Sugeevne and Vandmængde are hidden where they do nothing.
const NOT_IN_TYPE: Partial<Record<string, Partial<Record<string, readonly string[]>>>> = {
  both: {suction: ['max_plus'], mop_mode: ['deep', 'deep_plus']},
  vacuum: {mop_mode: ['deep', 'deep_plus']},
};
const TYPES = ['both', 'vacuum', 'mop'] as const;
// Type's tiles: the disc for vacuuming, the drop for mopping, both for both.
const TYPE_GLYPHS: Partial<Record<string, readonly GlyphName[]>> = {both: ['robot', 'wash'], vacuum: ['robot'],
  mop: ['wash']};

/** A setting's choices under a Type (its cleaning mode: both, vacuum, mop), as the old screen showed them. */
export function typeChoices(row: RobotSetting, mode: string | null) {
  const hidden = (mode ? NOT_IN_TYPE[mode]?.[settingConcept(descriptor(row))] : undefined) ?? [];
  return settingChoices(row).filter(choice => !hidden.includes(choice.id));
}

// A Type chosen for the first time starts from the old screen's presets: Balanceret, Mellem and Standard.
const PRESETS: Partial<Record<string, readonly string[]>> = {
  suction: ['balanced'], water: ['medium', 'moderate'], mop_mode: ['standard'],
};

/** Type → another Type: this Type's choices are kept for later, the other's come back (or its presets); the settings
 * the new Type does not use stay as they were, and Antal gange starts at 1. */
export function switchType(cleaning: RobotCleaning, live: Record<string, string | null>, draft: Draft,
  next: string): Draft {
  const chosen = draftSettings(cleaning, live, draft);
  const types = {...draft.types, ...(chosen.cleaning_mode ? {[chosen.cleaning_mode]: {settings: chosen,
    repeat: draft.repeat}} : {})};
  const saved = types[next];
  if (saved) return {...draft, settings: {...saved.settings, cleaning_mode: next}, repeat: saved.repeat, types};
  const mode = cleaningMode(next);
  const settings: Settings = {...chosen, cleaning_mode: next};
  for (const row of ordered(cleaning.settings)) {
    const concept = settingConcept(descriptor(row));
    const preset = PRESETS[concept];
    if (!preset || irrelevantSetting(concept, mode)) continue;
    const match = row.options.filter(option => preset.includes(option));
    if (match.length === 1 && match[0]) settings[row.key] = match[0];
  }
  return {...draft, settings, repeat: 1, types};
}

/** The width rule: the longest choice row on the screen (any Type, Antal gange too) is the full width. */
export function choiceSlots(cleaning: RobotCleaning): number {
  const counts = ordered(cleaning.settings).flatMap(row => TYPES.map(mode => typeChoices(row, mode).length));
  return segmentSlots(cleaning.repeat.max > 1 ? cleaning.repeat.max : 0, ...counts);
}

/** The old screen's note when HA's value is one this Type does not offer (Tilpasset, Fra, Maks.+ in Støvsug og vask). */
const notOffered = (key: SettingKey, value: string) =>
  `Aktuel indstilling: ${valueLabel(key, value)}. Kan ikke vælges her; vælg et andet niveau.`;

const ordered = (rows: RobotSetting[]) =>
  [...rows]
    .filter(row => row.key !== 'map')
    .sort((a, b) => SETTING_ORDER.indexOf(a.key) - SETTING_ORDER.indexOf(b.key));

// ---- The cleaning read and HA's live settings ----------------------------------------------------------------------

function useLiveSettings(cleaning: RobotCleaning | undefined, vacuum: HassEntityState | null) {
  const rows = cleaning?.settings ?? [];
  const ids = rows.filter(row => row.key !== 'suction').map(row => row.entityId);
  const states = useEntities(ids);
  const live: Record<string, string | null> = {};
  for (const row of rows) {
    if (row.key === 'suction') {
      const speed = vacuum?.attributes.fan_speed;
      live[row.key] = typeof speed === 'string' ? speed : row.current;
    } else {
      const state = states[ids.indexOf(row.entityId)]?.state;
      // Extreme is custom water flow with the robot's own distance; the integration's read says which it is.
      live[row.key] = state === 'custom_water_flow' && row.current === 'extreme' ? 'extreme'
        : state && row.options.includes(state) ? state : row.current;
    }
  }
  return live;
}

export interface CleaningView {
  read: ReturnType<typeof useRobotCleaning>;
  cleaning: RobotCleaning | undefined;
  live: Record<string, string | null>;
  state: string;
  rest: boolean;
}

/** The robot's rooms, settings and journal, re-read when the vacuum's state or floor changes. */
export function useCleaning(entityId: string, vacuum: HassEntityState | null, generation: number): CleaningView {
  const read = useRobotCleaning(entityId, generation);
  const cleaning = read.data?.status === 'observed' ? read.data : undefined;
  const live = useLiveSettings(cleaning, vacuum);
  const state = vacuum?.state ?? cleaning?.state ?? '';
  const {refetch} = read;
  // A new robot state or floor changes what may be started and which rooms the floor has: read again now.
  const seen = useRef(`${state}|${live.map ?? ''}`);
  useEffect(() => {
    const now = `${state}|${live.map ?? ''}`;
    if (seen.current === now) return;
    seen.current = now;
    if (state) void refetch();
  }, [state, live.map, refetch]);
  return {read, cleaning, live, state, rest: READY.has(state)};
}

/** The draft as the screen reads it (re-renders on every edit). */
export function useDraft(entityId: string): Draft {
  return useRobotDraft(state => state.drafts[entityId]) ?? EMPTY;
}

// ---- The start: what the hero's Start sends --------------------------------------------------------------------

export interface StartOffer {
  /** »Start i Køkkenalrum«, »Start · 3 rum«, »Start · alle rum« (nothing chosen) or »Ingen rum«. */
  label: string;
  /** The request a press sends, or null while it cannot (no room on the floor, not startable, blocked). */
  request: StartRequest | null;
}

// Antal gange starts at 1 (G7 ruling): Start is never held back by a choice below the fold.
export const draftRepeat = (cleaning: RobotCleaning, draft: Draft) =>
  cleaning.repeat.max > 1 ? Math.min(cleaning.repeat.max, draft.repeat ?? 1) : 1;

export function startOffer(cleaning: RobotCleaning, live: Record<string, string | null>, draft: Draft): StartOffer {
  const offered = new Set(cleaning.rooms.map(room => room.id));
  const selected = draft.areaIds.filter(id => offered.has(id));
  // With no room chosen, Start cleans every room of the floor (A-Robot oplader: »Start · n rum«), as the robot's
  // own app does; choosing rooms narrows it.
  const areaIds = selected.length ? selected : cleaning.rooms.map(room => room.id);
  const repeat = draftRepeat(cleaning, draft);
  const chosen = draftSettings(cleaning, live, draft);
  const recipe = draft.recipeId ? cleaning.journal.items.find(item => item.id === draft.recipeId && item.reusable)
    : undefined;
  const first = cleaning.rooms.find(room => room.id === selected[0]);
  const label = !areaIds.length ? 'Ingen rum' : !selected.length ? 'Start · alle rum'
    : selected.length === 1 && first ? `Start i ${first.name}` : `Start · ${String(selected.length)} rum`;
  const ready = areaIds.length > 0 && cleaning.startable && !cleaning.blocked;
  return {
    label,
    request: ready ? {areaIds, repeat, settings: chosen, ...(recipe ? {recipeId: recipe.id} : {})} : null,
  };
}

// ---- Rum ---------------------------------------------------------------------------------------------------------

function PlanPicker({vacuumId, row, live, connected}: {
  vacuumId: string;
  row: RobotSetting;
  live: string | null;
  connected: boolean;
}) {
  const {setting} = useRobotCleaningCommands();
  const wish = useStore(commands.store, state => state.wishes[settingWishKey(vacuumId, 'map')]);
  const [open, setOpen] = useState(false);
  const shown = pending(wish) ? (wish?.value as string) : live;
  const failed = wishNotice(wish);
  return (
    <>
      <Button variant="kant" size={44} isDisabled={!connected} busy={pending(wish)}
        aria-label={`Vælg etage · ${shown ?? 'ingen valgt'}`}
        onPress={() => {
          setOpen(true);
        }}>
        {shown ?? 'Vælg etage'}
      </Button>
      <Sheet isOpen={open} title="Vælg etage" onClose={() => {
          setOpen(false);
        }}>
        <div className="grid grid-cols-2 gap-3" role="group" aria-label="Etager">
          {row.options.map(option => (
            <ChoiceTile key={option} tone="robot" title={option} isSelected={option === shown}
              isPending={pending(wish) && option === shown} isDisabled={!connected}
              onPress={() => {
                setOpen(false);
                if (option !== live) setting(vacuumId, {...row, current: live}, option);
              }} />
          ))}
        </div>
      </Sheet>
      {failed ? <Notice compact level="fejl" title={failed} /> : null}
    </>
  );
}

export function RoomsSection({cleaning, live, connected, rest}: {
  cleaning: RobotCleaning;
  live: Record<string, string | null>;
  connected: boolean;
  rest: boolean;
}) {
  const entityId = cleaning.entityId;
  const draft = useDraft(entityId);
  const titleId = useId();
  const rooms = cleaning.rooms;
  const offered = new Set(rooms.map(room => room.id));
  const selected = draft.areaIds.filter(id => offered.has(id));
  const everything = rooms.length > 0 && selected.length === rooms.length;
  const disabled = !connected || cleaning.blocked;
  const floor = cleaning.settings.find(row => row.key === 'map');
  const plan = live.map ?? cleaning.mapName ?? null;
  const picker = floor && rest && floor.options.length > 1 ? floor : null;
  return (
    <section className="flex flex-col gap-4" aria-labelledby={titleId}>
      <div className="flex items-end justify-between gap-4 px-1">
        <div className="flex min-w-0 flex-col gap-0.5">
          <SectionTitle id={titleId}>Rum</SectionTitle>
          <span className="text-base text-pv-ink-3">
            {[plan, rooms.length ? `${String(selected.length)} af ${String(rooms.length)} valgt` : '']
              .filter(Boolean).join(' · ')}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {picker ? <PlanPicker vacuumId={entityId} row={picker} live={live.map ?? picker.current}
            connected={connected} /> : null}
          {rooms.length ? (
            <Button variant="lys" size={44} isDisabled={disabled} onPress={() => {
              edit(entityId, current => ({...current, areaIds: everything ? [] : rooms.map(room => room.id)}));
            }}>
              {everything ? 'Fravælg alle' : 'Vælg alle'}
            </Button>
          ) : null}
        </div>
      </div>
      {rooms.length ? (
        <div className="grid grid-cols-4 gap-2.5" role="group" aria-label="Vælg rum">
          {rooms.map(room => {
            const on = selected.includes(room.id);
            return (
              <DotChip key={room.id} label={room.name} isSelected={on} isDisabled={disabled} data-room={room.id}
                onPress={() => {
                  edit(entityId, current => ({
                    ...current,
                    areaIds: on ? current.areaIds.filter(id => id !== room.id) : [...current.areaIds, room.id],
                  }));
                }} />
            );
          })}
        </div>
      ) : (
        <p className="m-0 px-1 text-[15px] text-pv-ink-3">Ingen rum at vælge på denne etage.</p>
      )}
    </section>
  );
}

// ---- Rum while the robot works: the same chips, locked ----------------------------------------------------------

/** The areas of the running trip: the newest start the robot confirmed, when its job still matches it (repeat and
 * room count); »all« when the robot cleans the whole floor; otherwise nothing is claimed. */
export function tripAreas(cleaning: RobotCleaning, row: RobotRow): string[] | 'all' | null {
  const job = row.job;
  if (job?.scope === 'all') return 'all';
  const item = cleaning.journal.items.find(entry => entry.outcome === 'accepted');
  if (!job || !item) return null;
  if (item.repeat !== job.repeat || item.areaIds.length !== job.segmentIds.length) return null;
  return item.areaIds;
}

/** »Rum« during a clean: the floor's room chips as when choosing, none can be pressed; the trip's rooms are chosen. */
export function TripRoomsSection({cleaning, row, room}: {cleaning: RobotCleaning; row: RobotRow;
  room: string | null}) {
  const titleId = useId();
  const rooms = cleaning.rooms;
  const areas = tripAreas(cleaning, row);
  const chosen = new Set(areas === 'all' ? rooms.map(item => item.id) : (areas ?? []));
  const count = rooms.filter(item => chosen.has(item.id)).length;
  const known = areas === 'all' || (areas !== null && count === areas.length && count > 0);
  const said = !rooms.length ? '' : known ? `${String(count)} af ${String(rooms.length)} valgt`
    : room ? `Rengør nu: ${room}` : 'Valgte rum er ikke oplyst';
  // The trip's own repeat, as the robot's job reports it (the old screen's »Antal gange · 2 gange«).
  const repeat = row.job ? `Antal gange · ${times(row.job.repeat)}` : '';
  return (
    <section className="flex flex-col gap-4" aria-labelledby={titleId}>
      <div className="flex min-w-0 flex-col gap-0.5 px-1">
        <SectionTitle id={titleId}>Rum</SectionTitle>
        <span className="text-base text-pv-ink-3">
          {[cleaning.mapName ?? '', said, repeat].filter(Boolean).join(' · ')}
        </span>
      </div>
      {rooms.length ? (
        <div className="grid grid-cols-4 gap-2.5" role="group" aria-label="Rum på denne tur">
          {rooms.map(item => (
            <DotChip key={item.id} label={item.name} isSelected={known && chosen.has(item.id)} isLocked
              data-room={item.id} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

// ---- Rengøringsvalg ----------------------------------------------------------------------------------------------

function DirectRow({vacuumId, row, live, connected, mode, slots}: {
  vacuumId: string;
  row: RobotSetting;
  live: string | null;
  connected: boolean;
  mode: string | null;
  slots: number;
}) {
  const {setting} = useRobotCleaningCommands();
  const wish = useStore(commands.store, state => state.wishes[settingWishKey(vacuumId, row.key)]);
  const wished = pending(wish) ? (wish?.value as string) : null;
  const concept = settingConcept(descriptor(row));
  const labelId = useId();
  const choices = typeChoices(row, mode);
  const failed = wishNotice(wish);
  const shown = wished ?? live;
  return (
    <SettingRow label={settingLabel(descriptor(row))} labelId={labelId} main={row.key === 'cleaning_mode'}
      hidden={irrelevantSetting(concept, mode)}>
      <Segment aria-labelledby={labelId} options={choices} value={shown} slots={slots}
        size={row.key === 'cleaning_mode' ? 56 : 44} isDisabled={!connected} data-busy={wished ?? undefined}
        onChange={value => {
          setting(vacuumId, {...row, current: live}, value);
        }} />
      {shown && !choices.some(choice => choice.id === shown) ? (
        <p className="m-0 text-[15px] text-pv-ink-3" role="status">{notOffered(row.key, shown)}</p>
      ) : null}
      {failed ? <Notice compact level="fejl" title={failed} className="self-start" /> : null}
    </SettingRow>
  );
}

export function OptionsSection({cleaning, live, connected, rest}: {
  cleaning: RobotCleaning;
  live: Record<string, string | null>;
  connected: boolean;
  rest: boolean;
}) {
  const entityId = cleaning.entityId;
  const draft = useDraft(entityId);
  const titleId = useId();
  const repeatId = useId();
  const rows = ordered(cleaning.settings);
  const max = cleaning.repeat.max;
  if (!rows.length && !(rest && max > 1)) return null;
  const disabled = !connected || cleaning.blocked;
  const chosen = draftSettings(cleaning, live, draft);
  const mode = cleaningMode(rest ? chosen.cleaning_mode : (live.cleaning_mode ?? undefined));
  const slots = choiceSlots(cleaning);
  // At rest Type governs every choice under it (the owner, 6 Dec): three tall tiles over the card, the card holds
  // what that Type uses.
  const typeRow = rest ? rows.find(row => row.key === 'cleaning_mode') : undefined;
  const cardRows = typeRow ? rows.filter(row => row !== typeRow) : rows;
  const typeValue = typeRow ? (chosen.cleaning_mode ?? null) : null;
  const typeOptions = typeRow ? typeChoices(typeRow, mode) : [];
  return (
    <section className="flex flex-col gap-4" aria-labelledby={titleId}>
      <SectionTitle id={titleId} className="px-1">Rengøringsvalg</SectionTitle>
      {typeRow ? (
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-3 gap-3" role="group" aria-label="Type">
            {typeOptions.map(choice => (
              <ChoiceTile key={choice.id} tone="robot" title={choice.label} isSelected={choice.id === typeValue}
                glyphs={TYPE_GLYPHS[cleaningMode(choice.label) ?? cleaningMode(choice.id) ?? ''] ?? []}
                isDisabled={disabled}
                onPress={() => {
                  if (choice.id === typeValue) return;
                  edit(entityId, current => switchType(cleaning, live, current, choice.id));
                }} />
            ))}
          </div>
          {typeValue && !typeOptions.some(choice => choice.id === typeValue) ? (
            <p className="m-0 px-1 text-[15px] text-pv-ink-3" role="status">{notOffered('cleaning_mode', typeValue)}</p>
          ) : null}
        </div>
      ) : null}
      {cardRows.length || (rest && max > 1) ? (
      <OptionsCard role="group" aria-label="Indstillinger for valgt type">
        {cardRows.map(row => {
          if (!rest) {
            return <DirectRow key={row.key} vacuumId={entityId} row={row} live={live[row.key] ?? null}
              connected={connected} mode={mode} slots={slots} />;
          }
          const labelId = `${titleId}-${row.key}`;
          const main = row.key === 'cleaning_mode';
          const choices = typeChoices(row, mode);
          const value = chosen[row.key] ?? null;
          return (
            <SettingRow key={row.key} label={settingLabel(descriptor(row))} labelId={labelId} main={main}
              hidden={irrelevantSetting(settingConcept(descriptor(row)), mode)}>
              <Segment aria-labelledby={labelId} options={choices} value={value} slots={slots} size={main ? 56 : 44}
                isDisabled={disabled}
                onChange={next => {
                  edit(entityId, current => main ? switchType(cleaning, live, current, next)
                    : {...current, settings: {...current.settings, [row.key]: next}});
                }} />
              {value && !choices.some(choice => choice.id === value) ? (
                <p className="m-0 text-[15px] text-pv-ink-3" role="status">{notOffered(row.key, value)}</p>
              ) : null}
            </SettingRow>
          );
        })}
        {rest && max > 1 ? (
          <SettingRow label="Antal gange" labelId={repeatId}>
            <Segment aria-labelledby={repeatId} slots={slots} isDisabled={disabled}
              options={Array.from({length: max}, (_, index) => ({id: String(index + 1),
                label: `${String(index + 1)}×`}))}
              value={String(draftRepeat(cleaning, draft))}
              onChange={value => {
                edit(entityId, current => ({...current, repeat: Number(value)}));
              }} />
          </SettingRow>
        ) : null}
      </OptionsCard>
      ) : null}
    </section>
  );
}

// ---- Seneste ture and Vedligehold --------------------------------------------------------------------------------

interface RobotTrip {
  key: string;
  at: number;
  title: string;
  detail: string;
  recipe?: JournalItem;
}

const DAY_MS = 86_400_000;

/** »I dag 15.24«, »I går 15.24«, else »19. nov. 15.24«. */
function tripTime(seconds: number, now: number): string {
  const at = new Date(seconds * 1000);
  const clock = at.toLocaleTimeString('da-DK', {hour: '2-digit', minute: '2-digit'}).replace(':', '.');
  const day = [now, now - DAY_MS].map(time => new Date(time).toDateString()).indexOf(at.toDateString());
  return `${['I dag', 'I går'][day] ?? at.toLocaleDateString('da-DK', {day: 'numeric', month: 'short'})} ${clock}`;
}

/** Where a trip went: the whole floor, or its rooms (»Køkkenalrum og Stue«). */
function tripTitle(item: JournalItem, cleaning: RobotCleaning): string {
  const floor = cleaning.rooms;
  if (item.mapName && item.mapName === cleaning.mapName && floor.length > 1 &&
    floor.every(room => item.areaIds.includes(room.id))) {
    return `Hele ${item.mapName.charAt(0).toLocaleLowerCase('da-DK')}${item.mapName.slice(1)}`;
  }
  const names = item.areaNames.map(name => name ?? '').filter(Boolean);
  return names.length === item.areaIds.length ? new Intl.ListFormat('da-DK').format(names)
    : 'Rummene er ikke oplyst';
}

// One line per trip, newest first: the journal's starts (from the panel or by voice) and the robot's own last start,
// also from the Roborock app or its schedule. A panel start the robot confirmed within five minutes of that is the
// same trip. The robot reports the area and the time of its last finished trip only, so no other trip says them, and
// a start whose outcome is unknown says so.
export function robotTrips(cleaning: RobotCleaning, telemetry: readonly TelemetryRow[], now = Date.now()):
RobotTrip[] {
  const seconds = (key: string) => {
    const value = telemetry.find(row => row.key === key)?.value;
    return typeof value === 'number' && value > 0 ? value : null;
  };
  const text = (key: string) => {
    const row = telemetry.find(item => item.key === key);
    return row ? robotValue(row) : '';
  };
  interface Start {key: string; at: number; title: string; facts: string[]; sure: boolean; recipe?: JournalItem}
  const starts: Start[] = cleaning.journal.items.map(item => ({
    key: item.id,
    at: item.acceptedAt ?? item.recordedAt,
    title: tripTitle(item, cleaning),
    facts: [item.mapName && item.mapName !== cleaning.mapName ? item.mapName : '',
      item.repeat > 1 ? times(item.repeat) : '', item.outcome === 'unknown' ? OUTCOME.unknown : ''],
    sure: item.outcome !== 'unknown',
    ...(item.reusable ? {recipe: item} : {}),
  }));
  const own = seconds('last_clean_start');
  const end = seconds('last_clean_end');
  if (own !== null && !starts.some(item => item.sure && Math.abs(item.at - own) < 300)) {
    starts.push({key: 'own', at: own, title: 'Rengøring', facts: [], sure: true});
  }
  // While a newer trip runs, the counters belong to that one: the finished trip's are not known any more.
  if (end !== null && (own === null || own <= end)) {
    const finished = [text('cleaning_area'), text('cleaning_time')];
    const trip = starts.filter(item => item.sure && item.at <= end).sort((a, b) => b.at - a.at)[0];
    if (trip && (own === null || Math.abs(trip.at - own) < 300)) trip.facts.push(...finished);
    else starts.push({key: 'end', at: end, title: 'Rengøring', facts: finished, sure: true});
  }
  return starts.sort((a, b) => b.at - a.at).map(({key, at, title, facts, recipe}) => ({
    key, at, title, detail: [tripTime(at, now), ...facts].filter(Boolean).join(' · '),
    ...(recipe ? {recipe} : {}),
  }));
}

// Roborock's own replacement intervals (hours), the base for what is near.
const CARE: readonly [string, string, number][] = [
  ['main_brush_time_left', 'Skift hovedbørste', 300],
  ['side_brush_time_left', 'Skift sidebørste', 200],
  ['filter_time_left', 'Skift filter', 150],
  ['sensor_time_left', 'Rens sensorer', 30],
  // The dock's own (python-roborock's CLEANING_BRUSH_REPLACE_TIME and STRAINER_REPLACE_TIME).
  ['cleaning_brush_time_left', 'Skift dockbørste', 300],
  ['strainer_time_left', 'Skift dockfilter', 150],
];

const hoursText = (hours: number) => {
  const whole = Math.round(hours);
  return whole < 1 ? 'under en time' : `${whole.toLocaleString('da-DK')} ${whole === 1 ? 'time' : 'timer'}`;
};

/** The parts as tasks, the most urgent first: what is due or near (a tenth of its life left) by itself, and the rest as
 *  one line from the first of them. */
export function careTasks(telemetry: readonly TelemetryRow[]) {
  const parts = CARE.flatMap(([key, title, interval]) => {
    const row = telemetry.find(item => item.key === key);
    if (typeof row?.value !== 'number' || !['s', 'min', 'h'].includes(row.unit ?? '')) return [];
    const hours = row.unit === 's' ? row.value / 3600 : row.unit === 'min' ? row.value / 60 : row.value;
    return [{key, title, hours, near: hours <= interval / 10}];
  }).sort((a, b) => a.hours - b.hours);
  const later = parts.filter(part => !part.near);
  const names = later.every(part => part.key.includes('brush')) ? 'Børster' : 'Resten';
  return {
    tasks: parts.filter(part => part.near).map(({key, title, hours}) => ({key, title, due: hours <= 0,
      when: hours <= 0 ? 'Nu' : `Om ${hoursText(hours)}`})),
    later: later[0] ? `${names}: ${hoursText(later[0].hours)} eller mere` : '',
  };
}

export function EventsSection({cleaning, telemetry, connected, rest}: {
  cleaning: RobotCleaning;
  telemetry: readonly TelemetryRow[];
  connected: boolean;
  rest: boolean;
}) {
  const draft = useDraft(cleaning.entityId);
  const eventsId = useId();
  const careId = useId();
  const trips = robotTrips(cleaning, telemetry);
  // At most 5 at first, »Vis flere« 5 more (the journal is one bounded read: at most 12 starts).
  const [limit, more] = useEventPages();
  const {tasks, later} = careTasks(telemetry);
  const care = tasks.length > 0 || later !== '';
  if (!trips.length && !care && cleaning.journal.addon !== 'addon_unavailable') return null;
  const choose = (recipe: JournalItem) => {
    chooseRecipe(cleaning.entityId, recipe);
  };
  return (
    <div className={care ? 'grid grid-cols-[1.5fr_1fr] items-start gap-4' : 'grid'}>
      <section className="flex flex-col gap-3.5 rounded-pv-widget bg-pv-surface p-6 shadow-pv-edge"
        aria-labelledby={eventsId}>
        <SectionTitle id={eventsId}>Seneste ture</SectionTitle>
        {trips.length ? (
          <EventList more={trips.length > limit} onMore={more} rows={trips.slice(0, limit).map(trip => {
            const recipe = trip.recipe;
            return {key: trip.key, title: trip.title, detail: trip.detail,
              ...(recipe && rest && cleaning.startable ? {action: (
                <Button variant="sekundaer" size={44} className="text-[15px]"
                  isDisabled={!connected || cleaning.blocked} data-recipe={recipe.id}
                  onPress={() => {
                    choose(recipe);
                  }}>
                  {draft.recipeId === recipe.id ? 'Valgt' : 'Vælg igen'}
                </Button>
              )} : {})};
          })} />
        ) : null}
        {!trips.length ? <p className="m-0 text-[15px] text-pv-ink-3">Ingen ture at vise endnu.</p> : null}
        {cleaning.journal.addon === 'addon_unavailable' ? (
          <p className="m-0 text-[15px] text-pv-ink-3" data-robot-journal="addon_unavailable">
            PodVoice svarer ikke lige nu – prøv igen om et minut
          </p>
        ) : null}
      </section>
      {care ? (
        <section className="flex flex-col gap-3.5 rounded-pv-widget bg-pv-surface p-6 shadow-pv-edge"
          aria-labelledby={careId}>
          <SectionTitle id={careId}>Vedligehold</SectionTitle>
          {tasks.length ? (
            <div className="flex flex-col gap-4" role="list">
              {tasks.map(task => <CareRow key={task.key} title={task.title} when={task.when} due={task.due} />)}
            </div>
          ) : <p className="m-0 text-[17px] leading-6 font-bold">Intet at gøre nu</p>}
          {later ? (
            <p className={cx('m-0 text-[15px] leading-5 text-pv-ink-3', tasks.length > 0 &&
              'mt-0.5 border-t border-pv-ink/7 pt-3.5')}>{later}</p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

const NOTES: Record<string, string> = {
  area_mapping_not_configured: 'Ingen rum at vælge på denne etage.',
  no_rooms_on_map: 'Ingen rum at vælge på denne etage.',
  too_many_rooms: 'Ingen rum at vælge på denne etage.',
  unsupported_action: 'Kun status er tilgængelig.',
};
export const restNote = (cleaning: RobotCleaning) =>
  cleaning.reason ? (NOTES[cleaning.reason] ?? 'Du kan ikke ændre rengøringen her lige nu.') : '';
