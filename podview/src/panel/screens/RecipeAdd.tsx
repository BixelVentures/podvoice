// Opskrifter's »Tilføj opskrift« (the + key in the page's toolbar, and the empty catalogue's key): a kit Sheet pinned
// to the top of the stage; it opens without focusing the field (the owner, 6 Dec: the sheet first, the keyboard
// only on a tap in the field) (placement top: the form row ends at y≈170 and the status line at ≈240, above any keyboard)
// with the link field and »Tilføj«, one status line, and two quiet rows: »Opsæt iPhone« gives way to a sheet of its own
// (RecipePhone.tsx; needed once per iPhone) and »Uploadhistorik« (the add-on's upload journal) pushes its view inside
// this one. The add itself is recipe-add.ts.
import {animate, AnimatePresence, motion, useReducedMotion} from 'motion/react';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import {TRANSITION} from '../../lib/motion/tokens';
import {recipesKeyAll} from '../../lib/ha/recipes';
import type {RecipeUpload, RecipeUploadsRead} from '../../lib/ha/recipes';
import {Button, cx, Glyph, LinkField, ListRow, SheetBody, SheetRow, Sheet} from '../../ui';
import {
  ADD_IDLE_TEXT, CONTENT_REJECTIONS, FETCHING_TEXT, NOT_LINK_TEXT, OUTCOME_TEXT, RETRY_CLEARS, RETRY_PLAIN,
  SENDING_TEXT, SLOW_TEXT, closeAddSheet, duplicateText, outcomeOf, savedText, setAddText, submitAdd, useRecipeAdd,
} from './recipe-add';
import {openPhoneSheet} from './recipe-phone';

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

export const PHONE_ROW = 'Opsæt iPhone';
export const PHONE_DETAIL = 'Del opskrifter direkte fra iPhonen.';
export const PHONE_OUTDATED = 'Ny version af genvejen';

type View = 'add' | 'history';
const DEPTH: Record<View, number> = {add: 0, history: 1};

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

function AddView({onHistory, onOpen, uploads}: {onHistory: () => void; onOpen: (() => void) | null;
  uploads: RecipeUploadsRead | undefined}) {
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
        {/* Only once the shortcut is shared (the add-on's recipe_shortcut_link): never a key that leads nowhere. */}
        {uploads?.shortcut?.link ? (
          <SheetRow icon="phone" name={PHONE_ROW} detail={uploads.shortcut.outdated ? PHONE_OUTDATED : PHONE_DETAIL}
            onPress={() => {
              closeAddSheet();
              openPhoneSheet();
            }} data-opens="recipe-phone" />
        ) : null}
        <SheetRow icon="clock" name="Uploadhistorik" onPress={onHistory} data-opens="history"
          detail={uploads?.failed ? 'Kunne ikke opdateres' : count === undefined ? '' : uploadCount(count)} />
      </div>
    </div>
  );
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
                        <time className="shrink-0 text-[15px] text-pv-ink-3"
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
  const title = view === 'add' ? 'Tilføj opskrift' : 'Uploadhistorik';
  const back = view === 'add' ? null : (
    <Button variant="sekundaer" size={44} icon="back" autoFocus onPress={() => {
      go('add');
    }}>Tilbage</Button>
  );
  return (
    <Sheet id="recipe-add" isOpen={open} onClose={closeAddSheet} title={title} placement="top"
      {...(back ? {back} : {})}>
      <Pages view={view} to={to}>
        {view === 'add' ? (
          <AddView uploads={uploads} onOpen={onOpen} onHistory={() => {
            go('history');
          }} />
        ) : <HistoryView uploads={uploads} onRetry={onRetryHistory} />}
      </Pages>
    </Sheet>
  );
}
