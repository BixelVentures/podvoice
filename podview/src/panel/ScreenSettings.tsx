// Skærm og enhed (the canvas's A-Skaerm), a kit Sheet over the page; the topbar's clock opens it, as the old wall
// page's did. It shows only what the panel can really do (owner, 27 Nov; the rules: docs/PODVIEW-RULES.md), in grouped
// rows as the iPad's own Settings: one row height (64), the kit's quiet surface per group, hairlines between rows.
// Lysstyrke is the wall's real screen brightness through the Home Assistant Companion app's kiosk mode
// (lib/ha/wall.ts): it reads the app's kiosk brightness sensor and sends `kiosk_set_brightness` once at the end of a
// drag. HA accepting that proves nothing: when the sensor has not reported the level within 10 s the row says the iPad
// did not answer and how to fix it, and the slider shows what the sensor says, never the wish (owner, 30 Nov). Without
// kiosk mode there is no slider, only the line that says how to get one: nothing is faked. The wall is the device the
// integration names (podvoice.wall: the signed-in user's own Companion device).
// Natskærm (on by default; it was »Automatisk dæmpning«) is kept in the integration: from its »Fra« to its »Til«
// (21.00–07.00 unless set) Ro is its night screen, a clock on black (screen-settings.ts mirrors it for Rest.tsx), and
// with kiosk mode the integration dims the screen to »Lysstyrke om natten« and restores the day level when the night
// ends. The row switches it and pushes its own view inside the sheet (the navigation spring; »Tilbage« in the header,
// no swipe back). Fotoalbum is one row: the title with the album's name as its value, one line under it (the count
// and the last read, »Henter …«, what »Hent nu« found, or what went wrong) and »Hent nu«; the album's link is never
// shown. »Om skærmen« is a fold, closed when the sheet opens: the Wi-Fi (only when the Companion app reports it), the
// Companion device, the link to Home Assistant (»Prøv igen« without it, G3), the room (»Rum«) and »Version«
// (integration, build and bundle) for diagnostics.
import {useQueryClient} from '@tanstack/react-query';
import {animate, AnimatePresence, motion, useReducedMotion} from 'motion/react';
import {useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {Button as AriaButton} from 'react-aria-components';
import {useEntities, useLink, usePanelConfig, transport} from '../lib/ha/transport';
import {useWish} from '../lib/ha/commands';
import {albumError, albumLine, refreshLine, usePhotoAlbum, useRefreshPhotos} from '../lib/ha/photos';
import type {RefreshOutcome} from '../lib/ha/photos';
import {brightnessKey, brightnessOf, clockOf, clockText, minutesOf, saveWall, useWallScreen, useWallSilent, wall,
  wallDevice, wallKey, wifiOf} from '../lib/ha/wall';
import type {WallScreen, WallSettings} from '../lib/ha/wall';
import {TRANSITION} from '../lib/motion/tokens';
import {Button, Card, FoldRow, Glyph, ListRow, ListValue, Sheet, Slider, Stepper, SwitchKey, cx, pressable}
  from '../ui';
import {BUILD, runningBundleId} from './build';
import {useRoom} from './room';
import {useScreenSettings} from './screen-settings';
import {Notice, wishNotice} from './ui';

export const NO_KIOSK_TEXT = 'Lysstyrken kræver kiosktilstand i Home Assistant-appen.';
export const KIOSK_OFF_NOTE = 'Slå kiosktilstand til i Home Assistant-appen på væggen for at styre lysstyrken herfra.';
export const NO_ANSWER_TEXT =
  'iPad\'en svarede ikke – tjek at Home Assistant-appen må vise notifikationer og tager imod kiosk-kommandoer.';
export const NIGHT_NOTE = 'Om natten viser Ro et ur på sort baggrund, og skærmen dæmpes.';
export const NIGHT_NOTE_NO_KIOSK = 'Om natten viser Ro et ur på sort baggrund. Skærmen dæmpes kun, når Home ' +
  'Assistant-appen på væggen er i kiosktilstand.';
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

// Fotoalbum: the title with the album's name as its value, one line under it and »Hent nu«. While a fetch runs the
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
    <ListRow tone="line" className={ROW} data-photo-album="">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline justify-between gap-pv-s2">
          <span className={TITLE}>Fotoalbum</span>
          {configured ? <ListValue className="min-w-0 truncate">{data.album || 'Delt album'}</ListValue> : null}
        </span>
        <span className={cx(DETAIL, 'line-clamp-2', refreshed && 'font-semibold text-pv-ink-2')} role="status"
          data-refresh={refreshed}>{line}</span>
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
    dims: screen?.dims_screen === true,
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
  const summary = nightSummary(night.from, night.until, night.dims ? night.level : null);
  return (
    <ListRow tone="line" className={ROW} data-night={night.on ? 'on' : 'off'}>
      <AriaButton className={cx(pressable, 'flex min-h-14 min-w-0 flex-1 items-center gap-pv-s2 text-left')}
        aria-label={`Natskærm, ${summary}`} onPress={onOpen} data-opens="night" autoFocus={returned}>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={TITLE}>Natskærm</span>
          <span className={DETAIL} data-dims={night.dims ? 'screen' : 'ro'}>{summary}</span>
        </span>
        <Glyph name="chevron" size={20} stroke={2} className="shrink-0 text-pv-ink-3" />
      </AriaButton>
      <SwitchKey aria-label="Natskærm" isSelected={night.on} onChange={on => { night.change({auto_dim: on}); }} />
    </ListRow>
  );
}

function Main({night, onNight, returned}: {night: Night; onNight: () => void; returned: boolean}) {
  const {generation, connected} = useLink();
  const client = useQueryClient();
  // The wall is the device the integration names (this user's own Companion device); the Companion devices are read
  // from HA's registries when the sheet opens (and after a resync).
  const {data: screen} = useWallScreen(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- generation re-reads the registries after a resync
  const device = useMemo(() => wallDevice(transport.current(), screen), [generation, screen]);
  const [brightness, kiosk, ssid] = useEntities(device ? [device.brightness, device.kioskMode, device.ssid] : []);
  const wish = useWish(device ? brightnessKey(device.slug) : '');
  const silent = useWallSilent(device, brightness ?? null);
  const {room} = useRoom();
  const diagnostics = useDiagnostics();
  const level = brightnessOf(brightness ?? null);
  const controllable = !!device?.notify && kiosk?.state === 'on' && level !== null;
  const [about, setAbout] = useState(false);
  const wifi = wifiOf(ssid ?? null);
  const pending = wish && (wish.phase === 'sending' || wish.phase === 'awaiting') ? (wish.value as number) : null;
  const name = device ? [device.model, device.name].filter((part, index, all) => part && all.indexOf(part) === index)
    .join(' · ') : '';
  // The iPad did not report the level: say so (until it reports anything again); the slider shows the sensor.
  const notice = silent || wish?.phase === 'unknown' ? NO_ANSWER_TEXT : wishNotice(wish);
  return (
    <div className="flex flex-col gap-pv-s3" data-device={controllable ? 'kiosk' : 'unbound'}>
      <Group>
        {controllable ? (
          <ListRow tone="line" className={cx(ROW, 'flex-col items-stretch justify-center gap-0')}
            data-brightness={silent ? 'silent' : 'kiosk'}>
            <Slider variant="kit" showLabel label="Lysstyrke" tone="ink" value={pending ?? level}
              format={value => `${String(value)} %`} onCommit={value => {
                wall.brightness(device, value);
                // The day level Natskærm restores in the morning (one set at night is for the night).
                void saveWall(client, {day_brightness: value});
              }} />
            <Notice text={notice} />
          </ListRow>
        ) : (
          // No kiosk mode: nothing to control, so no slider; the line says how to get it.
          <ListRow tone="line" className={cx(ROW, 'flex-col items-start justify-center gap-0')}
            data-brightness="none">
            <span className={TITLE}>Lysstyrke</span>
            <span className={DETAIL}>{KIOSK_OFF_NOTE}</span>
          </ListRow>
        )}
        <NightRow night={night} onOpen={onNight} returned={returned} />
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
            <ListRow tone="line" className={cx(ROW, 'justify-between')}>
              <span className="font-semibold">Home Assistant</span>
              {connected ? <ListValue className="text-base">Forbundet</ListValue> : (
                // G3: read everything again from Home Assistant; nothing chosen is reset and nothing is resent.
                <span className="flex items-center gap-3">
                  <ListValue className="text-base" role="status">Ingen forbindelse</ListValue>
                  <Button variant="lys" size={44} onPress={() => {
                    transport.resync();
                  }}>Prøv igen</Button>
                </span>
              )}
            </ListRow>
            <ListRow tone="line" className={cx(ROW, 'justify-between')}>
              <span className="font-semibold">Rum</span>
              <ListValue className="text-base">{room?.name ?? 'Ikke oplyst'}</ListValue>
            </ListRow>
            {/* The build stays for diagnostics, as a labelled row (G7 #23). */}
            <ListRow tone="line" className={cx(ROW, 'justify-between gap-6')}>
              <span className="shrink-0 font-semibold">Version</span>
              <ListValue className="min-w-0 shrink truncate font-pv-mono text-[13px] leading-[18px]" data-diag="">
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
        <p className={cx(DETAIL, 'm-0 px-pv-s3')}>{night.dims ? NIGHT_NOTE : NIGHT_NOTE_NO_KIOSK}</p>
      </div>
      <Group>
        <TimeRow label="Fra" value={night.from} other={night.until} on={night.on}
          pending={night.saving.includes('night_from')}
          onChange={time => { night.change({night_from: time}, 600); }} />
        <TimeRow label="Til" value={night.until} other={night.from} on={night.on}
          pending={night.saving.includes('night_until')}
          onChange={time => { night.change({night_until: time}, 600); }} />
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
      {...(kiosk || pushed ? {} : {description: NO_KIOSK_TEXT})}>
      <Pages view={view}>
        {pushed ? <NightView night={night} /> : <Main night={night} returned={returned}
          onNight={() => { go('night'); }} />}
      </Pages>
    </Sheet>
  );
}
