// Opskrifter on HA (the canvas's A-Opskrifter, Opskrifter-Bog, A-Opskrift and Opskrift-TimerKoerer), composed from the
// kit (src/ui/Recipe.tsx): the PodVoice add-on's recipe catalog (lib/ha/recipes.ts) and the wall's cooking session
// (screens/recipe/session.ts). Both pages take the full width (no player) and scroll as one page.
// - Katalog: the »I gang« band (O4), the categories as a segment with the count and »Udforsk«, and the photo cards
//   in five columns. Udforsk is the same catalogue as a Cover Flow (Katalog | Udforsk, »X af Y«).
// - Opskrift: the hero (»Trin N af M · af <kilde>«, the facts, the portion stepper and the recipe's key), the
//   ingredients as check rows with »N af M fundet frem« (amounts follow the portions, O9) and »Sådan gør du« as
//   steps marked done by a tap (O3); a step that names a time starts a timer on the PodVoice timer bridge with one
//   tap and shows it running. Once the hero scrolls away, a sticky line keeps the step and »Nulstil«.
// A tap on a step or an ingredient of a recipe not yet started starts it. Another recipe in progress is a fixed line
// with »Gå til«; this one then only reads until »Start denne i stedet«. Step, ticks and portions survive navigation
// and reloads (O5); »Afslut opskrift« and »Nulstil opskrift« end the session in the catalogue and on Hjem at once (O7).
import {AnimatePresence, motion, useReducedMotion} from 'motion/react';
import {useEffect, useMemo, useState} from 'react';
import type {ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {TRANSITION} from '../../lib/motion/tokens';
import {useRecipes} from '../../lib/ha/recipes';
import type {Recipe} from '../../lib/ha/recipes';
import {useTimerCommands} from '../../lib/ha/timers';
import {useLink} from '../../lib/ha/transport';
import type {Timer} from '../../screens/timer/model';
import {
  catalog, categoriesOf, factsLine, factsOf, groupsOf, minutesLabel, phaseAt, portionLabel, portionsOf, progressOf,
  quantityOf, rankCategories, recipeCount, recipeId, scaledAmount, stepMinutes, timeOf, yieldOf,
} from '../../screens/recipe/model';
import {useRecipeSession} from '../../screens/recipe/session';
import {currentScreen, useNav} from '../nav';
import {useStickyFollow, useStickyHero} from '../sticky';
import {useScreenTitle} from '../titles';
import {Notice, wishNotice} from '../ui';
import {
  Button, Card, CheckRow, cx, CoverFlow, Dialog, PortionStepper, RecipeCard, RecipeHero, RecipeTextKey, ResumeBand,
  ResumeLine, SectionLabel, SectionTitle, Segment, Sheet, SheetBody, SheetChoice, StepRow, StepTimer, StickyLine,
  ViewSwitch, Widget,
} from '../../ui';
import type {CoverItem, StepState} from '../../ui';
import {RecipeUploads} from './RecipeUploads';
import {useBridgeTimers} from './Timers';

export const LOADING_TEXT = 'Henter opskrifter …';
export const ERROR_TEXT = 'Opskrifterne kunne ikke hentes lige nu. PodVoice svarer ikke; prøv igen om lidt.';
export const EMPTY_TEXT = 'Ingen opskrifter endnu. Del en opskrift fra iPhone med genvejen »Opskrifter til PodView«.';
export const RESET_TEXT = 'Afkrydsninger og antal nulstilles.';
export const ALL_DONE = 'Alle trin er gjort';
// The categories that stand in the segment beside »Alle«; any others are under »Flere«.
const SEGMENT_CATEGORIES = 5;
// Katalog ↔ Udforsk: the new view starts fading in this far (s) into the old one's 160 ms fade (an 80 ms overlap).
const VIEW_OVERLAP_S = 0.08;

// The catalogue as the screens need it: the recipes, the one in progress and its progress. The session of a recipe
// the catalogue no longer has ends once the catalogue is read.
export function useRecipeCatalog() {
  const {generation} = useLink();
  const read = useRecipes(generation);
  const data = read.data;
  const recipes = useMemo(() => (data?.ok ? data.recipes : []), [data]);
  const session = useRecipeSession(state => state.session);
  const prune = useRecipeSession(state => state.prune);
  useEffect(() => {
    if (data?.ok) prune(new Set(data.recipes.map(recipeId)), Date.now());
  }, [data, prune]);
  const active = session ? (recipes.find(recipe => recipeId(recipe) === session.id) ?? null) : null;
  return {read, recipes, session, active};
}

const imageOf = (recipe: Recipe) => recipe.image ?? recipe.images?.[0];
const lower = (text: string) => text.charAt(0).toLocaleLowerCase('da-DK') + text.slice(1);

// The phase the step in progress belongs to (the last one starting at or before it).
function phaseOf(recipe: Recipe, step: number): string | null {
  for (let index = step; index >= 0; index--) {
    const phase = phaseAt(recipe, index);
    if (phase) return phase;
  }
  return null;
}

// Where a recipe in progress stands, short (»trin 2/5«, »alle trin er gjort«), and the phase of its step.
function standing(recipe: Recipe, steps: readonly number[]) {
  const progress = progressOf(recipe, steps);
  const allDone = progress.label === ALL_DONE;
  return {progress, short: allDone ? lower(ALL_DONE) : `trin ${String(progress.step)}/${String(progress.total)}`,
    phase: allDone ? null : phaseOf(recipe, progress.step - 1)};
}

// The Home tile: the recipe in progress with its step, else the catalogue's size; hidden while HA has no catalogue.
export function RecipesTile() {
  const {read, recipes, session, active} = useRecipeCatalog();
  const push = useNav(state => state.push);
  const show = useRecipeSession(state => state.show);
  if (!read.data?.ok && !read.isPending) return null;
  const progress = active && session ? progressOf(active, session.steps) : null;
  const categories = rankCategories(recipes).length;
  const empty = !!read.data?.ok && !recipes.length;
  return (
    <Widget
      id="home-recipes"
      kind="opskrift"
      state={active ? 'igang' : empty ? 'tom' : 'katalog'}
      opens={active ? 'recipe' : 'recipes'}
      tile="recipe"
      {...(active ? {label: 'Opskrift'} : {})}
      prim={active ? active.title : empty ? 'Ingen opskrifter' : read.data?.ok ? recipeCount(recipes.length) : ''}
      ctx={progress ? progress.label : empty ? 'Der er ingen opskrifter endnu.' : categories
        ? `${String(categories)} ${categories === 1 ? 'kategori' : 'kategorier'}` : ''}
      {...(progress ? {steps: {total: progress.total, current: progress.step}, description: progress.label} : {})}
      onPress={() => {
        if (active) {
          show(recipeId(active));
          openUnderCatalogue();
        } else push('recipes');
      }}
    />
  );
}

// The recipe in progress, opened from Hjem, stands on the catalogue: its »Tilbage« goes to the catalogue (with the
// recipe pinned at its top), and the catalogue's »Tilbage« to Hjem. One move, from Hjem to the recipe.
function openUnderCatalogue() {
  useNav.setState(state => ({stack: [state.stack[0] ?? {screen: 'home'}, {screen: 'recipes'}, {screen: 'recipe'}],
    direction: 1, previous: currentScreen(state), warm: null}));
}

const NO_STEPS: readonly number[] = [];

// »Alle« among the categories, and the key that opens the rest.
const ALL = '*';
const MORE = '+';

function useOpenRecipe() {
  const push = useNav(state => state.push);
  const show = useRecipeSession(state => state.show);
  return (recipe: Recipe) => {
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
  return (
    <>
      <Segment aria-label="Kategori" value={shown ?? ALL} onChange={value => {
        if (value === MORE) setMore(true);
        else setCategory(value === ALL ? null : value);
      }} options={[{id: ALL, label: 'Alle'}, ...inSegment.map(name => ({id: name, label: name})),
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
  const {shown} = useCategories(recipes);
  const rows = catalog(recipes, shown);
  if (!rows.length) return null;
  return (
    <ul className="m-0 grid list-none grid-cols-5 gap-4 p-0" aria-label={shown ?? 'Alle opskrifter'}>
      {rows.map((recipe, index) => {
        const current = recipe === active;
        return (
          <li key={recipeId(recipe)} className="min-w-0">
            <RecipeCard title={recipe.title} meta={factsLine(factsOf(recipe))} image={imageOf(recipe)}
              publisher={recipe.publisher} active={current} eager={index < 10} data-opens="recipe"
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
  const open = useOpenRecipe();
  // The covers keep their identity between renders: a settle that chooses another cover re-renders none of them.
  const rows = useMemo(() => catalog(recipes, null), [recipes]);
  const items = useMemo<CoverItem[]>(() => rows.map(recipe => ({
    id: recipeId(recipe),
    title: recipe.title,
    kicker: categoriesOf(recipe)[0] ?? '',
    meta: factsLine(factsOf(recipe)),
    image: imageOf(recipe),
    badge: recipe === active ? `I gang · ${standing(recipe, steps).short}` : null,
  })), [rows, active, steps]);
  return (
    <CoverFlow aria-label="Udforsk opskrifter" items={items} index={Math.max(0, Math.min(rows.length - 1, cover))}
      onIndexChange={setCover} onOpen={item => {
        const recipe = rows.find(row => recipeId(row) === item.id);
        if (recipe) open(recipe);
      }} />
  );
}

export function RecipesScreen() {
  const {read, recipes, session, active} = useRecipeCatalog();
  const mode = useRecipeSession(state => state.mode);
  const setMode = useRecipeSession(state => state.setMode);
  const open = useOpenRecipe();
  const reduced = useReducedMotion() ?? false;
  const {shown} = useCategories(recipes);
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
        // One header for both views: what it holds at the left changes with the view, the view key at the right
        // stands where it stands (Katalog slides in to its left).
        <div className="flex h-[52px] items-center justify-between gap-4">
          <div className="flex min-w-0 flex-1 items-center">
            {exploring ? resume('line') : <Categories recipes={recipes} />}
          </div>
          <div className="flex shrink-0 items-center gap-4">
            {exploring ? null : (
              <span className="text-base text-pv-ink-3">{recipeCount(catalog(recipes, shown).length)}</span>
            )}
            <ViewSwitch value={exploring ? 'udforsk' : 'katalog'} onChange={setMode} />
          </div>
        </div>
      ) : null}
      {exploring ? null : resume('band')}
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
        <p className="m-0 max-w-[36ch] text-[17px] leading-normal text-pv-ink-3">{EMPTY_TEXT}</p>
      ) : null}
      {recipes.length ? (
        // Katalog ↔ Udforsk (review-ui §16): a cross-fade, never a cut. The view that leaves steps out of the flow at
        // once (popLayout) and fades out where it stood over 160 ms; the new one takes its place and fades in from
        // 80 ms, so the two overlap for 80 ms and never stand half-visible as a double image for long.
        <div className="relative">
          <AnimatePresence initial={false} mode="popLayout">
            <motion.div key={exploring ? 'udforsk' : 'katalog'} className="flex flex-col gap-5"
              initial={{opacity: 0}} animate={{opacity: 1}}
              exit={{opacity: 0, transition: reduced ? TRANSITION.reduced : TRANSITION.fade}}
              transition={reduced ? TRANSITION.reduced : {...TRANSITION.fade, delay: VIEW_OVERLAP_S}}>
              {exploring ? <Explore recipes={recipes} active={active} steps={steps} />
                : <Catalogue recipes={recipes} active={active} />}
            </motion.div>
          </AnimatePresence>
        </div>
      ) : null}
      {exploring ? null : <RecipeUploads />}
    </section>
  );
}

// ---- One recipe -----------------------------------------------------------------------------------------------------

const isRunning = (timer: Timer) => timer.status === 'running' || timer.status === 'paused';
const clock = (seconds: number) => `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;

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
    notice: wishNotice(startWish),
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

function Steps({recipe, cooking, interactive, onTouch, footer}: {recipe: Recipe; cooking: boolean;
  interactive: boolean; onTouch: () => void; footer?: ReactNode}) {
  const id = recipeId(recipe);
  const done = useRecipeSession(state => (state.session?.id === id ? state.session.steps : null)) ?? [];
  const toggle = useRecipeSession(state => state.toggleStep);
  const timers = useStepTimers(recipe);
  const current = cooking ? recipe.steps.findIndex((_, index) => !done.includes(index)) : -1;
  return (
    <Card tone="kit" inset="none" className="flex flex-col gap-2.5 p-6" aria-labelledby="recipe-steps-title">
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
              <StepRow number={index + 1} heading={phaseAt(recipe, index)} text={step} state={state}
                isInteractive={interactive} onToggle={() => {
                  onTouch();
                  toggle(index);
                }}
                timer={minutes && timers.available && (state !== 'done' || live) ? (
                  <StepTimer duration={minutesLabel(minutes)} current={state === 'current'}
                    running={live ? {count: clock(left), left: live.duration ? left / live.duration : 1} : null}
                    onStart={() => {
                      timers.start(index, minutes);
                    }} onOpen={timers.open} />
                ) : null} />
            </li>
          );
        })}
      </ol>
      <Notice text={timers.notice} />
      {footer ? <div className="mt-1 flex border-t border-pv-ink/7 pt-3">{footer}</div> : null}
    </Card>
  );
}

export function RecipeScreen() {
  const {read, recipes, session, active} = useRecipeCatalog();
  const openId = useRecipeSession(state => state.open);
  const start = useRecipeSession(state => state.start);
  const finish = useRecipeSession(state => state.finish);
  const chosen = useRecipeSession(state => (openId ? state.portions[openId] : undefined));
  const setPortions = useRecipeSession(state => state.setPortions);
  const open = useOpenRecipe();
  const back = useNav(state => state.back);
  // The one question the page may ask: reset this recipe, or end the other one to start this.
  const [asking, setAsking] = useState<'reset' | 'replace' | null>(null);
  const recipe = recipes.find(item => recipeId(item) === openId) ?? null;
  const follow = useStickyFollow();
  const {heroRef, past, main} = useStickyHero();
  // The line belongs to the recipe page: never over another screen while this one stays mounted.
  const shown = useNav(currentScreen) === 'recipe';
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
  const action = cooking ? (allDone ? finishKey(56) : null) : startKey(56);
  const reset = cooking ? (
    <RecipeTextKey id="recipe-reset" onPress={() => {
      setAsking('reset');
    }}>Nulstil opskrift</RecipeTextKey>
  ) : null;
  return (
    <section id="recipe-view" className="flex flex-[1_0_auto] flex-col gap-4 pb-8 font-pv text-pv-ink"
      aria-labelledby="recipe-hero-title">
      {main ? createPortal(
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
      <div ref={heroRef}>
        <RecipeHero id="recipe-hero" title={recipe.title} label={label} publisher={recipe.publisher}
          description={recipe.description} facts={facts} image={imageOf(recipe)} action={action}>
          {portions && count && !cooking ? (
            <PortionStepper value={count} unit={portions.unit} min={portions.min} max={portions.max}
              step={portions.step} onChange={value => {
                setPortions(id, value);
              }} />
          ) : null}
        </RecipeHero>
      </div>
      <div className="grid grid-cols-[400px_minmax(0,1fr)] items-start gap-4">
        <Ingredients recipe={recipe} factor={factor} scaled={!!portions && count !== portions.base}
          interactive={interactive} onTouch={touch} />
        <Steps recipe={recipe} cooking={cooking} interactive={interactive} onTouch={touch} footer={reset} />
      </div>
      <Dialog isOpen={asking === 'reset'} title="Nulstil opskrift?" description={RESET_TEXT}
        cancelLabel="Fortsæt madlavning" confirmLabel="Nulstil" confirmVariant="fare" onCancel={() => {
          setAsking(null);
        }} onConfirm={() => {
          setAsking(null);
          finish();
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
