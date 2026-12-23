// Skærm og enhed (the canvas's A-Skaerm), a kit Sheet over the page; the topbar's clock opens it, as the old wall
// page's did. It shows only what the panel can really do (owner, 27 Nov; the rules: docs/PODVIEW-RULES.md), in grouped
// rows as the iPad's own Settings: one row height (64), the kit's quiet surface per group, hairlines between rows.
// The slider is the requested night level, not proof of a hardware change. The integration owns the schedule.
// Web kiosk additionally requires opt-in on the registered iPad. Day brightness stays with iPadOS.
// Fotoalbum is one row: the title, one line under it (the album's name, then the count and the last
// read, »Henter …«, what »Hent nu« found, or what went wrong) and »Hent nu«; the album's link is never
// shown. »Om skærmen« is a fold, closed when the sheet opens: the Wi-Fi (only when the Companion app reports it),
// the Companion device, »Batteri« (or why it is not known), the link to Home Assistant (»Prøv igen« without it, G3),
// the room (»Rum«) and »Version« (integration, build and bundle) for diagnostics.
import {useQueryClient} from '@tanstack/react-query';
import {animate, AnimatePresence, motion, useReducedMotion} from 'motion/react';
import {useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import type {ReactNode} from 'react';
import {useEntities, useLink, usePanelConfig, transport} from '../lib/ha/transport';
import {albumError, albumLine, refreshLine, usePhotoAlbum, useRefreshPhotos} from '../lib/ha/photos';
import type {RefreshOutcome} from '../lib/ha/photos';
import {clockOf, clockText, minutesOf, saveWall, useWallScreen, wallDevice, wallKey, wifiOf} from '../lib/ha/wall';
import type {WallScreen, WallSettings} from '../lib/ha/wall';
import {TRANSITION} from '../lib/motion/tokens';
import {Button, Card, FoldRow, Glyph, ListRow, ListValue, Sheet, Slider, Stepper, SwitchKey, TapButton, cx,
  pressable} from '../ui';
import {BUILD, runningBundleId} from './build';
import {useRoom} from './room';
import {openHandTrial, useSecretHold} from './hand-trial';
import {isIpadCompanion} from './health';
import {useScreenSettings} from './screen-settings';
import {batteryText, useBatteryReading} from './wall-battery';
import {getWebKioskSnapshot, setWebKiosk, subscribeWebKiosk} from './web-kiosk';

export const NO_KIOSK_TEXT = 'Lysstyrken kræver kiosktilstand i Home Assistant-appen.';
export const KIOSK_OFF_NOTE = 'Slå kiosktilstand til i Home Assistant-appen på væggen for at styre lysstyrken herfra.';
export const NO_ANSWER_TEXT = 'Lysstyrken kunne ikke sendes til iPad\'en. Prøv igen.';
export const NIGHT_NOTE = 'Om natten viser Ro et ur på sort baggrund, og skærmen dæmpes.';
export const NIGHT_NOTE_NO_KIOSK = 'Om natten viser Ro et ur på sort baggrund. Skærmen dæmpes kun, når Home ' +
  'Assistant-appen på væggen er i kiosktilstand.';
export const UNSEEN_TEXT = 'lyset styres ikke';
export const UNSAVED_TEXT = 'Kunne ikke gemmes i Home Assistant. Prøv igen.';
export const NO_ALBUM_TEXT = 'Intet delt album. Sæt linket under PodVoice › Konfigurer i Home Assistant.';
/** Natskærm's row: »21.00–07.00 · 10 %«, without the level when the screen is not dimmed (no kiosk mode). */
export const nightSummary = (from: string, until: string, level: number | null) =>
  `${clockText(from)}–${clockText(until)}${level === null ? '' : ` · ${String(level)} %`}`;

// One group of rows (the kit's quiet surface) and one row in it: 64 high on a hairline, the last one without.
const GROUP = 'flex flex-col px-pv-s3';
const ROW = 'min-h-16 gap-pv-s2 border-pv-ink/7 py-pv-s1 last:border-b-0';
const TITLE = 'text-pv-body font-semibold';
const DETAIL = 'text-pv-meta text-pv-ink-3';
// A time steps by half an hour.
const STEP = 30;

function Group({children, className}: {children: ReactNode; className?: string}) {
  return <Card tone="quiet" inset="none" className={cx(GROUP, className)}>{children}</Card>;
}

// Fotoalbum: the title, one line under it (the album's name first) and »Hent nu«. While a fetch runs the
// key waits (disabled) and the line says »Henter …«; then it says what came (»2 nye billeder«, »Ingen nye billeder«,
// an error) until the sheet closes, and the key is ready again at once (a photo added a moment later is fetched by the
// next tap).
function PhotoAlbumRow() {
  const {data} = usePhotoAlbum(true);
  const refresh = useRefreshPhotos();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<RefreshOutcome | null>(null);
  const running = useRef(false);
  const run = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setOutcome(null);
    const answer = await refresh();
    running.current = false;
    setBusy(false);
    setOutcome(answer);
  };
  const configured = data?.configured === true;
  // The one line: »Hent nu«'s answer, else the album's own last error, else the count and the last read.
  const error = configured && !outcome ? albumError(data.last_error) : null;
  const refreshed = outcome && !busy
    ? (outcome.ok ? (outcome.error ? 'error' : outcome.added > 0 ? 'new' : 'none') : 'error') : undefined;
  let line: string;
  if (!configured) line = data ? NO_ALBUM_TEXT : 'Ikke oplyst';
  else if (busy) line = 'Henter …';
  else if (outcome) line = refreshLine(outcome);
  else line = error ?? (data.last_sync ? albumLine(data) : 'Henter de første billeder …');
  return (
    // The kit's setting row: the title and one detail line (the album's name first), the key centred on the row.
    <ListRow tone="line" className={cx(ROW, 'items-center')} data-photo-album="">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={TITLE}>Fotoalbum</span>
        <span className={cx(DETAIL, 'line-clamp-2')}>
          {configured ? <><span>{data.album || 'Delt album'}</span>{' · '}</> : null}
          <span className={cx(refreshed && 'font-semibold text-pv-ink-2')} role="status"
            data-refresh={refreshed}>{line}</span>
        </span>
      </span>
      {configured ? (
        <Button variant="lys" size={44} isDisabled={busy} onPress={() => { void run(); }}>Hent nu</Button>
      ) : null}
    </ListRow>
  );
}

/** The version line: what the wall runs (an update of the integration reaches it after a Home Assistant restart). */
export function useDiagnostics() {
  const config = usePanelConfig();
  const version = typeof config?.integration_version === 'string' ? config.integration_version : '?';
  const bundle = runningBundleId();
  return `PodVoice ${version} · build ${BUILD}${bundle ? ` · ${bundle}` : ''}`;
}

type NightField = keyof WallSettings;

// Natskærm's settings as shown: what was just chosen (sent, or about to be), else what the integration keeps, else
// Ro's own copy (an older integration without them). A change shows at once and Ro follows it; the steppers' taps are
// gathered for a moment and saved as one. A save that fails puts back what the integration keeps and says so.
function useNight(screen: WallScreen | undefined) {
  const client = useQueryClient();
  const local = useScreenSettings();
  const kiosk = useSyncExternalStore(subscribeWebKiosk, getWebKioskSnapshot);
  const web = kiosk.available && kiosk.enabled && !screen?.dims_screen;
  const ipad = web && isIpadCompanion(navigator);
  const eligible = ipad ? screen?.web_dim_device_id : null;
  // Natskærm sets the night's level by itself: it is off only when switched off here.
  const opted = !!eligible && (local.webDimDeviceId === eligible || !local.webDimOff);
  const [draft, setDraft] = useState<WallSettings>({});
  const [saving, setSaving] = useState<NightField[]>([]);
  const [failed, setFailed] = useState(false);
  const queued = useRef<WallSettings>({});
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = async () => {
    const data = queued.current;
    queued.current = {};
    setSaving(Object.keys(data) as NightField[]);
    const saved = await saveWall(client, data);
    setSaving([]);
    setFailed(!saved);
    if (Object.keys(queued.current).length > 0) return;
    setDraft({});
    const kept = client.getQueryData<WallScreen>(wallKey);
    if (!saved && kept) {
      useScreenSettings.getState().setAutoDim(kept.auto_dim);
      useScreenSettings.getState().setNight(kept.night_from, kept.night_until);
    }
  };
  const change = (patch: WallSettings, wait = 0) => {
    setDraft(before => ({...before, ...patch}));
    queued.current = {...queued.current, ...patch};
    const state = useScreenSettings.getState();
    if (patch.auto_dim !== undefined) state.setAutoDim(patch.auto_dim);
    if (patch.night_from ?? patch.night_until) {
      state.setNight(patch.night_from ?? state.nightFrom, patch.night_until ?? state.nightUntil);
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush(); }, wait);
  };
  return {
    on: draft.auto_dim ?? screen?.auto_dim ?? local.autoDim,
    from: draft.night_from ?? screen?.night_from ?? local.nightFrom,
    until: draft.night_until ?? screen?.night_until ?? local.nightUntil,
    level: draft.night_brightness ?? screen?.night_brightness ?? null,
    web, ipad, eligible, opted,
    remembered: opted || (!eligible && !!local.webDimDeviceId),
    setDim: (on: boolean) => {
      local.setWebDimDeviceId(on && eligible ? eligible : null);
      local.setWebDimOff(!on);
    },
    dims: screen?.dims_screen === true || opted,
    /** Natskærm is on, and Home Assistant cannot set this iPad's light. */
    unseen: ipad && !!screen && !eligible && !local.webDimOff,
    saving,
    failed,
    change,
  };
}
type Night = ReturnType<typeof useNight>;

/** The night's half-hour steps; a step never lands on the other end (a night is never empty). */
export function stepTime(value: string, other: string, by: number): string {
  const at = minutesOf(value) ?? 0;
  const next = clockOf(Math.round((at + by) / STEP) * STEP);
  return next === other ? clockOf((minutesOf(next) ?? 0) + by) : next;
}

// Back from Natskærm's view, focus returns to its row (the »Tilbage« key that had it is gone), so the sheet keeps
// the keyboard (Escape still closes it).
function NightRow({night, onOpen, returned}: {night: Night; onOpen: () => void; returned: boolean}) {
  const summary = nightSummary(night.from, night.until, night.dims ? night.level : null)
    + (night.unseen ? ` · ${UNSEEN_TEXT}` : '');
  return (
    <ListRow tone="line" className={ROW} data-night={night.on ? 'on' : 'off'}>
      <TapButton className={cx(pressable, 'flex min-h-14 min-w-0 flex-1 items-center gap-pv-s2 text-left')}
        aria-label={`Natskærm, ${summary}`} onPress={onOpen} data-opens="night" autoFocus={returned}>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={TITLE}>Natskærm</span>
          <span className={DETAIL} data-dims={night.dims ? 'screen' : 'ro'}>{summary}</span>
        </span>
        <Glyph name="chevron" size={20} stroke={2} className="shrink-0 text-pv-ink-3" />
      </TapButton>
      <SwitchKey aria-label="Natskærm" isSelected={night.on} onChange={on => { night.change({auto_dim: on}); }} />
    </ListRow>
  );
}

// »Batteri«: what the topbar goes by, on power too. When it is not known the row says why, so it can be told apart from
// an iPad on its charger.
function BatteryRow() {
  const battery = useBatteryReading();
  const text = batteryText(battery);
  return battery.known ? (
    <ListRow tone="line" className={cx(ROW, 'justify-between')}>
      <span className="font-semibold">Batteri</span>
      <ListValue className="text-base">{text}</ListValue>
    </ListRow>
  ) : (
    <ListRow tone="line" className={ROW}>
      <span className="flex min-w-0 flex-col">
        <span className="font-semibold">Batteri</span>
        <span className={DETAIL}>{text}</span>
      </span>
    </ListRow>
  );
}

function Main({night, onNight, onTryHand, returned}: {night: Night; onNight: () => void; onTryHand: () => void;
  returned: boolean}) {
  const hold = useSecretHold(onTryHand);
  const {generation, connected} = useLink();
  // The wall is the device the integration names (this user's own Companion device); the Companion devices are read
  // from HA's registries when the sheet opens (and after a resync).
  const {data: screen} = useWallScreen(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- generation re-reads the registries after a resync
  const device = useMemo(() => wallDevice(transport.current(), screen), [generation, screen]);
  const [kiosk, ssid] = useEntities(device ? [device.kioskMode, device.ssid] : []);
  const {room} = useRoom();
  const diagnostics = useDiagnostics();
  const controllable = !!device?.notify && kiosk?.state === 'on';
  const [about, setAbout] = useState(false);
  const webKiosk = useSyncExternalStore(subscribeWebKiosk, getWebKioskSnapshot);
  const wakeText = {
    off: 'Sidemenuen er skjult',
    pending: 'Beder om at holde skærmen tændt …',
    held: 'Skærmen holdes tændt',
    activation: 'Tryk i PodView for at holde skærmen tændt',
    unavailable: 'Skærmen kan låse automatisk',
  };
  const wifi = wifiOf(ssid ?? null);
  const name = device ? [device.model, device.name].filter((part, index, all) => part && all.indexOf(part) === index)
    .join(' · ') : '';
  return (
    <div className="flex flex-col gap-pv-s3" data-device={controllable ? 'kiosk' : 'unbound'}>
      <Group>
        {/* Lysstyrke by day is the iPad's own (owner, 6 Dec 2026); only Natskærm sets and holds a level. */}
        <NightRow night={night} onOpen={onNight} returned={returned} />
        {webKiosk.available ? (
          <ListRow tone="line" className={cx(ROW, 'justify-between')}>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className={TITLE}>PodView i fuld skærm</span>
              <span className={DETAIL} role="status">{webKiosk.enabled
                ? wakeText[webKiosk.wake] : 'Skjul sidemenuen på denne skærm'}</span>
            </span>
            <SwitchKey aria-label="PodView i fuld skærm" isSelected={webKiosk.enabled} onChange={on => {
              setWebKiosk(on);
            }} />
          </ListRow>
        ) : null}
      </Group>
      {night.failed ? <p className={cx(DETAIL, 'm-0 -mt-pv-s2 px-pv-s3')} role="status">{UNSAVED_TEXT}</p> : null}
      <Group>
        <PhotoAlbumRow />
      </Group>
      <Group className="[&_[aria-expanded]]:h-16 [&_[aria-expanded]]:border-t-0">
        <FoldRow title="Om skærmen" isExpanded={about} onExpandedChange={setAbout}>
          <div className="flex flex-col border-t border-pv-ink/7">
            {/* The Wi-Fi only when the Companion app reports it (its SSID sensor); never a guessed or empty value. */}
            {wifi !== 'Ikke oplyst' ? (
              <ListRow tone="line" className={cx(ROW, 'justify-between')}>
                <span className="font-semibold">Wi-Fi</span>
                <ListValue className="text-base">{wifi}</ListValue>
              </ListRow>
            ) : null}
            <ListRow tone="line" className={cx(ROW, 'justify-between')}>
              <span className="font-semibold">Enhed</span>
              <ListValue className="truncate text-base">{name || 'Ikke oplyst'}</ListValue>
            </ListRow>
            <BatteryRow />
            <ListRow tone="line" className={cx(ROW, 'justify-between')}>
              {connected ? (
                <>
                  <span className="font-semibold">Home Assistant</span>
                  <ListValue className="text-base">Forbundet</ListValue>
                </>
              ) : (
                // G3: read everything again from Home Assistant; nothing chosen is reset and nothing is resent. With
                // a key the row is title and detail, the key centred (no value beside a key).
                <>
                  <span className="flex min-w-0 flex-col">
                    <span className="font-semibold">Home Assistant</span>
                    <span className={DETAIL} role="status">Ingen forbindelse</span>
                  </span>
                  <Button variant="lys" size={44} onPress={() => {
                    transport.resync();
                  }}>Prøv igen</Button>
                </>
              )}
            </ListRow>
            <ListRow tone="line" className={cx(ROW, 'justify-between')}>
              <span className="font-semibold">Rum</span>
              <ListValue className="text-base">{room?.name ?? 'Ikke oplyst'}</ListValue>
            </ListRow>
            {/* The build stays for diagnostics, as a labelled row (G7 #23). Held, it opens the hidden try-out page for
                hands (hand-trial.tsx); nothing says so here. */}
            <ListRow tone="line" className={cx(ROW, 'justify-between gap-6 select-none [-webkit-touch-callout:none]')}
              {...hold}>
              <span className="shrink-0 font-semibold">Version</span>
              <ListValue className="min-w-0 shrink truncate text-[13px] leading-[18px]" data-diag="">
                {diagnostics}</ListValue>
            </ListRow>
          </div>
        </FoldRow>
      </Group>
    </div>
  );
}

function TimeRow({label, value, other, on, pending, onChange}: {label: string; value: string; other: string;
  on: boolean; pending: boolean; onChange: (time: string) => void}) {
  return (
    <ListRow tone="line" className={cx(ROW, 'justify-between')} data-night-time={label}>
      <span className={cx(TITLE, !on && 'text-pv-ink-3')}>{label}</span>
      <Stepper value={minutesOf(value)} format={() => clockText(value)} muted={!on} isPending={pending}
        canDecrement={on} canIncrement={on}
        decrementLabel={`${label} en halv time tidligere`} incrementLabel={`${label} en halv time senere`}
        onDecrement={() => { onChange(stepTime(value, other, -STEP)); }}
        onIncrement={() => { onChange(stepTime(value, other, STEP)); }} />
    </ListRow>
  );
}

// Natskærm's own view: the switch and what it does, then »Fra«, »Til« and (with kiosk mode) »Lysstyrke om natten«.
function NightView({night}: {night: Night}) {
  let note = night.dims ? NIGHT_NOTE : NIGHT_NOTE_NO_KIOSK;
  if (night.web) {
    note = night.opted ? 'Ro beder iPad’en om den valgte lysstyrke om natten.'
      : 'Om natten viser Ro et ur på sort baggrund og dæmper billederne.';
  }
  return (
    <div className="flex flex-col gap-pv-s3" data-night-view="">
      <div className="flex flex-col gap-pv-s1">
        <Group>
          <ListRow tone="line" className={cx(ROW, 'justify-between')}>
            <span className={TITLE}>Natskærm</span>
            <SwitchKey aria-label="Natskærm" isSelected={night.on}
              onChange={on => { night.change({auto_dim: on}); }} />
          </ListRow>
        </Group>
        <p className={cx(DETAIL, 'm-0 px-pv-s3')}>{note}</p>
      </div>
      <Group>
        <TimeRow label="Fra" value={night.from} other={night.until} on={night.on}
          pending={night.saving.includes('night_from')}
          onChange={time => { night.change({night_from: time}, 600); }} />
        <TimeRow label="Til" value={night.until} other={night.from} on={night.on}
          pending={night.saving.includes('night_until')}
          onChange={time => { night.change({night_until: time}, 600); }} />
        {night.ipad ? (
          <ListRow tone="line" className={cx(ROW, 'justify-between')}>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className={TITLE}>Dæmp iPad i Ro</span>
              {!night.eligible ? <span className={DETAIL}>
                Tjek Kiosk Brightness og Kiosk Mode under Sensorer i HA-appen.
                Lad selve kiosktilstanden være slået fra.
              </span> : null}
            </span>
            {night.eligible || night.remembered ? (
              <SwitchKey aria-label="Dæmp iPad i Ro" isSelected={night.remembered}
                isDisabled={!night.on && !night.remembered} dim={!night.eligible}
                onChange={night.setDim} />
            ) : null}
          </ListRow>
        ) : null}
        {night.dims ? (
          <ListRow tone="line" className={cx(ROW, 'flex-col items-stretch justify-center gap-0 py-pv-s2')}>
            <span className={cx(TITLE, !night.on && 'text-pv-ink-3')} aria-hidden="true">Lysstyrke om natten</span>
            <Slider variant="kit" label="Lysstyrke om natten" tone="ink" value={night.level} isDisabled={!night.on}
              format={value => `${String(value)} %`}
              onCommit={value => { night.change({night_brightness: value}); }} />
          </ListRow>
        ) : null}
      </Group>
      {night.failed ? <p className={cx(DETAIL, 'm-0 -mt-pv-s2 px-pv-s3')} role="status">{UNSAVED_TEXT}</p> : null}
    </div>
  );
}

export type SettingsView = 'main' | 'night';

// The sheet's two views, pushed as a screen is: the next one comes in from the right while this one moves a third to
// the left and fades, both on the navigation spring, and the sheet's height follows; back is the reverse. Reduced
// motion: a cross-fade.
const PAGE = {
  enter: (to: number) => ({x: to > 0 ? '110%' : '-30%', opacity: to > 0 ? 1 : 0}),
  shown: {x: 0, opacity: 1},
  leave: (to: number) => ({x: to > 0 ? '-30%' : '110%', opacity: to > 0 ? 0 : 1}),
};
const FADE = {enter: {opacity: 0}, shown: {opacity: 1}, leave: {opacity: 0}};

function Pages({view, children}: {view: SettingsView; children: ReactNode}) {
  const reduced = useReducedMotion() ?? false;
  const box = useRef<HTMLDivElement>(null);
  const to = view === 'night' ? 1 : -1;
  // The height the views stood at before the change (kept by a ResizeObserver, which reports after this effect).
  const heightRef = useRef(0);
  const movingRef = useRef(false);
  const firstRef = useRef(true);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    heightRef.current = element.offsetHeight;
    const observer = new ResizeObserver(() => {
      if (!movingRef.current) heightRef.current = element.offsetHeight;
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);
  useLayoutEffect(() => {
    const element = box.current;
    const start = heightRef.current;
    if (firstRef.current || !element || !start || reduced) {
      firstRef.current = false;
      return;
    }
    const end = element.querySelector<HTMLElement>(`[data-page="${view}"]`)?.offsetHeight ?? start;
    movingRef.current = true;
    element.style.height = `${String(start)}px`;
    const controls = animate(element, {height: [start, end]}, TRANSITION.nav);
    const done = () => {
      movingRef.current = false;
      element.style.height = '';
      heightRef.current = element.offsetHeight;
    };
    void controls.then(done);
    return () => {
      controls.stop();
      done();
    };
  }, [view, reduced]);
  // One spring for the move and its fade, so the view that leaves stays in sight while it moves (as Topbar's sides).
  const transition = reduced ? TRANSITION.reduced : TRANSITION.nav;
  return (
    <div ref={box} className="relative -mx-8 overflow-hidden px-8">
      <AnimatePresence initial={false} custom={to} mode="popLayout">
        <motion.div key={view} data-page={view} custom={to} variants={reduced ? FADE : PAGE} initial="enter"
          animate="shown" exit="leave" transition={transition}>
          {children}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

export function ScreenSettings({isOpen, onClose}: {isOpen: boolean; onClose: () => void}) {
  const {data: screen} = useWallScreen();
  const hass = isOpen ? transport.current() : null;
  const device = isOpen ? wallDevice(hass, screen) : null;
  const kiosk = !!device && !!hass?.states[device.brightness];
  const [view, setView] = useState<SettingsView>('main');
  // Back from Natskærm (focus goes to its row then).
  const [returned, setReturned] = useState(false);
  // Every opening starts at the sheet's first view.
  const [open, setOpen] = useState(isOpen);
  if (open !== isOpen) {
    setOpen(isOpen);
    if (isOpen) {
      setView('main');
      setReturned(false);
    }
  }
  const go = (next: SettingsView) => {
    setReturned(next === 'main');
    setView(next);
  };
  const night = useNight(screen);
  const pushed = view === 'night';
  return (
    <Sheet id="screen-settings" isOpen={isOpen} onClose={onClose} title={pushed ? 'Natskærm' : 'Skærm og enhed'}
      {...(pushed ? {back: <Button variant="sekundaer" size={44} icon="back" autoFocus
        onPress={() => { go('main'); }}>Tilbage</Button>} : {})}
      {...(kiosk || pushed || night.web ? {} : {description: NO_KIOSK_TEXT})}>
      <Pages view={view}>
        {pushed ? <NightView night={night} /> : <Main night={night} returned={returned}
          onNight={() => { go('night'); }} onTryHand={() => {
            onClose();
            openHandTrial();
          }} />}
      </Pages>
    </Sheet>
  );
}
