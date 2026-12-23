// <podview-panel>: the custom element Home Assistant creates for the panel (panel_custom, embed_iframe). HA hands it
// `hass`, `panel`, `narrow` and `route` as properties (or through setProperties); the element feeds the HA transport
// and renders the React shell. It lives in its own iframe document, so PodView's stylesheet, React Aria's overlays and
// the stage scaling apply without touching HA's own document.
//
// It is built to hang on a wall for weeks: a root error boundary remounts the shell, a heartbeat watchdog rebuilds
// the React root if it stops committing, window errors and recoveries reach HA's log (report.ts), and the wall beats
// to HA's »PodView væg online« sensor (health.ts). HA tears a hidden panel's iframe down after five minutes, so the
// page cold-starts often: only the last known players survive that (media.ts); the room comes from the URL.
import {lazy, Suspense} from 'react';
import {createRoot} from 'react-dom/client';
import type {Root} from 'react-dom/client';
import {Providers} from '../app/Providers';
import {installFaults, isTestPanel} from '../lib/diagnostics/faults';
import {installReadDiagnostics} from '../lib/diagnostics/reads';
import {queryClient} from '../lib/query/client';
import {holdFirstAnswers} from '../lib/query/together';
import {installFrameMeter} from '../lib/diagnostics/frame-meter';
import {commands} from '../lib/ha/commands';
import {installLastKnown} from '../lib/ha/media';
import {installResync} from '../lib/ha/resync';
import {installTalkVolume} from './talk-volume';
import {installWallTalkGuard, talking, useWallTalk} from './wall-talk';
import {transport} from '../lib/ha/transport';
import type {Hass, HassPanel} from '../lib/ha/hass';
import {RootBoundary} from './boundary';
import {runningBundleId, setRunningBundle} from './build';
import {installFrameReports, installHeartbeat, installUpkeep, reloadForStaleBundle, watchUnanswered} from './health';
import type {Upkeep} from './health';
import {laterMissing, onLaterMissing} from './screen-chunks';
import {currentScreen, routeArea, useNav} from './nav';
import {darkHours, useRest} from './Rest';
import {installHostLock} from './host-lock';
import {installIdleHome} from './idle-home';
import {wallKey} from '../lib/ha/wall';
import type {WallScreen} from '../lib/ha/wall';
import {useRoomDark} from './room-dark';
import {dimDevice, useScreenSettings} from './screen-settings';
import {getWebKioskSnapshot, installWebKiosk, subscribeWebKiosk} from './web-kiosk';
import {lastingStore, reloadAllowed, reloadPage} from './reload';
import type {Reporter} from './report';
import {createReporter, installErrorReporting} from './report';
import {installStallRecorder, noteRebuild} from './stall';
import {Shell} from './Shell';
import {createWatchdog, Pulse} from './watchdog';
import type {Watchdog} from './watchdog';

// Hjem untouched this long counts as idle for a stale-bundle reload.
const STALE_RELOAD_IDLE_MS = 30_000;
// Ro untouched this long counts as idle for the daily reload (the old wall page's 90 s).
const DAILY_RELOAD_IDLE_MS = 90_000;

// The upkeep reloaded the page from Ro: it opens on Ro again.
const UPKEEP_REST_KEY = 'podview.upkeep-rest';

// The kit gallery (/podview/_kit, the test host's) is its own chunk: never part of the wall's start.
const KitGallery = lazy(() => import('../ui/gallery/KitGallery').then(module => ({default: module.KitGallery})));

const onTheirWay = () => Object.values(commands.store.getState().wishes)
  .some(wish => wish?.phase === 'sending' || wish?.phase === 'awaiting');

const sessionStore = (win: Window): Storage | null => {
  try {
    return win.sessionStorage;
  } catch {
    return null;
  }
};

let panelConfig: Record<string, unknown> | null = null;
const numberOption = (name: string, fallback: number) => {
  const value = panelConfig?.[name];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
};

/** At night with the room's lamps off, any screen that is not Ro: Hjem lights up faintly (wall_screen.py). */
const darkHome = (wall: WallScreen | undefined) => wall?.dims_dark_home === true && !useRest.getState().active &&
  darkHours() && useRoomDark.getState().dark;

function dimming() {
  const {autoDim, webDimDeviceId} = useScreenSettings.getState();
  const web = getWebKioskSnapshot();
  const wall = queryClient.getQueryData<WallScreen>(wallKey);
  // A saved opt-in survives a missing first reading after a restart. Green rechecks the live sensor,
  // device and user before each dispatch. Never include a hint with an older integration.
  const dim = web.available && web.enabled && autoDim && wall?.auto_dim && !wall.dims_screen &&
    wall.web_dim_device_id !== undefined && wall.device?.source === 'user' &&
    webDimDeviceId && webDimDeviceId === wall.device.device_id;
  const webKiosk = web.available && web.enabled;
  const dark = webKiosk && darkHome(wall);
  return {webKiosk, dark,
    // Asked for in Ro whatever this page last heard about Natskærm: only Green knows whether it is on now.
    ask: webKiosk ? dimDevice({chosen: webDimDeviceId, own: wall?.web_dim_device_id,
      night: dark || (useRest.getState().active && darkHours())}) : null,
    device: dim && wall.device ? {id: webDimDeviceId, slug: wall.device.slug} : null};
}

type Props = Record<'hass' | 'panel' | 'narrow' | 'route', unknown>;

export class PodViewPanel extends HTMLElement {
  #root: Root | null = null;
  #cleanup: (() => void)[] = [];
  #watchdog: Watchdog | null = null;
  #reporter: Reporter | null = null;
  #flushFaults: (() => void) | null = null;
  #connected = false;
  #idleHome: ReturnType<typeof installIdleHome> = null;
  // When a finger or key last touched the wall (performance.now()): a stale bundle reloads only when it is idle.
  #touchedAt = 0;
  // The same in wall-clock time (Date.now()), for the upkeep's reloads.
  #touchedWall = 0;
  #upkeep: Upkeep | null = null;
  #route: unknown = null;

  // HA sets this too; the wall layout does not depend on it.
  narrow = false;

  constructor() {
    super();
    // Properties set before the element was defined (custom-element upgrade): an own property would hide the setters.
    const self = this as unknown as Props;
    for (const name of ['hass', 'panel', 'narrow', 'route'] as const) {
      if (!Object.hasOwn(this, name) || name === 'narrow') continue;
      const value = self[name];
      Reflect.deleteProperty(this, name);
      self[name] = value;
    }
  }

  set hass(value: Hass) {
    transport.setHass(value);
    this.#idleHome?.observe();
    const connected = value.connected !== false;
    if (connected && !this.#connected) {
      this.#reporter?.flush();
      this.#flushFaults?.();
    }
    this.#connected = connected;
  }

  set panel(value: HassPanel | null) {
    panelConfig = value?.config ?? null;
    transport.setPanel(value);
  }

  get route(): unknown {
    return this.#route;
  }

  // /podview/<area_id>: the kiosk URL fixes the wall's room.
  set route(value: unknown) {
    this.#route = value;
    useNav.getState().setRouteRoom(routeArea(value));
  }

  setProperties(properties: Record<string, unknown>) {
    if ('panel' in properties) this.panel = properties.panel as HassPanel | null;
    if ('hass' in properties && properties.hass) this.hass = properties.hass as Hass;
    if ('narrow' in properties) this.narrow = properties.narrow === true;
    if ('route' in properties) this.route = properties.route;
  }

  #render() {
    const report = this.#reporter ? this.#reporter.report.bind(this.#reporter) : () => undefined;
    const watchdog = this.#watchdog;
    const beat = () => {
      watchdog?.beat();
    };
    this.#root = createRoot(this, {
      onUncaughtError: error => {
        report({kind: 'error', message: String(error)});
      },
    });
    // /podview/_kit: the kit gallery (src/ui/gallery), the test host's way to lay the kit next to the design canvas.
    const kit = (this.#route as {path?: unknown} | null)?.path === '/_kit';
    this.#root.render(
      <Providers>
        <RootBoundary onReport={report}>
          {kit ? <Suspense fallback={null}><KitGallery /></Suspense> : <Shell onReport={report} />}
        </RootBoundary>
        <Pulse onBeat={beat} />
      </Providers>,
    );
  }

  // React went silent: a new root on the same element and caches (HA's data stays).
  rebuild(reason = 'watchdog') {
    this.#reporter?.report({kind: 'remount', message: `React root rebuilt (${reason})`});
    noteRebuild();
    try {
      this.#root?.unmount();
    } catch {
      // A wedged root may not unmount cleanly; the new one replaces its DOM.
    }
    this.replaceChildren();
    this.#render();
  }

  connectedCallback() {
    if (this.#root) return;
    const doc = this.ownerDocument;
    const win = doc.defaultView ?? window;
    // The stage reads HA's safe-area insets (styles/app.css maps them) whenever they change.
    win.dispatchEvent(new Event('pv-safe-area'));
    const testPanel = isTestPanel(win);
    const faults = installFaults({source: transport, win, context: () => {
      const nav = useNav.getState();
      const screen = useRest.getState().active ? 'rest' : currentScreen(nav);
      const queue = screen === 'find' && nav.findPages.at(-1)?.kind === 'queue';
      return {screen: queue ? 'queue' : screen, bundle: runningBundleId().slice(0, 12)};
    }});
    this.#flushFaults = faults.flush;
    this.#cleanup.push(installReadDiagnostics(queryClient), () => {
      this.#flushFaults = null;
      faults.dispose();
    });
    const reporter = createReporter({context: () => ({bundle: runningBundleId(), room: useNav.getState().routeRoom})});
    this.#reporter = reporter;
    this.#watchdog = createWatchdog({
      onStale: () => {
        this.rebuild();
        // Silent again soon after a rebuild: the upkeep reloads the page (when nobody touches it).
        this.#upkeep?.rebuilt();
      },
      visible: () => doc.visibilityState === 'visible',
    });
    const upkeep = installUpkeep({
      safe: () => useRest.getState().active && Date.now() - this.#touchedWall >= DAILY_RELOAD_IDLE_MS &&
        transport.connected() && !onTheirWay() && !doc.querySelector('[role="dialog"], [role="alertdialog"]'),
      touchedAt: () => this.#touchedWall,
      linked: transport.connected,
      canRecover: () => !onTheirWay() && ['idle', 'failed'].includes(useWallTalk.getState().phase) &&
        !doc.querySelector('[role="dialog"], [role="alertdialog"], input:focus, textarea:focus, [contenteditable]:focus'),
      reachable: async () => {
        const bundle = runningBundleId();
        if (!bundle || !this.isConnected || !win.navigator.onLine) return false;
        const response = await win.fetch(`/podvoice_static/frontend/${bundle}/podview-panel.css`, {
          method: 'HEAD', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
        });
        return response.ok && response.headers.get('content-type')?.startsWith('text/css') === true;
      },
      // The shell's own box has no layout (or React left nothing): nothing is drawn on the wall.
      blank: () => !this.firstElementChild?.getClientRects().length,
      reload: why => {
        this.#reporter?.report({kind: 'remount', message: `Page reloaded (upkeep, ${why})`});
        // A reload from Ro (the night's) comes back on Ro, never on a lit Hjem.
        try {
          if (useRest.getState().active) sessionStore(win)?.setItem(UPKEEP_REST_KEY, '1');
        } catch {
          // Without storage it comes back on Hjem, and Ro follows by itself.
        }
        // HA's page, never the panel's iframe (reload.ts).
        reloadPage({win, why: `upkeep-${why}`});
      },
      storage: lastingStore(win),
      allowed: () => reloadAllowed({win}),
      visible: () => doc.visibilityState === 'visible',
    });
    this.#upkeep = upkeep;
    const wake = () => {
      if (doc.visibilityState === 'visible') upkeep.resume();
      else upkeep.suspend();
    };
    doc.addEventListener('visibilitychange', wake);
    win.addEventListener('pagehide', upkeep.suspend);
    win.addEventListener('pageshow', wake);
    this.#cleanup.push(() => {
      doc.removeEventListener('visibilitychange', wake);
      win.removeEventListener('pagehide', upkeep.suspend);
      win.removeEventListener('pageshow', wake);
    });
    const meter = installFrameMeter(win);
    const touched = () => {
      this.#touchedAt = win.performance.now();
      this.#touchedWall = Date.now();
    };
    const capture = {capture: true, passive: true};
    win.addEventListener('pointerdown', touched, capture);
    win.addEventListener('keydown', touched, capture);
    this.#cleanup.push(
      () => {
        win.removeEventListener('pointerdown', touched, capture);
        win.removeEventListener('keydown', touched, capture);
      },
      meter.dispose,
      upkeep.dispose,
      () => {
        this.#upkeep = null;
      },
      installResync(),
      // The long-press conversation: a hidden page or a panel going away closes the microphone at once.
      installWallTalkGuard(doc),
      installHostLock(win),
      installWebKiosk(win),
      testPanel ? () => undefined : installTalkVolume(win, transport, () => {
        const wall = queryClient.getQueryData<WallScreen>(wallKey);
        return wall?.device?.source === 'user' && !wall.dims_screen ? wall.device.device_id ?? null : null;
      }),
      installLastKnown(),
      installErrorReporting(reporter, win),
      installStallRecorder({
        win, onFrameWait: upkeep.frameWait,
        storage: (() => {
          try {
            return win.localStorage;
          } catch {
            return null;
          }
        })(),
        crumb: () => {
          const nav = useNav.getState();
          return {screen: currentScreen(nav), rest: useRest.getState().active,
            bundle: testPanel ? '' : runningBundleId().slice(0, 12),
            wishes: Object.keys(commands.store.getState().wishes).length};
        },
      }),
      installFrameReports(reporter, meter.take),
      installHeartbeat({
        win,
        seconds: () => numberOption('heartbeat_seconds', 60),
        subscribeDoubt: doubt => {
          const answered = watchUnanswered(commands, doubt);
          const found = onLaterMissing(doubt);
          return () => { answered(); found(); };
        },
        subscribeRest: beat => {
          const idle = installIdleHome(win, transport, () =>
            !useRest.getState().active && currentScreen(useNav.getState()) === 'home' ? dimming().device : null, beat);
          this.#idleHome = idle;
          const changed = () => {
            if (idle) idle.sync(true);
            else beat();
          };
          const rest = useRest.subscribe((state, before) => {
            if (state.active !== before.active) changed();
          });
          const settings = useScreenSettings.subscribe((state, before) => {
            if (state.autoDim !== before.autoDim || state.webDimDeviceId !== before.webDimDeviceId) changed();
          });
          const lamps = useRoomDark.subscribe(() => { if (!useRest.getState().active && darkHours()) changed(); });
          let web = getWebKioskSnapshot();
          const kiosk = subscribeWebKiosk(() => {
            const next = getWebKioskSnapshot();
            if (next.enabled === web.enabled && next.available === web.available) return;
            web = next;
            changed();
          });
          const nav = idle && useNav.subscribe((state, before) => {
            if (currentScreen(state) !== currentScreen(before)) idle.sync();
          });
          const wall = idle && queryClient.getQueryCache().subscribe(({query}) => {
            if (query.queryKey === wallKey) idle.sync();
          });
          return () => {
            rest(); settings(); lamps(); kiosk(); nav?.(); wall?.();
            idle?.dispose();
            this.#idleHome = null;
          };
        },
        onAnswer: answer => {
          this.#flushFaults?.();
          const nav = useNav.getState();
          reloadForStaleBundle({
            answer,
            running: runningBundleId(),
            // A screen that cannot be shown, because the update took its code away, waits for nothing.
            idle: () => reloadAllowed({win}) && (useRest.getState().active || (nav.stack.length === 1
              ? win.performance.now() - this.#touchedAt > STALE_RELOAD_IDLE_MS
              : laterMissing() && !talking(useWallTalk.getState()))),
            storage: lastingStore(win),
            reload: () => {
              reloadPage({win, why: 'stale-bundle'});
            },
          });
        },
        info: () => {
          const nav = useNav.getState();
          const {webKiosk, ask, dark} = dimming();
          return {webKiosk, webDark: dark, bundle: runningBundleId() || 'dev',
            room: nav.room ?? nav.routeRoom, screen: currentScreen(nav),
            webDimDeviceId: ask, rest: useRest.getState().active,
            webIdleHome: this.#idleHome?.active() ?? false};
        },
      }),
    );
    this.#cleanup.push(holdFirstAnswers(win));
    this.#render();
    this.#watchdog.start();
    try {
      const store = sessionStore(win);
      if (store?.getItem(UPKEEP_REST_KEY) === '1') {
        store.removeItem(UPKEEP_REST_KEY);
        useRest.getState().enter();
      }
    } catch {
      // Nothing to come back to.
    }
  }

  disconnectedCallback() {
    // HA empties the iframe on pagehide and creates a new element on pageshow.
    this.#watchdog?.stop();
    this.#root?.unmount();
    this.#root = null;
    for (const cleanup of this.#cleanup.splice(0)) cleanup();
  }
}

export function definePanel(name = 'podview-panel', runningBundle = '') {
  setRunningBundle(runningBundle);
  if (!customElements.get(name)) customElements.define(name, PodViewPanel);
}
