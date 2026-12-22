import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {commands} from '../../lib/ha/commands';
import {recipesState, uploadsState, UPLOADS_SAMPLE} from '../../lib/ha/fixtures/recipes';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {useRecipeSession} from '../../screens/recipe/session';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';
import {useWallTalk} from '../wall-talk';
import {DELETE_FAILED_TEXT, DELETE_UNKNOWN_TEXT, ERROR_TEXT} from './Recipes';

let fake: FakeHass;

function mount() {
  let own: FakeHass | null = null;
  own = createFakeHass({
    confirmMs: 30,
    onChange: hass => {
      if (!own || fake !== own) return;
      act(() => {
        transport.setHass(hass);
      });
    },
  });
  fake = own;
  transport.setPanel(FAKE_PANEL);
  transport.setHass(fake.hass);
  transport.resync();
  return render(
    <Providers>
      <Shell />
    </Providers>,
  );
}

const BURGER = 'https://meyers.dk/opskrifter/burgerboller';
const view = (id: string) => document.getElementById(id) ?? document.body;
const reads = () => fake.calls.filter(call => call.service === 'recipes_snapshot');
const tile = () => screen.findByRole('button', {name: /^Opskrifter.*8 opskrifter/});
const card = (name: RegExp) => within(view('recipes-view')).getByRole('button', {name});
const topbarTitle = () => document.getElementById('header-title')?.textContent;

async function openBurger(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await tile());
  await user.click(card(/^Burgerboller/));
  return view('recipe-view');
}

describe('Opskrifter on HA', () => {
  beforeEach(() => {
    useWallTalk.setState({phase: 'idle', failure: null});
    resetNav();
    commands.store.setState({wishes: {}});
    recipesState.mode = 'ready';
    recipesState.deleted = new Set();
    recipesState.deleteMode = 'ok';
    Object.assign(uploadsState, {mode: 'ready', uploads: UPLOADS_SAMPLE, admin: true, codeSet: true, outdated: false});
    localStorage.clear();
    useRecipeSession.setState({open: null, category: null, session: null, portions: {}, mode: 'katalog', cover: 0});
  });

  it('O1: the catalogue is read when the page starts and shows at once as photo cards with categories and the count',
    async () => {
      const user = userEvent.setup();
      mount();
      await user.click(await tile());
      const catalog = view('recipes-view');
      // The Home tile's read is the screen's: the first frame is the catalogue, never »Henter«.
      expect(within(catalog).queryByText(/Henter/)).toBeNull();
      expect(within(catalog).getByRole('radio', {name: 'Alle (8)'})).toBeTruthy();
      const cards = within(within(catalog).getByRole('list', {name: 'Alle opskrifter'})).getAllByRole('button');
      expect(cards).toHaveLength(8);
      // Title, the facts (the yield and ONE short time: the total, else the rise, else the baking) and the source as
      // the photo's badge; a field that says there is nothing (»Ingen hævetid«) is never a fact.
      expect(cards.map(item => item.getAttribute('aria-label'))).toEqual([
        'Burgerboller, 15 stk. · 2–3 t hævning, Meyers',
        'Chokoladegranola, 1 stort glas · 20–30 min bagetid, Martinys',
        'Hjemmelavede müslibarer, Ca. 15 stk. · 1 t i alt, Frederikke Wærens',
        'Koldhævede hytteostboller, 15 stk. · hæver natten over, Frederikke Wærens',
        'Kylling i karry, 4 pers. · 45 min i alt, Emma Olsen',
        'Pizzaboller med hytteost, 8–10 stk. · 35 min i alt, Frederikke Wærens',
        'Protein bagels med hytteost, 4 bagels · 25–30 min bagetid, Louises Madblog',
        'Scones med hytteost og blåbær, 9 stk. · 30 min i alt, Frederikke Wærens',
      ]);
      const filters = within(catalog).getByRole('radiogroup', {name: 'Kategori'});
      expect(within(filters).getAllByRole('radio').map(chip => chip.textContent)).toEqual([
        'Alle (8)', 'Brød og bagværk', 'Madpakker', 'Aftensmad', 'Morgenmad',
      ]);
      await user.click(within(filters).getByRole('radio', {name: 'Madpakker'}));
      expect(within(catalog).getAllByRole('listitem')).toHaveLength(3);
      expect(within(catalog).getByRole('radio', {name: 'Madpakker (3)'})).toBeTruthy();
      expect(reads()).toHaveLength(1);
      expect(topbarTitle()).toBe('Opskrifter');
    });

  it('Udforsk: the catalogue as a Cover Flow; a neighbour is chosen, the chosen cover opens, Katalog goes back',
    async () => {
      const user = userEvent.setup();
      mount();
      await user.click(await tile());
      const catalog = view('recipes-view');
      const views = within(within(catalog).getByRole('radiogroup', {name: 'Visning'}));
      expect(views.getByRole('radio', {name: 'Katalog', checked: true})).toBeTruthy();
      await user.click(views.getByRole('radio', {name: 'Udforsk', checked: false}));
      const flow = within(catalog).getByRole('group', {name: 'Udforsk opskrifter'});
      // No »X af Y« in Udforsk: the dots say where the flow stands.
      expect(within(catalog).queryByText(/^\d+ af \d+$/)).toBeNull();
      expect(useRecipeSession.getState().cover).toBe(0);
      expect(within(flow).getByText('Burgerboller')).toBeTruthy();
      expect(within(flow).getByText('Brød og bagværk')).toBeTruthy();
      // A neighbour is chosen (the flow moves), never opened.
      await user.click(within(flow).getByRole('button', {name: 'Vælg Chokoladegranola', hidden: true}));
      expect(useRecipeSession.getState().cover).toBe(1);
      expect(useNav.getState().stack.at(-1)?.screen).toBe('recipes');
      // Arrow keys move it too.
      await user.keyboard('{ArrowRight}');
      expect(useRecipeSession.getState().cover).toBe(2);
      await user.keyboard('{ArrowLeft}');
      await user.click(within(flow).getByRole('button', {name: 'Åbn Chokoladegranola'}));
      expect(useNav.getState().stack.at(-1)?.screen).toBe('recipe');
      expect(useRecipeSession.getState().open).toMatch(/granola/);
      act(() => {
        useNav.getState().back();
      });
      // The flow opens on the cover it stood on; Katalog brings the cards back.
      expect(within(flow).getByRole('button', {name: 'Åbn Chokoladegranola'})).toBeTruthy();
      expect(views.getByRole('radio', {name: 'Udforsk', checked: true})).toBeTruthy();
      await user.click(views.getByRole('radio', {name: 'Katalog', checked: false}));
      expect(views.getByRole('radio', {name: 'Katalog', checked: true})).toBeTruthy();
      expect(within(catalog).getByRole('list', {name: 'Alle opskrifter'})).toBeTruthy();
    });

  it('O3/O4/O5/O7: steps are marked by a tap, the »I gang« band and Hjem follow, a reload keeps it, Afslut ends it',
    async () => {
      const user = userEvent.setup();
      const first = mount();
      const page = await openBurger(user);
      // The recipe's own title in the topbar and the hero.
      expect(topbarTitle()).toBe('Burgerboller');
      expect(within(page).getByRole('heading', {level: 2, name: 'Burgerboller'})).toBeTruthy();
      // The hierarchy: the title, the source on the photo, the facts (the time; the yield is the stepper).
      expect(within(page).getByText('5 trin')).toBeTruthy();
      expect(within(page).getByText('Meyers')).toBeTruthy();
      expect(within(page).getByText('2–3 t hævning')).toBeTruthy();
      expect(within(page).getByRole('group', {name: 'Antal stk.'})).toBeTruthy();
      expect(within(page).getByRole('button', {name: '630 g hvedemel'})).toBeTruthy();
      expect(within(page).getByText('Æltning')).toBeTruthy();
      await user.click(within(page).getByRole('button', {name: 'Start opskrift'}));
      expect(within(page).getByText('Trin 1 af 5')).toBeTruthy();
      // Started, the count is locked: no stepper, only quiet text with the time.
      expect(within(page).queryByRole('group', {name: 'Antal stk.'})).toBeNull();
      expect(within(page).getByText('15 stk. · 2–3 t hævning')).toBeTruthy();
      expect(within(page).queryByRole('button', {name: 'Start opskrift'})).toBeNull();
      expect(page.querySelector('[data-step="1"]')?.getAttribute('data-current')).toBe('true');
      // The circle marks it done (✓, struck through); the next step becomes current.
      await user.click(within(page).getByRole('button', {name: 'Markér trin 1 færdigt'}));
      expect(within(page).getByText('Trin 2 af 5')).toBeTruthy();
      expect(within(page).getByRole('button', {name: 'Trin 1 er færdigt'}).getAttribute('aria-pressed')).toBe('true');
      expect(page.querySelector('li[data-step="2"]')?.getAttribute('data-current')).toBe('true');
      // A second tap brings it back; the words are the same press.
      await user.click(within(page).getByRole('button', {name: 'Trin 1 er færdigt'}));
      expect(within(page).getByText('Trin 1 af 5')).toBeTruthy();
      await user.click(within(page).getByRole('button', {name: /^Æltning Vælg én metode/}));
      expect(within(page).getByText('Trin 2 af 5')).toBeTruthy();
      await user.click(within(page).getByRole('button', {name: '630 g hvedemel'}));
      expect(within(page).getByText('1 af 10 fundet frem')).toBeTruthy();
      act(() => {
        useNav.getState().back();
      });
      const catalog = within(view('recipes-view'));
      const band = await catalog.findByRole('button', {name: /^Fortsæt Burgerboller, Trin 2 af 5/});
      expect(band.textContent).toContain('I gang · Hvile og hævning');
      expect(band.textContent).toContain('Fortsæt: Burgerboller · trin 2/5');
      expect(card(/^Burgerboller, i gang/)).toBeTruthy();
      act(() => {
        useNav.getState().home();
      });
      const widget = await screen.findByRole('button', {name: /^Opskrift, Burgerboller · Trin 2 af 5/});
      // The step bar is a thin bar on the »Trin 2 af 5« line, never between the tile and the title (owner, 30 Nov).
      const line = widget.querySelector('[data-widget-ctx]');
      expect(line?.textContent).toBe('Trin 2 af 5');
      expect(line?.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Trin 2 af 5');

      // A reload: the session comes back from this browser's storage (the store is rebuilt from it).
      first.unmount();
      resetNav();
      const stored = localStorage.getItem('podview.recipe-session.v2') ?? '';
      expect(JSON.parse(stored)).toMatchObject({state: {session: {steps: [0], ingredients: ['0:3']}}});
      useRecipeSession.setState({open: null, session: null}, false);
      localStorage.setItem('podview.recipe-session.v2', stored);
      await useRecipeSession.persist.rehydrate();
      mount();
      await user.click(await screen.findByRole('button', {name: /^Opskrift, Burgerboller · Trin 2 af 5/}));
      // From Hjem the recipe in progress stands on the catalogue: its »Tilbage« goes there, not to Hjem.
      expect(useNav.getState().stack.map(route => route.screen)).toEqual(['home', 'recipes', 'recipe']);
      const again = view('recipe-view');
      expect(within(again).getByRole('button', {name: 'Trin 1 er færdigt'}).getAttribute('aria-pressed'))
        .toBe('true');
      expect(within(again).getByRole('button', {name: '630 g hvedemel'}).getAttribute('aria-pressed')).toBe('true');

      // Every step done: »Afslut opskrift« ends it, in the catalogue and on Hjem.
      for (const step of [2, 3, 4, 5]) {
        await user.click(within(again).getByRole('button', {name: `Markér trin ${String(step)} færdigt`}));
      }
      expect(within(again).getByText('Alle trin er gjort')).toBeTruthy();
      await user.click(within(again).getByRole('button', {name: 'Afslut opskrift'}));
      expect(within(again).getByRole('button', {name: 'Start opskrift'})).toBeTruthy();
      act(() => {
        useNav.getState().home();
      });
      expect(await tile()).toBeTruthy();
    }, 20_000);

  it('the current step has one large key: »Næste trin«, on the last one »Færdig«; a double tap is one step', async () => {
    const user = userEvent.setup();
    mount();
    const page = await openBurger(user);
    const next = () => within(page).getByRole('button', {name: /^(Næste trin|Færdig)$/});
    const current = () => page.querySelector('li[data-current]');
    // Not started: »Start opskrift« is the page's one key.
    expect(within(page).queryByRole('button', {name: 'Næste trin'})).toBeNull();
    await user.click(within(page).getByRole('button', {name: 'Start opskrift'}));
    // The low field stands where the hero was, and the recipe still has its heading.
    expect(within(page).getByRole('heading', {level: 2, name: 'Burgerboller'}).className).toContain('sr-only');
    expect(page.querySelector('#recipe-hero img')).toBeNull();
    expect(current()?.contains(next())).toBe(true);
    let now = performance.now();
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      fireEvent.click(next());
      now += 150;
      fireEvent.click(next());
      expect(within(page).getByText('Trin 2 af 5')).toBeTruthy();
      for (const step of [3, 4, 5]) {
        expect(next().textContent).toBe('Næste trin');
        now += 1000;
        fireEvent.click(next());
        expect(current()?.getAttribute('data-step')).toBe(String(step));
      }
      expect(next().textContent).toBe('Færdig');
      now += 1000;
      fireEvent.click(next());
    } finally {
      clock.mockRestore();
    }
    expect(within(page).getByText('Alle trin er gjort')).toBeTruthy();
    expect(within(page).queryByRole('button', {name: /^(Næste trin|Færdig)$/})).toBeNull();
    expect(within(page).getByRole('button', {name: 'Afslut opskrift'})).toBeTruthy();
  });

  it('»Færdig« stands on the one step left, also when a later step was done first', async () => {
    const user = userEvent.setup();
    mount();
    const page = await openBurger(user);
    for (const step of [2, 3, 4, 5]) {
      await user.click(within(page).getByRole('button', {name: `Markér trin ${String(step)} færdigt`}));
    }
    expect(page.querySelector('li[data-current]')?.getAttribute('data-step')).toBe('1');
    await user.click(within(page).getByRole('button', {name: 'Færdig'}));
    expect(within(page).getByText('Alle trin er gjort')).toBeTruthy();
  });

  it('the current step scrolls into view calmly, and only when it is not already whole on the page', async () => {
    const user = userEvent.setup();
    mount();
    const page = await openBurger(user);
    const port = page.closest<HTMLElement>('[data-screen="recipe"]');
    if (!port) throw Error('no scroll area');
    const scrollTo = vi.fn();
    port.scrollTo = scrollTo as typeof port.scrollTo;
    vi.spyOn(port, 'clientHeight', 'get').mockReturnValue(700);
    // Step 1 stands at 200, every later one 300 further down.
    const rects = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const step = Number(this.matches('li[data-step]') ? this.getAttribute('data-step') : 0);
      return step ? new DOMRect(0, 200 + (step - 1) * 300, 600, 250) : new DOMRect(0, 0, 736, 700);
    });
    try {
      await user.click(within(page).getByRole('button', {name: 'Start opskrift'}));
      expect(scrollTo).not.toHaveBeenCalled();
      await user.click(within(page).getByRole('button', {name: 'Markér trin 1 færdigt'}));
      // 500–750 of 700: under the sticky line (88) it goes.
      expect(scrollTo).toHaveBeenCalledExactlyOnceWith({top: 500 - 88, behavior: 'smooth'});
      // Chad comes, the recipe moves on by voice, Chad goes: the page stands at the step it has come to, at once.
      act(() => { useWallTalk.setState({phase: 'listening'}); });
      act(() => { useRecipeSession.getState().toggleStep(1); });
      scrollTo.mockClear();
      act(() => { useWallTalk.setState({phase: 'idle'}); });
      expect(scrollTo).toHaveBeenCalledExactlyOnceWith({top: 800 - 88, behavior: 'instant'});
      // Nothing moved on: the page keeps the place it was left at.
      scrollTo.mockClear();
      act(() => { useWallTalk.setState({phase: 'listening'}); });
      act(() => { useWallTalk.setState({phase: 'idle'}); });
      expect(scrollTo).not.toHaveBeenCalled();
    } finally {
      rects.mockRestore();
    }
  });

  it('a tap on a step of a recipe not started starts it; »Nulstil opskrift« asks first, then ends it', async () => {
    const user = userEvent.setup();
    mount();
    const page = await openBurger(user);
    await user.click(within(page).getByRole('button', {name: 'Markér trin 1 færdigt'}));
    expect(useRecipeSession.getState().session?.id).toBe(BURGER);
    expect(within(page).getByText('Trin 2 af 5')).toBeTruthy();
    await user.click(within(page).getByRole('button', {name: 'Nulstil opskrift'}));
    const ask = await screen.findByRole('alertdialog', {name: 'Nulstil opskrift?'});
    await user.click(within(ask).getByRole('button', {name: 'Fortsæt madlavning'}));
    expect(useRecipeSession.getState().session?.id).toBe(BURGER);
    await user.click(within(page).getByRole('button', {name: 'Nulstil opskrift'}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Nulstil'}));
    expect(useRecipeSession.getState().session).toBeNull();
    expect(within(page).getByText('5 trin')).toBeTruthy();
    // Not started, there is nothing to reset.
    expect(within(page).queryByRole('button', {name: 'Nulstil opskrift'})).toBeNull();
  });

  it('O2/O9: the portions scale every amount, survive navigation, and go with Nulstil', async () => {
    const user = userEvent.setup();
    mount();
    const page = await openBurger(user);
    const portions = within(page).getByRole('group', {name: 'Antal stk.'});
    expect(within(portions).getByText('15')).toBeTruthy();
    await user.click(within(portions).getByRole('button', {name: 'Flere stk.'}));
    expect(within(portions).getByText('20')).toBeTruthy();
    expect(within(page).getByRole('button', {name: '840 g hvedemel'})).toBeTruthy();
    expect(within(page).getByRole('button', {name: '465 ml koldt vand'})).toBeTruthy();
    expect(within(page).getByRole('button', {name: '2½ æg'})).toBeTruthy();
    // An ingredient without an amount keeps its line.
    expect(within(page).getByRole('button', {name: 'Sesamfrø'})).toBeTruthy();
    for (let press = 0; press < 3; press++) {
      await user.click(within(portions).getByRole('button', {name: 'Færre stk.'}));
    }
    expect(within(portions).getByText('5')).toBeTruthy();
    expect(within(portions).getByRole('button', {name: 'Færre stk.'}).hasAttribute('disabled')).toBe(true);
    act(() => {
      useNav.getState().back();
    });
    await user.click(card(/^Burgerboller/));
    expect(within(view('recipe-view')).getByRole('button', {name: '210 g hvedemel'})).toBeTruthy();
    // Started and reset: the recipe's own yield again.
    await user.click(within(view('recipe-view')).getByRole('button', {name: 'Start opskrift'}));
    expect(within(view('recipe-view')).getByText('5 stk. · 2–3 t hævning')).toBeTruthy();
    await user.click(within(view('recipe-view')).getByRole('button', {name: 'Nulstil opskrift'}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Nulstil'}));
    expect(within(view('recipe-view')).getByRole('button', {name: '630 g hvedemel'})).toBeTruthy();
  });

  it('keeps recipe progress, portions, a single timer and the wide scroll position across a talk', async () => {
    const user = userEvent.setup();
    mount();
    const page = await openBurger(user);
    const scroll = page.closest<HTMLElement>('[data-screen="recipe"]');
    if (!scroll) throw Error('Missing recipe scroll area');
    const button = (name: string | RegExp) => within(page).getByRole('button', {name});
    const talk = (phase: 'listening' | 'thinking' | 'speaking' | 'idle') => {
      act(() => { useWallTalk.setState({phase}); });
    };
    talk('listening');
    await user.click(button('Flere stk.'));
    await user.click(button('Start opskrift'));
    await user.click(button('Markér trin 1 færdigt'));
    talk('idle');
    await user.click(button('Start timer på 30 min'));
    const timer = await within(page).findByRole('button', {name: /^Timer kører/});
    scroll.scrollTop = 216;
    fireEvent.scroll(scroll);
    talk('thinking');
    expect(within(page).getByRole('radio', {name: 'Trin', checked: true})).toBeTruthy();
    expect(within(page).getByText('Trin 2 af 5')).toBeTruthy();
    expect(within(page).getByText('20 stk.')).toBeTruthy();
    expect(within(page).queryByRole('heading', {name: 'Ingredienser'})).toBeNull();
    expect(button(/^Timer kører/)).toBe(timer);
    await user.click(within(page).getByRole('radio', {name: 'Ingredienser'}));
    talk('speaking');
    expect(within(page).queryByRole('heading', {name: 'Sådan gør du'})).toBeNull();
    await user.click(button('840 g hvedemel'));
    talk('idle');
    expect(scroll.scrollTop).toBe(216);
    expect(button('840 g hvedemel').getAttribute('aria-pressed')).toBe('true');
    expect(button(/^Timer kører/)).toBe(timer);
    expect(page.querySelector('[data-current]')?.getAttribute('data-step')).toBe('2');
    expect(fake.calls.filter(call => call.service === 'timer_command_v2')).toHaveLength(1);
  });

  it('a step of two hours counts in hours and minutes, not in 120 minutes', async () => {
    const user = userEvent.setup();
    mount();
    const page = await openBurger(user);
    await user.click(within(page).getByRole('button', {name: 'Start timer på 2 t'}));
    expect(await within(page).findByRole('button', {name: /^Timer kører · (2 t|1 t 59 min)$/})).toBeTruthy();
  });

  it('O3: a step that names a time starts a timer on the bridge with one tap and shows it running', async () => {
    const user = userEvent.setup();
    mount();
    const page = await openBurger(user);
    await user.click(within(page).getByRole('button', {name: 'Markér trin 1 færdigt'}));
    // The current step's key is »Start timer · 30 min« (the step says 30–60 min.).
    const key = await within(page).findByRole('button', {name: 'Start timer på 30 min'});
    expect(key.textContent).toBe('Start timer · 30 min');
    await user.click(key);
    await waitFor(() => {
      expect(fake.calls.filter(call => call.service === 'timer_command_v2')).toHaveLength(1);
    });
    expect(fake.calls.find(call => call.service === 'timer_command_v2')?.data).toMatchObject({
      action: 'start', seconds: 1800, name: 'Hvile og hævning', endpoint: 'kokken'});
    expect(await within(page).findByRole('button', {name: /^Timer kører · (30:00|29:59)$/})).toBeTruthy();
    // The topbar shows the same timer.
    expect(screen.getByRole('button', {name: /^Timer (30:00|29:59), Hvile og hævning$/})).toBeTruthy();
    // A tap on the running chip opens Timer.
    await user.click(within(page).getByRole('button', {name: /^Timer kører/}));
    expect(useNav.getState().stack.at(-1)?.screen).toBe('timers');
  });

  it('a step timer that did not start says so at the step that was tapped, not under the whole list', async () => {
    const user = userEvent.setup();
    mount();
    fake.handle('podvoice.timer_command_v2', () => ({response: {ok: false, error: 'too_many_timers'}}));
    const page = await openBurger(user);
    await user.click(await within(page).findByRole('button', {name: 'Start timer på 30 min'}));
    const said = await within(page).findByText(/for mange timere/);
    expect(said.closest('li')?.getAttribute('data-step')).toBe('2');
    expect(within(page).getAllByText(/for mange timere/)).toHaveLength(1);
  });

  it('another recipe in progress is a line with »Gå til«; its »Start« asks to end the active one first', async () => {
    const user = userEvent.setup();
    mount();
    const page = await openBurger(user);
    await user.click(within(page).getByRole('button', {name: 'Start opskrift'}));
    act(() => {
      useNav.getState().back();
    });
    await user.click(card(/^Chokoladegranola/));
    expect(within(page).getByText('Burgerboller er i gang · trin 1 af 5')).toBeTruthy();
    // Its steps only read: a tap starts nothing and replaces nothing.
    expect(within(page).queryByRole('button', {name: /^Markér trin/})).toBeNull();
    expect(useRecipeSession.getState().session?.id).toBe(BURGER);
    await user.click(within(page).getByRole('button', {name: 'Gå til Burgerboller'}));
    expect(within(page).getByRole('heading', {level: 2, name: 'Burgerboller'})).toBeTruthy();
    act(() => {
      useNav.getState().back();
    });
    await user.click(card(/^Chokoladegranola/));
    await user.click(within(page).getByRole('button', {name: 'Start opskrift'}));
    const ask = await screen.findByRole('alertdialog', {name: 'Afslut den aktive opskrift?'});
    expect(ask.textContent).toContain('Burgerboller er i gang (trin 1 af 5)');
    await user.click(within(ask).getByRole('button', {name: 'Behold'}));
    expect(useRecipeSession.getState().session?.id).toBe(BURGER);
    await user.click(within(page).getByRole('button', {name: 'Start opskrift'}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Afslut og start'}));
    expect(useRecipeSession.getState().session?.id).toMatch(/granola/);
    expect(within(page).queryByText(/er i gang/)).toBeNull();
  });

  it('an unavailable add-on says so with a way forward; Prøv igen reads once more', async () => {
    recipesState.mode = 'unavailable';
    const user = userEvent.setup();
    mount();
    await waitFor(() => {
      expect(reads()).toHaveLength(1);
    });
    act(() => {
      useNav.getState().push('recipes');
    });
    const catalog = view('recipes-view');
    expect(await within(catalog).findByText(ERROR_TEXT)).toBeTruthy();
    recipesState.mode = 'ready';
    await user.click(within(catalog).getByRole('button', {name: 'Prøv igen'}));
    expect(await within(catalog).findByRole('radio', {name: 'Alle (8)'})).toBeTruthy();
  });

  it('»Slet opskrift«: a quiet key at the bottom, the kit\'s confirmation, then the recipe is gone and Opskrifter shows it',
    async () => {
      const user = userEvent.setup();
      mount();
      const page = await openBurger(user);
      // The last control on the page; nothing is sent before the confirmation, and »Annuller« sends nothing.
      const keys = within(page).getAllByRole('button');
      expect(keys.at(-1)?.textContent).toBe('Slet opskrift');
      await user.click(within(page).getByRole('button', {name: 'Slet opskrift'}));
      const ask = await screen.findByRole('alertdialog', {name: 'Slet "Burgerboller"?'});
      expect(within(ask).getByText('Den kan ikke gendannes.')).toBeTruthy();
      await user.click(within(ask).getByRole('button', {name: 'Annuller'}));
      expect(fake.calls.filter(call => call.service === 'recipe_delete')).toEqual([]);
      expect(useNav.getState().stack.at(-1)?.screen).toBe('recipe');
      await user.click(within(page).getByRole('button', {name: 'Slet opskrift'}));
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Slet'}));
      // One call, the recipe named by its link; then back to Opskrifter, whose list no longer has it.
      await waitFor(() => {
        expect(useNav.getState().stack.at(-1)?.screen).toBe('recipes');
      });
      expect(fake.calls.filter(call => call.service === 'recipe_delete').map(call => call.data)).toEqual([
        {url: BURGER},
      ]);
      const catalog = view('recipes-view');
      expect(within(catalog).queryByRole('button', {name: /^Burgerboller/})).toBeNull();
      expect(within(catalog).getByRole('radio', {name: 'Alle (7)'})).toBeTruthy();
      // The add-on's next read agrees.
      await waitFor(() => {
        expect(within(catalog).getAllByRole('button', {name: /, (Meyers|Martinys|Frederikke|Emma)/}).length)
          .toBeGreaterThan(0);
      });
      expect(within(catalog).queryByRole('button', {name: /^Burgerboller/})).toBeNull();
    });

  it('a delete the add-on refuses, or whose outcome is unknown, says so on the page and is never sent again',
    async () => {
      recipesState.deleteMode = 'unavailable';
      const user = userEvent.setup();
      mount();
      const page = await openBurger(user);
      await user.click(within(page).getByRole('button', {name: 'Slet opskrift'}));
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Slet'}));
      expect(await within(page).findByText(DELETE_FAILED_TEXT)).toBeTruthy();
      expect(useNav.getState().stack.at(-1)?.screen).toBe('recipe');
      recipesState.deleteMode = 'unknown';
      await user.click(within(page).getByRole('button', {name: 'Slet opskrift'}));
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Slet'}));
      expect(await within(page).findByText(DELETE_UNKNOWN_TEXT)).toBeTruthy();
      expect(fake.calls.filter(call => call.service === 'recipe_delete')).toHaveLength(2);
      expect(within(page).getByRole('heading', {name: 'Burgerboller'})).toBeTruthy();
    });
});
