// »Opsæt iPhone« (the quiet row in »Tilføj opskrift«): a sheet of its own, needed once per iPhone. A QR code as large
// as the sheet holds opens the setup page on the iPhone (custom_components/podvoice/recipe_setup.py); the wall answers
// when an iPhone has opened it, and when its shortcut is ready. The wall shows neither the address nor the upload code.
import {AnimatePresence, motion, useReducedMotion} from 'motion/react';
import {useEffect, useState} from 'react';
import type {ReactNode} from 'react';
import {TRANSITION} from '../../lib/motion/tokens';
import {mintSetupLink} from '../../lib/ha/recipes';
import type {RecipeShortcut, SetupLink} from '../../lib/ha/recipes';
import {Button, Glyph, Sheet} from '../../ui';
import type {GlyphName} from '../../ui';
import {QrCode} from '../../ui/QrCode';
import {closePhoneSheet, showCode, useRecipePhone} from './recipe-phone';

/** The shortcut's name on the iPhone (podvoice/shortcuts/gem-i-podview.plist, recipe_setup.py's SHORTCUT_NAME). */
export const SHORTCUT_NAME = 'Gem i PodView';
export const PHONE_TITLE = 'Opsæt iPhone';
export const SCAN_TEXT = 'Scan med iPhonens kamera';
export const SCAN_WIFI_TEXT = 'Scan med iPhonens kamera på jeres Wi-Fi';
export const FOUND_TEXT = 'Fortsæt på iPhonen';
export const USE_TEXT = `Åbn en opskrift, tryk Del, og vælg ${SHORTCUT_NAME}.`;
export const readyText = (name: string) => `${name} er klar`;
export const knownText = (names: readonly string[]) => `Klar: ${names.join(', ')}`;
export const SETUP_FAILED = 'Koden kunne ikke laves lige nu.';
export const CODE_ADMIN_ONLY = 'Koden vises kun for en administrator i Home Assistant.';
export const CODE_NOT_SET = 'Uploadkoden er ikke sat i PodVoice.';

const lead = 'm-0 text-xl leading-7 font-semibold text-pv-ink';
const quiet = 'm-0 max-w-full truncate text-[17px] leading-6 text-pv-ink-2';

// The setup page as the iPhone's camera opens it: this Home Assistant's own address (the shortcut's, else the panel's)
// and the page's path with its token.
export function setupUrl(shortcut: RecipeShortcut, path: string) {
  const origin = shortcut.address ? new URL(shortcut.address).origin : location.origin;
  return origin + path;
}

/** A setup link asks for its successor `leadMs` before it expires (never sooner than `minMs` after it came). */
export const setupTiming = {leadMs: 60_000, minMs: 5_000};

// One live setup link while the code is shown: asked for when it opens, and again before it expires, so the QR code on
// the wall is never stale. The shown code stays until its successor has come (no blink).
function useSetupLink(enabled: boolean) {
  const [link, setLink] = useState<SetupLink | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void mintSetupLink().then(result => {
      if (!live) return;
      setLink(result);
      if (!result.ok) return;
      const wait = Math.max(setupTiming.minMs, result.expiresIn * 1000 - setupTiming.leadMs);
      timer = setTimeout(() => {
        setRound(value => value + 1);
      }, wait);
    });
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [enabled, round]);
  return {link, retry: () => {
    setRound(value => value + 1);
  }};
}

function Disc({glyph}: {glyph: GlyphName}) {
  const reduced = useReducedMotion() ?? false;
  return (
    <motion.span className="grid size-32 place-items-center rounded-full bg-pv-dark text-pv-on-dark"
      initial={reduced ? {opacity: 0} : {opacity: 0, scale: 0.6}} animate={{opacity: 1, scale: 1}} exit={{opacity: 0}}
      transition={reduced ? TRANSITION.reduced : TRANSITION.snappy}>
      <Glyph name={glyph} size={56} stroke={glyph === 'check' ? 2 : 1.5} />
    </motion.span>
  );
}

function Problem({text, onRetry}: {text: string; onRetry: (() => void) | null}) {
  return (
    <div className="flex flex-col items-start gap-4" role="status">
      <p className="m-0 text-[17px] leading-6 text-pv-ink-2">{text}</p>
      {onRetry ? <Button variant="sekundaer" size={44} onPress={onRetry}>Prøv igen</Button> : null}
    </div>
  );
}

// The code's place and the words under it keep their size through every stage, so nothing moves around them.
function Stage({place, children}: {place: ReactNode; children: ReactNode}) {
  return (
    <div className="flex flex-col items-center gap-5">
      <div className="relative grid size-[400px] place-items-center">{place}</div>
      <div className="flex h-[76px] w-full flex-col items-center justify-start gap-2 text-center" role="status">
        {children}
      </div>
    </div>
  );
}

function Code({shortcut, found, phones}: {shortcut: RecipeShortcut; found: boolean; phones: readonly string[]}) {
  const reduced = useReducedMotion() ?? false;
  const admin = shortcut.uploadCodeSet && shortcut.uploadCode !== null;
  const {link, retry} = useSetupLink(admin);
  if (!shortcut.uploadCodeSet) return <Problem text={CODE_NOT_SET} onRetry={null} />;
  if (!admin || (link && !link.ok && link.denied)) return <Problem text={CODE_ADMIN_ONLY} onRetry={null} />;
  if (link && !link.ok) return <Problem text={SETUP_FAILED} onRetry={retry} />;
  return (
    <Stage place={
      <>
        {link ? (
          <motion.div initial={{opacity: 0}} animate={{opacity: found ? 0.08 : 1, scale: found && !reduced ? 0.94 : 1}}
            transition={reduced ? TRANSITION.reduced : {...TRANSITION.nav, opacity: TRANSITION.fade}}>
            <QrCode value={setupUrl(shortcut, link.path)} size={400} quiet={1} aria-label="QR-kode til genvejen" />
          </motion.div>
        ) : <span aria-hidden="true" data-setup-pending="" />}
        <span className="pointer-events-none absolute inset-0 grid place-items-center">
          <AnimatePresence>{found ? <Disc key="found" glyph="phone" /> : null}</AnimatePresence>
        </span>
      </>
    }>
      <p className={lead}>{found ? FOUND_TEXT : shortcut.external === false ? SCAN_WIFI_TEXT : SCAN_TEXT}</p>
      {found ? <Button variant="sekundaer" size={44} onPress={showCode}>Vis koden</Button>
        : phones.length ? <p className={quiet}>{knownText(phones)}</p> : null}
    </Stage>
  );
}

function Ready({name}: {name: string}) {
  return (
    <Stage place={
      <div className="flex flex-col items-center gap-6 text-center">
        <Disc glyph="check" />
        <p className={lead}>{readyText(name)}</p>
        <p className="m-0 max-w-[24ch] text-[17px] leading-6 text-balance text-pv-ink-2">{USE_TEXT}</p>
      </div>
    }>
      <div className="flex gap-3">
        <Button variant="sekundaer" size={56} onPress={showCode}>Ny iPhone</Button>
        <Button variant="primaer" size={56} onPress={closePhoneSheet}>Færdig</Button>
      </div>
    </Stage>
  );
}

export function RecipePhoneSheet({shortcut}: {shortcut: RecipeShortcut | null}) {
  const {open, stage, phones} = useRecipePhone();
  return (
    <Sheet id="recipe-phone" isOpen={open} onClose={closePhoneSheet} title={PHONE_TITLE}>
      {!shortcut ? null : stage === 'ready' ? <Ready name={phones[0] ?? 'iPhonen'} />
        : <Code shortcut={shortcut} found={stage === 'found'} phones={phones} />}
    </Sheet>
  );
}
