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
  addState, RECIPES, recipesState, setupState, setupToken, UPLOAD_CODE, uploadsState, UPLOADS_SAMPLE,
} from '../../lib/ha/fixtures/recipes';
import {createFakeHass, FAKE_PANEL} from '../../lib/ha/ha-fixture';
import type {FakeHass} from '../../lib/ha/ha-fixture';
import {transport} from '../../lib/ha/transport';
import {useRecipeSession} from '../../screens/recipe/session';
import {resetNav, useNav} from '../nav';
import {Shell} from '../Shell';
import {
  CODE_ADMIN_ONLY, CODE_NOT_SET, HISTORY_FAILED, IPHONE_PATHS, NO_UPLOADS, SETUP_FAILED, SHARE_AFTER, SHARE_LEAD,
  SHARE_STEPS, SHORTCUT_LEAD, SHORTCUT_STEPS, setupTiming, WIFI_ONLY,
} from './RecipeAdd';
import {
  ADD_IDLE_TEXT, addTiming, duplicateText, FETCHING_TEXT, NOT_LINK_TEXT, OUTCOME_TEXT, resetRecipeAdd, savedText,
  SENDING_TEXT, setAddText, SLOW_TEXT, submitAdd,
} from './recipe-add';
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
    commands.store.setState({wishes: {}});
    Object.assign(addTiming, {slowMs: 300, pollMs: 40, pollForMs: 3000});
    Object.assign(recipesState, {mode: 'ready', deleted: new Set(), deleteMode: 'ok', added: []});
    Object.assign(uploadsState, {mode: 'ready', uploads: [...UPLOADS_SAMPLE], admin: true, codeSet: true,
      outdated: false});
    Object.assign(addState, {addon: 'up', slowMs: 150, pageBack: false, title: null, category: 'Aftensmad',
      external: true});
    Object.assign(setupState, {expiresIn: 600, fail: false, minted: 0});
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

  it('Fra iPhone: Share first, then »Brug genvej via iPhone« with the setup QR and three steps, no address or code',
    async () => {
      expect(IPHONE_PATHS).toEqual(['share', 'shortcut']);
      const user = userEvent.setup();
      mount();
      const add = await openSheet(user);
      await user.click(add.getByRole('button', {name: /^Fra iPhone/}));
      const iphone = within(await screen.findByRole('dialog', {name: 'Fra iPhone'}));
      expect(iphone.getByText(SHARE_LEAD)).toBeTruthy();
      for (const step of SHARE_STEPS) expect(iphone.getByText(step)).toBeTruthy();
      expect(iphone.getByText(SHARE_AFTER)).toBeTruthy();
      expect(setupState.minted).toBe(0);
      await user.click(iphone.getByRole('button', {name: /^Brug genvej via iPhone/}));
      const dialog = await screen.findByRole('dialog', {name: 'Genvej til iPhone'});
      const other = within(dialog);
      expect(other.getByText(SHORTCUT_LEAD)).toBeTruthy();
      for (const step of SHORTCUT_STEPS) expect(other.getByText(step)).toBeTruthy();
      // The QR code opens the setup page on this Home Assistant's own address, with the minted token.
      const qr = await other.findByRole('img', {name: 'QR-kode til genvejen'});
      expect(qr.getAttribute('data-qr')).toBe(`https://hjem.example.org/api/podvoice/recipe_setup/${setupToken(1)}`);
      expect(fake.ws.filter(message => message.type === 'podvoice/recipe_setup_link')).toHaveLength(1);
      // The wall never shows the address or the code, nor a key to reveal them.
      const text = dialog.textContent;
      expect(text).not.toContain('hjem.example.org');
      expect(text).not.toContain(UPLOAD_CODE);
      expect(text).not.toContain(UPLOAD_CODE.slice(0, 4) + ' ');
      expect(other.queryByRole('button', {name: 'Vis'})).toBeNull();
      expect(other.queryByText(WIFI_ONLY)).toBeNull();
      expect(dialog.querySelector('[data-upload-code], [data-shortcut-host]')).toBeNull();
      await user.click(other.getByRole('button', {name: 'Tilbage'}));
      expect(await screen.findByRole('dialog', {name: 'Fra iPhone'})).toBeTruthy();
    });

  it.each(['Fra iPhone', 'Uploadhistorik'])('returns focus to %s so Escape still closes the sheet', async name => {
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    await user.click(add.getByRole('button', {name}));
    const subpage = within(await screen.findByRole('dialog', {name}));
    await user.click(subpage.getByRole('button', {name: 'Tilbage'}));
    const returned = within(await screen.findByRole('dialog', {name: 'Tilføj opskrift'}));
    expect(document.activeElement).toBe(returned.getByRole('button', {name}));
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('the QR code gets a new link before the old one expires, while the view stays open', async () => {
    Object.assign(setupState, {expiresIn: 0.3});
    Object.assign(setupTiming, {leadMs: 100, minMs: 50});
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    await user.click(add.getByRole('button', {name: /^Fra iPhone/}));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', {name: /^Brug genvej via iPhone/}));
    const other = within(await screen.findByRole('dialog', {name: 'Genvej til iPhone'}));
    const qr = () => other.getByRole('img', {name: 'QR-kode til genvejen'}).getAttribute('data-qr') ?? '';
    await waitFor(() => {
      expect(qr()).toContain(setupToken(1));
    });
    await waitFor(() => {
      expect(qr()).toContain(setupToken(2));
    }, {timeout: 2000});
    // The old code stays until its successor has come: never an empty spot.
    expect(document.querySelector('[data-setup-pending]')).toBeNull();
    await user.click(other.getByRole('button', {name: 'Tilbage'}));
    await screen.findByRole('dialog', {name: 'Fra iPhone'});
    await new Promise(resolve => setTimeout(resolve, 400));
    const minted = setupState.minted;
    await new Promise(resolve => setTimeout(resolve, 500));
    // Gone from view, no more links are asked for.
    expect(setupState.minted).toBe(minted);
  });

  it('the setup link only for an administrator, the Wi-Fi line, an outdated shortcut named on the row', async () => {
    Object.assign(uploadsState, {admin: false, outdated: true});
    addState.external = false;
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    await user.click(add.getByRole('button', {name: /^Fra iPhone/}));
    const iphone = within(await screen.findByRole('dialog', {name: 'Fra iPhone'}));
    const row = iphone.getByRole('button', {name: /^Brug genvej via iPhone/});
    expect(row.textContent).toContain('Ny version af genvejen');
    await user.click(row);
    const other = within(await screen.findByRole('dialog', {name: 'Genvej til iPhone'}));
    expect(other.getByText(CODE_ADMIN_ONLY)).toBeTruthy();
    expect(other.getByText(WIFI_ONLY)).toBeTruthy();
    expect(other.queryByRole('img', {name: 'QR-kode til genvejen'})).toBeNull();
    expect(fake.ws.filter(message => message.type === 'podvoice/recipe_setup_link')).toHaveLength(0);
  });

  it('a link HA cannot make offers »Prøv igen«; one HA refuses says it is for an administrator', async () => {
    setupState.fail = true;
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    await user.click(add.getByRole('button', {name: /^Fra iPhone/}));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', {name: /^Brug genvej via iPhone/}));
    const other = within(await screen.findByRole('dialog', {name: 'Genvej til iPhone'}));
    expect(await other.findByText(SETUP_FAILED)).toBeTruthy();
    setupState.fail = false;
    await user.click(other.getByRole('button', {name: 'Prøv igen'}));
    expect((await other.findByRole('img', {name: 'QR-kode til genvejen'})).getAttribute('data-qr'))
      .toContain(setupToken(1));
    // HA's own refusal (not an administrator after all).
    fake.commands.set('podvoice/recipe_setup_link', () => {
      throw Object.assign(new Error('Unauthorized'), {code: 'unauthorized'});
    });
    await user.click(other.getByRole('button', {name: 'Tilbage'}));
    await user.click(within(await screen.findByRole('dialog', {name: 'Fra iPhone'}))
      .getByRole('button', {name: /^Brug genvej via iPhone/}));
    expect(await within(await screen.findByRole('dialog', {name: 'Genvej til iPhone'})).findByText(CODE_ADMIN_ONLY))
      .toBeTruthy();
  });

  it('no code set says so', async () => {
    uploadsState.codeSet = false;
    const user = userEvent.setup();
    mount();
    const add = await openSheet(user);
    await user.click(add.getByRole('button', {name: /^Fra iPhone/}));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', {name: /^Brug genvej via iPhone/}));
    expect(within(await screen.findByRole('dialog', {name: 'Genvej til iPhone'})).getByText(CODE_NOT_SET))
      .toBeTruthy();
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
    const files = ['RecipeAdd.tsx', 'recipe-add.ts', 'recipes-tile.tsx'].map(name =>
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
