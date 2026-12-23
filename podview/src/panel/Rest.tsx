// Ro (Foto-Ro, the design canvas's A-FotoRo, FotoRo-Aktiv and Foto-Nat) on the panel: after three minutes without a
// touch, key or scroll the panel rests in Ro: the photo carousel (the shared iCloud album) with the 168-px clock and
// the date over it, the weather at the top right, »Tryk for at åbne«, and the glass cards: what is
// going on at the left, at most three, one card each (useActivities: the timers, the robot at work, paused or busy at
// its base, the car charging; the arrow opens its page) and the music always on the right. A timer under an hour is
// the kitchen clock (ui/KitchenTimer.tsx: read from the stove), and the other cards stand beside it, over the music
// (rest-music.tsx: a pause/play or stop key for music and radio only).
// Tap the photo to open Hjem. A sideways swipe pages the photos. An upward swipe still lifts Ro with the finger
// and scales Hjem in under it. Ro waits while the timer alarm is up, while a text field has focus or while the
// page is hidden; on an open recipe it waits 30 minutes, and an answer someone works with holds it back as long as it
// stays itself (svar-stay.ts). Any other open Svar never does (svar-present.ts: a voice
// answer opens Svar by itself, also over Ro, and goes back 30 s after the conversation; stir() starts the wait again
// then). The rules
// are listed in docs/PODVIEW-RULES.md. At night (Natskærm's hours, 21–07 unless set otherwise, Copenhagen) Ro is the
// night screen: black, the clock and the weather in dim warm red, a running timer as a dim pill, no photo, no cards,
// no animation; a tap there wakes Foto-Ro (and 30 quiet seconds later it is night again), a swipe up opens Hjem. With
// Natskærm off (Skærm og enhed, screen-settings.ts) there is no night screen. The clock drifts 4 px a minute so the
// panel never burns in.
// Motion: opacity and transform only (compositor).
import {useQueryClient} from '@tanstack/react-query';
import {animate, AnimatePresence, motion, motionValue, useIsPresent, useMotionValue, useMotionValueEvent,
  useReducedMotion} from 'motion/react';
import type {AnimationPlaybackControls} from 'motion/react';
import {useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';
import type {ReactElement} from 'react';
import type {PointerEvent as ReactPointerEvent, RefObject} from 'react';
import {create} from 'zustand';
import {getWebKioskSnapshot, subscribeWebKiosk} from './web-kiosk';
import {photosOpened, signatureHolds, useAlbumPush, usePhotoAlbum, useAlbumPhotos} from '../lib/ha/photos';
import {formatDate} from '../lib/format/date-format';
import {minutesOf, useWallScreen} from '../lib/ha/wall';
import {Shown} from '../lib/motion/shown';
import {TRANSITION} from '../lib/motion/tokens';
import {GlassCard, mergeAlbum, NightFace, PhotoCarousel, photoReady, RestClock, RestHint, Ripples, RestWeather,
  useRipples} from '../ui/Rest';
import type {CarouselPager, CarouselRound, PreparedPhoto, RestPhoto} from '../ui/Rest';
import {axisOf, liftOf, liftOffset, opens as liftOpens, startsSwipe, Velocity} from '../ui/rest-gesture';
import type {Axis} from '../ui/rest-gesture';
import {TAP_SLOP} from '../ui/tap';
import {onPanelInterrupt} from './interrupt';
import {currentScreen, useNav} from './nav';
import type {ScreenId} from './nav';
import {RestMusic} from './rest-music';
import {NIGHT_FROM, NIGHT_UNTIL, useScreenSettings} from './screen-settings';
import {degrees} from './screens/Home';
import type {Timer} from '../screens/timer/model';
import {clockTime, timerName, timerPresentation} from '../screens/timer/presentation';
import {timerLeft, timerProgress} from '../screens/timer/timer-model';
import {useRobotWidget} from './screens/robot-tile';
import {useBridgeTimers} from './screens/timers-tile';
import {useAnswerStays} from './svar-stay';
import {useVehicleWidget} from './screens/vehicle-tile';
import {useHaWeather} from './screens/weather-now';
import {useLinkState} from './link';
import {RestOffline} from './rest-offline';
import {TapButton} from '../ui';
import {KitchenTimer} from '../ui/KitchenTimer';

export const IDLE_MS = 180_000;
// On an open recipe (someone cooks from it with wet hands) Ro waits 30 minutes instead of three.
export const RECIPE_IDLE_MS = 30 * 60_000;
// Woken at night, Foto-Ro stands for 30 quiet seconds, then the night screen returns (the old wall page's rule).
export const NIGHT_WAKE_MS = 30_000;
// The photos Ro shows: the household's shared iCloud album through the PodVoice integration (lib/ha/photos.ts), read
// when the panel starts, every 15 minutes, at once when the integration pushes a new photo (its sensor's revision),
// and when Ro opens (that read lets the integration poll iCloud by day). Without an album (no link set, an older
// integration, nothing read yet) the panel's own photo is the album.
export const OWN_PHOTO: RestPhoto[] = [{src: 'ambient.webp', alt: 'Bjerglandskab ved en sø'}];

// The album as Ro shows it: the album's photos when it has any, the panel's own photo when it has none (no link, an
// older integration, a read that failed), and no photo (the dark ink) before the panel's very first answer, so the
// stock photo never shows before the album. Ro never waits for a read: the album is read when the panel starts
// (PhotosPrefetch) and kept in the query cache, so Ro opens on it.
function useRestPhotos(readOnMount = true): readonly RestPhoto[] {
  const {data, status} = usePhotoAlbum(true, readOnMount);
  const album = useAlbumPhotos(data);
  if (album) return album;
  return data || status === 'error' ? OWN_PHOTO : NO_PHOTOS;
}
const NO_PHOTOS: readonly RestPhoto[] = [];

// Keep the round across openings, but only one full-size image while Hjem is in use. Slide takes the actual
// element (and its in-flight decode, if any). No warm-up write to storage, no second request or decode on tap.
const opening = {photos: NO_PHOTOS, round: null as CarouselRound | null};
let prepared: (PreparedPhoto & {src: string; key: string; timeout: number}) | null = null;
const photoKey = (photo: RestPhoto) => photo.id ?? photo.src;
export function openingPhoto(photos: readonly RestPhoto[] = opening.photos,
  round: CarouselRound | null = opening.round): RestPhoto | null {
  // Same choice as PhotoCarousel, including when a removed photo is replaced by the next in the kept round.
  if (!round?.order.length) {
    return photos.reduce<RestPhoto | null>((newest, item) =>
      !newest || (item.at ?? 0) > (newest.at ?? 0) ? item : newest, null);
  }
  const next = mergeAlbum(round.order, round.at, photos, () => 0);
  return next.order[next.at] ?? null;
}
function releasePhoto() {
  if (!prepared) return;
  window.clearTimeout(prepared.timeout);
  prepared.image.removeAttribute('src');
  prepared = null;
}
function takeOpening(key: string, src: string) {
  if (prepared?.key !== key || prepared.src !== src || !signatureHolds(src, Date.now())) return;
  const taken = prepared;
  window.clearTimeout(taken.timeout);
  prepared = null;
  return taken;
}
/** The kept round (tests). */
export const restRound = () => opening.round;
export function resetRestRound() {
  releasePhoto();
  opening.photos = NO_PHOTOS;
  opening.round = null;
}
export function decodePhoto(src: string, key = src): Promise<void> {
  if (typeof Image === 'undefined' || !signatureHolds(src, Date.now())) return Promise.resolve();
  if (prepared?.src === src && prepared.key === key) return prepared.ready.catch(() => undefined);
  releasePhoto();
  const image = new Image();
  image.decoding = 'async';
  image.src = src;
  // A stalled detached request must not block a fresh attempt at idle. Once mounted, the slide owns it.
  const timeout = window.setTimeout(releasePhoto, 15_000);
  const slot = {image, key, src, timeout, decoded: false, ready: photoReady(image)};
  prepared = slot;
  return slot.ready.then(() => {
    window.clearTimeout(slot.timeout);
    slot.decoded = true;
  }, () => {
    if (prepared === slot) releasePhoto();
  });
}

function dayOpening() {
  if (document.visibilityState === 'hidden' || darkHours()) return null;
  const photo = openingPhoto();
  return photo && signatureHolds(photo.src, Date.now()) ? photo : null;
}
function decodeOpening(photo = dayOpening()) {
  if (!photo) {
    releasePhoto();
    return Promise.resolve();
  }
  return decodePhoto(photo.src, photoKey(photo));
}

export function PhotosPrefetch() {
  const photos = useRestPhotos();
  const resting = useRest(state => state.active || state.mounted);
  const autoDim = useScreenSettings(state => state.autoDim);
  const nightFrom = useScreenSettings(state => state.nightFrom);
  const nightUntil = useScreenSettings(state => state.nightUntil);
  useAlbumPush();
  useEffect(() => {
    opening.photos = photos;
    if (photos === OWN_PHOTO || photos === NO_PHOTOS) opening.round = null;
    const prepare = () => {
      if (resting) releasePhoto();
      else void decodeOpening();
    };
    prepare();
    document.addEventListener('visibilitychange', prepare);
    window.addEventListener('pagehide', releasePhoto);
    window.addEventListener('pageshow', prepare);
    return () => {
      document.removeEventListener('visibilitychange', prepare);
      window.removeEventListener('pagehide', releasePhoto);
      window.removeEventListener('pageshow', prepare);
    };
  }, [photos, resting, autoDim, nightFrom, nightUntil]);
  useEffect(() => resetRestRound, []);
  return null;
}

// The wall's Natskærm lives in the integration (it dims the screen at night); the panel's own copy
// (screen-settings.ts, for Ro's night screen and its hours) follows it.
function useWallSettingsSync() {
  // Read again every minute: Natskærm is also changed from a phone.
  const {data} = useWallScreen(false, 60_000);
  const serverDim = data?.auto_dim;
  const from = data?.night_from, until = data?.night_until;
  useEffect(() => {
    const local = useScreenSettings.getState();
    if (serverDim !== undefined && local.autoDim !== serverDim) local.setAutoDim(serverDim);
    if (from && until && (local.nightFrom !== from || local.nightUntil !== until)) local.setNight(from, until);
  }, [serverDim, from, until]);
}
const ACTIVITY = ['pointerdown', 'touchstart', 'keydown', 'wheel', 'scroll'] as const;
const DRIFT: [number, number][] = [[0, 0], [4, 0], [0, 4], [-4, 0], [0, -4]];

/** How Ro leaves: lifted away by a swipe up (with the finger's velocity, px/ms, and Ro's height) or a cross-fade. */
export type RestLeave = {by: 'fade'} | {by: 'swipe'; velocity: number; height: number};
/** How Ro came: on the navigation spring (the moon key and every other way in), or the idle timer's calm cross-fade,
 *  which waits for Ro's first photo until `until` (Date.now()) at the latest. */
export type RestArrival = {by: 'nav'} | {by: 'calm'; until: number};

interface RestState {
  /** Ro is shown (mounted only then). */
  active: boolean;
  /** Ro is on the screen, also while it leaves (Hjem under it is ready to scale). */
  mounted: boolean;
  /** Woken from the night screen to Foto-Ro (until 30 quiet seconds pass). */
  awake: boolean;
  leave: RestLeave;
  arrival: RestArrival;
  /** The alarm of a finished timer is on the wall while its bell may ring (TimerAlarm.tsx): the wall does not rest. */
  ringing: boolean;
  /** Counts what the wall did by itself that is as good as a touch (a voice answer shown, Svar going back): the
   *  wait for Ro starts again from each. */
  stirred: number;
  // The topbar's »Ro« key (moon), a voice answer going back, a reload into Ro.
  enter: () => void;
  // The idle timer: the calm way in (CALM_IN).
  settle: () => void;
  wake: (leave?: RestLeave) => void;
  stir: () => void;
}

// The longest Ro's opening waits for its first photo to be decoded.
export const OPEN_WAIT_MS = 200;
// The idle timer's Ro (owner, 3 Dec: going to Ro was a »bum« that grabbed the eye; Ro must do the opposite) comes as
// one slow cross-fade over the still Hjem: opacity only (no slide, no scale), CALM_IN long. It starts only once Ro's
// first photo is decoded and shows under it, never on the ink or a tone; Hjem stays as it is (and in use: a touch
// cancels Ro) while the photo decodes, CALM_WAIT_MS at the most, after which Ro fades in on what stands in for it.
export const CALM_IN = {type: 'tween', duration: 1.2, ease: [0.45, 0, 0.55, 1]} as const;
export const CALM_WAIT_MS = 3_000;
// The carousel's photo fades in over its stand-in this long once its own <img> is decoded (ui/Rest.tsx Slide).
export const PHOTO_IN_MS = 200;
let opens = 0;
// The idle timer's opening still waiting for its photo (its ticket), which a touch on Hjem cancels.
let settling = 0;

export const useRest = create<RestState>(set => ({
  active: false,
  mounted: false,
  awake: false,
  leave: {by: 'fade'},
  arrival: {by: 'nav'},
  ringing: false,
  stirred: 0,
  enter: () => {
    const ticket = ++opens;
    let done = false;
    const open = () => {
      if (done || ticket !== opens) return;
      done = true;
      set({active: true, awake: false, leave: {by: 'fade'}, arrival: {by: 'nav'}});
    };
    const photo = dayOpening();
    if (!photo || (prepared?.decoded && prepared.src === photo.src && prepared.key === photoKey(photo))) {
      open();
      return;
    }
    void decodeOpening(photo).then(open);
    setTimeout(open, OPEN_WAIT_MS);
  },
  settle: () => {
    const ticket = ++opens;
    const until = Date.now() + CALM_WAIT_MS;
    let done = false;
    const open = () => {
      if (done || ticket !== opens) return;
      done = true;
      settling = 0;
      set({active: true, awake: false, leave: {by: 'fade'}, arrival: {by: 'calm', until}});
    };
    const photo = dayOpening();
    if (!photo || (prepared?.decoded && prepared.src === photo.src && prepared.key === photoKey(photo))) {
      open();
      return;
    }
    settling = ticket;
    void decodeOpening(photo).then(open);
    setTimeout(open, CALM_WAIT_MS);
  },
  wake: (leave = {by: 'fade'}) => {
    opens += 1;
    // `awake` stands until Ro opens again: what is on the wall fades out as it is, never by way of the night screen.
    set({active: false, leave});
  },
  stir: () => {
    set(state => ({stirred: state.stirred + 1}));
  },
}));

export const enterRest = () => {
  useRest.getState().enter();
};
// A touch on Hjem while the idle timer's Ro waits for its photo: Ro does not come.
function unsettle() {
  if (settling === 0 || settling !== opens) return;
  settling = 0;
  opens += 1;
}

const zone = 'Europe/Copenhagen';
// Night is Natskærm's hours (»HH:MM«, Skærm og enhed; 21:00–07:00 unless set otherwise), across midnight or not.
export function restClock(now: Date, from = NIGHT_FROM, until = NIGHT_UNTIL) {
  const time = formatDate(now, {hour: '2-digit', minute: '2-digit', timeZone: zone});
  const date = formatDate(now, {weekday: 'long', day: 'numeric', month: 'long', timeZone: zone});
  const clock = formatDate(now, {hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    timeZone: zone}, 'en-GB');
  const minute = minutesOf(clock) ?? 0;
  const start = minutesOf(from), end = minutesOf(until);
  const night = start !== null && end !== null && start !== end &&
    (start < end ? minute >= start && minute < end : minute >= start || minute < end);
  return {time, date, night};
}

/** The clock is in Natskærm's hours (and Natskærm is on): Ro is its night screen, PodView wears the evening. */
export function darkHours(now = new Date(), settings = useScreenSettings.getState()) {
  const {autoDim, nightFrom, nightUntil} = settings;
  return autoDim && restClock(now, nightFrom, nightUntil).night;
}

// The minute: a setInterval aligned to the minute (started just after it changes), for as long as Ro is mounted.
export function useMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let interval = 0;
    const tick = () => {
      setNow(new Date());
    };
    const align = window.setTimeout(() => {
      tick();
      interval = window.setInterval(tick, 60_000);
    }, 60_000 - (Date.now() % 60_000) + 50);
    return () => {
      window.clearTimeout(align);
      window.clearInterval(interval);
    };
  }, []);
  return now;
}

// One more chance to prepare an unavailable first photo shortly before the idle wait ends.
export const PREWARM_MS = 5_000;

// Rest after `wait` (IDLE_MS) without activity, unless the page is busy; any activity starts the wait again.
function useIdle(busy: boolean, wait: number) {
  const enter = useRest(state => state.settle);
  const active = useRest(state => state.active);
  const stirred = useRest(state => state.stirred);
  useEffect(() => {
    if (busy || active) return;
    const doc = document;
    let handle = 0;
    let prewarm = 0;
    const arm = () => {
      window.clearTimeout(handle);
      window.clearTimeout(prewarm);
      if (doc.visibilityState === 'hidden') return;
      prewarm = window.setTimeout(() => {
        void decodeOpening();
      }, Math.max(0, wait - PREWARM_MS));
      handle = window.setTimeout(() => {
        const typing = doc.activeElement?.matches('input,textarea,select,[contenteditable=true]') === true;
        if (doc.visibilityState === 'hidden' || typing) arm();
        else enter();
      }, wait);
    };
    // Activity also means the idle timer's Ro, still waiting for its photo, does not come.
    const touched = () => {
      unsettle();
      arm();
    };
    for (const type of ACTIVITY) doc.addEventListener(type, touched, {capture: true, passive: true});
    doc.addEventListener('visibilitychange', touched);
    arm();
    return () => {
      window.clearTimeout(handle);
      window.clearTimeout(prewarm);
      for (const type of ACTIVITY) doc.removeEventListener(type, touched, {capture: true});
      doc.removeEventListener('visibilitychange', touched);
    };
  }, [busy, active, enter, wait, stirred]);
}

// Ro's activity cards (A-FotoRo; the old wall page's resource rail, widget-view.js renderResourceRail): one glass card
// for each thing going on now, in the old order: the timers (the one ending first, then a second one), the robot at
// work, on its way home, paused, in fault or busy at its base (emptying, washing or drying the mop), the car charging.
// No lights card (owner, 2 Dec: not needed on Ro; Lys is on Hjem). At most ACTIVITY_CAP, so Ro stays calm; only what HA
// reports now (nothing while the link is down). A tap opens its page; a card has no key of its own (owner, 13 Nov).
export const ACTIVITY_CAP = 3;
// The robot's base work (lib/robot/observation.ts robotExperience's activity), as the old rail admitted it.
const DOCK_WORK: ReadonlySet<string> = new Set(['Vasker moppe', 'På vej til moppevask', 'Tømmer støvbeholder',
  'Tørrer moppe']);
const ROBOT_BUSY: ReadonlySet<string> = new Set(['rengoer', 'tilbasen', 'pause', 'fejl']);

// The timer the kitchen follows from the stove. Without the link the countdown is only the last known, and says so.
function KitchenClock({timer, live, onOpen}: {timer: Timer; live: boolean; onOpen: () => void}) {
  const done = timer.status === 'done';
  const time = done ? null : timerLeft(timer.remaining);
  const until = timer.status === 'running' && timer.deadline ? `Færdig kl. ${clockTime(timer.deadline)}` : 'På pause';
  const line = done ? 'Tiden er gået' : live ? until : `Ikke opdateret · ${until}`;
  const share = timerProgress(timer);
  return (
    <KitchenTimer data-rest-activity="timer" name={timerName(timer)} time={time} line={line} stale={!live}
      share={done ? 1 : share === null ? null : share / 100} onOpen={onOpen}
      label={['Åbn Timer', timerName(timer), time, line].filter(Boolean).join(' · ')} />
  );
}

// A timer that still counts comes before one that is up: an alarm with someone to answer covers Ro itself.
const leading = (timers: Timer[]) =>
  timerPresentation(timers.filter(item => item.status !== 'done')).current ?? timerPresentation(timers).current;

/** What Ro shows is going on: `clock`, a timer under an hour as the kitchen clock (or null), and the glass cards. */
function useActivities(onOpen: (screen: ScreenId) => void): {clock: ReactElement | null; cards: ReactElement[]} {
  const {timers} = useBridgeTimers();
  const {state: link} = useLinkState();
  const robot = useRobotWidget();
  const car = useVehicleWidget();
  const cards: ReactElement[] = [];
  let clock: ReactElement | null = null;
  // The timers in order: an alarm first, then the one ending first; at most two.
  const first = leading(timers);
  const next = first ? timerPresentation(timers.filter(item => item.id !== first.id)).current : null;
  const openTimer = () => { onOpen('timers'); };
  if (first && first.remaining < 3600) clock = <KitchenClock timer={first} live={link === 'live'} onOpen={openTimer} />;
  for (const timer of [first, next]) {
    if (!timer || (clock && timer === first)) continue;
    const done = timer.status === 'done';
    const prim = done ? 'Tiden er gået' : timerLeft(timer.remaining);
    const id = timer === first ? 'timer' : 'timer-2';
    cards.push(
      <GlassCard key={id} data-rest-activity={id}
        chip={{glyph: 'timer', surface: 'bg-pv-ink', ink: 'text-pv-timer-accent'}} prim={prim}
        // Done, the primary line already says »Tiden er gået« (Timer-faerdig): the context is only the timer's name.
        ctx={done ? timerName(timer) : `${timerName(timer)} · ${timer.status === 'paused' ? 'på pause' : 'tæller ned'}`}
        label={`Åbn Timer · ${prim}`} opens="timers" onOpen={openTimer} />,
    );
  }
  // Offline the robot's look is »ukendt«: its last activity is not a fact about now.
  if (robot && (ROBOT_BUSY.has(robot.state) || (robot.state !== 'ukendt' && DOCK_WORK.has(robot.prim)))) {
    cards.push(
      <GlassCard key="robot" data-rest-activity="robot" chip={{glyph: 'robot', surface: 'bg-pv-robot'}}
        prim={robot.prim} ctx={['Robotstøvsuger', robot.battery].filter(Boolean).join(' · ')}
        label={`Åbn Robotstøvsuger · ${robot.prim}`} opens="robot" onOpen={() => { onOpen('robot'); }} />,
    );
  }
  if (car?.state === 'lader') {
    cards.push(
      <GlassCard key="vehicle" data-rest-activity="vehicle" chip={{glyph: 'car', surface: 'bg-pv-tesla'}}
        prim={car.prim} ctx={['Tesla', car.ctx].filter(Boolean).join(' · ')} label={`Åbn Tesla · ${car.prim}`}
        opens="vehicle" onOpen={() => { onOpen('vehicle'); }} />,
    );
  }
  return {clock, cards: cards.slice(0, ACTIVITY_CAP - (clock ? 1 : 0))};
}

// Hjem under Ro (iOS's lock screen → home): it scales in from .96 as Ro is lifted away.
export const HJEM_UNDER = 0.96;
// How far Ro is lifted (0 resting, 1 gone), for Hjem's scale under it (Shell.tsx).
export const restLift = motionValue(0);
// Hjem is itself (scale 1, no transform) once Ro is lifted this far. Not at 1: Ro's spring creeps over its last
// tenth for ~400 ms, and a scale that creeps with it moves Hjem's text by fractions of a pixel, after which WebKit
// draws it pixel-snapped again the frame the transform goes; every glyph steps about a device pixel at rest (»en
// hak til sidst«, owner, 30 Nov). Landing here, the scale ends while it still moves visibly and the step hides in it.
export const HJEM_LANDS = 0.9;
/** Hjem's scale for Ro's lift: .96 → 1 while Ro is lifted (1 from HJEM_LANDS), 1 when Ro rests over it (unseen). */
export const hjemScale = (lift: number) =>
  (lift > 0 && lift < HJEM_LANDS ? HJEM_UNDER + ((1 - HJEM_UNDER) * lift) / HJEM_LANDS : 1);

function Day({onOpen, pager, onPhoto, dimPhoto}: {dimPhoto: boolean;
  onOpen: (screen: ScreenId) => void;
  pager: RefObject<CarouselPager | null>; onPhoto?: (() => void) | undefined}) {
  // Ro's own opening read is photosOpened (Rested); the list is the panel's (PhotosPrefetch).
  const photos = useRestPhotos(false);
  // Resumed on the round Ro left (decoded ahead); every step is kept for the next opening.
  const [resume] = useState(() => opening.round);
  const reduced = useReducedMotion() ?? false;
  const now = useMinute();
  const {time, date} = restClock(now);
  const {model} = useHaWeather();
  const {ripples, pressed} = useRipples();
  const {clock, cards} = useActivities(onOpen);
  // One drift step per minute.
  const [x, y] = DRIFT[Math.floor(now.getTime() / 60_000) % DRIFT.length] ?? [0, 0];
  const current = model.current;
  return (
    <div className="relative isolate size-full overflow-hidden text-white" data-rest="day"
      onPointerDown={pressed}>
      <PhotoCarousel photos={photos} resume={resume} pager={pager} takeOpening={takeOpening} onRound={round => {
        if (round.order.length > 0) opening.round = round;
      }} {...(onPhoto ? {onShown: onPhoto} : {})} />
      {dimPhoto ? <div data-night-photo="" aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-black/70" /> : null}
      <motion.span className="pointer-events-none absolute top-9 left-12" initial={false}
        animate={{transform: `translate3d(${String(x)}px, ${String(y)}px, 0)`}}
        transition={reduced ? {duration: 0} : {duration: 2, ease: 'easeInOut'}}>
        <RestClock time={time} date={date} />
      </motion.span>
      {current ? (
        <span className="pointer-events-none absolute top-11 right-12">
          <RestWeather temperature={degrees(current.temperature)} condition={current.condition} />
        </span>
      ) : null}
      {/* The kitchen clock takes the cards' place; they stand beside it, over the music, and the two lines above it. */}
      <RestHint raised={!!clock} />
      <div className="absolute bottom-10 left-10 flex flex-col gap-3">{clock ?? cards}</div>
      <div className="absolute right-10 bottom-10 flex flex-col gap-3">
        {clock ? cards : null}
        {/* In the dark hours nothing moves by itself. */}
        <Shown value={!dimPhoto}><RestMusic /></Shown>
      </div>
      <RestOffline raised={!!clock} />
      <Ripples ripples={ripples} />
    </div>
  );
}

// Foto-Nat: a tap wakes Foto-Ro (Rested); a swipe up opens Hjem as by day.
function Night({onShow}: {onShow: () => void}) {
  const now = useMinute();
  const {time} = restClock(now);
  const {model} = useHaWeather();
  const timer = leading(useBridgeTimers().timers);
  const {ripples, pressed} = useRipples();
  const current = model.current;
  const sub = current ? `${degrees(current.temperature)} · ${current.condition}` : '';
  return (
    <div className="relative size-full overflow-hidden bg-black" data-rest="night" onPointerDown={pressed}>
      <TapButton className="sr-only" onPress={onShow}>Vis Foto-Ro</TapButton>
      <span className="pointer-events-none">
        <NightFace time={time} sub={sub}
          timer={timer && timer.status !== 'done' ? `${timerName(timer)} · ${timerLeft(timer.remaining)}` : null} />
      </span>
      <Ripples ripples={ripples} tone="night" />
    </div>
  );
}

interface Touch {
  id: number;
  pointerType: string;
  x: number;
  y: number;
  /** Client px to Ro's own px (the stage may be drawn scaled). */
  k: number;
  height: number;
  /** Ro's offset when the finger went down (a spring back caught mid-way). */
  base: number;
  /** It started above the iPad's home gesture (the bottom 40 pt): it may become a swipe. */
  swipe: boolean;
  axis: Axis | null;
  /** It travelled past the slop: not a tap. */
  moved: boolean;
  /** It went down on a card (its own press). */
  card: boolean;
  velocity: Velocity;
}

// Ro's touches (owner, 28 Nov; rest-gesture.ts): a swipe up lifts Ro off Hjem with the finger and opens Hjem past a
// quarter of the height or thrown (else it springs back on SPRING.nav, and a touch catches it mid-way); a horizontal
// swipe pages the photos; a tap opens Hjem (at night it first shows Foto-Ro). A touch that starts in the
// bottom 40 pt is the iPad's own home gesture and never a swipe. Reduced motion: Ro never moves; it dims with the
// finger and cross-fades away.
function useRestTouch({reduced, night, pager, onOpen, onTap}: {reduced: boolean; night: boolean;
  pager: RefObject<CarouselPager | null>; onOpen: (velocity: number, height: number) => void; onTap: () => void}) {
  const y = useMotionValue(0);
  const dimmed = useMotionValue(1);
  const touch = useRef<Touch | null>(null);
  // The drag and exit spring both move in stage pixels. Keep the same measured height after release:
  // on a scaled iPad, dividing by the viewport height leaves Hjem scaled until Ro unmounts.
  const liftHeight = useRef(0);
  useMotionValueEvent(y, 'change', value => {
    restLift.set(liftOf(value, liftHeight.current));
  });
  const settle = useRef<AnimationPlaybackControls | null>(null);
  // WebKit may suspend a finger without an up or cancel. Discard the drag, never finish it as a tap,
  // a page change or a lift into Hjem. Reset now: a backgrounded page cannot rely on an animation frame.
  const interrupt = useCallback(() => {
    const at = touch.current;
    if (!at) return;
    touch.current = null;
    if (at.axis === 'x') pager.current?.release(0, false);
    settle.current?.stop();
    settle.current = null;
    y.set(0);
    dimmed.set(1);
  }, [pager, y, dimmed]);
  useEffect(() => {
    window.addEventListener('blur', interrupt);
    const stop = onPanelInterrupt(interrupt);
    return () => {
      window.removeEventListener('blur', interrupt);
      stop();
    };
  }, [interrupt]);
  const spot = (event: ReactPointerEvent<HTMLElement>, at: Touch) => ({
    dx: (event.clientX - at.x) / at.k, dy: (event.clientY - at.y) / at.k,
  });
  const lifted = (at: Touch, dy: number) => liftOffset(at.base + dy, at.height);
  const springBack = (velocity: number) => {
    settle.current?.stop();
    settle.current = reduced ? animate(dimmed, 1, TRANSITION.reduced)
      : animate(y, 0, {...TRANSITION.nav, velocity: velocity * 1000});
  };
  const end = (event: ReactPointerEvent<HTMLElement>, cancelled: boolean) => {
    const at = touch.current;
    if (at?.id !== event.pointerId) return;
    touch.current = null;
    const {dx, dy} = spot(event, at);
    at.velocity.add(event.timeStamp, dx, dy);
    const velocity = at.velocity.get(event.timeStamp);
    // WebKit can deliver a whole swipe in pointerup. Resolve it from the original down, but
    // never turn a system gesture, cancellation or sideways night gesture into a wake.
    const axis = at.axis ?? axisOf(dx, dy);
    if (at.swipe && axis === 'y' && !cancelled && liftOpens(lifted(at, dy), velocity.y, at.height)) {
      onOpen(velocity.y, at.height);
      return;
    }
    // Down can catch a returning lift. Even a tap, cancellation or photo drag must let it finish.
    if (at.axis === 'y' || at.base !== 0 || dimmed.get() !== 1) {
      springBack(!cancelled && at.axis === 'y' ? velocity.y : 0);
    }
    if (at.axis === 'x') {
      pager.current?.release(velocity.x, !cancelled);
    } else if (at.swipe && !axis && !at.moved && !at.card && !cancelled && at.base === 0 && dimmed.get() === 1) {
      onTap();
    }
  };
  return {
    y, dimmed,
    handlers: {
      onPointerDownCapture: (event: ReactPointerEvent<HTMLElement>) => {
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (touch.current) {
          // No lifecycle event either: a new primary pointer of this type means the old one ended.
          if (!event.isPrimary || event.pointerType !== touch.current.pointerType) return;
          interrupt();
        }
        const node = event.currentTarget;
        const box = node.getBoundingClientRect();
        const height = node.offsetHeight || window.innerHeight;
        liftHeight.current = height;
        const k = box.height > 0 && node.offsetHeight > 0 ? box.height / node.offsetHeight : 1;
        // Caught mid-way back: it goes on from where it is.
        settle.current?.stop();
        settle.current = null;
        const card = event.target instanceof Element && event.target.closest('button') !== null;
        touch.current = {id: event.pointerId, pointerType: event.pointerType, x: event.clientX, y: event.clientY,
          k, height, base: y.get(),
          swipe: startsSwipe(event.clientY - (box.height > 0 ? box.top : 0), box.height || height), axis: null,
          moved: false, card, velocity: new Velocity()};
        touch.current.velocity.add(event.timeStamp, 0, 0);
      },
      onPointerMoveCapture: (event: ReactPointerEvent<HTMLElement>) => {
        const at = touch.current;
        if (at?.id !== event.pointerId) return;
        const {dx: travelX, dy} = spot(event, at);
        let dx = travelX;
        if (!at.axis) {
          const axis = axisOf(dx, dy);
          if (!axis) return;
          at.moved = true;
          // From the bottom 40 pt, or sideways at night (no photos): never a swipe.
          if (!at.swipe || (axis === 'x' && night)) return;
          at.axis = axis;
          // Keep the lift's original down for distance and velocity, even on a single move.
          if (axis === 'x') {
            at.x = event.clientX;
            dx = 0;
          }
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // A pointer the engine no longer knows: the moves still come while it is over Ro.
          }
          if (axis === 'x') pager.current?.begin();
        }
        at.velocity.add(event.timeStamp, dx, dy);
        if (at.axis === 'x') {
          pager.current?.move(dx);
        } else {
          // Only the visual offset skips the tap slop, so the first frame does not jump.
          const offset = lifted(at, Math.sign(dy) * Math.max(0, Math.abs(dy) - TAP_SLOP));
          if (reduced) dimmed.set(1 - 0.5 * liftOf(offset, at.height));
          else y.set(offset);
        }
      },
      onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => {
        // A child loses its implicit capture when the layer takes over a swipe. That is still our gesture.
        if (event.target === event.currentTarget && event.pointerId === touch.current?.id) interrupt();
      },
      onPointerUpCapture: (event: ReactPointerEvent<HTMLElement>) => {
        end(event, false);
      },
      onPointerCancelCapture: (event: ReactPointerEvent<HTMLElement>) => {
        end(event, true);
      },
    },
  };
}

// Ro over the panel: a full-screen overlay, mounted only while Ro is shown, over Hjem (it goes home under Ro once Ro
// covers it). In: it fades softly down over Hjem on the navigation spring. Out: lifted away with the finger while
// Hjem scales in from .96 under it (Shell.tsx), or a cross-fade (a card, »Åbn«, reduced motion). By construction it
// can never lock the panel: while it is mounted and present every touch reaches it (a tap opens Hjem,
// a half-dragged Ro springs back over Hjem or leaves). From the moment it starts to leave it takes no
// taps at all (pointer-events none, inert), whether or not its move ever finishes.
interface Background {
  background: RefObject<HTMLDivElement | null>;
}

function Rested({background, onWake, onOpen}: Background & {
  onWake: () => void; onOpen: (screen: ScreenId) => void}) {
  const reduced = useReducedMotion() ?? false;
  const present = useIsPresent();
  const now = useMinute();
  const autoDim = useScreenSettings(state => state.autoDim);
  const nightFrom = useScreenSettings(state => state.nightFrom);
  const nightUntil = useScreenSettings(state => state.nightUntil);
  const night = autoDim && restClock(now, nightFrom, nightUntil).night;
  const awake = useRest(state => state.awake);
  const leave = useRest(state => state.leave);
  const showNight = night && !awake;
  const webKiosk = useSyncExternalStore(subscribeWebKiosk, getWebKioskSnapshot);
  // The idle timer's calm way in (CALM_IN): held unseen over Hjem, which stays in use, until Ro's first photo shows
  // under it (its own <img> decoded and faded in), or until the wait's bound; then one slow cross-fade. The night
  // screen has no photo to wait for.
  const [arrival] = useState(() => useRest.getState().arrival);
  const calm = arrival.by === 'calm';
  const [photoDecoded, setPhotoDecoded] = useState(false);
  const [photoShown, setPhotoShown] = useState(false);
  const [due, setDue] = useState(() => arrival.by === 'calm' && arrival.until <= Date.now());
  const [released, setReleased] = useState(!calm);
  if (!released && (photoShown || due || showNight)) setReleased(true);
  const held = present && !released;
  useEffect(() => {
    if (!calm) return;
    const handle = window.setTimeout(() => {
      setDue(true);
    }, Math.max(0, arrival.until - Date.now()));
    return () => {
      window.clearTimeout(handle);
    };
  }, [calm, arrival]);
  useEffect(() => {
    if (!photoDecoded) return;
    const handle = window.setTimeout(() => {
      setPhotoShown(true);
    }, PHOTO_IN_MS);
    return () => {
      window.clearTimeout(handle);
    };
  }, [photoDecoded]);
  // Held, Ro is not there yet: a touch on Hjem means it does not come.
  useEffect(() => {
    if (!held) return;
    const cancel = () => {
      useRest.getState().wake();
    };
    for (const type of ACTIVITY) document.addEventListener(type, cancel, {capture: true, passive: true});
    return () => {
      for (const type of ACTIVITY) document.removeEventListener(type, cancel, {capture: true});
    };
  }, [held]);
  // Woken at night, Foto-Ro stands for 30 quiet seconds (NIGHT_WAKE_MS), then the night screen returns.
  useEffect(() => {
    if (!night || !awake) return;
    let handle = 0;
    const arm = () => {
      window.clearTimeout(handle);
      handle = window.setTimeout(() => {
        useRest.setState({awake: false});
      }, NIGHT_WAKE_MS);
    };
    arm();
    for (const type of ACTIVITY) document.addEventListener(type, arm, {capture: true, passive: true});
    return () => {
      window.clearTimeout(handle);
      for (const type of ACTIVITY) document.removeEventListener(type, arm, {capture: true});
    };
  }, [night, awake]);
  // Opened: the list once more, and the integration polls iCloud by day when its last poll is 5 minutes old (a new
  // photo then reaches the carousel through the push and shows at once).
  const client = useQueryClient();
  useEffect(() => {
    void photosOpened(client);
  }, [client]);
  const pager = useRef<CarouselPager | null>(null);
  const {y, dimmed, handlers} = useRestTouch({
    reduced, night: showNight, pager,
    onOpen: (velocity, height) => {
      useRest.getState().wake(reduced ? {by: 'fade'} : {by: 'swipe', velocity, height});
      useNav.getState().home();
    },
    onTap: () => {
      if (showNight) useRest.setState({awake: true});
      else onWake();
    },
  });
  useEffect(() => {
    useRest.setState({mounted: true});
    return () => {
      restLift.set(0);
      useRest.setState({mounted: false});
    };
  }, []);
  // Called back while it left (Ro again within the move): it comes back down over Hjem.
  useEffect(() => {
    if (present && y.get() !== 0) void animate(y, 0, TRANSITION.nav);
    if (present && dimmed.get() !== 1) void animate(dimmed, 1, TRANSITION.reduced);
  }, [present, y, dimmed]);
  // Moving (its fade in or out): its glass cards have no live backdrop blur (GlassCard).
  const [moving, setMoving] = useState(!reduced);
  // The move on the nav spring, the opacity a dissolve (a tween: no spring's long tail on a whole-screen fade).
  const transition = reduced ? TRANSITION.reduced : {...TRANSITION.nav, opacity: TRANSITION.dissolve};
  const swiped = !present && leave.by === 'swipe';
  const shown = present && !held;
  // Only the visible layer can take focus. Hjem stays usable during photo preparation and from the start of exit.
  useLayoutEffect(() => {
    const panel = background.current;
    if (!shown || !panel) return;
    panel.setAttribute('inert', '');
    const root = panel.ownerDocument.documentElement;
    root.setAttribute('data-pv-rest', '');
    return () => {
      root.removeAttribute('data-pv-rest');
      panel.removeAttribute('inert');
    };
  }, [background, shown]);
  return (
    <motion.div
      className="group/rest fixed inset-0 z-[900] flex touch-none select-none will-change-[opacity,transform]"
      data-rest={showNight ? 'night' : 'day'}
      data-arrival={calm ? (held ? 'held' : 'calm') : undefined}
      data-moving={moving || !present ? 'true' : undefined}
      data-place={present ? 'center' : 'leaving'}
      aria-hidden={shown ? undefined : true}
      inert={!shown}
      style={{pointerEvents: shown ? 'auto' : 'none'}}
      // The idle timer's Ro: opacity only, its own slow ease (CALM_IN), also with reduced motion (it has no motion).
      initial={calm ? {opacity: 0} : reduced ? {opacity: 0} : {opacity: 0, y: -24}}
      animate={calm ? {opacity: held ? 0 : 1, transition: CALM_IN} : {opacity: 1, y: 0}}
      // Lifted away, it leaves by its own move (the layer under); otherwise it cross-fades.
      exit={swiped ? {opacity: 1} : {opacity: 0}}
      transition={transition}
      onAnimationComplete={() => {
        if (!present || held) return;
        setMoving(false);
        // Ro covers the panel: Hjem is what lies under it (a swipe up reveals it).
        useNav.getState().home();
      }}
      {...handlers}
    >
      <motion.div id="photo-view" className="flex size-full" style={{y, opacity: dimmed}}
        // Always an exit (a motion component joins its presence only with one): lifted away, it goes on up.
        exit={swiped ? {y: -leave.height, transition: {...TRANSITION.nav, velocity: leave.velocity * 1000}} : {y: 0}}>
        {showNight ? <Night onShow={() => { useRest.setState({awake: true}); }} />
          : <Day dimPhoto={night && webKiosk.enabled} onOpen={onOpen} pager={pager}
            onPhoto={calm ? () => { setPhotoDecoded(true); } : undefined} />}
      </motion.div>
      {/* For a screen reader and a keyboard: the swipe's own key. */}
      <TapButton className="sr-only" aria-describedby="rest-open-description" onPress={onWake}>Åbn</TapButton>
      <span id="rest-open-description" className="sr-only">Åbner Hjem</span>
    </motion.div>
  );
}

// Mounted once by the shell, under the timer alarm.
export function Rest({background}: Background) {
  const active = useRest(state => state.active);
  const wake = useRest(state => state.wake);
  const cooking = useNav(state => currentScreen(state) === 'recipe');
  const ringing = useRest(state => state.ringing);
  const answering = useAnswerStays();
  useIdle(ringing || answering, cooking ? RECIPE_IDLE_MS : IDLE_MS);
  useWallSettingsSync();
  return (
    <AnimatePresence>
      {active ? (
        <Rested
          background={background}
          key="rest"
          onWake={() => {
            wake();
            useNav.getState().home();
          }}
          onOpen={screen => {
            // One move (owner, 30 Nov: no two transitions on top of each other): the screen is set at once under Ro,
            // and only Ro dissolves to show it.
            useNav.getState().jump(screen);
            wake();
          }}
        />
      ) : null}
    </AnimatePresence>
  );
}
