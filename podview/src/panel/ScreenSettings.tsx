// Skærm og enhed (the canvas's A-Skaerm), a kit Sheet over the page; the topbar's clock opens it, as the old wall
// page's did. It shows only what the panel can really do (owner, 27 Nov; the rules: docs/PODVIEW-RULES.md).
// Lysstyrke is the wall's real screen brightness through the Home Assistant Companion app's kiosk mode
// (lib/ha/wall.ts): it reads the app's kiosk brightness sensor and sends `kiosk_set_brightness` once at the end of a
// drag. Without kiosk mode there is no slider, only the line that says how to get one: nothing is faked. The wall is
// the device the integration names (podvoice.wall: the signed-in user's own Companion device). Automatisk dæmpning
// (on by default) is kept in the integration, which dims the wall's screen at 21:00 and restores the day level at
// 07:00; Ro turns to its night screen (screen-settings.ts mirrors it). Without kiosk mode only Ro changes, and the
// row says so. Fotoalbum shows Ro's shared iCloud album and »Hent nu«, which answers on the row: »Henter …« (the key
// waits), then »N nye billeder«, »Ingen nye billeder« or what went wrong. »Om skærmen« is a fold, closed when the
// sheet opens: the Wi-Fi (only when the Companion app reports it), the Companion device, the link to Home Assistant
// (»Prøv igen« without it, G3), the room (»Rum«) and »Version« (integration, build and bundle) for diagnostics. The
// canvas's removed »Denne skærm« section stays removed (owner, 9 Nov).
import {useQueryClient} from '@tanstack/react-query';
import {useMemo, useRef, useState} from 'react';
import {useEntities, useLink, usePanelConfig, transport} from '../lib/ha/transport';
import {useWish} from '../lib/ha/commands';
import {albumError, albumLine, refreshLine, usePhotoAlbum, useRefreshPhotos} from '../lib/ha/photos';
import type {RefreshOutcome} from '../lib/ha/photos';
import {brightnessKey, brightnessOf, saveWall, wall, wallDevice, wifiOf, useWallScreen} from '../lib/ha/wall';
import {Button, FoldRow, ListRow, ListValue, Sheet, Slider, SwitchKey} from '../ui';
import {BUILD, runningBundleId} from './build';
import {useRoom} from './room';
import {useScreenSettings} from './screen-settings';
import {Notice, wishNotice} from './ui';

export const KIOSK_TEXT = 'iPad · styres via Home Assistant-appens kiosktilstand.';
export const NO_KIOSK_TEXT = 'Lysstyrken styres af Home Assistant-appens kiosktilstand, som ikke er slået til på ' +
  'nogen skærm.';
export const KIOSK_OFF_NOTE = 'Slå kiosktilstand til i Home Assistant-appen på væggen for at styre lysstyrken herfra.';
export const DIM_KIOSK_TEXT = (night: number) =>
  `Kl. 21–7 dæmpes skærmen til ${String(night)} % fra Home Assistant, og Ro bliver natskærm.`;
export const DIM_NO_KIOSK_TEXT = 'Uden kiosktilstand dæmpes skærmen ikke; kun Ro bliver natskærm kl. 21–7.';
export const NO_ALBUM_TEXT = 'Intet delt album. Sæt linket under PodVoice › Konfigurer i Home Assistant.';

// Fotoalbum: the shared album's name, »N billeder · opdateret hh.mm« and »Hent nu«. While a fetch runs the key waits
// (disabled) and the row says »Henter …«; then it says what came (»2 nye billeder«, »Ingen nye billeder«, an error)
// until the sheet closes, and the key is ready again at once (a photo added a moment later is fetched by the next tap).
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
  // The album's own last error, unless »Hent nu« just answered (its line says it).
  const error = configured && !outcome ? albumError(data.last_error) : null;
  return (
    <ListRow tone="line" className="min-h-14 justify-between gap-4 border-b-0" data-photo-album="">
      <span className="flex min-w-0 flex-col">
        <span className="text-[17px] leading-6 font-semibold">Fotoalbum</span>
        {configured ? (
          <>
            <span className="truncate text-[15px] leading-5 text-pv-ink-2">{data.album || 'Delt album'}</span>
            <span className="text-[15px] leading-5 text-pv-ink-3" role="status">
              {busy ? 'Henter …' : data.last_sync ? albumLine(data) : 'Henter de første billeder …'}
            </span>
            {outcome && !busy ? <span className="text-[15px] leading-5 font-semibold text-pv-ink-2" role="status"
              data-refresh={outcome.ok ? (outcome.error ? 'error' : outcome.added > 0 ? 'new' : 'none') : 'error'}>
              {refreshLine(outcome)}</span> : null}
            {error && !busy ? <span className="text-[15px] leading-5 text-pv-ink-3">{error}</span> : null}
          </>
        ) : (
          <span className="text-[15px] leading-5 text-pv-ink-3">{data ? NO_ALBUM_TEXT : 'Ikke oplyst'}</span>
        )}
      </span>
      {configured ? (
        <Button variant="sekundaer" size={44} isDisabled={busy} onPress={() => { void run(); }}>Hent nu</Button>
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

function Content() {
  const {generation, connected} = useLink();
  const client = useQueryClient();
  // The wall is the device the integration names (this user's own Companion device); the Companion devices are read
  // from HA's registries when the sheet opens (and after a resync).
  const {data: screen} = useWallScreen(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- generation re-reads the registries after a resync
  const device = useMemo(() => wallDevice(transport.current(), screen), [generation, screen]);
  const [unsaved, setUnsaved] = useState(false);
  const [brightness, kiosk, ssid] = useEntities(device ? [device.brightness, device.kioskMode, device.ssid] : []);
  const wish = useWish(device ? brightnessKey(device.slug) : '');
  const autoDim = useScreenSettings(state => state.autoDim);
  const setAutoDim = useScreenSettings(state => state.setAutoDim);
  const {room} = useRoom();
  const diagnostics = useDiagnostics();
  const level = brightnessOf(brightness ?? null);
  const controllable = !!device?.notify && kiosk?.state === 'on' && level !== null;
  const [about, setAbout] = useState(false);
  const wifi = wifiOf(ssid ?? null);
  const pending = wish && (wish.phase === 'sending' || wish.phase === 'awaiting') ? (wish.value as number) : null;
  const name = device ? [device.model, device.name].filter((part, index, all) => part && all.indexOf(part) === index)
    .join(' · ') : '';
  return (
    <div className="flex flex-col gap-6" data-device={controllable ? 'kiosk' : 'unbound'}>
      <section className="flex flex-col">
        {controllable ? (
          <ListRow tone="line" className="min-h-14 flex-col items-stretch justify-center gap-0 border-pv-ink/7">
            <Slider variant="kit" showLabel label="Lysstyrke" tone="ink" value={pending ?? level}
              format={value => `${String(value)} %`} onCommit={value => {
                wall.brightness(device, value);
                // The day level Automatisk dæmpning restores at 07:00 (one set while dimmed is for the night).
                void saveWall(client, {day_brightness: value});
              }} />
            <Notice text={wishNotice(wish)} />
          </ListRow>
        ) : (
          // No kiosk mode: nothing to control, so no slider; the line says how to get it.
          <ListRow tone="line" className="min-h-14 flex-col items-start justify-center gap-0 border-pv-ink/7"
            data-brightness="none">
            <span className="text-[17px] leading-6 font-semibold">Lysstyrke</span>
            <span className="text-[15px] leading-5 text-pv-ink-3">{KIOSK_OFF_NOTE}</span>
          </ListRow>
        )}
        <ListRow tone="line" className="min-h-14 justify-between border-pv-ink/7">
          <span className="flex flex-col">
            <span className="text-[17px] leading-6 font-semibold" id="screen-auto-dim">Automatisk dæmpning</span>
            <span className="text-[15px] leading-5 text-pv-ink-3" data-dims={screen?.dims_screen ? 'screen' : 'ro'}>
              {screen?.dims_screen ? DIM_KIOSK_TEXT(screen.night_brightness) : DIM_NO_KIOSK_TEXT}</span>
            {unsaved ? <span className="text-[15px] leading-5 text-pv-ink-3" role="status">
              Kunne ikke gemmes i Home Assistant. Prøv igen.</span> : null}
          </span>
          <SwitchKey aria-label="Automatisk dæmpning" isSelected={autoDim} onChange={on => {
            setAutoDim(on);
            void saveWall(client, {auto_dim: on}).then(saved => {
              setUnsaved(!saved);
            });
          }} />
        </ListRow>
        <PhotoAlbumRow />
      </section>
      <FoldRow title="Om skærmen" isExpanded={about} onExpandedChange={setAbout} className="-mt-6">
        {/* The Wi-Fi only when the Companion app reports it (its SSID sensor); never a guessed or empty value. */}
        {wifi !== 'Ikke oplyst' ? (
          <ListRow tone="line" className="min-h-14 justify-between border-pv-ink/7">
            <span className="font-semibold">Wi-Fi</span>
            <ListValue className="text-base">{wifi}</ListValue>
          </ListRow>
        ) : null}
        <ListRow tone="line" className="min-h-14 justify-between border-pv-ink/7">
          <span className="font-semibold">Enhed</span>
          <ListValue className="truncate text-base">{name || 'Ikke oplyst'}</ListValue>
        </ListRow>
        <ListRow tone="line" className="min-h-14 justify-between border-pv-ink/7">
          <span className="font-semibold">Home Assistant</span>
          {connected ? <ListValue className="text-base">Forbundet</ListValue> : (
            // G3: read everything again from Home Assistant; nothing chosen is reset and nothing is resent.
            <span className="flex items-center gap-3">
              <ListValue className="text-base" role="status">Ingen forbindelse</ListValue>
              <Button variant="sekundaer" size={44} onPress={() => {
                transport.resync();
              }}>Prøv igen</Button>
            </span>
          )}
        </ListRow>
        <ListRow tone="line" className="min-h-14 justify-between border-pv-ink/7">
          <span className="font-semibold">Rum</span>
          <ListValue className="text-base">{room?.name ?? 'Ikke oplyst'}</ListValue>
        </ListRow>
        {/* The build stays for diagnostics, as a labelled row (G7 #23). */}
        <ListRow tone="line" className="min-h-14 justify-between gap-6 border-b-0">
          <span className="shrink-0 font-semibold">Version</span>
          <ListValue className="min-w-0 shrink truncate font-pv-mono text-[13px] leading-[18px]" data-diag="">
            {diagnostics}</ListValue>
        </ListRow>
      </FoldRow>
    </div>
  );
}

export function ScreenSettings({isOpen, onClose}: {isOpen: boolean; onClose: () => void}) {
  const {data: screen} = useWallScreen();
  const hass = isOpen ? transport.current() : null;
  const device = isOpen ? wallDevice(hass, screen) : null;
  const kiosk = !!device && !!hass?.states[device.brightness];
  return (
    <Sheet id="screen-settings" isOpen={isOpen} onClose={onClose} title="Skærm og enhed"
      description={kiosk ? KIOSK_TEXT : NO_KIOSK_TEXT}>
      <Content />
    </Sheet>
  );
}
