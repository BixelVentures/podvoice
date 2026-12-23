// The robot's model, its warm-up read and its Hjem tile (RobotTile, useRobotWidget, RobotPrefetch): what Hjem, the
// topbar and Ro read, apart from the Robot screen (Robot.tsx), which is not part of the page's start
// (panel/screen-chunks.ts).
import {useQueryClient} from '@tanstack/react-query';
import {useEffect} from 'react';
import {create} from 'zustand';
import {useNow} from '../../lib/hooks/clock';
import {robotLabel} from '../../lib/robot/observation';
import type {Wish} from '../../lib/ha/commands';
import type {HassEntityState} from '../../lib/ha/hass';
import {cleaningQuery, transportActions, useRobotCleaning, useRobotCommands, useRobotState} from '../../lib/ha/robot';
import type {RobotRow} from '../../lib/ha/robot';
import {useEntity, useLink} from '../../lib/ha/transport';
import {Widget} from '../../ui';
import type {WidgetState} from '../../ui';
import {useNav} from '../nav';

// HA's vacuum states as the old screen's device statuses.
export const STATUS: Record<string, string> = {
  cleaning: 'cleaning',
  paused: 'paused',
  returning: 'docking',
  docked: 'docked',
  idle: 'stopped',
  error: 'fault',
  unavailable: 'unavailable',
  unknown: 'unknown',
};
export const pending = (wish: Wish | undefined) => wish?.phase === 'sending' || wish?.phase === 'awaiting';

export interface RobotDevice {
  kind: 'vacuum';
  live: true;
  status: string;
  stale: boolean;
  observedAt: number | null;
  telemetry: {status: 'observed'; items: RobotRow['telemetry']};
  pending: null;
}

// The old screen's device object, from the integration's read and HA's live vacuum state.
export function robotDevice(row: RobotRow, vacuum: HassEntityState | null, connected: boolean): RobotDevice {
  const state = vacuum?.state ?? row.state;
  return {
    kind: 'vacuum',
    live: true,
    status: STATUS[state] ?? 'unknown',
    stale: !connected,
    observedAt: row.observedAt,
    telemetry: {status: 'observed', items: row.telemetry},
    pending: null,
  };
}

// The robot shown: the one chosen on the screen, else the first vacuum HA has (the integration sorts by entity id).
export const useRobotChoice = create<{entityId: string | null}>(() => ({entityId: null}));

export function useRobot() {
  const link = useLink();
  const read = useRobotState(link.generation);
  const chosen = useRobotChoice(state => state.entityId);
  const robots = read.data?.robots ?? [];
  const row = robots.find(robot => robot.entityId === chosen) ?? robots[0] ?? null;
  const vacuum = useEntity(row?.entityId ?? null);
  return {link, read, row, vacuum, robots};
}

// The page keeps Robot's reads warm from its start, as it does Svar's: the vacuum list (pushed; also the Home tile's)
// and the shown robot's cleaning state (rooms, settings, recipes), read at start and when the vacuum's state changes.
// Robot's first frame is then the robot, never »Henter«; nothing is polled while Robot is closed.
export function RobotPrefetch() {
  const {generation} = useLink();
  const client = useQueryClient();
  const read = useRobotState(generation);
  const chosen = useRobotChoice(state => state.entityId);
  const robots = read.data?.robots ?? [];
  const entityId = (robots.find(robot => robot.entityId === chosen) ?? robots[0] ?? null)?.entityId ?? null;
  const state = useEntity(entityId)?.state ?? null;
  useRobotCleaning(entityId, generation, false);
  useEffect(() => {
    if (entityId) void client.query(cleaningQuery(entityId, generation)).catch(() => undefined);
  }, [client, entityId, generation, state]);
  return null;
}

// ---- The robot's state as the canvas shows it ---------------------------------------------------------------------

export type RobotLook = 'oplader' | 'rengoer' | 'pause' | 'tilbasen' | 'fejl' | 'ukendt';

/** The canvas state of a robot (K-Widget robot, A-Robot): a fault before anything else, no link is unknown. */
export function robotLook(state: string, connected: boolean): RobotLook {
  if (!connected) return 'ukendt';
  return ({docked: 'oplader', idle: 'oplader', cleaning: 'rengoer', paused: 'pause', returning: 'tilbasen',
    error: 'fejl'} as Record<string, RobotLook | undefined>)[state] ?? 'ukendt';
}

// The Home widget's content: the robot's own label (as the Robot screen says it), its battery, »+N« for the other
// vacuums HA has, and the direct Pause/Fortsæt the state admits. '' while the first read runs, and null when HA has
// no vacuum or the integration cannot be read: hide the tile then.
export function useRobotWidget() {
  const {link, read, row, vacuum, robots} = useRobot();
  const now = useNow() / 1000;
  if (!row) return read.isPending && link.connected ? {state: 'ukendt' as const, prim: '', battery: '', more: 0,
    row: null, vacuum: null} : null;
  const device = robotDevice(row, vacuum, link.connected);
  const battery = row.telemetry.find(item => item.key === 'battery');
  const state: WidgetState<'robot'> = robotLook(vacuum?.state ?? row.state, link.connected);
  return {
    state,
    prim: robotLabel(device, now),
    battery: typeof battery?.value === 'number' ? `${String(Math.round(battery.value))} %` : '',
    more: Math.max(0, robots.length - 1),
    row,
    vacuum,
  };
}

export function RobotTile() {
  const widget = useRobotWidget();
  const push = useNav(state => state.push);
  const send = useRobotCommands();
  if (widget === null) return null;
  const {row, vacuum} = widget;
  const state = vacuum?.state ?? row?.state ?? '';
  const features = typeof vacuum?.attributes.supported_features === 'number'
    ? vacuum.attributes.supported_features : (row?.supportedFeatures ?? null);
  const admitted = transportActions(state, features);
  const direct = admitted.includes('pause') ? 'pause' : admitted.includes('resume') ? 'resume' : null;
  return (
    <Widget
      id="home-robot"
      kind="robot"
      state={widget.state}
      opens="robot"
      prim={widget.prim}
      ctx={widget.battery ? `Batteri ${widget.battery}` : ''}
      more={widget.more}
      {...(widget.state === 'fejl' ? {alert: 'error' as const} : {})}
      {...(direct && row ? {action: {label: direct === 'pause' ? 'Pause' : 'Fortsæt', onPress: () => {
        send(row, vacuum, direct);
      }}} : {})}
      onPress={() => {
        push('robot');
      }}
    />
  );
}

// With more than one vacuum in HA: a segmented choice of the robot shown (nothing extra with one).
