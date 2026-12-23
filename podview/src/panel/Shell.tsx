// The panel's shell: the PodView frame (topbar, the screen stack, the room player beside it). The stack and its
// transitions are stack.tsx; Tilbage in the topbar is the way back (there is no swipe back). A tap mid-transition
// retargets at once (the stack is already the new one).
import {motion, useReducedMotion, useTransform} from 'motion/react';
import {Suspense, useCallback, useEffect, useRef, useState} from 'react';
import type {ComponentType, ReactNode} from 'react';
import {AnswerCompanion} from './answer-companion';
import {AnswerVoice} from './answer-voice';
import {toldChad, useSvarUse} from './screens/svar-use';
import {Shown, useShown} from '../lib/motion/shown';
import {TRANSITION} from '../lib/motion/tokens';
import {useShallow} from 'zustand/react/shallow';
import {EMPTY_CATALOG} from '../lib/ha/catalog';
import {useCatalog, useLink, usePanelConfig} from '../lib/ha/transport';
import {cx, installScrollGuard, Topbar, weatherGlyph} from '../ui';
import {ScreenBoundary} from './boundary';
import {commands} from '../lib/ha/commands';
import {PROFILE_KEY} from '../lib/ha/profile';
import {HandTrialHost, useHandTrial} from './hand-trial';
import {installIdleHome, modalOpen} from './health';
import {CONNECTING_TEXT, useLinkState} from './link';
import {Evening} from './evening';
import {currentScreen, directQueue, level, mountedScreens, useNav} from './nav';
import {enterRest, hjemScale, PhotosPrefetch, Rest, restLift, useRest} from './Rest';
import {useScreenTitles} from './titles';
import {ScreenStack, useOnStage, useScrolled} from './stack';
import {SvarPresenter} from './svar-present';
import {
  dismissInsecurePage, FAILURE, holdToTalk, prepareWallTalk, restFailure, stopWallTalk, talking, toggleWallMicMute,
  useWallMicLevel, useWallOutputLevel, useWallTalk,
} from './wall-talk';
import {TimerAlarm} from './TimerAlarm';
import {useWallBattery} from './wall-battery';
import {installThreeFingers} from './three-fingers';
import type {Direction} from './three-fingers';
import type {ScreenId} from './nav';
import {useAnswers} from '../lib/ha/answers';
import {useAnswerRoom, useSvarPill} from './screens/answers-room';
import {LaterSheet} from './later-sheet';
import {FIND_MUSIC_PREFETCH, PlaylistsPrefetch, RecentContextsPrefetch} from './screens/find-music-prefetch';
import {
  AnswersScreen, FindMusicScreen, HouseScreen, LightsScreen, preloadScreens, RadioScreen, RecipeScreen, RecipesScreen,
  RobotScreen, ScreenSettings, TasksScreen, TimersScreen, VehicleScreen, WeatherScreen,
} from './screen-chunks';
import {PREFETCH_TIMING, Staggered, whenIdle} from './prefetch';
import {RobotPrefetch, useRobotWidget} from './screens/robot-tile';
import {MiniPlayer} from './screens/MiniPlayer';
import {VoicePanel} from '../ui/VoicePanel';
import type {WallMicrophone} from '../ui/VoicePanel';
import type {ChadPhase} from '../ui/Chad';
import {QueuePrefetch, RoomPlayer} from './screens/Music';
import {useTimerWidget} from './screens/timers-tile';
import {useHaWeather} from './screens/weather-now';
import {degrees, HomeScreen} from './screens/Home';
import type {Report} from './report';
import {installHitGuard} from '../lib/diagnostics/hit-guard';

const TITLES: Record<ScreenId, string> = {
  home: 'Hjem',
  find: 'Find musik',
  radio: 'Radio',
  lights: 'Lys',
  weather: 'Vejr',
  timers: 'Timer',
  robot: 'Robotstøvsuger',
  vehicle: 'Tesla',
  answers: 'Svar',
  tasks: 'Pligter',
  recipes: 'Opskrifter',
  recipe: 'Opskrift',
  house: 'Huset',
};

const SCREENS: Record<ScreenId, ComponentType> = {
  home: HomeScreen,
  lights: LightsScreen,
  weather: WeatherScreen,
  timers: TimersScreen,
  robot: RobotScreen,
  vehicle: VehicleScreen,
  answers: AnswersScreen,
  find: FindMusicScreen,
  radio: RadioScreen,
  tasks: TasksScreen,
  recipes: RecipesScreen,
  recipe: RecipeScreen,
  house: HouseScreen,
};

const ORDER: ScreenId[] = [
  'home', 'find', 'radio', 'lights', 'weather', 'timers', 'robot', 'vehicle', 'answers',
  'tasks', 'recipes', 'recipe', 'house',
];

// The topbar's clock and date as the wall shows them: »14.30« and »Man. 9. nov.«, read again on the minute.
function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let handle = 0;
    const schedule = () => {
      handle = window.setTimeout(() => {
        setNow(new Date());
        schedule();
      }, 60_000 - (Date.now() % 60_000) + 50);
    };
    schedule();
    return () => {
      window.clearTimeout(handle);
    };
  }, []);
  const time = now.toLocaleTimeString('da-DK', {hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Copenhagen'});
  const date = now.toLocaleDateString('da-DK', {weekday: 'short', day: 'numeric', month: 'short',
    timeZone: 'Europe/Copenhagen'});
  return {time, date: date.charAt(0).toLocaleUpperCase('da-DK') + date.slice(1)};
}

interface VoiceControl {
  microphone: WallMicrophone;
  phase: ChadPhase;
  inPanel: boolean;
  openPlayer?: () => void;
  onPress: () => void;
}

function TopBar({chad, playerVisible}: {chad: VoiceControl; playerVisible: boolean}) {
  // What the bar shows moves with the screens (stack.tsx useOnStage); its keys act on where nav already is.
  const screen = useOnStage(currentScreen);
  const title = useScreenTitles(state => state.titles[screen]);
  // Skærm og enhed (A-Skaerm) opens from the clock.
  const [settings, setSettings] = useState(false);
  // Ro closes it: a sheet is never left open under Ro (and its »Hent nu« answer is not kept for later).
  useEffect(() => useRest.subscribe(state => {
    if (state.active) setSettings(false);
  }), []);
  const depth = useOnStage(level);
  const answer = useOnStage(state => state.stack.at(-1)?.answer);
  const detail = useOnStage(state => screen === 'find' ? state.findPages.at(-1) : undefined);
  const under = useOnStage(state => detail && !directQueue(detail) ? 'find' : state.stack.at(-2)?.screen);
  const back = useNav(state => state.back);
  const home = useNav(state => state.home);
  const direction = useOnStage(state => state.direction);
  const push = useNav(state => state.push);
  const {model} = useHaWeather();
  const {time, date} = useClock();
  const battery = useWallBattery();
  const current = model.current;
  // A running timer is a chip on every page but Timer; a robot fault is a badge on every page but Robot.
  const timer = useTimerWidget();
  const robot = useRobotWidget();
  const pill = useSvarPill();
  const link = useLinkState();
  const closeSettings = () => { setSettings(false); };
  return (
    <>
    <Topbar
      // The bar and the strip over it (the status bar's) are the page's one colour: nothing is painted there.
      className="relative z-[3] -mx-6 mt-4 shrink-0"
      mini={playerVisible ? null : screen === 'answers' && answer
        ? weather => <MiniPlayer activeOnly>{weather}</MiniPlayer> : <MiniPlayer />}
      heading={detail?.title ?? title ?? TITLES[screen]}
      page={`${String(depth)}:${screen}:${detail?.kind ?? ''}`}
      direction={direction}
      onClock={() => {
        setSettings(true);
      }}
      back={depth > 0 ? {onPress: back, onHold: home, ...(under ? {opens: under} : {})} : null}
      onRest={enterRest}
      chad={chad}
      svar={{current: screen === 'answers' && !answer, onPress: () => {
        stopWallTalk();
        if (currentScreen(useNav.getState()) === 'answers') useNav.getState().openAnswer(null);
        else push('answers');
      }}}
      svarState={pill.state}
      {...(pill.state === 'offline' ? {svarLabel: link.text || CONNECTING_TEXT} : {})}
      {...(pill.voice ? {voice: pill.voice} : {})}
      {...(screen === 'weather' ? {} : {onWeather: () => {
        push('weather');
      }})}
      // Without a current reading the weather keeps its place and stays the way to Vejr (the old wall page's »—«).
      weather={current ? {temperature: degrees(current.temperature), condition: current.condition,
        glyph: weatherGlyph(current.icon)} : {temperature: '—', condition: NO_WEATHER_TEXT, glyph: 'cloud'}}
      clock={time}
      date={date}
      battery={battery}
      timer={screen !== 'timers' && (timer.state === 'koerer' || timer.state === 'pause') ? {count: timer.prim,
        name: timer.name ?? 'Timer', left: timer.ring ?? 1, onPress: () => {
          push('timers');
        }} : null}
      alert={screen !== 'robot' && robot?.state === 'fejl' ? {text: 'Robotfejl', domain: 'Robotstøvsuger',
        onPress: () => {
          push('robot');
        }} : null}
    />
    <LaterSheet name="settings" isOpen={settings} onClose={closeSettings}>
      <ScreenSettings isOpen={settings} onClose={closeSettings} />
    </LaterSheet>
    </>
  );
}

const FULL_WIDTH: readonly ScreenId[] = ['recipes', 'recipe', 'tasks', 'house'];

function useConversation() {
  const room = useAnswerRoom();
  const talk = useWallTalk();
  const active = talking(talk);
  const phase: ChadPhase = talk.phase === 'idle' ? 'ready' : talk.phase === 'failed' ? 'error' : talk.phase;
  const toggle = useCallback(() => {
    const nav = useNav.getState();
    const page = nav.stack.at(-1)?.answer;
    if (page?.expanded) nav.expandAnswer(null);
    if (!talking(useWallTalk.getState())) {
      const use = page && toldChad(useSvarUse.getState().uses[page.id]);
      holdToTalk(room, undefined, page?.context && {...page.context, ...(use ? {use} : {})});
      return;
    }
    // Stop speech, not reading. Svar keeps the displayed answer until Back or its normal idle return.
    stopWallTalk();
  }, [room]);
  useEffect(() => {
    if (!active) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !modalOpen()) toggle();
    };
    const off = useRest.subscribe(state => {
      if (state.active) stopWallTalk();
    });
    window.addEventListener('keydown', escape);
    return () => {
      off();
      window.removeEventListener('keydown', escape);
    };
  }, [active, toggle]);
  const failed = talk.phase === 'failed';
  useEffect(() => {
    if (!failed) return;
    const offNav = useNav.subscribe((state, before) => {
      if (currentScreen(state) !== currentScreen(before)) restFailure();
    });
    const offRest = useRest.subscribe(state => {
      if (state.active) restFailure();
    });
    return () => {
      offNav();
      offRest();
    };
  }, [failed]);
  return {room, phase, active, muted: !!talk.muted, board: talk.board, error: talk.failure, toggle};
}

const voiceHelp: Partial<Record<string, string>> = {
  [FAILURE.micHttps]: 'Åbn Home Assistant via HTTPS, også på hjemmets Wi-Fi.',
  [FAILURE.micDenied]: 'Tillad mikrofonen i indstillingerne for Home Assistant.',
  [FAILURE.micBusy]: 'Luk den anden app, der bruger mikrofonen.',
  [FAILURE.micUnavailable]: 'Prøv at åbne Home Assistant i en anden browser.',
  [FAILURE.network]: 'Tjek forbindelsen til Home Assistant.',
  [FAILURE.context]: 'Gå tilbage til Hjem for at starte en ny samtale.',
};

function WallVoice({chad, error, waiting, seen}: {
  chad: VoiceControl; error: string | null; waiting: boolean; seen: boolean;
}) {
  const level = useWallMicLevel();
  const outputLevel = useWallOutputLevel();
  const hint = error && voiceHelp[error];
  return <VoicePanel phase={chad.phase} level={level} outputLevel={outputLevel} {...(error ? {error} : {})}
    {...(hint ? {hint} : {})} {...(error === FAILURE.micHttps ? {onDismiss: dismissInsecurePage} : {})}
    microphone={chad.microphone} onPress={chad.onPress} waiting={waiting}>
    {/* Light enough to come with the panel; out of sight it would only follow the music for nobody. */}
    {!seen ? null : <MiniPlayer inPanel openPlayer={chad.openPlayer} />}
  </VoicePanel>;
}

// Chad's panel is built once, in a quiet moment after the start (or when it is first asked for), and then waits out of
// sight: the first conversation and the first look at Svar never build it in the middle of a move.
export const CHAD_BUILD_MS = 4000;

// Beside his place, one step to the right. The transform itself is moved, so the compositor carries it: he comes and goes
// evenly also while the microphone holds the page.
const CHAD_AWAY = (reduced: boolean) => ({opacity: 0, transform: `translateX(${reduced ? '0' : '16'}px)`});

function PlayerColumn({shown, chad, error, children}: {
  shown: boolean; chad: VoiceControl; error: string | null; children: ReactNode;
}) {
  const reduced = useReducedMotion() ?? false;
  const [covered, setCovered] = useState(chad.inPanel);
  if (covered && !chad.inPanel) setCovered(false);
  const [built, setBuilt] = useState(chad.inPanel);
  if (!built && chad.inPanel) setBuilt(true);
  // Seen from the moment he is asked for until he has faded over the player, or left with the whole column.
  const [seen, setSeen] = useState(chad.inPanel);
  if (!seen && chad.inPanel) setSeen(true);
  const stays = chad.inPanel || (seen && !shown);
  // Asked for on a screen without the column he comes with it, already in his place: no player shows through him.
  const [before, setBefore] = useState({shown, asked: chad.inPanel, along: chad.inPanel && !shown});
  if (before.shown !== shown || before.asked !== chad.inPanel) {
    setBefore({shown, asked: chad.inPanel, along: chad.inPanel && (before.asked ? before.along : !before.shown)});
  }
  useEffect(() => {
    if (built) return;
    let cancel = () => { /* nothing asked for yet */ };
    const timer = window.setTimeout(() => {
      cancel = whenIdle(() => { setBuilt(true); }, PREFETCH_TIMING.idleTimeoutMs);
    }, CHAD_BUILD_MS);
    return () => {
      window.clearTimeout(timer);
      cancel();
    };
  }, [built]);
  const onStage = useShown();
  return (
    <motion.aside
      className="absolute top-4 right-0 bottom-6 z-[2] flex w-[372px] min-w-0 flex-col"
      aria-label={chad.inPanel ? 'Chad' : 'Rummets musik'}
      aria-hidden={shown ? undefined : true}
      initial={false}
      animate={shown ? {opacity: 1, x: 0, visibility: 'visible'} :
        {opacity: 0, x: reduced ? 0 : 24, transitionEnd: {visibility: 'hidden'}}}
      transition={reduced ? TRANSITION.reduced : {...TRANSITION.nav, opacity: TRANSITION.fade}}
      onAnimationComplete={() => { if (!shown && !chad.inPanel) setSeen(false); }}
      style={{pointerEvents: shown ? 'auto' : 'none'}}
    >
      {/* The player leaves with the column's fade, and stays drawn under Chad until his panel has covered it: its
          place never stands empty. */}
      <div className="absolute inset-0 flex flex-col" inert={chad.inPanel}
        aria-hidden={chad.inPanel ? true : undefined}
        style={{visibility: chad.inPanel && covered ? 'hidden' : undefined}}>
        {children}
      </div>
      {built ? (
        <motion.div className="relative flex min-h-0 flex-1 flex-col bg-pv-bg" inert={!chad.inPanel}
          aria-hidden={chad.inPanel ? undefined : true}
          style={{visibility: seen ? 'visible' : 'hidden', pointerEvents: chad.inPanel ? undefined : 'none'}}
          initial={chad.inPanel ? CHAD_AWAY(reduced) : false}
          animate={stays ? {opacity: 1, transform: 'translateX(0px)'} : CHAD_AWAY(reduced)}
          onAnimationComplete={() => {
            setCovered(chad.inPanel);
            if (!stays) setSeen(false);
          }}
          transition={!seen || before.along ? {duration: 0} : reduced ? TRANSITION.reduced
            : {...TRANSITION.nav, opacity: TRANSITION.fade}}>
          <Shown value={onStage && shown && chad.inPanel}>
            <WallVoice chad={chad} error={error} waiting={!chad.inPanel} seen={seen} />
          </Shown>
        </motion.div>
      ) : null}
    </motion.aside>
  );
}

// The hairline under the topbar (owner, 30 Nov: iOS's navigation bar): one for every screen, the stage's full width
// (edge to edge over the gutters and the player column), shown only while the shown screen's content is scrolled
// under the bar, fading in and out on the tap token. It lies exactly on the bar's foot, where the screens' scrollers
// start; it never moves and takes no tap.
function ScrollHairline() {
  const screen = useNav(currentScreen);
  const scrolled = useScrolled(state => !!state.screens[screen]);
  return (
    <i aria-hidden="true" data-scroll-divider="" data-shown={scrolled ? 'true' : undefined}
      className={cx('pointer-events-none absolute -inset-x-6 top-0 z-[4] block h-px bg-pv-ink/10',
        'transition-opacity duration-(--duration-pv-tap) ease-pv-out', scrolled ? 'opacity-100' : 'opacity-0')} />
  );
}

// The screen that tells how a slow command ended (commands.ts `stands`).
const toldOn = (key: string): ScreenId => key.startsWith('vehicle:') ? 'vehicle'
  : key.startsWith('vacuum.') ? 'robot' : key === PROFILE_KEY ? 'find' : 'radio';

// How long the previous screen stays mounted without a visit, and a prewarmed one without its push.
export const PREVIOUS_KEEP_MS = 60_000;
export const WARM_KEEP_MS = 3000;

// Hjem, the current screen and the previous one are mounted (nav.ts mountedScreens); any other screen is built on
// its first visit, or when the finger lands on its tile (prewarm). A mounted screen keeps its own compositing layer,
// so a move only animates transform and opacity. A screen built for a push enters from its side like any other; on
// the page's first render nothing animates. Each screen has its own error boundary.
function useMountBounds() {
  const previous = useNav(state => state.previous);
  const warm = useNav(state => state.warm);
  const forget = useNav(state => state.forget);
  useEffect(() => {
    if (!previous) return;
    const handle = setTimeout(() => {
      forget(previous);
    }, PREVIOUS_KEEP_MS);
    return () => {
      clearTimeout(handle);
    };
  }, [previous, forget]);
  useEffect(() => {
    if (!warm) return;
    const handle = setTimeout(() => {
      forget(warm);
    }, WARM_KEEP_MS);
    return () => {
      clearTimeout(handle);
    };
  }, [warm, forget]);
}

// Any control that opens a screen says which (data-opens="<screen>"): the finger landing on it builds that screen,
// so the push after the release animates a screen that already exists (a cold mount's work happens before the
// slide, never during it).
function usePrewarm() {
  useEffect(() => {
    const down = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target.closest('[data-opens]') : null;
      const screen = target?.getAttribute('data-opens');
      // A cover (»music«) builds nothing ahead: its tap must not load the AI or browse shelves.
      if (screen && (ORDER as readonly string[]).includes(screen)) useNav.getState().prewarm(screen as ScreenId);
    };
    window.addEventListener('pointerdown', down, {capture: true, passive: true});
    return () => {
      window.removeEventListener('pointerdown', down, {capture: true});
    };
  }, []);
}

// Svar's answers are subscribed to when the page starts (the card is then ready when Svar is first built, and a live
// answer is in the cache before Svar opens).
function AnswersPrefetch() {
  const link = useLink();
  useAnswers(useAnswerRoom(), link.generation, link.connected);
  return null;
}

// Three fingers to the right on Hjem open the house, to the left on the house go back (three-fingers.ts). Only a
// screen that is there to be touched: never under Ro, a dialog, the timer's alarm or a conversation.
function handDirection(): Direction {
  const rest = useRest.getState();
  if (rest.active || rest.mounted || modalOpen() || talking(useWallTalk.getState())) return 0;
  const screen = currentScreen(useNav.getState());
  return screen === 'home' ? 1 : screen === 'house' ? -1 : 0;
}

function useThreeFingers() {
  useEffect(() => installThreeFingers({
    direction: handDirection,
    landed: () => { void preloadScreens().catch(() => undefined); },
    swiped: direction => {
      if (direction === 1) useNav.getState().push('house');
      else useNav.getState().back();
    },
  }), []);
}

// The rest of the page's code is asked for before Hjem is drawn (entries/panel.ts). What failed there is asked for again
// here, and on every new link.
function useLaterCode(generation: number) {
  useEffect(() => whenIdle(() => {
    void preloadScreens().catch(() => undefined);
  }, PREFETCH_TIMING.idleTimeoutMs), [generation]);
}

// The warm-up reads other pages keep (panel/prefetch.tsx), in this order after Hjem's first paint, one at a time.
const WARM_UP: readonly ComponentType[] = [
  RecentContextsPrefetch, PlaylistsPrefetch, RobotPrefetch, QueuePrefetch, AnswersPrefetch,
  ...FIND_MUSIC_PREFETCH,
];

function WarmUp() {
  const {connected} = useLink();
  const catalog = useCatalog();
  return <Staggered steps={WARM_UP} ready={connected && catalog !== EMPTY_CATALOG} />;
}

function useIdleHome() {
  const config = usePanelConfig();
  const raw = config?.idle_home_seconds;
  const seconds = typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_IDLE_HOME_SECONDS;
  useEffect(
    () =>
      installIdleHome({
        seconds: () => seconds,
        // Not while a dialog or sheet is open or a command is on its way (the old wall page's rule).
        busy: () => modalOpen() || commandPending() || talking(useWallTalk.getState()),
        onIdle: () => {
          // Svar, an open recipe and Find musik stay (an answer is read, someone cooks or picks music; the old wall
          // page's rule); Ro comes later over them (Rest.tsx).
          if (IDLE_HOME_STAYS.has(currentScreen(useNav.getState()))) return;
          useNav.getState().idle();
        },
      }),
    [seconds],
  );
}

/** A command is on its way to HA (sent, or waiting for HA to show its effect). */
export function commandPending(): boolean {
  return Object.values(commands.store.getState().wishes)
    .some(wish => wish?.phase === 'sending' || wish?.phase === 'awaiting');
}

export const DEFAULT_IDLE_HOME_SECONDS = 120;
export const IDLE_HOME_STAYS: ReadonlySet<ScreenId> = new Set<ScreenId>(['answers', 'recipe', 'find']);
// Offline never adds a row (G7 ruling): the Svar key in the topbar's centre says what is true (link.ts: »Forbinder til
// Home Assistant …« while HA reconnects, »Ingen forbindelse til Home Assistant« once it has not come back), the cards
// dim (data-link, after the transport's 2 s grace) and data older than 30 minutes carries its K-Fresh »Opdateret hh.mm«.
export const OFFLINE_TEXT = CONNECTING_TEXT;
export const NO_WEATHER_TEXT = 'Se vejret';

export function Shell({onReport}: {onReport?: (report: Report) => void}) {
  const mounted = useNav(useShallow(state => mountedScreens(state, ORDER)));
  const detail = useNav(state => state.stack.findLast(entry => entry.screen === 'answers')?.answer);
  const screen = useNav(currentScreen);
  // The screen the column beside the stack belongs to: it changes as the screens start to move.
  const beside = useOnStage(currentScreen);
  const [quiet, setQuiet] = useState(false);
  const voice = useConversation();
  // A picture has Chad in it (screens/SvarDetail.tsx): the voice needs no column beside it.
  const pictured = (id: ScreenId) => id === 'answers' && !!detail?.board;
  const inAnswer = pictured(screen);
  const wants = (id: ScreenId) => !pictured(id) && ((voice.active &&
    !(voice.board && (id === 'recipes' || id === 'tasks'))) || voice.phase === 'error');
  const requested = wants(screen);
  const asked = wants(beside);
  // Keep the detail canvas mounted while its question list slides away. A new automatic
  // answer belongs beside Chad even when it arrives just after speech has finished.
  const companion = !!detail && !detail.board && !detail.expanded && (detail.presented || requested);
  const narrow = (id: ScreenId, talk = requested) => id === 'answers' ? !detail : !FULL_WIDTH.includes(id) || talk;
  const column = narrow(beside, asked) || (beside === 'answers' && companion);
  // Only an explicit tap can replace a quiet panel with the room picker and resume offers.
  // This choice belongs to the current music screen, never to the next visit or track.
  const [playerFor, setPlayerFor] = useState<ScreenId | null>(null);
  const manual = playerFor === beside && quiet && !asked;
  if (playerFor && !manual) setPlayerFor(null);
  const musicScreen = beside === 'find' || beside === 'radio';
  const chad = {phase: voice.phase, onPress: voice.toggle, microphone: {muted: voice.muted, toggle: toggleWallMicMute},
    ...(musicScreen && quiet ? {openPlayer: () => { setPlayerFor(beside); }} : {}),
    inPanel: column && (asked || beside === 'answers' || (quiet && !manual))};
  const hint = voice.error ? voiceHelp[voice.error] : undefined;
  const answerVoice = {phase: voice.phase, microphone: chad.microphone, onPress: voice.toggle, error: voice.error,
    ...(hint ? {hint} : {}), ...(voice.error === FAILURE.micHttps ? {onDismiss: dismissInsecurePage} : {})};
  const reduced = useReducedMotion();
  const {connected, generation} = useLink();
  useMountBounds();
  usePrewarm();
  useLaterCode(generation);
  useIdleHome();
  useThreeFingers();
  const hjemUnder = useTransform(restLift, hjemScale);
  const background = useRef<HTMLDivElement>(null);
  const resting = useRest(state => state.mounted);
  const covered = useRest(state => state.active);
  // The hidden try-out page covers it all too, but has its own rules for Chad.
  const trying = useHandTrial(state => state.open);
  const under = covered || trying;
  useEffect(() => {
    if (connected && !covered && voice.phase === 'ready' && voice.room) return prepareWallTalk(voice.room);
  }, [connected, generation, covered, voice.phase, voice.room]);
  // The lock watchdog (lib/diagnostics/hit-guard.ts): an invisible layer that keeps taking taps is reported.
  useEffect(() => installHitGuard(), []);
  // A failure that stands until someone is at the wall has been read when the screen that tells it is touched; the
  // touch that goes there, or opens Ro, only uncovers it.
  useEffect(() => {
    let on: ScreenId | null = null;
    const down = () => { on = useRest.getState().active ? null : currentScreen(useNav.getState()); };
    const up = () => { if (on) commands.touched(key => toldOn(key) === on); };
    window.addEventListener('pointerdown', down, {capture: true, passive: true});
    window.addEventListener('pointerup', up, {capture: true, passive: true});
    return () => {
      window.removeEventListener('pointerdown', down, {capture: true});
      window.removeEventListener('pointerup', up, {capture: true});
    };
  }, []);
  // The stage never bounces or pulls to refresh; only a list with room scrolls (ui/scroll-guard.ts).
  useEffect(() => {
    installScrollGuard();
  }, []);
  return (
    // data-link is the link to Home Assistant: offline, the screens' cards dim themselves (group/host).
    <div
      className="group/host relative flex h-full flex-col"
      data-link={connected ? 'live' : 'offline'}
    >
      {/* Hjem under Ro: it scales in from .96 as a swipe lifts Ro away (Rest.tsx); itself (no transform) otherwise.
          While Ro covers it, nothing under Ro is shown: every loop there stands still (data-covered pauses the CSS
          ones, styles/app.css; Shown stills the rest), so the wall does no work all day for what nobody sees. */}
      <Shown value={!under}>
      <motion.div ref={background} className="flex min-h-0 flex-1 flex-col" inert={trying}
        data-covered={under ? '' : undefined}
        style={{scale: hjemUnder, willChange: resting ? 'transform' : undefined}}>
        {/* An open picture has Chad in it: the top bar does not show him once more. */}
        <TopBar chad={inAnswer ? {...chad, inPanel: true} : chad} playerVisible={column} />
        {/* Edge 24 · the column 736 · 24 · the player 372 · 24; content 16 under the bar (the screen's own first
            spacer, stack.tsx) and 24 above the bottom. The screens' stack spans the whole width; a screen with the
            player keeps to the 736 column, one without it (FULL_WIDTH) takes all 1132, and the player steps aside
            while it is shown. */}
        <main className="relative flex min-h-0 flex-1 flex-col pb-6" aria-label="PodView">
          <ScreenStack
            mounted={mounted}
            wide={id => !narrow(id)}
            render={id => {
              const Screen = SCREENS[id];
              // Park fixed-width boards while talking. The cooking view has a real compact layout.
              const parked = requested && (id === 'tasks' || id === 'recipes' ||
                (id === 'recipe' && !voice.active));
              const width = narrow(id) && !parked ? 'w-[736px]' : 'w-[1132px]';
              const content = (
                <ScreenBoundary name={id} resetKeys={[generation]} {...(onReport ? {onReport} : {})}>
                  <Suspense fallback={null}>
                    <Screen />
                  </Suspense>
                </ScreenBoundary>
              );
              // The stack already animates every screen. Only a fixed-width board needs to slide
              // independently when Chad arrives. Keep the same wrapper across both phases.
              if (!FULL_WIDTH.includes(id)) {
                return <div className={cx('flex flex-[1_0_auto] flex-col', width)}>
                  {id === 'answers'
                    ? <AnswerCompanion.Provider value={companion}><AnswerVoice.Provider value={answerVoice}>{content}
                    </AnswerVoice.Provider></AnswerCompanion.Provider>
                    : content}
                </div>;
              }
              return (
                <motion.div initial={false} inert={parked}
                  animate={{x: parked ? -396 : 0, opacity: parked ? 0.6 : 1}}
                  transition={reduced ? TRANSITION.reduced : TRANSITION.nav}
                  className={cx('flex flex-col', width, id === 'tasks' || id === 'house' ? 'min-h-0 flex-1' : 'flex-[1_0_auto]')}>
                  {content}
                </motion.div>
              );
            }}
          />
          <ScrollHairline />
          <PlayerColumn shown={column} chad={chad} error={voice.error}>
            <ScreenBoundary name="aside" resetKeys={[generation]} {...(onReport ? {onReport} : {})}>
              <Shown value={!under && column && !chad.inPanel}>
                <RoomPlayer onQuiet={setQuiet}
                  {...(manual ? {onCloseIdle: () => { setPlayerFor(null); }} : {})} />
              </Shown>
            </ScreenBoundary>
          </PlayerColumn>
        </main>
      </motion.div>
      </Shown>
      <SvarPresenter />
      {/* The moon key is usable from first paint. Start its single cached album read independently. */}
      {connected ? <PhotosPrefetch /> : null}
      <WarmUp />
      <HandTrialHost />
      <Evening covered={covered} />
      <Rest background={background} />
      <TimerAlarm />
    </div>
  );
}
