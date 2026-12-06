// Robot's »Mere« beyond the transport (A-Robot, Robot-Basen-*): »Basen«, the dock's own actions (Tøm støvbeholder,
// Vask moppe, Tør moppe) where HA has a Roborock dock switch for them. What the dock admits is the integration's rule
// (podvoice.robot_panel_state's dockActions, pushed whenever a switch or the robot changes): one action at a time, a
// start only docked without a dock error, a running action can be stopped (amber, first). A tap is sent once
// (podvoice.robot_dock) and the dock's switch is its proof. Nothing is locked or resent; an outcome that did not show
// is said in the hero's notice. The robot's Forstyr ikke is not PodView's (6 Dec 2026).
import {useStore} from 'zustand';
import {commands} from '../../lib/ha/commands';
import type {Wish} from '../../lib/ha/commands';
import type {HassEntityState} from '../../lib/ha/hass';
import {dockWishKey, useRobotBaseCommands} from '../../lib/ha/robot';
import type {DockOperation, DockRole, RobotRow} from '../../lib/ha/robot';
import {useEntities} from '../../lib/ha/transport';
import type {GlyphName, MenuGroup} from '../../ui';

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
