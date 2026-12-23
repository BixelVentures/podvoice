// Opskrifter on HA (the canvas's A-Opskrifter, Opskrifter-Bog, A-Opskrift and Opskrift-TimerKoerer), composed from the
// kit (src/ui/Recipe.tsx): the PodVoice add-on's recipe catalog (lib/ha/recipes.ts) and the wall's cooking session
// (screens/recipe/session.ts). A recipe folds into one column while the voice panel is open.
// - Katalog: the »I gang« band (O4), a category segment with counts and five columns of photo cards.
//   Udforsk shows the same catalogue as a Cover Flow. Both views share the Katalog | Udforsk segment.
// - Opskrift: the hero (»Trin N af M · af <kilde>«, the facts, the portion stepper and the recipe's key), the
//   ingredients as check rows with »N af M fundet frem« (amounts follow the portions, O9) and »Sådan gør du« as
//   steps marked done by a tap (O3); a step that names a time starts a timer on the PodVoice timer bridge with one
//   tap and shows it running. Once the hero scrolls away, a sticky line keeps the step and »Nulstil«.
// - »Tilføj opskrift«: the + key at the toolbar's end (and the empty catalogue's key) opens the sheet (RecipeAdd.tsx);
//   the catalogue ends with its grid. A recipe just added, here or from an iPhone, carries »Ny« until it is opened.
// A tap on a step or an ingredient of a recipe not yet started starts it. Another recipe in progress is a fixed line
// with »Gå til«; this one then only reads until »Start denne i stedet«. Step, ticks and portions survive navigation
// and reloads (O5); »Afslut opskrift« and »Nulstil opskrift« end the session in the catalogue and on Hjem at once (O7).
import {AnimatePresence, motion, useIsPresent, useReducedMotion} from 'motion/react';
import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import type {ReactNode, RefObject} from 'react';
import {createPortal} from 'react-dom';
import {OUTCOME} from '../../lib/ha/outcome';
import {TRANSITION} from '../../lib/motion/tokens';
import {deleteRecipe, recipesKey, useRecipeUploads} from '../../lib/ha/recipes';
import type {Recipe} from '../../lib/ha/recipes';
import {useTimerCommands} from '../../lib/ha/timers';
import type {TimerAction} from '../../lib/ha/timers';
import type {Timer} from '../../screens/timer/model';
import {timerLeft} from '../../screens/timer/timer-model';
import {
  catalog, categoriesOf, factsLine, factsOf, groupsOf, minutesLabel, nextStep, phaseAt, portionLabel, portionsOf, progressOf,
  quantityOf, rankCategories, recipeCount, recipeId, scaledAmount, stepMinutes, timeOf, yieldOf,
} from '../../screens/recipe/model';
import {useRecipeSession} from '../../screens/recipe/session';
import {currentScreen, useNav} from '../nav';
import {useStickyFollow, useStickyHero} from '../sticky';
import {useScreenTitle} from '../titles';
import {talking, useWallTalk} from '../wall-talk';
import {useLink} from '../../lib/ha/transport';
import {Notice, wishNotice} from '../ui';
import {
  Button, Card, CheckRow, cx, CoverFlow, Dialog, NoticeSlot, PortionStepper, RecipeCard, RecipeHero, RecipeTextKey,
  ResumeBand, ResumeLine, SectionLabel, SectionTitle, Segment, Sheet, SheetBody, SheetChoice, StepRow, StepTimer,
  StickyLine, ViewSwitch,
} from '../../ui';
import type {CoverItem, StepState} from '../../ui';
import {RecipeAddSheet} from './RecipeAdd';
import {RecipePhoneSheet} from './RecipePhone';
import {followPhones} from './recipe-phone';
import {
  addTiming, clearAddNotice, closeAddSheet, findAdded, isFresh, markOpened, noteJournal, openAddSheet, revealDone,
  useRecipeAdd,
} from './recipe-add';
import {useBridgeTimers} from './timers-tile';
import {
  ALL_DONE, EMPTY_TEXT, ERROR_TEXT, LOADING_TEXT, RESET_TEXT, SEGMENT_CATEGORIES, imageOf, lower, standing,
  useRecipeCatalog,
} from './recipes-tile';
export * from './recipes-tile';

const NO_STEPS: readonly number[] = [];

// »Alle« among the categories, and the key that opens the rest.
const ALL = '*';
const MORE = '+';

function useOpenRecipe() {
  const push = useNav(state => state.push);
  const show = useRecipeSession(state => state.show);
  return (recipe: Recipe) => {
    markOpened(recipe);
    show(recipeId(recipe));
    push('recipe');
  };
}

// The categories: the ones the segment holds beside »Alle«, the rest under »Flere«, and the chosen one.
function useCategories(recipes: Recipe[]) {
  const category = useRecipeSession(state => state.category);
  const ranked = rankCategories(recipes);
  // A remembered category the catalogue no longer has shows everything.
  const shown = category !== null && ranked.some(item => item.name === category) ? category : null;
  const first = ranked.slice(0, SEGMENT_CATEGORIES).map(item => item.name);
  // A category chosen under »Flere« takes the segment's last place while it is chosen.
  const inSegment = shown === null || first.includes(shown) ? first : [...first.slice(0, -1), shown];
  const rest = ranked.filter(item => !inSegment.includes(item.name));
  return {ranked, shown, inSegment, rest};
}

function Categories({recipes}: {recipes: Recipe[]}) {
  const setCategory = useRecipeSession(state => state.setCategory);
  const [more, setMore] = useState(false);
  const {ranked, shown, inSegment, rest} = useCategories(recipes);
  if (ranked.length < 2) return <span />;
  // The chosen chip carries its count (»Alle (8)«, »Morgenmad (3)«; the owner, 6 Dec): no count field beside it.
  const chosen = shown ?? ALL;
  const counted = (id: string, label: string) => (id === chosen
    ? `${label} (${String(catalog(recipes, shown).length)})` : label);
  return (
    <>
      <Segment aria-label="Kategori" value={shown ?? ALL} onChange={value => {
        if (value === MORE) setMore(true);
        else setCategory(value === ALL ? null : value);
      }} options={[{id: ALL, label: counted(ALL, 'Alle')}, ...inSegment.map(name => ({id: name, label: counted(name, name)})),
        ...(rest.length ? [{id: MORE, label: 'Flere'}] : [])]} />
      <Sheet isOpen={more} onClose={() => {
        setMore(false);
      }} title="Flere kategorier">
        <SheetBody>
          <SheetChoice aria-label="Flere kategorier" value={shown} items={rest.map(item => ({id: item.name,
            name: item.name, detail: recipeCount(item.count), icon: 'recipe' as const}))} onChange={value => {
            setMore(false);
            setCategory(value);
          }} />
        </SheetBody>
      </Sheet>
    </>
  );
}

function Catalogue({recipes, active}: {recipes: Recipe[]; active: Recipe | null}) {
  const open = useOpenRecipe();
  const fresh = useRecipeAdd(state => state.fresh);
  const {shown} = useCategories(recipes);
  const rows = catalog(recipes, shown);
  if (!rows.length) return null;
  return (
    <ul className="m-0 grid list-none grid-cols-5 gap-4 p-0" aria-label={shown ?? 'Alle opskrifter'}>
      {rows.map((recipe, index) => {
        const current = recipe === active;
        return (
          <li key={recipeId(recipe)} className="min-w-0" data-recipe={recipeId(recipe)}>
            <RecipeCard title={recipe.title} meta={factsLine(factsOf(recipe))} image={imageOf(recipe)}
              publisher={recipe.publisher} active={current} eager={index < 10} data-opens="recipe"
              flight={recipeId(recipe)}
              badge={isFresh(fresh, recipe) ? 'Ny' : undefined}
              data-active={current ? 'true' : undefined} onPress={() => {
                open(recipe);
              }} />
          </li>
        );
      })}
    </ul>
  );
}

function Explore({recipes, active, steps}: {recipes: Recipe[]; active: Recipe | null; steps: readonly number[]}) {
  const cover = useRecipeSession(state => state.cover);
  const setCover = useRecipeSession(state => state.setCover);
  const fresh = useRecipeAdd(state => state.fresh);
  const open = useOpenRecipe();
  // The covers keep their identity between renders: a settle that chooses another cover re-renders none of them.
  const rows = useMemo(() => catalog(recipes, null), [recipes]);
  const items = useMemo<CoverItem[]>(() => rows.map(recipe => ({
    id: recipeId(recipe),
    title: recipe.title,
    kicker: categoriesOf(recipe)[0] ?? '',
    meta: factsLine(factsOf(recipe)),
    image: imageOf(recipe),
    badge: recipe === active ? `I gang · ${standing(recipe, steps).short}` : isFresh(fresh, recipe) ? 'Ny' : null,
  })), [rows, active, steps, fresh]);
  return (
    <CoverFlow aria-label="Udforsk opskrifter" items={items} index={Math.max(0, Math.min(rows.length - 1, cover))}
      onIndexChange={setCover} onOpen={item => {
        const recipe = rows.find(row => recipeId(row) === item.id);
        if (recipe) open(recipe);
      }} />
  );
}

// One view of Opskrifter while it comes or goes: in, it fades in after the fade's first half; out, it leaves the flow
// (absolute, where it stood) and fades out, so the page takes the new view's height at once and nothing is cut.
function ViewLayer({reduced, children}: {reduced: boolean; children: ReactNode}) {
  const present = useIsPresent();
  const fade = reduced ? TRANSITION.reduced : TRANSITION.fade;
  return (
    <motion.div className={cx('flex flex-col gap-5', !present && 'pointer-events-none absolute inset-x-0 top-0')}
      initial={{opacity: 0}} animate={{opacity: 1}} exit={{opacity: 0, transition: fade}}
      transition={reduced ? fade : {...fade, delay: VIEW_OVERLAP_S}}
      {...(present ? {} : {'aria-hidden': true, inert: true})}>
      {children}
    </motion.div>
  );
}
// The new view starts this far into the old one's fade (half the fade token).
const VIEW_OVERLAP_S = 0.08;

// The journal while Opskrifter is shown (every minute, and at once when an iPhone sends): its recipe gets »Ny«; and
// a confirmed import on this panel brings the card into view however the sheet was dismissed.
function useAddedRecipes(recipes: Recipe[], shown: string | null) {
  const client = useQueryClient();
  const {generation} = useLink();
  const uploads = useRecipeUploads(generation);
  const rows = uploads.data?.uploads;
  useEffect(() => {
    if (rows) noteJournal(client, rows);
  }, [rows, client]);
  useEffect(() => followPhones(client), [client]);
  const reveal = useRecipeAdd(state => state.reveal);
  const sheetOpen = useRecipeAdd(state => state.open);
  const visible = useNav(currentScreen) === 'recipes';
  const recipe = findAdded(recipes, reveal);
  const missing = recipe ? null : reveal;
  // The receipt can precede the updated catalogue. Catch up with bounded reads only, never repeat recipe_add.
  useEffect(() => {
    if (!missing || !visible) return;
    const timers = [1, 2, 4].map(delay => setTimeout(() => {
      void client.refetchQueries({queryKey: recipesKey(generation), type: 'active'}, {cancelRefetch: false});
    }, delay * addTiming.pollMs));
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [client, generation, missing, visible]);
  const mode = useRecipeSession(state => state.mode);
  const setCategory = useRecipeSession(state => state.setCategory);
  const setCover = useRecipeSession(state => state.setCover);
  useEffect(() => {
    if (!recipe || !visible) return;
    if (mode === 'udforsk') {
      setCover(catalog(recipes, null).indexOf(recipe));
      revealDone();
      return;
    }
    if (shown !== null && !catalog(recipes, shown).includes(recipe)) {
      setCategory(null);
      return;
    }
    if (sheetOpen) return;
    revealDone();
    document.querySelector(`#recipes-view [data-recipe="${CSS.escape(recipeId(recipe))}"]`)
      ?.scrollIntoView({block: 'center', behavior: 'smooth'});
  }, [recipes, recipe, shown, mode, setCategory, setCover, sheetOpen, visible]);
  return uploads;
}

export function RecipesScreen() {
  const {read, recipes, session, active} = useRecipeCatalog();
  const mode = useRecipeSession(state => state.mode);
  const setMode = useRecipeSession(state => state.setMode);
  const open = useOpenRecipe();
  const reduced = useReducedMotion() ?? false;
  const {shown} = useCategories(recipes);
  const uploads = useAddedRecipes(recipes, shown);
  const notice = useRecipeAdd(state => state.notice);
  const added = findAdded(recipes, useRecipeAdd(state => state.recipe));
  const addKey = (size: 44 | 56) => size === 44 ? (
    <Button variant="lys" size={44} icon="plus" aria-label="Tilføj opskrift" onPress={openAddSheet}
      data-opens="recipe-add" />
  ) : (
    <Button variant="primaer" size={56} onPress={openAddSheet} data-opens="recipe-add">Tilføj opskrift</Button>
  );
  const data = read.data;
  const exploring = mode === 'udforsk' && recipes.length > 0;
  const steps = session?.steps ?? NO_STEPS;
  const now = active ? standing(active, steps) : null;
  const resume = (size: 'band' | 'line') => active && now ? (
    <ResumeBand id="recipe-resume" data-opens="recipe" size={size} recipe={active.title} progress={now.short}
      phase={now.phase} image={imageOf(active)} aria-label={`Fortsæt ${active.title}, ${now.progress.label}`}
      onPress={() => {
        open(active);
      }} />
  ) : null;
  return (
    <section id="recipes-view" className={cx('flex flex-[1_0_auto] flex-col pb-2 font-pv text-pv-ink',
      exploring ? 'gap-3' : 'gap-5')} aria-label="Opskrifter">
      {recipes.length ? (
        // Both views keep the segment and the add key in place while the content on the left changes.
        <div className="flex h-[52px] items-center justify-between gap-4">
          <div className="flex min-w-0 flex-1 items-center">
            {exploring ? resume('line') : <Categories recipes={recipes} />}
          </div>
          <div className="relative flex shrink-0 items-center gap-4">
            <ViewSwitch value={exploring ? 'udforsk' : 'katalog'} onChange={setMode} />
            {addKey(44)}
          </div>
        </div>
      ) : null}
      {exploring ? null : resume('band')}
      <NoticeSlot compact notice={notice} onClose={clearAddNotice} />
      {data && !data.ok ? (
        <div className="flex items-center gap-4 text-[17px] text-pv-ink-2" role="status">
          <p className="m-0">{ERROR_TEXT}</p>
          <Button variant="sekundaer" size={44} onPress={() => {
            void read.refetch();
          }}>Prøv igen</Button>
        </div>
      ) : null}
      {!data && read.isPending ? <p className="m-0 text-[17px] text-pv-ink-3" role="status">{LOADING_TEXT}</p> : null}
      {data?.ok && !recipes.length ? (
        <div className="flex flex-col items-start gap-5">
          <p className="m-0 max-w-[36ch] text-[17px] leading-normal text-pv-ink-3">{EMPTY_TEXT}</p>
          {addKey(56)}
        </div>
      ) : null}
      {recipes.length ? (
        // Katalog ↔ Udforsk: a cross-fade in place, never a cut. The view that leaves steps out of the flow (over the
        // new one) and fades out on the fade token; the new one fades in 80 ms later, so the two overlap only half
        // way and never stand as a double image.
        <div className="relative">
          <AnimatePresence initial={false}>
            <ViewLayer key={exploring ? 'udforsk' : 'katalog'} reduced={reduced}>
              {exploring ? <Explore recipes={recipes} active={active} steps={steps} />
                : <Catalogue recipes={recipes} active={active} />}
            </ViewLayer>
          </AnimatePresence>
        </div>
      ) : null}
      <RecipeAddSheet uploads={uploads.data} onRetryHistory={() => {
        void uploads.refetch();
      }} onOpen={added ? () => {
        closeAddSheet();
        open(added);
      } : null} />
      <RecipePhoneSheet shortcut={uploads.data?.shortcut ?? null} />
    </section>
  );
}

// ---- One recipe -----------------------------------------------------------------------------------------------------

const isRunning = (timer: Timer) => timer.status === 'running' || timer.status === 'paused';

// The name a step's timer gets on the bridge: the step's phase, else the recipe and the step.
export function stepTimerName(recipe: Recipe, step: number) {
  return (phaseAt(recipe, step) ?? `${recipe.title}, trin ${String(step + 1)}`).slice(0, 120);
}

function useStepTimers(recipe: Recipe) {
  const {endpoint, read, timers, startWish} = useBridgeTimers();
  const send = useTimerCommands();
  const push = useNav(state => state.push);
  const status = read.data?.status;
  const epoch = status?.ok ? status.epoch : null;
  return {
    available: !!endpoint && !!epoch,
    // Said at the step whose key was tapped: under the last step nobody sees it.
    notice: (step: number) => {
      const request = startWish?.value as TimerAction | undefined;
      return request?.action === 'start' && request.name === stepTimerName(recipe, step) ? wishNotice(startWish) : '';
    },
    running: (step: number) =>
      timers.find(timer => isRunning(timer) && timer.name === stepTimerName(recipe, step)) ?? null,
    start: (step: number, minutes: number) => {
      if (endpoint && epoch) {
        send(endpoint.endpoint, epoch, {action: 'start', seconds: minutes * 60, name: stepTimerName(recipe, step)});
      }
    },
    open: () => {
      push('timers');
    },
  };
}

function Ingredients({recipe, factor, scaled, interactive, onTouch}: {recipe: Recipe; factor: number;
  scaled: boolean; interactive: boolean; onTouch: () => void}) {
  const id = recipeId(recipe);
  const ticked = useRecipeSession(state => (state.session?.id === id ? state.session.ingredients : null)) ?? [];
  const toggle = useRecipeSession(state => state.toggleIngredient);
  const groups = groupsOf(recipe);
  const total = groups.reduce((sum, group) => sum + group.lines.length, 0);
  return (
    <Card tone="kit" inset="none" className="flex flex-col gap-1.5 p-6" aria-labelledby="recipe-ingredients-title">
      <div className="flex items-baseline justify-between gap-3">
        <SectionTitle id="recipe-ingredients-title">Ingredienser</SectionTitle>
        <span className="text-[15px] text-pv-ink-3" role="status">
          {`${String(ticked.length)} af ${String(total)} fundet frem`}</span>
      </div>
      {groups.map((group, index) => (
        <div key={`${group.title}-${String(index)}`} className="flex flex-col" role="group"
          aria-label={groups.length > 1 ? group.title : 'Ingredienser'}>
          {groups.length > 1 ? <SectionLabel className="mt-2.5 mb-1">{group.title}</SectionLabel> : null}
          {group.lines.map((line, row) => {
            const key = `${String(index)}:${String(row)}`;
            const quantity = quantityOf(line);
            return (
              <CheckRow key={key} amount={quantity ? scaledAmount(quantity, factor) : null}
                text={quantity ? quantity.text : line} scaled={scaled} isSelected={ticked.includes(key)}
                isDisabled={!interactive} onChange={() => {
                  onTouch();
                  toggle(key);
                }} />
            );
          })}
        </div>
      ))}
    </Card>
  );
}

const DOUBLE_TAP_MS = 350;

function Steps({recipe, cooking, compact, interactive, onTouch, footer}: {
  recipe: Recipe; cooking: boolean; compact: boolean; interactive: boolean; onTouch: () => void; footer?: ReactNode;
}) {
  const id = recipeId(recipe);
  const done = useRecipeSession(state => (state.session?.id === id ? state.session.steps : null)) ?? [];
  const toggle = useRecipeSession(state => state.toggleStep);
  const timers = useStepTimers(recipe);
  const current = cooking ? nextStep(recipe, done) : -1;
  const large = !compact;
  // The next step's key often lands under the finger that pressed this one: a double tap is one step.
  const advanced = useRef(-Infinity);
  return (
    <Card tone="kit" inset="none" aria-labelledby="recipe-steps-title"
      className={cx('flex flex-col gap-2.5 py-6', compact ? 'px-[34px]' : 'px-6')}>
      <SectionTitle id="recipe-steps-title">Sådan gør du</SectionTitle>
      <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
        {recipe.steps.map((step, index) => {
          const state: StepState = done.includes(index) ? 'done' : index === current ? 'current' : 'todo';
          const minutes = stepMinutes(step);
          const live = timers.running(index);
          const left = live ? live.remaining : 0;
          return (
            <li key={index} data-step={index + 1} data-current={state === 'current' ? 'true' : undefined}
              data-done={state === 'done' ? 'true' : undefined}>
              <StepRow number={index + 1} heading={phaseAt(recipe, index)} text={step} state={state} compact={compact}
                isInteractive={interactive} onToggle={() => {
                  onTouch();
                  toggle(index);
                }}
                next={state === 'current' && large ? {label: recipe.steps.length - done.length === 1 ? 'Færdig'
                  : 'Næste trin', last: recipe.steps.length - done.length === 1, onPress: () => {
                  const now = performance.now();
                  if (now - advanced.current < DOUBLE_TAP_MS) return;
                  advanced.current = now;
                  toggle(index);
                }} : null}
                timer={minutes && timers.available && (state !== 'done' || live) ? (
                  <StepTimer duration={minutesLabel(minutes)} current={state === 'current'}
                    large={state === 'current' && large}
                    running={live ? {count: timerLeft(left), left: live.duration ? left / live.duration : 1} : null}
                    onStart={() => {
                      timers.start(index, minutes);
                    }} onOpen={timers.open} />
                ) : null} />
              <Notice text={timers.notice(index)} />
            </li>
          );
        })}
      </ol>
      {footer ? <div className="mt-1 flex border-t border-pv-ink/7 pt-3">{footer}</div> : null}
    </Card>
  );
}

// »Slet opskrift«'s outcomes on the page (the add-on's catalog is the truth; nothing is sent again by itself).
export const DELETE_FAILED_TEXT = 'Opskriften blev ikke slettet. Prøv igen.';
export const DELETE_TEXT = 'Den kan ikke gendannes.';
export const DELETE_UNKNOWN_TEXT = `${OUTCOME.unknown}. Se kataloget, før I prøver igen.`;

// Keep the full page and each compact list at their own position in the stack's single scroll area.
function useRecipePane(id: string | null) {
  const compact = useWallTalk(talking);
  const pane = useRecipeSession(state => state.pane);
  const select = useRecipeSession(state => state.setPane);
  useEffect(() => { if (!compact) select('steps'); }, [compact, select]);
  const root = useRef<HTMLElement>(null);
  const positions = useRef({id, wide: 0, steps: 0, ingredients: 0});
  const layout: 'wide' | 'steps' | 'ingredients' = compact ? pane : 'wide';
  useLayoutEffect(() => {
    const port = root.current?.closest<HTMLElement>('[data-screen="recipe"]');
    if (!port) return;
    if (positions.current.id !== id) positions.current = {id, wide: 0, steps: 0, ingredients: 0};
    port.scrollTop = positions.current[layout];
    const save = () => { positions.current[layout] = port.scrollTop; };
    port.addEventListener('scroll', save, {passive: true});
    return () => { port.removeEventListener('scroll', save); };
  }, [layout, id]);
  return {root, compact, pane, select, layout};
}

// The current step stands whole on the page: a recipe in progress opens at it, and a step that comes next scrolls
// calmly into place, only when it is not already there. A layout shown again (Chad came or went) keeps its own place,
// unless the recipe has moved on since. Under the sticky line (72 px), or beside Chad under its field.
const STICKY = 88;
const FOOT = 32;
function useCurrentStep(root: RefObject<HTMLElement | null>, id: string | null, current: number,
  layout: 'wide' | 'steps' | 'ingredients') {
  const reduced = useReducedMotion() ?? false;
  // The step each layout last stood at.
  const seen = useRef<{id: string | null; layout: string; at: Partial<Record<string, number>>} | null>(null);
  useLayoutEffect(() => {
    const last = seen.current;
    const at = last?.id === id ? last.at : {};
    const stays = last?.id === id && last.layout === layout;
    const before = at[layout];
    seen.current = {id, layout, at: {...at, [layout]: current}};
    if (current < 0 || before === current) return;
    const port = root.current?.closest<HTMLElement>('[data-screen="recipe"]');
    const step = port?.querySelector('li[data-current]')?.getBoundingClientRect();
    if (!port || !step?.height) return;
    const area = port.getBoundingClientRect();
    // The stage may be drawn scaled: client px to the page's own.
    const k = port.offsetHeight > 0 ? area.height / port.offsetHeight : 1;
    const top = (step.top - area.top) / k, bottom = (step.bottom - area.top) / k;
    const cover = layout !== 'wide' ? (port.querySelector<HTMLElement>('#recipe-hero')?.offsetHeight ?? 0) + 32 : STICKY;
    if (top >= cover && bottom <= port.clientHeight - FOOT) return;
    port.scrollTo({top: port.scrollTop + top - cover, behavior: !stays || reduced ? 'instant' : 'smooth'});
  }, [root, id, current, layout, reduced]);
}

export function RecipeScreen() {
  const {read, recipes, session, active} = useRecipeCatalog();
  const client = useQueryClient();
  const openId = useRecipeSession(state => state.open);
  const start = useRecipeSession(state => state.start);
  const finish = useRecipeSession(state => state.finish);
  const chosen = useRecipeSession(state => (openId ? state.portions[openId] : undefined));
  const setPortions = useRecipeSession(state => state.setPortions);
  const open = useOpenRecipe();
  const back = useNav(state => state.back);
  // The one question the page may ask: reset this recipe, end the other one to start this, or delete this one.
  const [asking, setAsking] = useState<'reset' | 'replace' | 'delete' | null>(null);
  const [deleting, setDeleting] = useState<{url: string; problem: string | null} | null>(null);
  const found = recipes.find(item => recipeId(item) === openId) ?? null;
  // The line belongs to the recipe page: never over another screen while this one stays mounted.
  const shown = useNav(currentScreen) === 'recipe';
  // A recipe just deleted leaves the catalog while its page goes back to Opskrifter: the page keeps drawing it until
  // it is out of sight, never »findes ikke« mid-way.
  const [last, setLast] = useState<Recipe | null>(found);
  if (found && found !== last) setLast(found);
  const recipe = found ?? (!shown && last && recipeId(last) === openId ? last : null);
  const {root, compact, pane, select, layout} = useRecipePane(recipe ? openId : null);
  useCurrentStep(root, recipe ? openId : null, recipe && session?.id === openId ? nextStep(recipe, session.steps) : -1,
    layout);
  const follow = useStickyFollow();
  const {heroRef, past, main} = useStickyHero();
  useScreenTitle('recipe', recipe?.title ?? null);
  if (!recipe) {
    return (
      <section id="recipe-view" className="flex flex-col items-start gap-4 font-pv" aria-label="Opskrift">
        <p className="m-0 text-[17px] text-pv-ink-3" role="status">
          {read.isPending ? LOADING_TEXT : 'Opskriften findes ikke i kataloget længere.'}</p>
        {read.isPending ? null : (
          <Button variant="sekundaer" size={44} onPress={() => {
            back();
          }}>Til kataloget</Button>
        )}
      </section>
    );
  }
  const id = recipeId(recipe);
  const cooking = session?.id === id;
  const other = !cooking && active ? active : null;
  const progress = progressOf(recipe, cooking ? session.steps : []);
  const allDone = cooking && progress.label === ALL_DONE;
  const portions = portionsOf(recipe);
  const count = portions ? (chosen ?? portions.base) : null;
  const factor = portions && count ? count / portions.base : 1;
  const label = cooking ? progress.label : `${String(recipe.steps.length)} trin`;
  // From »Start« on the count is the recipe's: locked, as quiet text with the time (»2–3 t hævning · 15 stk.«).
  const locked = portions && count ? portionLabel(count, portions.unit) : yieldOf(recipe);
  const time = timeOf(recipe);
  const facts = factsLine(cooking || !portions ? [locked, time] : [time]);
  // A recipe not started starts with its first tick; another one in progress keeps this one read-only.
  const interactive = !other;
  const touch = () => {
    if (!cooking) start(id);
  };
  const begin = () => {
    if (other) setAsking('replace');
    else start(id);
  };
  const startKey = (size: 44 | 56) => (
    <Button variant="primaer" size={size} icon="play" className={size === 56 ? 'w-full' : ''}
      onPress={begin}>Start opskrift</Button>
  );
  const finishKey = (size: 44 | 56) => (
    <Button variant="primaer" size={size} className={size === 56 ? 'w-full' : ''} onPress={() => {
      finish();
    }}>Afslut opskrift</Button>
  );
  const size = compact || cooking ? 44 : 56;
  const action = cooking ? (allDone ? finishKey(size) : null) : startKey(size);
  const reset = cooking ? (
    <RecipeTextKey id="recipe-reset" onPress={() => {
      setAsking('reset');
    }}>Nulstil opskrift</RecipeTextKey>
  ) : null;
  // Deleted (or already gone): back to Opskrifter, whose list no longer has it.
  const toCatalogue = () => {
    const nav = useNav.getState();
    nav.back();
    if (currentScreen(useNav.getState()) !== 'recipes') nav.push('recipes');
  };
  const remove = () => {
    const url = id;
    setDeleting({url, problem: null});
    void deleteRecipe(client, url).then(result => {
      if (result.ok || result.error === 'recipe_not_found') {
        setDeleting(null);
        if (useRecipeSession.getState().open === url) toCatalogue();
        if (!result.ok) void read.refetch();
        return;
      }
      setDeleting({url, problem: result.error === 'unknown' ? DELETE_UNKNOWN_TEXT : DELETE_FAILED_TEXT});
    });
  };
  const deleteProblem = deleting?.url === id ? deleting.problem : null;
  return (
    <section ref={root} id="recipe-view" className="flex flex-[1_0_auto] flex-col gap-4 pb-8 font-pv text-pv-ink"
      aria-labelledby="recipe-hero-title">
      {main && !compact ? createPortal(
        <motion.div style={follow} className="pointer-events-none absolute top-0 left-0 z-[3] w-full">
          <StickyLine isShown={past && shown} surface="recipe" dot="recipe" label={`${recipe.title}, opskriften`}
            className="pointer-events-auto" title={recipe.title}
            sub={cooking ? [progress.label, locked].filter(Boolean).join(' · ') : time ?? ''}
            primary={cooking ? (allDone ? finishKey(44) : null) : startKey(44)} />
        </motion.div>, main) : null}
      {other && session ? (
        <ResumeLine text={`${other.title} er i gang · ${lower(progressOf(other, session.steps).label)}`}
          action="Gå til" aria-label={`Gå til ${other.title}`} onPress={() => {
            open(other);
          }} />
      ) : null}
      <div ref={heroRef} className={compact ? 'sticky top-0 z-[6] -mt-4 bg-pv-bg pt-4' : undefined}>
        <RecipeHero id="recipe-hero" title={recipe.title} label={label} publisher={recipe.publisher}
          description={recipe.description} facts={compact && cooking ? locked ?? '' : facts}
          compact={compact ? {pane, select, ...progress, done: cooking ? session.steps : NO_STEPS} : null}
          cooking={cooking ? {...progress, done: session.steps} : null}
          image={imageOf(recipe)} flight={id} action={action}>
          {portions && count && !cooking ? (
            <PortionStepper value={count} unit={portions.unit} min={portions.min} max={portions.max}
              step={portions.step} onChange={value => {
                setPortions(id, value);
              }} />
          ) : null}
        </RecipeHero>
      </div>
      <div className={compact ? '' : 'grid grid-cols-[400px_minmax(0,1fr)] items-start gap-4'}>
        <div hidden={compact && pane !== 'ingredients'}>
          <Ingredients recipe={recipe} factor={factor} scaled={!!portions && count !== portions.base}
            interactive={interactive} onTouch={touch} />
        </div>
        <div hidden={compact && pane !== 'steps'}>
          {/* Another recipe's steps are new rows: they never stretch out of the last recipe's words. */}
          <Steps key={id} recipe={recipe} cooking={cooking} compact={compact} interactive={interactive}
            onTouch={touch} footer={reset} />
        </div>
      </div>
      {/* The very bottom of the page: a quiet key, and only through the kit's confirmation (never by a swipe). */}
      <div className="mt-4 flex flex-col items-center gap-2">
        <Notice text={deleteProblem ?? ''} />
        <RecipeTextKey id="recipe-delete" busy={deleting?.url === id && !deleting.problem} onPress={() => {
          setAsking('delete');
        }}>Slet opskrift</RecipeTextKey>
      </div>
      <Dialog isOpen={asking === 'reset'} title="Nulstil opskrift?" description={RESET_TEXT}
        cancelLabel="Fortsæt madlavning" confirmLabel="Nulstil" confirmVariant="fare" onCancel={() => {
          setAsking(null);
        }} onConfirm={() => {
          setAsking(null);
          finish();
        }} />
      <Dialog isOpen={asking === 'delete'} title={`Slet "${recipe.title}"?`} description={DELETE_TEXT}
        cancelLabel="Annuller" confirmLabel="Slet" confirmVariant="fare" onCancel={() => {
          setAsking(null);
        }} onConfirm={() => {
          setAsking(null);
          remove();
        }} />
      <Dialog isOpen={asking === 'replace' && !!other} title="Afslut den aktive opskrift?"
        description={other && session ? replaceText(other, progressOf(other, session.steps).label, recipe) : ''}
        cancelLabel="Behold" confirmLabel="Afslut og start" confirmVariant="fare" onCancel={() => {
          setAsking(null);
        }} onConfirm={() => {
          setAsking(null);
          finish();
          start(id);
        }} />
    </section>
  );
}

// »Burgerboller er i gang (trin 2 af 5). Den afsluttes, og dens afkrydsninger ryddes, før Kylling i karry starter.«
export const replaceText = (other: Recipe, where: string, next: Recipe) =>
  `${other.title} er i gang (${lower(where)}). Den afsluttes, og dens afkrydsninger ryddes, før ${next.title} starter.`;
