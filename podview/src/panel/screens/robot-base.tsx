// Robot's »Mere« beyond the transport (A-Robot, Robot-Basen-*): »Basen«, the dock's own actions (Tøm støvbeholder,
// Vask moppe, Tør moppe) where HA has a Roborock dock switch for them, and »Indstillinger« with the robot's Forstyr
// ikke, set in a sheet. What the dock admits is the integration's rule (podvoice.robot_panel_state's dockActions,
// pushed whenever a switch or the robot changes): one action at a time, a start only docked without a dock error, a
// running action can be stopped (amber, first). A tap is sent once (podvoice.robot_dock) and the dock's switch is
// its proof; Forstyr ikke shows HA's switch and times, and each change is sent once from the values shown
// (podvoice.robot_dnd). Nothing is locked or resent; an outcome that did not show is said in the hero's notice.
import {useState} from 'react';
import {useStore} from 'zustand';
import {commands} from '../../lib/ha/commands';
import type {Wish} from '../../lib/ha/commands';
import type {HassEntityState} from '../../lib/ha/hass';
import {clockOf, dndWishKey, dockWishKey, useRobotBaseCommands} from '../../lib/ha/robot';
import type {DndView, DockOperation, DockRole, RobotRow} from '../../lib/ha/robot';
import {useEntities} from '../../lib/ha/transport';
import {Button, ListRow, Notice, Sheet, Stepper, SwitchKey} from '../../ui';
import type {GlyphName, MenuGroup} from '../../ui';
import {wishNotice} from '../ui';

const pending = (wish: Wish | undefined) => wish?.phase === 'sending' || wish?.phase === 'awaiting';

// ---- Basen ---------------------------------------------------------------------------------------------------------

const DOCK: Record<DockRole, {start: string; stop: string; doing: string; icon: GlyphName}> = {
  empty: {start: 'Tøm støvbeholder', stop: 'Stop tømning', doing: 'tømmer støvbeholderen', icon: 'empty'},
  wash: {start: 'Vask moppe', stop: 'Stop moppevask', doing: 'vasker moppen', icon: 'wash'},
  dry: {start: 'Tør moppe', stop: 'Stop tørring', doing: 'tørrer moppen', icon: 'dry'},
};

/** »Basen« in Mere: what the dock admits now, a running action's stop first (amber); null when it admits nothing. */
export function useDockGroup(row: RobotRow, vacuum: HassEntityState | null, connected: boolean,
  close: () => void): MenuGroup | null {
  const {dock} = useRobotBaseCommands();
  const wish = useStore(commands.store, state => state.wishes[dockWishKey(row.entityId)]);
  // The switches are read live, so the wish ends the moment HA shows the dock doing it (or done).
  useEntities(row.dock.map(item => item.entityId));
  const offered = row.dockActions.filter(operation => row.dock.some(item => operation.startsWith(item.key)));
  if (!offered.length) return null;
  const stops = offered.filter(operation => operation.endsWith('_stop'));
  const running = stops[0]?.split('_')[0] as DockRole | undefined;
  const busy = pending(wish) ? (wish?.value as DockOperation) : null;
  return {
    id: 'base',
    title: running ? `Basen · ${DOCK[running].doing}` : 'Basen',
    actions: [...stops, ...offered.filter(operation => !operation.endsWith('_stop'))].map(operation => {
      const [role, verb] = operation.split('_') as [DockRole, 'start' | 'stop'];
      return {
        id: `dock-${operation}`,
        label: verb === 'stop' ? DOCK[role].stop : DOCK[role].start,
        icon: DOCK[role].icon,
        tone: verb === 'stop' ? ('amber' as const) : ('plain' as const),
        busy: busy === operation,
        isDisabled: !connected,
        onPress: () => {
          close();
          dock(row, vacuum, operation);
        },
      };
    }),
  };
}

// ---- Forstyr ikke --------------------------------------------------------------------------------------------------

const DAY = 24 * 60;
const STEP = 30;
const minutes = (clock: string | null) => {
  if (!clock) return null;
  const [hours, mins] = clock.split(':').map(Number);
  return (hours ?? 0) * 60 + (mins ?? 0);
};
const clockText = (value: number) => {
  const wrapped = ((value % DAY) + DAY) % DAY;
  return `${String(Math.floor(wrapped / 60)).padStart(2, '0')}:${String(wrapped % 60).padStart(2, '0')}`;
};
// »22:00« as the panel writes a time (»22.00«).
const shown = (clock: string | null) => (clock ? clock.replace(':', '.') : '—');

/** HA's Forstyr ikke as it is now (the switch's on/off, the times as »HH:MM«; null where HA shows none). */
export function useDnd(row: RobotRow): DndView | null {
  const dnd = row.dnd;
  const ids = dnd ? [dnd.enabled, dnd.start, dnd.end].filter((id): id is string => !!id) : [];
  const states = useEntities(ids);
  if (!dnd) return null;
  const read = (id: string | null) => (id ? (states[ids.indexOf(id)] ?? null) : null);
  const state = read(dnd.enabled)?.state;
  return {
    enabled: state === 'on' ? true : state === 'off' ? false : null,
    start: clockOf(read(dnd.start)?.state),
    end: clockOf(read(dnd.end)?.state),
  };
}

/** Mere's line for Forstyr ikke: the robot's own schedule, as HA shows it. */
export function dndLabel(view: DndView): string {
  if (view.enabled === false) return 'Forstyr ikke · Fra';
  if (view.enabled === true) return view.start && view.end
    ? `Forstyr ikke · ${shown(view.start)}–${shown(view.end)}` : 'Forstyr ikke · Til';
  return 'Forstyr ikke';
}

export function DndSheet({row, view, isOpen, onClose, connected}: {
  row: RobotRow;
  view: DndView;
  isOpen: boolean;
  onClose: () => void;
  connected: boolean;
}) {
  const {dnd} = useRobotBaseCommands();
  const power = useStore(commands.store, state => state.wishes[dndWishKey(row.entityId, 'enabled')]);
  const span = useStore(commands.store, state => state.wishes[dndWishKey(row.entityId, 'window')]);
  // The window being edited: HA's times until a step, dropped when the sheet closes or the window is saved.
  const [draft, setDraft] = useState<{start: number; end: number} | null>(null);
  const close = () => {
    setDraft(null);
    onClose();
  };
  const haStart = minutes(view.start);
  const haEnd = minutes(view.end);
  // While a saved window is on its way, it is what the steppers show (HA's times are its proof).
  const wished = pending(span) ? (span?.value as {start: string; end: string}) : null;
  const start = draft?.start ?? minutes(wished?.start ?? null) ?? haStart;
  const end = draft?.end ?? minutes(wished?.end ?? null) ?? haEnd;
  const timed = row.dnd?.start && row.dnd.end;
  const changed = draft !== null && (draft.start !== haStart || draft.end !== haEnd);
  const step = (part: 'start' | 'end', by: number) => {
    if (haStart === null || haEnd === null) return;
    setDraft(current => {
      const base = current ?? {start: haStart, end: haEnd};
      return {...base, [part]: (((base[part] + by) % DAY) + DAY) % DAY};
    });
  };
  const on = pending(power) ? (power?.value as {enabled: boolean}).enabled : view.enabled;
  const failed = wishNotice(power) || wishNotice(span);
  return (
    <Sheet isOpen={isOpen} title="Forstyr ikke" onClose={close}
      description="Robottens eget tidsrum, som det står i Home Assistant.">
      <div className="flex flex-col gap-4">
        <ListRow tone="line" className="justify-between">
          <span className="flex flex-col">
            <span className="text-[17px] font-semibold text-pv-ink">Forstyr ikke</span>
            <span className="text-[15px] text-pv-ink-3" aria-live="polite">
              {on === null ? 'Ukendt' : on ? 'Til' : 'Fra'}
            </span>
          </span>
          <SwitchKey aria-label={view.enabled ? 'Slå Forstyr ikke fra' : 'Slå Forstyr ikke til'}
            isSelected={on === true}
            isDisabled={!connected || view.enabled === null}
            onChange={() => {
              if (view.enabled !== null) dnd(row, view, {enabled: !view.enabled});
            }} />
        </ListRow>
        {timed ? (
          <>
            {(['start', 'end'] as const).map(part => {
              const value = part === 'start' ? start : end;
              const label = part === 'start' ? 'Fra' : 'Til';
              return (
                <ListRow key={part} tone="line" className="justify-between">
                  <span className="text-[17px] font-semibold text-pv-ink">{label}</span>
                  <Stepper value={value} format={number => shown(clockText(number))}
                    isPending={pending(span)} muted={on === false}
                    decrementLabel={`${label} en halv time tidligere`} incrementLabel={`${label} en halv time senere`}
                    canDecrement={connected && value !== null} canIncrement={connected && value !== null}
                    onDecrement={() => {
                      step(part, -STEP);
                    }}
                    onIncrement={() => {
                      step(part, STEP);
                    }} />
                </ListRow>
              );
            })}
            <Button variant="primaer" size={56} className="self-end" busy={pending(span)}
              isDisabled={!connected || !changed || start === null || end === null}
              onPress={() => {
                if (start === null || end === null) return;
                dnd(row, view, {start: clockText(start), end: clockText(end)});
                setDraft(null);
              }}>
              Gem tidsrum
            </Button>
          </>
        ) : null}
        {failed ? <Notice compact level="fejl" title={failed} /> : null}
      </div>
    </Sheet>
  );
}
