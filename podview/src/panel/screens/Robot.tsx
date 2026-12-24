// Robotstøvsuger (the design canvas's A-Robot, Robot-Rengoer/Pause/TilBasen/Fejl/Ukendt/Mere/Basen-*, Robot-Sticky*;
// DECISIONS §11): the household's vacuums from the PodVoice integration (podvoice.robot_panel_state; lib/ha/robot.ts)
// and their live HA entities. The hero says the state as a big title over the robot's arcs (still at rest, breathing
// while it works, broken on a fault), with at most two keys: the primary (Start, Pause or Fortsæt, as the state
// admits) and »Mere ▾«, whose fold holds what else is possible right now (Kør til basen, Afslut rengøring). When the
// hero scrolls away, a sticky line under the topbar repeats the state and both keys. The transport is what HA's state
// and feature bits admit, as the add-on's direct transport offered it: Pause/Fortsæt at once, Kør til basen and
// Afslut rengøring after the kit's confirmation. »Mere« also holds the dock's own actions (robot-base.tsx); the
// robot's Forstyr ikke is not PodView's (6 Dec 2026: the owner keeps it in the robot's own app). A tap is shown at once, sent once, and the vacuum's next state is its
// proof; nothing is locked or resent. Rooms, settings, events and care are robot-cleaning.tsx.

import {useState} from 'react';
import {createPortal} from 'react-dom';
import {motion} from 'motion/react';
import {NOT_SENT_TEXT, UNKNOWN_TEXT} from '../../lib/ha/outcome';
import {useShown} from '../../lib/motion/shown';
import {useStore} from 'zustand';
import {useNow} from '../../lib/hooks/clock';
import {
  robotExperience, robotRoom, robotDetailMetadata, robotValue, UNKNOWN_FAULT_HELP,
} from '../../lib/robot/observation';
import {commands} from '../../lib/ha/commands';
import type {Wish} from '../../lib/ha/commands';
import type {HassEntityState} from '../../lib/ha/hass';
import {
  dockWishKey, robotWishKey, startWishKey, transportActions, useRobotCleaningCommands, useRobotCommands,
} from '../../lib/ha/robot';
import type {RobotAction, RobotRow} from '../../lib/ha/robot';
import type {useLink} from '../../lib/ha/transport';
import {
  ActionDrawer, ActionMenu, Button, Dialog, Fresh, freshText, Hero, HeroArcs, HeroFooter, MoreKey, ProgressCells,
  Segment, StatusHero, StickyLine,
} from '../../ui';
import type {HeroTitleTone, MenuGroup, ShownNotice} from '../../ui';
import {useStickyFollow, useStickyHero} from '../sticky';
import {wishNotice} from '../ui';
import {
  chooseRecipe, choiceSlots, EventsSection, latestRecipe, OptionsSection, restNote, RoomsSection, startOffer,
  TripRoomsSection, UNKNOWN_START, useCleaning, useDraft,
} from './robot-cleaning';
import type {CleaningView} from './robot-cleaning';
import {useDockGroup} from './robot-base';
import {STATUS, pending, robotDevice, robotLook, useRobot, useRobotChoice} from './robot-tile';
import type {RobotLook} from './robot-tile';
export * from './robot-tile';
// The robot screen's width rule: the chooser's segments are as wide as Rengøringsvalg's (choiceSlots).
function RobotChoice({robots, shown, slots}: {robots: RobotRow[]; shown: string; slots: number}) {
  if (robots.length < 2) return null;
  return (
    <Segment aria-label="Robotstøvsuger" value={shown} slots={slots}
      options={robots.map(robot => ({id: robot.entityId, label: robot.name}))}
      onChange={entityId => {
        useRobotChoice.setState({entityId});
      }} />
  );
}

interface HeroModel {
  look: RobotLook;
  eyebrow: string;
  title: string;
  titleTone: HeroTitleTone;
  sub: string;
  issue: ShownNotice | null;
  progress: number | null;
  fresh: string | null;
}

// The hero's words: the eyebrow is where the robot is or what it does (the cleaning type), the title its state, the
// line under it the product's facts (room, battery, area, time); a reported issue is the compact notice instead.
function heroModel(row: RobotRow, vacuum: HassEntityState | null, connected: boolean, live: Record<string,
  string | null>, now: number): HeroModel {
  const device = robotDevice(row, vacuum, connected);
  const state = vacuum?.state ?? row.state;
  const look = robotLook(state, connected);
  const experience = robotExperience(device, now);
  const issue = experience.issues[0];
  const meta = robotDetailMetadata(device, now);
  const room = robotRoom(device, now);
  const mode = live.cleaning_mode ? robotValue({key: 'cleaning_mode', value: live.cleaning_mode}) : '';
  const observed = row.observedAt ?? (vacuum ? Date.parse(vacuum.last_updated) / 1000 : null);
  const fresh = observed ? freshText(observed * 1000, now * 1000) : null;
  const progressRow = row.telemetry.find(item => item.key === 'clean_percent');
  const progress = look === 'rengoer' && progressRow?.stale !== true && typeof progressRow?.value === 'number'
    ? progressRow.value : null;
  const level = look === 'fejl' ? 'fejl' : 'handling';
  const shown: ShownNotice | null = issue ? {id: `${issue.key}:${issue.title}`, level, title: issue.title,
    ...(look === 'fejl' ? {text: issue.help} : {})} : null;
  switch (look) {
    case 'oplader':
      return {look, eyebrow: state === 'docked' ? 'Ved basen' : 'Robotstøvsuger',
        title: experience.activity ?? (state === 'docked' ? 'I basen' : 'Ingen aktiv rengøring'), titleTone: 'ink',
        sub: meta, issue: shown, progress: null, fresh};
    case 'rengoer':
      return {look, eyebrow: mode || 'Rengøring', title: 'Rengør', titleTone: 'ink',
        sub: [room ? `I ${room}` : '', meta].filter(Boolean).join(' · '), issue: shown, progress, fresh};
    case 'pause':
      return {look, eyebrow: mode || 'Rengøring', title: 'På pause', titleTone: 'ink', sub: meta, issue: shown,
        progress: null, fresh};
    case 'tilbasen':
      return {look, eyebrow: 'Kør til basen', title: 'Til basen', titleTone: 'ink', sub: 'Robotten sendes til basen.',
        issue: shown, progress: null, fresh};
    case 'fejl':
      return {look, eyebrow: 'Robotfejl', title: issue?.title ?? 'Robotten melder en fejl', titleTone: 'danger',
        sub: issue ? 'Robotten melder en fejl' : meta,
        issue: {id: issue?.key ?? 'fejl', level: 'fejl', title: issue?.help ?? UNKNOWN_FAULT_HELP},
        progress: null, fresh};
    case 'ukendt':
      return {look, eyebrow: 'Robotstøvsuger', title: 'Status ukendt', titleTone: 'muted', sub: meta,
        issue: {id: 'ukendt', level: 'info', title: 'Effekten af en kommando kan ikke bekræftes, før robotten svarer'},
        progress: null, fresh};
  }
}

// What a command that takes its time is doing, said at once where its answer comes. Pausing is immediate: its key says it.
function working(wish: Wish): string {
  if (typeof wish.value !== 'string') return 'Starter robotten …';
  switch (wish.value) {
    case 'resume': return 'Starter robotten …';
    case 'return': return 'Sender robotten til basen …';
    case 'stop': return 'Afslutter rengøringen …';
    case 'pause': return '';
    default: return wish.value.endsWith('_stop') ? 'Stopper basen …' : 'Starter basen …';
  }
}

// The newest command for this robot (transport, start or dock) as the hero's compact notice: on its way, or how it
// ended when the robot did not confirm it.
function commandNotice(wish: Wish | undefined): ShownNotice | null {
  if (wish && pending(wish)) {
    const doing = working(wish);
    return doing ? {id: `${wish.key}:${String(wish.seq)}:doing`, level: 'info', title: doing} : null;
  }
  const text = wishNotice(wish);
  if (!wish || !text) return null;
  const level = text === NOT_SENT_TEXT || text === UNKNOWN_TEXT ? 'info' : 'fejl';
  return {id: `${wish.key}:${String(wish.seq)}`, level, title: text};
}

// The rooms and settings did not answer; the read is tried again by itself.
export const CLEANING_FAILED = 'Rum og indstillinger kunne ikke hentes. Skærmen prøver igen.';

const CONFIRM = {
  return: {title: 'Kør til basen?', description: '', cancel: 'Behold turen',
    confirm: 'Kør til basen', variant: 'primaer'},
  stop: {title: 'Afslut rengøringen?', description: 'Robotten bliver, hvor den er.', cancel: 'Behold turen', confirm: 'Afslut rengøring', variant: 'fare'},
} as const;

function RobotView({row, vacuum, robots, link}: {
  row: RobotRow;
  vacuum: HassEntityState | null;
  robots: RobotRow[];
  link: ReturnType<typeof useLink>;
}) {
  const now = useNow() / 1000;
  const connected = link.connected;
  const view: CleaningView = useCleaning(row.entityId, vacuum, link.generation);
  const {cleaning, live, rest} = view;
  const draft = useDraft(row.entityId);
  const send = useRobotCommands();
  const {start} = useRobotCleaningCommands();
  const transportWish = useStore(commands.store, state => state.wishes[robotWishKey(row.entityId)]);
  const startWish = useStore(commands.store, state => state.wishes[startWishKey(row.entityId)]);
  const dockWish = useStore(commands.store, state => state.wishes[dockWishKey(row.entityId)]);
  const [asking, setAsking] = useState<'return' | 'stop' | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenus = () => {
    setMoreOpen(false);
    setMenuOpen(false);
  };
  const dockGroup = useDockGroup(row, vacuum, connected, closeMenus);
  const follow = useStickyFollow();
  const shown = useShown();
  const {heroRef, past, main} = useStickyHero(() => {
    setMenuOpen(false);
  });

  const model = heroModel(row, vacuum, connected, live, now);
  const state = vacuum?.state ?? row.state;
  const features = typeof vacuum?.attributes.supported_features === 'number'
    ? vacuum.attributes.supported_features : row.supportedFeatures;
  const admitted = transportActions(state, features);
  const busy = pending(transportWish) ? (transportWish?.value as RobotAction) : null;
  const offer = cleaning && rest ? startOffer(cleaning, live, draft) : null;
  const press = (action: RobotAction) => {
    if (action === 'return' || action === 'stop') setAsking(action);
    else send(row, vacuum, action);
  };
  const startPress = () => {
    if (cleaning && offer?.request) start(cleaning, vacuum, offer.request);
  };
  // The primary follows the state: Pause while it cleans, Fortsæt on pause, Start at rest (when it can be started).
  const transportPrimary = admitted.includes('pause') ? 'pause' : admitted.includes('resume') ? 'resume' : null;
  const primary = transportPrimary
    ? {id: transportPrimary, label: transportPrimary === 'pause' ? 'Pause' : 'Fortsæt',
      onPress: () => {
        press(transportPrimary);
      }, busy: busy === transportPrimary, disabled: !connected}
    : offer && cleaning?.startable
      ? {id: 'start', label: offer.label, onPress: startPress, busy: pending(startWish),
        disabled: !connected || offer.request === null}
      : null;
  const groups: MenuGroup[] = [];
  // Canvas order: Kør til basen, then Afslut rengøring (danger).
  const transport = (['return', 'stop'] as const).filter(action => admitted.includes(action));
  // At rest (A-Robot oplader, Robot-Sticky): »Mere« also offers the last trip again, the newest start the journal
  // can repeat as it was (the same as its »Vælg igen«): the draft takes it and Start names it.
  const recipe = offer && cleaning && cleaning.startable && !cleaning.blocked ? latestRecipe(cleaning) : null;
  const again = recipe && draft.recipeId !== recipe.id ? [{id: 'again', label: 'Vælg seneste tur',
    tone: 'plain' as const, isDisabled: !connected, onPress: () => {
      chooseRecipe(row.entityId, recipe);
      setMoreOpen(false);
      setMenuOpen(false);
    }}] : [];
  if (transport.length || again.length) {
    groups.push({id: 'transport', title: 'Rengøring', actions: [...again, ...transport.map(action => ({
      id: action, label: action === 'return' ? 'Kør til basen' : 'Afslut rengøring',
      tone: action === 'stop' ? 'fare' as const : 'plain' as const, busy: busy === action, isDisabled: !connected,
      onPress: () => {
        press(action);
      },
    }))]});
  }
  // »Basen«: the dock's actions, where HA has them.
  if (dockGroup) groups.push(dockGroup);
  // The newest command's honest end (transport, start or dock action), else a blocked start or the robot's issue.
  const newest = [transportWish, startWish, dockWish]
    .filter((wish): wish is Wish => !!wish)
    .sort((a, b) => b.seq - a.seq)[0];
  const notice = commandNotice(newest) ?? (cleaning?.blocked
    ? {id: 'blocked', level: 'handling' as const, title: UNKNOWN_START}
    : model.issue);
  const primaryKey = (size: 56 | 44) => primary ? (
    <Button variant={model.look === 'ukendt' ? 'lys' : 'primaer'} size={size} data-action-id={primary.id}
      disabledLook="solid" busy={primary.busy} isDisabled={primary.disabled} onPress={primary.onPress}>
      {primary.label}
    </Button>
  ) : null;
  const ask = asking ? CONFIRM[asking] : null;
  const progress = model.progress !== null ? (
    <ProgressCells percent={model.progress}
      label={`${model.progress.toLocaleString('da-DK', {maximumFractionDigits: 1})} %`} />
  ) : null;
  const more = groups.length ? <MoreKey isExpanded={moreOpen} controls="robot-more" onPress={() => {
    setMoreOpen(open => !open);
  }} /> : null;
  // Without a progress or a key (a fault, no answer) the hero has no foot, so it is no taller for an empty one.
  return (
    <>
      <RobotChoice robots={robots} shown={row.entityId} slots={cleaning ? choiceSlots(cleaning) : robots.length} />
      <StatusHero ref={heroRef} variant="robot" id="robot-hero" data-resource-status={STATUS[state] ?? 'unknown'}
        surface={['rengoer', 'pause', 'tilbasen'].includes(model.look) ? 'robotActive' : 'robot'}
        aria-label={`${row.name}: ${model.title}`}
        art={<HeroArcs broken={model.look === 'fejl'} running={['rengoer', 'tilbasen'].includes(model.look)}
          clearFoot className={HERO_ART[model.look]} />}
        eyebrow={model.eyebrow} corner={model.fresh ? <Fresh text={model.fresh} /> : null}
        title={model.title} titleTone={model.titleTone} sub={model.sub} notice={notice}
        footer={progress || more || primary ? <HeroFooter lead={progress} actions={<>{more}{primaryKey(56)}</>} />
          : null} />
      <ActionDrawer id="robot-more" groups={groups} isOpen={moreOpen && groups.length > 0} />
      {cleaning ? (
        <>
          {rest && cleaning.startable ? <RoomsSection cleaning={cleaning} live={live} connected={connected} rest />
            : null}
          {rest && !cleaning.startable && cleaning.reason ? (
            <p className="m-0 px-1 text-[15px] text-pv-ink-3" role="status">{restNote(cleaning)}</p>
          ) : null}
          {!rest && ['cleaning', 'paused', 'returning'].includes(state) ? (
            <TripRoomsSection cleaning={cleaning} row={row} room={robotRoom(robotDevice(row, vacuum, connected), now)} />
          ) : null}
          {(rest && cleaning.startable) || ['cleaning', 'paused', 'returning'].includes(state) ? (
            <OptionsSection cleaning={cleaning} live={live} connected={connected} rest={rest} />
          ) : null}
          <EventsSection cleaning={cleaning} telemetry={row.telemetry} connected={connected} rest={rest} />
        </>
      ) : view.read.isPending || view.read.isError ? (
        <p className="m-0 px-1 text-[15px] text-pv-ink-3" role="status">
          {view.read.isError ? CLEANING_FAILED : 'Henter aktuel betjening…'}
        </p>
      ) : null}
      {main ? createPortal(
        <motion.div style={follow} className="pointer-events-none absolute top-0 left-0 z-[3] w-[736px]">
          <StickyLine isShown={past && shown} surface="robot" label="Robotstøvsuger, handlinger"
            className="pointer-events-auto"
            dot={model.look === 'fejl' ? 'danger' : model.look === 'ukendt' ? 'grey' : 'robot'}
            title={model.title} sub={[model.eyebrow, model.sub].filter(Boolean).join(' · ')}
            primary={primaryKey(44)}
            more={groups.length ? <MoreKey size={44} isExpanded={menuOpen} controls="robot-sticky-more"
              onPress={() => {
                setMenuOpen(open => !open);
              }} /> : null} />
          <div className="pointer-events-auto absolute top-20 right-0">
            <ActionMenu id="robot-sticky-more" groups={groups} isOpen={past && menuOpen} />
          </div>
        </motion.div>, main) : null}
      <Dialog isOpen={ask !== null} title={ask?.title ?? ''} description={ask?.description ?? ''}
        cancelLabel={ask?.cancel ?? ''} confirmLabel={ask?.confirm ?? ''} confirmVariant={ask?.variant ?? 'primaer'}
        confirmDisabled={!connected}
        onCancel={() => {
          setAsking(null);
        }}
        onConfirm={() => {
          const action = asking;
          setAsking(null);
          setMoreOpen(false);
          setMenuOpen(false);
          if (action) send(row, vacuum, action);
        }} />
    </>
  );
}

// The arcs' tone per state (K-Widget robot: the robot's dot red, grey on a fault or when unknown).
const HERO_ART: Record<RobotLook, string> = {
  oplader: 'fill-pv-robot-dot opacity-55',
  rengoer: 'fill-pv-robot-dot',
  pause: 'fill-pv-robot-dot opacity-70',
  tilbasen: 'fill-pv-robot-dot opacity-80',
  fejl: 'fill-pv-grey opacity-45',
  ukendt: 'fill-pv-grey opacity-35',
};

export function RobotScreen() {
  const {link, read, row, vacuum, robots} = useRobot();
  if (!row) {
    const loading = read.isPending && link.connected;
    return (
      <section id="robot-view" className="flex flex-col gap-8 pb-6" aria-labelledby="robot-title">
        <h1 id="robot-title" className="sr-only">Robotstøvsuger</h1>
        {loading ? (
          <p className="m-0 px-1 text-[15px] text-pv-ink-3" role="status">Henter aktuel betjening…</p>
        ) : (
          <Hero tone="robot" eyebrow="Robotstøvsuger" title={read.isError ? 'Status ukendt' : 'Ikke forbundet'}
            text={read.isError ? 'Status kunne ikke hentes'
              : 'Forbind robotten i Home Assistant for at se og styre den her.'} />
        )}
      </section>
    );
  }
  return (
    <section id="robot-view" className="flex flex-col gap-8 pb-6" aria-labelledby="robot-title"
      data-robot-state={vacuum?.state ?? row.state}>
      <h1 id="robot-title" className="sr-only">Robotstøvsuger</h1>
      <RobotView key={row.entityId} row={row} vacuum={vacuum} robots={robots} link={link} />
    </section>
  );
}
