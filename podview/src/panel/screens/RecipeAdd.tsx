// Opskrifter's »Tilføj opskrift« (the + key in the page's toolbar, and the empty catalogue's key): a kit Sheet pinned
// to the top of the stage; it opens without focusing the field (the owner, 6 Dec: the sheet first, the keyboard
// only on a tap in the field) (placement top: the form row ends at y≈170 and the status line at ≈240, above any keyboard)
// with the link field and »Tilføj«, one status line, and two rows that push views inside the sheet: »Fra iPhone«
// (Del → Home Assistant first, the Shortcut behind »Brug genvej via iPhone«, the one other way; IPHONE_PATHS is the one order) and
// »Uploadhistorik« (the add-on's upload journal). The add itself is recipe-add.ts.
import {animate, AnimatePresence, motion, useReducedMotion} from 'motion/react';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import {TRANSITION} from '../../lib/motion/tokens';
import {mintSetupLink, recipesKeyAll} from '../../lib/ha/recipes';
import type {RecipeShortcut, RecipeUpload, RecipeUploadsRead, SetupLink} from '../../lib/ha/recipes';
import {Button, cx, Glyph, LinkField, ListRow, SheetBody, SheetRow, Sheet} from '../../ui';
import {QrCode} from '../../ui/QrCode';
import {
  ADD_IDLE_TEXT, CONTENT_REJECTIONS, FETCHING_TEXT, NOT_LINK_TEXT, OUTCOME_TEXT, RETRY_CLEARS, RETRY_PLAIN,
  SENDING_TEXT, SLOW_TEXT, closeAddSheet, duplicateText, outcomeOf, savedText, setAddText, submitAdd, useRecipeAdd,
} from './recipe-add';

/** The two ways from an iPhone, the first shown in »Fra iPhone« and the second behind its last row. The owner's
 *  order (3 Dec): Share → Home Assistant first. Release gate G1 may swap it (the Shortcut first); nothing else
 *  changes then. */
type IphonePath = 'share' | 'shortcut';
export const IPHONE_PATHS: readonly [IphonePath, IphonePath] = ['share', 'shortcut'];

export const UPLOAD_LABELS: Record<string, string> = {
  saved: 'Gemt',
  duplicate: 'Findes allerede',
  received: 'Modtaget',
  importing: 'Henter',
  rejected: 'Afvist',
  failed: 'Mislykkedes',
};
export const HISTORY_FAILED = 'Uploadhistorikken kunne ikke hentes. De viste oplysninger kan være ældre.';
export const NO_UPLOADS = 'Der er ingen uploads endnu.';

export const SHARE_LEAD = 'Del opskriften direkte fra iPhonen. Det kræver kun Home Assistant-appen.';
export const SHARE_STEPS = [
  '1. Åbn opskriften i Safari eller Chrome.',
  '2. Tryk på Del, og vælg Home Assistant. Første gang kan appen ligge under Mere.',
  '3. Tryk på knappen øverst til højre for at sende.',
];
export const SHARE_AFTER = 'iPhonen får en besked, når opskriften er gemt, og den vises her med mærket Ny.';
export const SHORTCUT_LEAD = 'Genvejen virker uden Home Assistant-appen. Den sættes op én gang på hver iPhone.';
// The wall shows the QR code and these steps; the address and the code are copied on the iPhone (the setup page).
export const SHORTCUT_STEPS = [
  '1. Scan koden med iPhonens kamera.',
  '2. Tryk »Tilføj genvej« på iPhonen, og tilføj den.',
  '3. Når iPhonen spørger om adresse og kode: Tryk »Kopiér adresse« og »Kopiér kode« på siden, og sæt ind.',
];
export const WIFI_ONLY = 'Genvejen virker kun på jeres eget Wi-Fi.';
export const SETUP_FAILED = 'Koden kunne ikke laves lige nu.';
export const CODE_ADMIN_ONLY = 'Uploadkoden vises kun for en Home Assistant-administrator.';
export const CODE_NOT_SET = 'Uploadkoden er ikke sat i PodVoice.';

const PATH_TITLE: Record<IphonePath, string> = {share: 'Fra iPhone', shortcut: 'Genvej til iPhone'};
const PATH_ROW: Record<IphonePath, string> = {share: 'Del via Home Assistant-appen', shortcut: 'Brug genvej via iPhone'};
const PATH_DETAIL: Record<IphonePath, string> = {
  share: 'Del opskriften direkte fra iPhonen.',
  shortcut: 'Genvejen virker uden Home Assistant-appen.',
};

type View = 'add' | 'iphone' | 'other' | 'history';
const DEPTH: Record<View, number> = {add: 0, iphone: 1, history: 1, other: 2};

const historyDate = new Intl.DateTimeFormat('da-DK', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Copenhagen',
});
const text17 = 'm-0 text-[17px] leading-6 text-pv-ink-2';
const meta = 'm-0 text-[15px] leading-5 text-pv-ink-3';

export const uploadCount = (count: number) => `${String(count)} ${count === 1 ? 'upload' : 'uploads'}`;

// The sheet's views, pushed as Skærm og enhed's are: the next comes in from the right while this one moves a third to
// the left and fades, on the navigation spring, and the sheet's height follows; back is the reverse. Reduced motion:
// a cross-fade.
const PAGE = {
  enter: (to: number) => ({x: to > 0 ? '110%' : '-30%', opacity: to > 0 ? 1 : 0}),
  shown: {x: 0, opacity: 1},
  leave: (to: number) => ({x: to > 0 ? '-30%' : '110%', opacity: to > 0 ? 0 : 1}),
};
const FADE = {enter: {opacity: 0}, shown: {opacity: 1}, leave: {opacity: 0}};

function Pages({view, to, children}: {view: View; to: number; children: ReactNode}) {
  const reduced = useReducedMotion() ?? false;
  const box = useRef<HTMLDivElement>(null);
  // Back can unmount the focused key. Return to the row that opened the page, keeping Escape inside the sheet
  // without focusing the link field (which would raise the iPad keyboard).
  const previous = useRef(view);
  useLayoutEffect(() => {
    const from = previous.current;
    previous.current = view;
    if (DEPTH[view] >= DEPTH[from]) return;
    box.current?.querySelector<HTMLElement>(`[data-page="${view}"] [data-opens="${from}"]`)
      ?.focus({preventScroll: true});
  }, [view]);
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

// ---- Tilføj ---------------------------------------------------------------------------------------------------------

function statusOf(state: ReturnType<typeof useRecipeAdd.getState>): {text: string; error: boolean} {
  if (state.notLink) return {text: NOT_LINK_TEXT, error: true};
  if (state.phase === 'sending' || state.phase === 'fetching') {
    return {text: state.slow ? SLOW_TEXT : state.phase === 'sending' ? SENDING_TEXT : FETCHING_TEXT, error: false};
  }
  const {outcome, title} = state;
  if (state.phase === 'result' && outcome) {
    if (outcome === 'saved') return {text: savedText(title ?? ''), error: false};
    if (outcome === 'duplicate') return {text: duplicateText(title ?? ''), error: false};
    return {text: OUTCOME_TEXT[outcome], error: true};
  }
  return {text: ADD_IDLE_TEXT, error: false};
}

function AddView({onIphone, onHistory, onOpen, uploads}: {onIphone: () => void; onHistory: () => void;
  onOpen: (() => void) | null; uploads: RecipeUploadsRead | undefined}) {
  const client = useQueryClient();
  const state = useRecipeAdd();
  const input = useRef<HTMLInputElement>(null);
  const {phase, outcome} = state;
  const working = phase === 'sending' || phase === 'fetching';
  const ended = phase === 'result' && (outcome === 'saved' || outcome === 'duplicate');
  const clears = phase === 'result' && outcome !== null && RETRY_CLEARS.has(outcome);
  const retry = clears || (phase === 'result' && outcome !== null && RETRY_PLAIN.has(outcome));
  const replace = state.notLink || (phase === 'result' && outcome !== null &&
    (CONTENT_REJECTIONS.has(outcome) || outcome === 'invalid'));
  const status = statusOf(state);
  // A page that is no recipe: the text is selected, so a new link pasted over it replaces it.
  useEffect(() => {
    if (phase === 'result' && outcome && CONTENT_REJECTIONS.has(outcome)) input.current?.select();
  }, [phase, outcome]);
  const count = uploads?.uploads?.length;
  return (
    <div className="flex flex-col gap-6">
      {ended ? (
        <div className="flex h-14 items-center justify-end gap-3" data-add-result="">
          <Button variant="sekundaer" size={56} onPress={closeAddSheet}>Færdig</Button>
          {/* The form the focus was in is gone: the focus moves to the result's own key (Escape still closes). */}
          <Button variant="primaer" size={56} autoFocus onPress={onOpen ?? (() => {
            void client.invalidateQueries({queryKey: recipesKeyAll});
          })}>{onOpen ? 'Åbn opskrift' : 'Opdatér katalog'}</Button>
        </div>
      ) : (
        <form noValidate className="flex items-center gap-pv-s2" aria-label="Tilføj opskrift fra et link" onSubmit={event => {
          event.preventDefault();
          if (replace) {
            setAddText('');
            input.current?.focus({preventScroll: true});
            return;
          }
          void submitAdd(client, {retry: clears});
        }}>
          <LinkField label="Opskriftens link" placeholder="https://…" value={state.text} onChange={setAddText}
            isReadOnly={working} inputRef={input} />
          <Button variant="primaer" size={56} type="submit" busy={working}
            isDisabled={!state.text.trim()} aria-busy={working}>
            {working ? 'Henter …' : replace ? 'Nyt link' : retry ? 'Prøv igen' : 'Tilføj'}
          </Button>
        </form>
      )}
      <p className={cx('m-0 flex min-h-11 items-start gap-pv-s2 text-[15px] leading-[22px]',
        status.error ? 'font-semibold text-pv-notice-error-ink' : ended ? 'font-semibold text-pv-ink'
          : 'text-pv-ink-2')} role="status" aria-live="polite" aria-atomic="true" data-add-status="">
        {ended ? <Glyph name="check" size={20} /> : null}
        <span className="min-w-0 wrap-anywhere">{status.text}
          {ended && !onOpen ? ' · Tryk på Opdatér katalog for at se opskriften.' : null}</span>
      </p>
      <div className="flex flex-col gap-pv-s2">
        <SheetRow icon="phone" name="Fra iPhone" detail={PATH_DETAIL[IPHONE_PATHS[0]]} onPress={onIphone}
          data-opens="iphone" />
        <SheetRow icon="clock" name="Uploadhistorik" onPress={onHistory} data-opens="history"
          detail={uploads?.failed ? 'Kunne ikke opdateres' : count === undefined ? '' : uploadCount(count)} />
      </div>
    </div>
  );
}

// ---- Fra iPhone -----------------------------------------------------------------------------------------------------

function Steps({steps}: {steps: readonly string[]}) {
  return (
    <ol className="m-0 flex list-none flex-col p-0">
      {steps.map(step => (
        <li key={step}><ListRow tone="line" className="py-3 leading-6">{step}</ListRow></li>
      ))}
    </ol>
  );
}

function ShareView({footer}: {footer: ReactNode}) {
  return (
    <div className="flex flex-col gap-4" data-iphone="share">
      <p className={text17}>{SHARE_LEAD}</p>
      <Steps steps={SHARE_STEPS} />
      <p className={meta}>{SHARE_AFTER}</p>
      {footer}
    </div>
  );
}

// The setup page as the iPhone's camera opens it: this Home Assistant's own address (the shortcut's, else the panel's)
// and the page's path with its token.
export function setupUrl(shortcut: RecipeShortcut, path: string) {
  const origin = shortcut.address ? new URL(shortcut.address).origin : location.origin;
  return origin + path;
}

/** A setup link asks for its successor `leadMs` before it expires (never sooner than `minMs` after it came). */
export const setupTiming = {leadMs: 60_000, minMs: 5_000};

// One live setup link while the view is open: asked for when it opens, and again before it expires, so the QR code on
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

function SetupCode({shortcut}: {shortcut: RecipeShortcut}) {
  const admin = shortcut.uploadCodeSet && shortcut.uploadCode !== null;
  const {link, retry} = useSetupLink(admin);
  if (!shortcut.uploadCodeSet) return <span className={meta}>{CODE_NOT_SET}</span>;
  if (!admin || (link && !link.ok && link.denied)) return <span className={meta}>{CODE_ADMIN_ONLY}</span>;
  if (link && !link.ok) {
    return (
      <span className="flex items-center gap-4">
        <span className={meta}>{SETUP_FAILED}</span>
        <Button variant="sekundaer" size={44} onPress={retry}>Prøv igen</Button>
      </span>
    );
  }
  if (!link) return <span className="block size-[200px]" aria-hidden="true" data-setup-pending="" />;
  return <QrCode value={setupUrl(shortcut, link.path)} size={200} aria-label="QR-kode til genvejen" />;
}

function ShortcutView({shortcut, footer}: {shortcut: RecipeShortcut | null; footer: ReactNode}) {
  if (!shortcut) return <div className="flex flex-col gap-4" data-iphone="shortcut">{footer}</div>;
  return (
    <div className="flex flex-col gap-4" data-iphone="shortcut">
      <p className={text17}>{SHORTCUT_LEAD}</p>
      <ol className="m-0 flex list-none flex-col p-0">
        <li className="flex flex-col gap-3 border-b border-pv-ink/8 py-3">
          <span className="text-[17px] leading-6">{SHORTCUT_STEPS[0]}</span>
          <SetupCode shortcut={shortcut} />
        </li>
        {SHORTCUT_STEPS.slice(1).map(step => (
          <li key={step}><ListRow tone="line" className="py-3 leading-6">{step}</ListRow></li>
        ))}
      </ol>
      {shortcut.external === false ? <p className={meta}>{WIFI_ONLY}</p> : null}
      {footer}
    </div>
  );
}

function PathView({path, shortcut, footer}: {path: IphonePath; shortcut: RecipeShortcut | null; footer: ReactNode}) {
  return path === 'share' ? <ShareView footer={footer} /> : <ShortcutView shortcut={shortcut} footer={footer} />;
}

// ---- Uploadhistorik -------------------------------------------------------------------------------------------------

/** A row's second line: its status and, when it did not save, the panel's own reason text. */
export function uploadLine(upload: RecipeUpload) {
  const label = UPLOAD_LABELS[upload.status ?? ''] ?? 'Ukendt status';
  const outcome = outcomeOf(upload.status, upload.reason);
  if (outcome && outcome !== 'saved' && outcome !== 'duplicate' && upload.reason) {
    return `${label} · ${OUTCOME_TEXT[outcome]}`;
  }
  const message = upload.message?.trim() ?? '';
  const same = !message || message.toLocaleLowerCase('da') === label.toLocaleLowerCase('da');
  return same ? label : `${label} · ${message}`;
}

function HistoryView({uploads, onRetry}: {uploads: RecipeUploadsRead | undefined; onRetry: () => void}) {
  const rows = uploads?.uploads ?? [];
  return (
    <div className="flex flex-col gap-4" data-history="">
      {rows.length ? (
        <SheetBody>
          <ul className="m-0 flex list-none flex-col p-0" aria-label="Seneste uploads">
            {rows.map(upload => {
              const at = upload.updatedAt ?? upload.receivedAt;
              return (
                <li key={upload.id}>
                  <ListRow tone="line" className="flex-col items-stretch gap-0.5 py-2.5">
                    <span className="flex min-w-0 items-baseline justify-between gap-4">
                      <span className="truncate text-[17px] leading-6 font-semibold text-pv-ink">
                        {upload.title || upload.url || 'Opskriftslink'}</span>
                      {typeof at === 'number' ? (
                        <time className="shrink-0 font-pv-mono text-[15px] text-pv-ink-3"
                          dateTime={new Date(at).toISOString()}>{historyDate.format(at)}</time>
                      ) : null}
                    </span>
                    <span className={meta}>{uploadLine(upload)}</span>
                  </ListRow>
                </li>
              );
            })}
          </ul>
        </SheetBody>
      ) : null}
      {uploads?.failed ? (
        <div className="flex items-center gap-4">
          <p className={meta}>{HISTORY_FAILED}</p>
          <Button variant="sekundaer" size={44} onPress={onRetry}>Prøv igen</Button>
        </div>
      ) : rows.length || !uploads ? null : <p className={text17}>{NO_UPLOADS}</p>}
    </div>
  );
}

// ---- The sheet ------------------------------------------------------------------------------------------------------

export function RecipeAddSheet({uploads, onRetryHistory, onOpen}: {
  uploads: RecipeUploadsRead | undefined;
  onRetryHistory: () => void;
  /** »Åbn opskrift« only once the matching recipe is present. */
  onOpen: (() => void) | null;
}) {
  const open = useRecipeAdd(state => state.open);
  const [view, setView] = useState<View>('add');
  const [to, setTo] = useState(1);
  // Every opening starts at the first view.
  const [was, setWas] = useState(open);
  if (was !== open) {
    setWas(open);
    if (open) setView('add');
  }
  const go = (next: View) => {
    setTo(DEPTH[next] > DEPTH[view] ? 1 : -1);
    setView(next);
  };
  const shortcut = uploads?.shortcut ?? null;
  const [first, second] = IPHONE_PATHS;
  // The second way stands behind the first view's last row (the Shortcut only once its facts are read).
  const otherRow = second === 'shortcut' && !shortcut ? null : (
    <SheetRow icon="chevron" name={PATH_ROW[second]} onPress={() => {
      go('other');
    }} data-opens="other"
      detail={second === 'shortcut' && shortcut?.outdated ? 'Ny version af genvejen' : PATH_DETAIL[second]} />
  );
  const title = view === 'add' ? 'Tilføj opskrift' : view === 'iphone' ? 'Fra iPhone'
    : view === 'history' ? 'Uploadhistorik' : second === 'shortcut' ? PATH_TITLE.shortcut : PATH_ROW.share;
  const back = view === 'add' ? null : (
    <Button variant="sekundaer" size={44} icon="back" autoFocus onPress={() => {
      go(view === 'other' ? 'iphone' : 'add');
    }}>Tilbage</Button>
  );
  return (
    <Sheet id="recipe-add" isOpen={open} onClose={closeAddSheet} title={title} placement="top"
      {...(back ? {back} : {})}>
      <Pages view={view} to={to}>
        {view === 'add' ? (
          <AddView uploads={uploads} onOpen={onOpen} onIphone={() => {
            go('iphone');
          }} onHistory={() => {
            go('history');
          }} />
        ) : view === 'iphone' ? <PathView path={first} shortcut={shortcut} footer={otherRow} />
          : view === 'other' ? <PathView path={second} shortcut={shortcut} footer={null} />
            : <HistoryView uploads={uploads} onRetry={onRetryHistory} />}
      </Pages>
    </Sheet>
  );
}
