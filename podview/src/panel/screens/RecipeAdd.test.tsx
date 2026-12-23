import {QueryClient} from '@tanstack/react-query';
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {existsSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {Providers} from '../../app/Providers';
import {installFaults} from '../../lib/diagnostics/faults';
import type {Hass} from '../../lib/ha/hass';
import {commands} from '../../lib/ha/commands';
import {
  addState, phoneEvent, phoneSaves, phonesState, RECIPES, recipesState, setupState, setupToken, UPLOAD_CODE,
  uploadsState, UPLOADS_SAMPLE,
} from '../../lib/ha/fixtures/recipes';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {useRecipeSession} from '../../screens/recipe/session';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';
import {HISTORY_FAILED, NO_UPLOADS, PHONE_DETAIL, PHONE_OUTDATED} from './RecipeAdd';
import {
  CODE_ADMIN_ONLY, CODE_NOT_SET, FOUND_TEXT, knownText, readyText, SCAN_TEXT, SCAN_WIFI_TEXT, SETUP_FAILED,
  setupTiming, USE_TEXT,
} from './RecipePhone';
import {
  ADD_IDLE_TEXT, addTiming, duplicateText, FETCHING_TEXT, NOT_LINK_TEXT, OUTCOME_TEXT, resetRecipeAdd, savedText,
  SENDING_TEXT, setAddText, SLOW_TEXT, submitAdd,
} from './recipe-add';
import {resetRecipePhone} from './recipe-phone';
import {EMPTY_TEXT} from './recipes-tile';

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

const view = (id: string) => document.getElementById(id) ?? document.body;
const adds = () => fake.calls.filter(call => call.service === 'recipe_add');
const sheet = () => screen.getByRole('dialog');
const status = () => document.querySelector('[data-add-status]')?.textContent;
const TIMING = {...addTiming};
const SETUP_TIMING = {...setupTiming};

async function openRecipes(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', {name: /^Opskrifter/}));
  return view('recipes-view');
}

async function openSheet(user: ReturnType<typeof userEvent.setup>) {
  const catalog = await openRecipes(user);
  await user.click(await within(catalog).findByRole('button', {name: 'Tilføj opskrift'}));
  return within(await screen.findByRole('dialog', {name: 'Tilføj opskrift'}));
}

async function paste(user: ReturnType<typeof userEvent.setup>, link: string) {
  const field = within(sheet()).getByRole('textbox', {name: 'Opskriftens link'});
  await user.clear(field);
  await user.click(field);
  await user.paste(link);
  await user.click(within(sheet()).getByRole('button', {name: /^(Tilføj|Prøv igen)$/}));
}

describe('Opskrifter: Tilføj opskrift', () => {
  beforeEach(() => {
    resetNav();
    resetRecipeAdd();
    resetRecipePhone();
    commands.store.setState({wishes: {}});
    Object.assign(addTiming, {slowMs: 300, pollMs: 40, pollForMs: 3000});
    Object.assign(recipesState, {mode: 'ready', deleted: new Set(), deleteMode: 'ok', added: []});
    Object.assign(uploadsState, {mode: 'ready', uploads: [...UPLOADS_SAMPLE], admin: true, codeSet: true,
      outdated: false});
    Object.assign(addState, {addon: 'up', slowMs: 150, pageBack: false, title: null, category: 'Aftensmad',
      external: true});
    Object.assign(setupState, {expiresIn: 600, fail: false, shared: true, minted: 0});
    phonesState.phones = [];
    localStorage.clear();
    useRecipeSession.setState({open: null, category: null, session: null, portions: {}, mode: 'katalog', cover: 0});
  });
  afterEach(() => {
    Object.assign(addTiming, TIMING);
    Object.assign(setupTiming, SETUP_TIMING);
  });

  it('reports one anonymous result per submission, including a rejection received through the journal', async () => {
    const client = new QueryClient();
    fake = createFakeHass();
    transport.setPanel(FAKE_PANEL);
    transport.setHass(fake.hass);
    const callWS = vi.fn<Hass['callWS']>().mockResolvedValue({stored: true});
    const sender = installFaults({
      source: {connected: () => true, current: () => ({...fake.hass, callWS})}, win: window,
      context: () => ({screen: 'home', bundle: '8fc4e44c4f47'}),
    });
    try {
      const submit = async (text: string) => {
        setAddText(text);
        await submitAdd(client);
      };
      await submit('not a link');
      await submit('https://x.dk/ikke-opskrift?secret=private');
      await submit('https://x.dk/private');
      await submit('https://x.dk/private');
      addState.addon = 'unknown';
      await submit('https://x.dk/unconfirmed');
      fake.handle('podvoice.recipe_add', () => ({response: {ok: true, id: 'hidden', status: 'received'}}));
      uploadsState.uploads = [{id: 'hidden', status: 'rejected', reason: 'not_recipe', title: 'Private'}];
      await submit('https://x.dk/rejected');
      addTiming.pollForMs = 0;
      await submit('https://x.dk/missing-receipt');
      sender.flush();
      expect(adds()).toHaveLength(6);
      const base = {screen: 'recipes', action: 'recipe_add', count: 1, max_ms: expect.any(Number) as unknown};
      expect(callWS.mock.calls[0]?.[0].rows).toEqual([
        {...base, code: 'rejected', stage: 'command_reply', cause: 'not_recipe'},
        {...base, code: 'ok'},
        {...base, action: 'recipe_duplicate', code: 'ok'},
        {...base, code: 'unknown', stage: 'command_reply', cause: 'unobserved'},
        {...base, code: 'rejected', stage: 'command_confirm', cause: 'not_recipe'},
        {...base, code: 'unknown', stage: 'command_confirm', cause: 'unobserved'},
      ]);
      expect(JSON.stringify(callWS.mock.calls)).not.toMatch(/x\.dk|secret|private|hidden/i);
    } finally {
      sender.dispose();
      client.clear();
    }
  });

  it('the + key sits in the toolbar in Katalog and Udforsk; nothing follows the grid', async () => {
    const user = userEvent.setup();
    mount();
    const catalog = await openRecipes(user);
    expect(within(catalog).getByRole('button', {name: 'Tilføj opskrift'})).toBeTruthy();
    // The bottom is clean: no uploads, no shortcut, no history under the cards.
    expect(within(catalog).queryByText(/Uploadhistorik|Genvej|Del → Home Assistant/)).toBeNull();
    const grid = within(catalog).getByRole('list', {name: 'Alle opskrifter'});
    expect(grid.parentElement?.nextElementSibling ?? null).toBeNull();
    await user.click(within(catalog).getByRole('radio', {name: 'Udforsk', checked: false}));
    expect(within(catalog).getByRole('radio', {name: 'Udforsk', checked: true})).toBeTruthy();
    expect(within(catalog).getByRole('button', {name: 'Tilføj opskrift'})).toBeTruthy();
  });

  it('no + key while the catalogue cannot be read; an empty catalogue offers the 56 key', async () => {
    recipesState.mode = 'unavailable';
    const user = userEvent.setup();
    mount();
    act(() => {
      useNav.getState().push('recipes');
    });
    const catalog = view('recipes-view');
    await within(catalog).findByRole('button', {name: 'Prøv igen'});
    expect(within(catalog).queryByRole('button', {name: 'Tilføj opskrift'})).toBeNull();
    recipesState.mode = 'empty';
    await user.click(within(catalog).getByRole('button', {name: 'Prøv igen'}));
    expect(await within(catalog).findByText(EMPTY_TEXT)).toBeTruthy();
    const keys = within(catalog).getAllByRole('button', {name: 'Tilføj opskrift'});
    expect(keys.length).toBeGreaterThan(0);
    const key = keys.at(-1);
    if (!key) throw new Error('no key');
    await user.click(key);
    expect(await screen.findByRole('dialog', {name: 'Tilføj opskrift'})).toBeTruthy();
  });

  it('a text without a link is never sent', async () => {
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    expect(status()).toBe(ADD_IDLE_TEXT);
    expect(add.getByRole('button', {name: 'Tilføj'}).hasAttribute('disabled')
      || add.getByRole('button', {name: 'Tilføj'}).getAttribute('aria-disabled') === 'true').toBe(true);
    await paste(user, 'kylling i karry');
    expect(status()).toBe(NOT_LINK_TEXT);
    expect(adds()).toEqual([]);
  });

  it('a new link is saved: one call, Gemt, Åbn opskrift opens it and »Ny« is gone after', async () => {
    addState.title = 'Æblekage';
    useRecipeSession.setState({category: 'Madpakker'});
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    await paste(user, 'Se her https://mormor.dk/aeblekage');
    await waitFor(() => {
      expect(status()).toBe(savedText('Æblekage'));
    });
    expect(adds().map(call => call.data)).toEqual([{url: 'Se her https://mormor.dk/aeblekage', retry: false}]);
    await user.click(add.getByRole('button', {name: 'Åbn opskrift'}));
    await waitFor(() => {
      expect(useNav.getState().stack.at(-1)?.screen).toBe('recipe');
    });
    expect(useRecipeSession.getState().open).toBe('https://mormor.dk/aeblekage');
    act(() => {
      useNav.getState().back();
    });
    const catalog = view('recipes-view');
    const card = await within(catalog).findByRole('button', {name: /^Æblekage/});
    expect(card.getAttribute('aria-label')).not.toMatch(/ny/);
  });

  it('Færdig closes the sheet, shows Alle with the new recipe marked »Ny«', async () => {
    addState.title = 'Æblekage';
    const user = userEvent.setup();
    mount();
    const catalog = await openRecipes(user);
    await user.click(within(within(catalog).getByRole('radiogroup', {name: 'Kategori'})).getByRole('radio',
      {name: 'Madpakker'}));
    await user.click(within(catalog).getByRole('button', {name: 'Tilføj opskrift'}));
    await screen.findByRole('dialog');
    await paste(user, 'https://mormor.dk/aeblekage');
    await waitFor(() => {
      expect(status()).toBe(savedText('Æblekage'));
    });
    await user.click(within(sheet()).getByRole('button', {name: 'Færdig'}));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(within(catalog).getByRole('radio', {name: /^Alle \(\d+\)$/}).getAttribute('aria-checked') ?? 'true').toBe('true');
    const card = await within(catalog).findByRole('button', {name: /^Æblekage/});
    expect(card.textContent).toContain('Ny');
  });

  it('shows a confirmed card behind the sheet and keeps it visible after dismissing without Færdig', async () => {
    useRecipeSession.setState({category: 'Madpakker'});
    addState.title = 'Jordbærgrød';
    const user = userEvent.setup();
    mount();
    await openSheet(user);
    await paste(user, 'https://mormor.dk/groed');
    await waitFor(() => {
      expect(status()).toBe(savedText('Jordbærgrød'));
      expect(useRecipeSession.getState().category).toBeNull();
    });
    await user.keyboard('{Escape}');
    const card = await within(view('recipes-view')).findByRole('button', {name: /^Jordbærgrød/});
    expect(card.textContent).toContain('Ny');
    expect(adds()).toHaveLength(1);
  });

  it('selects the new cover in Udforsk after Luk without opening or starting it', async () => {
    useRecipeSession.setState({mode: 'udforsk'});
    addState.title = 'Sommersalat';
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    await paste(user, 'https://mormor.dk/salat');
    await add.findByRole('button', {name: 'Åbn opskrift'});
    await user.click(add.getByRole('button', {name: 'Luk'}));
    const flow = await within(view('recipes-view')).findByRole('group', {name: 'Udforsk opskrifter'});
    const cover = await within(flow).findByRole('button', {name: 'Åbn Sommersalat'});
    expect(cover.textContent).toContain('Ny');
    expect(useRecipeSession.getState().open).toBeNull();
    expect(useRecipeSession.getState().session).toBeNull();
  });

  it('keeps a matching category and catches up a stale catalogue without submitting the link again', async () => {
    useRecipeSession.setState({category: 'Madpakker'});
    addState.category = 'Madpakker';
    addState.title = 'Pølsehorn';
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    let published = false;
    fake.handle('podvoice.recipes_snapshot', () => ({
      response: {ok: true, recipes: published ? [...RECIPES, ...recipesState.added] : RECIPES},
    }));
    await paste(user, 'https://mormor.dk/poelsehorn');
    await waitFor(() => {
      expect(status()).toContain('Gemt');
    });
    expect(add.queryByRole('button', {name: 'Åbn opskrift'})).toBeNull();
    published = true;
    await add.findByRole('button', {name: 'Åbn opskrift'});
    await user.click(add.getByRole('button', {name: 'Færdig'}));
    const card = await within(view('recipes-view')).findByRole('button', {name: /^Pølsehorn/});
    expect(card.textContent).toContain('Ny');
    expect(useRecipeSession.getState().category).toBe('Madpakker');
    expect(adds()).toHaveLength(1);
  });

  it('a slow import says Henter, then »Det tager lidt længere«, and the journal brings Gemt', async () => {
    addState.slowMs = 700;
    addState.title = 'Langsom suppe';
    const user = userEvent.setup();
    mount();
    await openSheet(user);
    await paste(user, 'https://mormor.dk/langsom');
    await waitFor(() => {
      expect([SENDING_TEXT, FETCHING_TEXT]).toContain(status());
    });
    await waitFor(() => {
      expect(status()).toBe(SLOW_TEXT);
    });
    await waitFor(() => {
      expect(status()).toBe(savedText('Langsom suppe'));
    }, {timeout: 3000});
    expect(adds()).toHaveLength(1);
    // The saved id in the journal re-read the catalogue: the recipe is in it.
    expect(within(view('recipes-view')).getByRole('button', {name: /^Langsom suppe/})).toBeTruthy();
  });

  it('closing while it fetches still brings the recipe in, marked »Ny«, with a notice', async () => {
    useRecipeSession.setState({category: 'Madpakker'});
    addState.slowMs = 300;
    addState.title = 'Lukket suppe';
    const user = userEvent.setup();
    mount();
    await openSheet(user);
    await paste(user, 'https://mormor.dk/langsom');
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const catalog = view('recipes-view');
    const card = await within(catalog).findByRole('button', {name: /^Lukket suppe/}, {timeout: 3000});
    expect(card.textContent).toContain('Ny');
    expect(await within(catalog).findByText(savedText('Lukket suppe'))).toBeTruthy();
    expect(adds()).toHaveLength(1);
  });

  it('a link already in the catalogue is a duplicate that opens the existing recipe', async () => {
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    await paste(user, 'https://meyers.dk/opskrifter/burgerboller/');
    await waitFor(() => {
      expect(status()).toBe(duplicateText('Burgerboller'));
    });
    await user.click(add.getByRole('button', {name: 'Åbn opskrift'}));
    await waitFor(() => {
      expect(useRecipeSession.getState().open).toBe('https://meyers.dk/opskrifter/burgerboller');
    });
  });

  it.each([
    ['https://x.dk/ikke-opskrift', 'not_recipe', false],
    ['https://x.dk/mangler', 'incomplete', false],
    ['https://x.dk/flere', 'ambiguous', false],
    ['https://x.dk/ulaeselig', 'unreadable', false],
    ['https://x.dk/usikker', 'unsafe_url', false],
    ['https://x.dk/afvist', 'blocked', true],
    ['https://x.dk/findes-ikke', 'not_found', true],
    ['https://x.dk/login', 'paywall', true],
    ['https://x.dk/nede', 'unavailable', true],
    ['https://x.dk/svarer-ikke', 'timeout', true],
  ] as const)('%s says its own text (%s); Prøv igen only where it can help', async (link, outcome, retry) => {
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    await paste(user, link);
    await waitFor(() => {
      expect(status()).toBe(OUTCOME_TEXT[outcome]);
    });
    expect(add.queryByRole('button', {name: 'Prøv igen'}) !== null).toBe(retry);
    expect(adds()).toHaveLength(1);
  });

  it('offers a fresh link instead of sending the same rejected link again', async () => {
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    await paste(user, 'https://x.dk/ikke-opskrift');
    await user.click(await add.findByRole('button', {name: 'Nyt link'}));
    expect(adds()).toHaveLength(1);
    const input = add.getByRole('textbox', {name: 'Opskriftens link'});
    expect((input as HTMLInputElement).value).toBe('');
    expect(document.activeElement).toBe(input);
    await paste(user, 'https://x.dk/kage');
    await add.findByRole('button', {name: 'Åbn opskrift'});
    expect(adds()).toHaveLength(2);
  });

  it('a reply that never arrives gives a way out without another submission', async () => {
    const user = userEvent.setup();
    mount();
    await openSheet(user);
    fake.handle('podvoice.recipe_add', () => new Promise<never>(() => undefined));
    Object.assign(addTiming, {sendMs: 60});
    await paste(user, 'https://x.dk/kage');
    await waitFor(() => { expect(status()).toBe(OUTCOME_TEXT.unknown); });
    expect(adds()).toHaveLength(1);
  });

  it('the add-on down says offline; an unknown answer says so; a bad link says invalid', async () => {
    addState.addon = 'down';
    const user = userEvent.setup();
    mount();
    await openSheet(user);
    await paste(user, 'https://x.dk/kage');
    await waitFor(() => {
      expect(status()).toBe(OUTCOME_TEXT.offline);
    });
    addState.addon = 'unknown';
    await user.click(within(sheet()).getByRole('button', {name: 'Prøv igen'}));
    await waitFor(() => {
      expect(status()).toBe(OUTCOME_TEXT.unknown);
    });
  });

  it('retry clears the page\'s refusal once (retry: true) for blocked, not_found and paywall only', async () => {
    const user = userEvent.setup();
    mount();
    await openSheet(user);
    await paste(user, 'https://x.dk/findes-ikke');
    await waitFor(() => {
      expect(status()).toBe(OUTCOME_TEXT.not_found);
    });
    addState.pageBack = true;
    addState.title = 'Fundet kage';
    await user.click(within(sheet()).getByRole('button', {name: 'Prøv igen'}));
    await waitFor(() => {
      expect(status()).toBe(savedText('Fundet kage'));
    });
    expect(adds().map(call => (call.data as {retry: boolean}).retry)).toEqual([false, true]);
    // A plain retry (the page could not be fetched) sends the link again as it is.
    await user.click(within(sheet()).getByRole('button', {name: 'Færdig'}));
    await user.click(within(view('recipes-view')).getByRole('button', {name: 'Tilføj opskrift'}));
    await screen.findByRole('dialog');
    await paste(user, 'https://x.dk/nede');
    await waitFor(() => {
      expect(status()).toBe(OUTCOME_TEXT.unavailable);
    });
    await user.click(within(sheet()).getByRole('button', {name: 'Prøv igen'}));
    await waitFor(() => {
      expect(adds()).toHaveLength(4);
    });
    expect((adds()[3]?.data as {retry: boolean}).retry).toBe(false);
  });

  it('a saved id from the phone in the journal re-reads the catalogue and marks it »Ny«', async () => {
    const user = userEvent.setup();
    mount();
    const catalog = await openRecipes(user);
    const reads = () => fake.calls.filter(call => call.service === 'recipes_snapshot').length;
    const before = reads();
    const url = 'https://mormor.dk/fra-telefonen';
    recipesState.added = [{title: 'Fra telefonen', categories: ['Aftensmad'], publisher: 'Mormor', portions: '4 pers.',
      totalTime: '20 min', groups: [{title: 'Ingredienser', lines: ['1 æg']}], steps: ['Kog det.'],
      source: {url, files: []}}];
    uploadsState.uploads = [{id: 'f'.repeat(64), url, title: 'Fra telefonen', status: 'saved', message: 'Gemt',
      receivedAt: Date.now(), updatedAt: Date.now()}, ...uploadsState.uploads];
    act(() => {
      transport.resync();
    });
    const card = await within(catalog).findByRole('button', {name: /^Fra telefonen/}, {timeout: 3000});
    expect(reads()).toBeGreaterThan(before);
    expect(card.textContent).toContain('Ny');
  });

  const says = (event: Record<string, unknown>) => {
    act(() => {
      phoneEvent(fake, event);
    });
  };
  async function openPhone(user: ReturnType<typeof userEvent.setup>) {
    const add = await openSheet(user);
    await user.click(add.getByRole('button', {name: 'Opsæt iPhone'}));
    return within(await screen.findByRole('dialog', {name: 'Opsæt iPhone'}));
  }
  const code = () => screen.findByRole('img', {name: 'QR-kode til genvejen'});

  it('the link comes first; »Opsæt iPhone« is a quiet row that gives way to a sheet of its own', async () => {
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    expect(add.getByRole('textbox', {name: 'Opskriftens link'})).toBeTruthy();
    expect(add.queryByRole('img', {name: 'QR-kode til genvejen'})).toBeNull();
    expect(setupState.minted).toBe(0);
    expect(add.getByRole('button', {name: 'Opsæt iPhone'}).textContent).toContain(PHONE_DETAIL);
    // Home Assistant's app is not a way of its own any more.
    expect(sheet().textContent).not.toContain('Home Assistant');
    await user.click(add.getByRole('button', {name: 'Opsæt iPhone'}));
    const phone = await screen.findByRole('dialog', {name: 'Opsæt iPhone'});
    // The QR code opens the setup page on this Home Assistant's own address, with the minted token.
    expect((await code()).getAttribute('data-qr')).toBe(`https://hjem.example.org/api/podvoice/g/${setupToken(1)}`);
    expect(within(phone).getByText(SCAN_TEXT)).toBeTruthy();
    expect(within(phone).queryByRole('textbox')).toBeNull();
    // The wall never shows the address or the upload code.
    expect(phone.textContent).not.toContain('hjem.example.org');
    expect(phone.textContent).not.toContain(UPLOAD_CODE);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', {name: 'Tilføj opskrift'})).toBeNull();
    });
  });

  it('before the shortcut is shared there is no »Opsæt iPhone«, and the rest of the sheet is as ever', async () => {
    setupState.shared = false;
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    await waitFor(() => {
      expect(add.getByRole('button', {name: /^Uploadhistorik/}).textContent).toContain('2 uploads');
    });
    expect(add.queryByRole('button', {name: 'Opsæt iPhone'})).toBeNull();
    expect(add.getByRole('textbox', {name: 'Opskriftens link'})).toBeTruthy();
  });

  it('answers the scan and the connected iPhone; »Ny iPhone« brings a new code', async () => {
    const user = userEvent.setup();
    mount();
    const phone = await openPhone(user);
    await code();
    says({event: 'scanned'});
    expect(await phone.findByText(FOUND_TEXT)).toBeTruthy();
    await user.click(phone.getByRole('button', {name: 'Vis koden'}));
    expect(await phone.findByText(SCAN_TEXT)).toBeTruthy();
    says({event: 'scanned'});
    says({event: 'connected', phones: ['Mors iPhone']});
    expect(await phone.findByText(readyText('Mors iPhone'))).toBeTruthy();
    expect(phone.getByText(USE_TEXT)).toBeTruthy();
    expect(phone.queryByRole('img', {name: 'QR-kode til genvejen'})).toBeNull();
    await user.click(phone.getByRole('button', {name: 'Ny iPhone'}));
    expect((await code()).getAttribute('data-qr')).toContain(setupToken(2));
    expect(phone.getByText(knownText(['Mors iPhone']))).toBeTruthy();
    says({event: 'connected', phones: ['Fars iPhone', 'Mors iPhone']});
    await user.click(await phone.findByRole('button', {name: 'Færdig'}));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('a recipe from an iPhone lands at once with »Ny« and a notice, with no sheet open', async () => {
    const user = userEvent.setup();
    mount();
    const catalog = await openRecipes(user);
    await within(catalog).findByRole('list', {name: 'Alle opskrifter'});
    await waitFor(() => {
      expect(fake.calls.some(call => call.service === 'recipe_uploads')).toBe(true);
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    says(phoneSaves('https://mormor.dk/aeblekage', 'Æblekage'));
    expect(await within(catalog).findByRole('button', {name: /^Æblekage, ny,/}, {timeout: 3000})).toBeTruthy();
    expect(await within(catalog).findByText(savedText('Æblekage'))).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a recipe an iPhone sent while Opskrifter was closed is »Ny« at the first look, without a notice', async () => {
    const user = userEvent.setup();
    phoneSaves('https://mormor.dk/taerte', 'Tærte');
    mount();
    const catalog = await openRecipes(user);
    expect(await within(catalog).findByRole('button', {name: /^Tærte, ny,/}, {timeout: 3000})).toBeTruthy();
    expect(within(catalog).queryByText(savedText('Tærte'))).toBeNull();
  });

  it('returns focus to Uploadhistorik so Escape still closes the sheet', async () => {
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    await user.click(add.getByRole('button', {name: 'Uploadhistorik'}));
    const subpage = within(await screen.findByRole('dialog', {name: 'Uploadhistorik'}));
    await user.click(subpage.getByRole('button', {name: 'Tilbage'}));
    const returned = within(await screen.findByRole('dialog', {name: 'Tilføj opskrift'}));
    expect(document.activeElement).toBe(returned.getByRole('button', {name: 'Uploadhistorik'}));
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('the QR code gets a new link before the old one expires, while the sheet stays open', async () => {
    Object.assign(setupState, {expiresIn: 0.3});
    Object.assign(setupTiming, {leadMs: 100, minMs: 50});
    const user = userEvent.setup();
    mount();
    await openPhone(user);
    const first = (await code()).getAttribute('data-qr');
    await waitFor(async () => {
      expect((await code()).getAttribute('data-qr')).not.toBe(first);
    }, {timeout: 2000});
    // The old code stays until its successor has come: never an empty spot.
    expect(document.querySelector('[data-setup-pending]')).toBeNull();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const minted = setupState.minted;
    await new Promise(resolve => setTimeout(resolve, 500));
    // Gone from view, no more links are asked for.
    expect(setupState.minted).toBe(minted);
  });

  it('at home only, the code says so; an outdated shortcut is named on the row', async () => {
    uploadsState.outdated = true;
    addState.external = false;
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    const row = add.getByRole('button', {name: 'Opsæt iPhone'});
    await waitFor(() => {
      expect(row.textContent).toContain(PHONE_OUTDATED);
    });
    await user.click(row);
    expect(await screen.findByText(SCAN_WIFI_TEXT)).toBeTruthy();
  });

  it('a link HA cannot make offers »Prøv igen«', async () => {
    setupState.fail = true;
    const user = userEvent.setup();
    mount();
    const phone = await openPhone(user);
    expect(await phone.findByText(SETUP_FAILED)).toBeTruthy();
    setupState.fail = false;
    await user.click(phone.getByRole('button', {name: 'Prøv igen'}));
    expect((await code()).getAttribute('data-qr')).toContain(setupToken(1));
  });

  it.each([
    ['not an administrator', () => {
      uploadsState.admin = false;
    }, CODE_ADMIN_ONLY],
    ['HA refuses the link', () => {
      fake.commands.set('podvoice/recipe_setup_link', () => {
        throw Object.assign(new Error('Unauthorized'), {code: 'unauthorized'});
      });
    }, CODE_ADMIN_ONLY],
    ['no upload code is set', () => {
      uploadsState.codeSet = false;
    }, CODE_NOT_SET],
  ])('%s: says so and shows no code', async (_, given, text) => {
    const user = userEvent.setup();
    mount();
    given();
    const phone = await openPhone(user);
    expect(await phone.findByText(text)).toBeTruthy();
    expect(phone.queryByRole('img', {name: 'QR-kode til genvejen'})).toBeNull();
    expect(setupState.minted).toBe(0);
  });

  it('Uploadhistorik lists the uploads with the panel\'s reason, and says when it cannot be read', async () => {
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    const row = add.getByRole('button', {name: /^Uploadhistorik/});
    expect(row.textContent).toContain('2 uploads');
    await user.click(row);
    const history = within(await screen.findByRole('dialog', {name: 'Uploadhistorik'}));
    const items = within(history.getByRole('list', {name: 'Seneste uploads'})).getAllByRole('listitem')
      .map(item => item.textContent);
    expect(items[0]).toContain('Boller med hytteost');
    expect(items[0]).toContain('Gemt');
    expect(items[1]).toContain('https://example.org/side-uden-opskrift');
    expect(items[1]).toContain('Afvist');
    uploadsState.mode = 'unavailable';
    act(() => {
      transport.resync();
    });
    expect(await history.findByText(HISTORY_FAILED)).toBeTruthy();
    uploadsState.mode = 'ready';
    uploadsState.uploads = [];
    await user.click(history.getByRole('button', {name: 'Prøv igen'}));
    expect(await history.findByText(NO_UPLOADS)).toBeTruthy();
  });

  it('copy: »jeres«, never du/din/dit, and no text under 15 px in the new files', () => {
    const files = ['RecipeAdd.tsx', 'RecipePhone.tsx', 'recipe-add.ts', 'recipes-tile.tsx'].map(name =>
      readFileSync(['src/panel/screens', 'podview/src/panel/screens'].map(dir => resolve(dir, name))
        .find(file => existsSync(file)) ?? name, 'utf8'));
    const strings = files.flatMap(source => source.match(/'[^'\n]*'|`[^`\n]*`/g) ?? [])
      .filter(text => /[æøåÆØÅ]|[A-Z][a-z]+ [a-z]/.test(text));
    for (const text of strings) expect(text).not.toMatch(/\b(du|din|dit|dine)\b/i);
    for (const source of files) {
      for (const [, px] of source.matchAll(/text-\[(\d+)px\]/g)) expect(Number(px)).toBeGreaterThanOrEqual(15);
      expect(source).not.toMatch(/text-(xs|sm)\b/);
    }
  });
});
