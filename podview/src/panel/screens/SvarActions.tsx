// What a press on an answer does. An answer only names a room, a recipe or some music; here it is looked up in the
// home as it is, and what does not exist is not offered. Every press goes the way the same press goes on its own
// screen (lib/ha: timers, lights, music), with the same honest outcomes, and only because someone pressed. There is no
// way from here to a lock, a door or the car's commands: »bil« only opens the car's screen.
import {useQueryClient} from '@tanstack/react-query';
import {AnimatePresence, motion} from 'motion/react';
import {useState} from 'react';
import type {ReactNode} from 'react';
import {useStore} from 'zustand';
import {useShallow} from 'zustand/react/shallow';
import type {BoardAction, PageName} from '../../lib/answers/board';
import {commands, failed, inFlight} from '../../lib/ha/commands';
import {failureText, searchMusic, startItemOf} from '../../lib/ha/find-music';
import type {FindItem, MixedResults} from '../../lib/ha/find-music';
import type {RoomLights} from '../../lib/ha/light-rooms';
import {lights, rooms} from '../../lib/ha/lights';
import {START_KEY, startMusic} from '../../lib/ha/podconnect';
import {timerWishKey, useTimerCommands} from '../../lib/ha/timers';
import type {TimerAction} from '../../lib/ha/timers';
import {TRANSITION} from '../../lib/motion/tokens';
import {recipeId} from '../../screens/recipe/model';
import {useRecipeSession} from '../../screens/recipe/session';
import {timerTime} from '../../screens/timer/timer-model';
import type {GlyphName} from '../../ui';
import {ScenePill} from '../../ui/SvarScene';
import type {ScenePillProps} from '../../ui/SvarScene';
import {useNav} from '../nav';
import type {Destination} from '../nav';
import {wishNotice} from '../ui';
import {useLightRooms} from './light-session';
import {useStartDestination} from './Music';
import {markOpened} from './recipe-add';
import {useRecipeCatalog} from './recipes-tile';
import {useRobotWidget} from './robot-tile';
import {spoken} from './svar-scene';
import {touchAnswer, useSvarUse} from './svar-use';
import {useBridgeTimers} from './timers-tile';
import {useVehicleWidget} from './vehicle-tile';

interface Shared {
  /** The answer's own id (its receipt): what was started belongs to it. */
  id: string;
  title: string;
  strong: boolean;
  dark: boolean;
}

/** Why a press did not land, over its own key. */
function Noted({note, children}: {note: string; children: ReactNode}) {
  return (
    <div className="relative min-w-0">
      <AnimatePresence initial={false}>
        {note ? (
          <motion.p key={note} role="status" initial={{opacity: 0, y: 6}} animate={{opacity: 1, y: 0}}
            exit={{opacity: 0}} transition={{...TRANSITION.quick, opacity: TRANSITION.fade}}
            className="absolute left-0 bottom-full mb-2 w-max max-w-[420px] rounded-pv-s bg-pv-danger-tint px-4 py-2
              text-[17px] leading-6 font-medium text-pv-notice-error-ink">{note}</motion.p>
        ) : null}
      </AnimatePresence>
      {children}
    </div>
  );
}

// ---- Timer -----------------------------------------------------------------------------------------------------------

/** The timer's name on the wall and for Chad: what it is for, else what the answer is about. */
export const timerNameFor = (label: string | null, title: string) => (label ?? title).trim().slice(0, 40) || 'Timer';

const startOf = (value: unknown) => {
  const request = value as TimerAction | undefined;
  return request?.action === 'start' ? request : null;
};

export function useAnswerTimer(id: string, name: string, seconds: number) {
  const {endpoint, read, timers} = useBridgeTimers();
  const send = useTimerCommands();
  const push = useNav(state => state.push);
  const key = endpoint ? timerWishKey(endpoint.endpoint, 'start') : '';
  const wish = useStore(commands.store, state => state.wishes[key]);
  const status = read.data?.status;
  const asked = startOf(wish?.value);
  const mine = asked?.name === name && asked.seconds === seconds ? wish : undefined;
  const running = timers.find(timer => timer.name === name && timer.status === 'running') ?? null;
  return {
    available: !!endpoint,
    running,
    busy: inFlight(mine),
    note: wishNotice(failed(mine) ? mine : undefined),
    press: () => {
      if (running) {
        push('timers');
        return;
      }
      if (!endpoint) return;
      const earlier = useSvarUse.getState().uses[id]?.timers ?? [];
      touchAnswer(id, {timers: [...earlier.filter(item => item.name !== name), {name, seconds, at: Date.now()}]});
      // An epoch the page has not read yet is refused by the bridge unsent, read and sent once (lib/ha/timers.ts).
      send(endpoint.endpoint, status?.ok ? status.epoch : 'unread', {action: 'start', seconds, name});
    },
  };
}

export function TimerPill({id, title, label, seconds, strong, dark}: Shared & {label: string | null; seconds: number}) {
  const name = timerNameFor(label, title);
  const timer = useAnswerTimer(id, name, seconds);
  if (!timer.available) return null;
  return (
    <Noted note={timer.note}>
      <ScenePill glyph="timer" strong={strong || !!timer.running} dark={dark} onPress={timer.press}
        state={timer.running ? 'running' : timer.busy ? 'busy' : timer.note ? 'failed' : 'ready'}
        {...(timer.running ? {opens: 'timers'} : {})}
        label={timer.running ? `${name} · ${timerTime(timer.running.remaining)}` : `Start ${spoken(seconds)}`} />
    </Noted>
  );
}

// ---- Light -----------------------------------------------------------------------------------------------------------

const plainName = (text: string) => text.toLocaleLowerCase('da-DK').replace(/[^\p{L}\p{N}]/gu, '');
/** »stuen« is the home's »Stue«: the same word with Danish's own ending, never a guess at another room. */
export function sameRoom(said: string, name: string): boolean {
  const a = plainName(said);
  const b = plainName(name);
  if (!a || !b) return false;
  return a === b || ['n', 'en', 'et', 't'].some(end => a === b + end || b === a + end);
}

function LightPill({room, percent, strong, dark}: {room: RoomLights; percent: number; strong: boolean; dark: boolean}) {
  const [pressed, setPressed] = useState(false);
  const there = percent === 0 ? room.state === 'slukket'
    : room.on && room.level !== null && Math.abs(room.level - percent) <= 2;
  const note = pressed && room.failure ? wishNotice(room.failure) : '';
  const press = () => {
    setPressed(true);
    if (percent === 0) rooms.power(room, false);
    // A dark room without a group lamp is lit lamp by lamp, each at the level asked for.
    else if (!room.group && !room.on) {
      for (const lamp of room.lamps) if (lamp.available && lamp.dimmable) lights.brightness(lamp.entityId, percent);
    } else rooms.brightness(room, percent);
  };
  const label = there ? percent === 0 ? `${room.name} · slukket` : `${room.name} · ${String(percent)} %`
    : percent === 0 ? `Sluk ${room.name}` : `${room.name} på ${String(percent)} %`;
  return (
    <Noted note={note}>
      <ScenePill glyph="bulb" strong={strong && !there} dark={dark} label={label} onPress={press}
        state={note ? 'failed' : pressed && room.busy ? 'busy' : there ? 'done' : 'ready'} />
    </Noted>
  );
}

function LightAction({action, ...shared}: Shared & {action: Extract<BoardAction, {kind: 'light'}>}) {
  const {models} = useLightRooms();
  const room = models.find(model => sameRoom(action.room, model.name));
  if (!room || room.state === 'tom' ||
    (action.percent > 0 && !room.group && !room.lamps.some(lamp => lamp.dimmable))) return null;
  return <LightPill room={room} percent={action.percent} strong={shared.strong} dark={shared.dark} />;
}

// ---- Music -----------------------------------------------------------------------------------------------------------

/** What »Spil …« starts: what was named if Spotify has it, else the best list for a mood, else the best song. */
export function bestMusic(query: string, found: MixedResults): FindItem | null {
  const asked = plainName(query);
  const named = found.top && asked.includes(plainName(found.top.name)) ? found.top : null;
  return named ?? found.playlists[0] ?? found.top ?? found.tracks[0] ?? null;
}

function MusicAction({action, strong, dark}: Shared & {action: Extract<BoardAction, {kind: 'music'}>}) {
  const client = useQueryClient();
  const to = useStartDestination();
  const [finding, setFinding] = useState(false);
  const [note, setNote] = useState('');
  const [item, setItem] = useState<FindItem | null>(null);
  const {wish, outcome} = useStore(commands.store, useShallow(state =>
    ({wish: state.wishes[START_KEY], outcome: state.outcomes[START_KEY]})));
  if (!to) return null;
  const mine = item && wish?.value === item.uri ? wish : undefined;
  const plays = !mine && !!item && outcome?.value === item.uri && outcome.as === 'confirmed';
  const press = async () => {
    if (finding) return;
    setNote('');
    setFinding(true);
    try {
      const best = bestMusic(action.query, await searchMusic(client, action.query));
      setItem(best);
      if (best) startMusic(to, startItemOf(best), 'answer');
      else setNote('Spotify fandt ikke noget. Spørg efter noget andet.');
    } catch (error) {
      setNote(failureText(error));
    } finally {
      setFinding(false);
    }
  };
  const told = note || (failed(mine) ? wishNotice(mine) : '');
  return (
    <Noted note={told}>
      <ScenePill glyph={plays ? 'music' : 'play'} strong={strong && !plays} dark={dark}
        label={plays ? `Spiller ${item.name}`.slice(0, 40) : `Spil ${action.query}`} onPress={() => { void press(); }}
        state={told ? 'failed' : finding || inFlight(mine) ? 'busy' : plays ? 'done' : 'ready'} />
    </Noted>
  );
}

// ---- Recipe and pages ------------------------------------------------------------------------------------------------

function Go({screen, ...pill}: Omit<ScenePillProps, 'onPress' | 'opens'> & {screen: Destination}) {
  const push = useNav(state => state.push);
  return <ScenePill {...pill} opens={screen} onPress={() => { push(screen); }} />;
}

function RecipeAction({action, strong, dark}: Shared & {action: Extract<BoardAction, {kind: 'recipe'}>}) {
  const {recipes} = useRecipeCatalog();
  const push = useNav(state => state.push);
  const show = useRecipeSession(state => state.show);
  const asked = plainName(action.query);
  const recipe = recipes.find(item => plainName(item.title) === asked) ??
    recipes.find(item => plainName(item.title).includes(asked) || asked.includes(plainName(item.title)));
  if (!recipe) return null;
  return <ScenePill glyph="recipe" strong={strong} dark={dark} opens="recipe" label={`Åbn ${recipe.title}`.slice(0, 40)}
    onPress={() => {
      markOpened(recipe);
      show(recipeId(recipe));
      push('recipe');
    }} />;
}

const PAGE: Record<PageName, {label: string; glyph: GlyphName; screen: Destination}> = {
  vejr: {label: 'Se vejret', glyph: 'cloud', screen: 'weather'},
  musik: {label: 'Åbn afspiller', glyph: 'music', screen: 'music'},
  lys: {label: 'Åbn lys', glyph: 'bulb', screen: 'lights'},
  timer: {label: 'Åbn timer', glyph: 'timer', screen: 'timers'},
  robot: {label: 'Åbn robotten', glyph: 'robot', screen: 'robot'},
  bil: {label: 'Se bilen', glyph: 'car', screen: 'vehicle'},
  pligter: {label: 'Se pligter', glyph: 'check', screen: 'tasks'},
  opskrifter: {label: 'Se opskrifter', glyph: 'recipe', screen: 'recipes'},
};

function RobotPage(shared: Shared) {
  return useRobotWidget() ? <Go {...PAGE.robot} strong={shared.strong} dark={shared.dark} /> : null;
}
function CarPage(shared: Shared) {
  return useVehicleWidget() ? <Go {...PAGE.bil} strong={shared.strong} dark={shared.dark} /> : null;
}

export function SvarAction({action, ...shared}: Shared & {action: BoardAction}) {
  switch (action.kind) {
    case 'timer':
      return <TimerPill {...shared} label={action.label} seconds={action.seconds} />;
    case 'light':
      return <LightAction {...shared} action={action} />;
    case 'music':
      return <MusicAction {...shared} action={action} />;
    case 'recipe':
      return <RecipeAction {...shared} action={action} />;
    case 'page':
      if (action.page === 'robot') return <RobotPage {...shared} />;
      if (action.page === 'bil') return <CarPage {...shared} />;
      return <Go {...PAGE[action.page]} strong={shared.strong} dark={shared.dark} />;
  }
}
