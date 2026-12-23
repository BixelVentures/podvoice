'use strict';
// »Tilføj opskrift« in the HA panel journey (wired in by tests/browser/ha_panel_actual_e2e.cjs on a fresh load of the
// host page). Drives the add sheet against the fake add-on (podview/src/lib/ha/fixtures/recipes.ts, whose
// podvoice.recipe_add answers by the link's path), per RECIPES-12E §7:
// 1. + → paste → saved → »Færdig« → the card with »Ny« → open.
// 2. The same link → »Findes allerede« → »Åbn opskrift«.
// 3. A page with no recipe → its text, no retry key.
// 4. A 404 page → »Prøv igen« → the page answers now → saved (the retry clears the refusal: retry: true).
// 5. The add-on down → offline → »Prøv igen« succeeds.
// 6. An import over 8 s → the slow line → the sheet closed → a notice and »Ny«.
// 7. »Opsæt iPhone«, a sheet of its own: the QR opens the setup page (its token), the wall shows neither the address
//    nor the code; scanned → ready → a recipe from the iPhone lands with »Ny« and a notice, with no sheet open.
// 8. The sheet at the top: the form row's bottom is at most 380 px (above the iPad's keyboard).

const adds = page => page.evaluate(() => window.fakeHass.calls.filter(c => c.service === 'recipe_add')
  .map(c => c.data));

async function recipeAddSteps(page, base, {sleep, assert}) {
  await page.goto(base + '/ha_panel/host.html', {waitUntil: 'load'});
  const panel = page.frameLocator('iframe');
  await panel.getByRole('heading', {level: 1, name: 'Køkkenalrum'}).waitFor();
  await panel.locator('#home-recipes').tap();
  const recipes = panel.locator('#recipes-view');
  await recipes.getByRole('list', {name: 'Alle opskrifter'}).waitFor();
  // The push has landed before the first tap (a tap mid-move is the list's »stop«, never a press).
  await sleep(800);
  const plus = recipes.getByRole('button', {name: 'Tilføj opskrift'});
  const sheet = panel.getByRole('dialog');
  const field = sheet.getByRole('textbox', {name: 'Opskriftens link'});
  const status = sheet.locator('[data-add-status]');
  const statusIs = text => status.filter({hasText: text}).waitFor({timeout: 15000});
  const open = async () => {
    await plus.tap();
    await panel.getByRole('dialog', {name: 'Tilføj opskrift'}).waitFor();
    await sleep(400);
  };
  const send = async link => {
    await field.fill(link);
    await sheet.getByRole('button', {name: /^(Tilføj|Prøv igen)$/}).tap();
  };
  const close = async () => {
    await page.keyboard.press('Escape');
    await sheet.waitFor({state: 'detached'});
  };

  // 8 first, on the first opening: the form row stands high, clear of the keyboard.
  await open();
  const form = await sheet.getByRole('form', {name: 'Tilføj opskrift fra et link'}).boundingBox();
  assert.ok(form.y + form.height <= 380, `the form row ends at ${Math.round(form.y + form.height)} px (≤ 380)`);

  // 1. A new link is saved; Færdig shows Alle with the card marked »Ny«; opening it clears »Ny«.
  await page.evaluate(() => {
    window.fakeRecipes.addState.title = 'Æblekage';
  });
  await send('https://mormor.dk/aeblekage');
  await statusIs('Gemt: Æblekage');
  assert.deepEqual(await adds(page), [{url: 'https://mormor.dk/aeblekage', retry: false}], 'one press, one call');
  await sheet.getByRole('button', {name: 'Færdig'}).tap();
  await sheet.waitFor({state: 'detached'});
  const fresh = recipes.getByRole('button', {name: /^Æblekage, ny,/});
  await fresh.waitFor();
  await sleep(500);
  await fresh.tap();
  await panel.locator('#recipe-view').getByRole('button', {name: 'Start opskrift'}).waitFor();
  await panel.getByRole('button', {name: 'Tilbage'}).tap();
  await recipes.getByRole('button', {name: /^Æblekage, Aftensmad|^Æblekage, 4 pers\./}).waitFor();
  assert.equal(await recipes.getByRole('button', {name: /^Æblekage, ny,/}).count(), 0, 'opening clears »Ny«');

  // 2. The same link again: »Findes allerede«, and »Åbn opskrift« opens the one there is.
  await open();
  await send('https://mormor.dk/aeblekage');
  await statusIs('Findes allerede: Æblekage');
  await sheet.getByRole('button', {name: 'Åbn opskrift'}).tap();
  await panel.locator('#recipe-view').getByRole('heading', {name: 'Æblekage'}).waitFor();
  await panel.getByRole('button', {name: 'Tilbage'}).tap();
  await recipes.getByRole('list', {name: 'Alle opskrifter'}).waitFor();

  // 3. A page with no recipe: its own text and no »Prøv igen«.
  await open();
  await send('https://mormor.dk/ikke-opskrift');
  await statusIs('Jeg kunne ikke læse opskriften. Prøv et link til en side med ingredienser og trin.');
  assert.equal(await sheet.getByRole('button', {name: 'Prøv igen'}).count(), 0, 'no retry for a page without a recipe');

  await sheet.getByRole('button', {name: 'Nyt link'}).tap();
  assert.equal(await field.inputValue(), '');
  assert.equal((await adds(page)).length, 3, 'changing the link never resubmits the old one');

  // 4. A page that is gone: »Prøv igen« once it answers clears the refusal (retry: true) and saves it.
  await page.evaluate(() => {
    window.fakeRecipes.addState.title = 'Fundet kage';
  });
  await send('https://mormor.dk/findes-ikke');
  await statusIs('Siden findes ikke. Tjek linket.');
  await page.evaluate(() => {
    window.fakeRecipes.addState.pageBack = true;
  });
  await sheet.getByRole('button', {name: 'Prøv igen'}).tap();
  await statusIs('Gemt: Fundet kage');
  assert.deepEqual((await adds(page)).slice(-2).map(call => call.retry), [false, true], 'the retry clears the refusal');

  // 5. The add-on down: offline; »Prøv igen« once it is back saves the link.
  await sheet.getByRole('button', {name: 'Færdig'}).tap();
  await sheet.waitFor({state: 'detached'});
  await open();
  await page.evaluate(() => {
    window.fakeRecipes.addState.addon = 'down';
    window.fakeRecipes.addState.title = 'Suppe';
  });
  await send('https://mormor.dk/suppe');
  await statusIs('PodVoice svarer ikke lige nu. Prøv igen om lidt.');
  await page.evaluate(() => {
    window.fakeRecipes.addState.addon = 'up';
  });
  await sheet.getByRole('button', {name: 'Prøv igen'}).tap();
  await statusIs('Gemt: Suppe');
  await close();

  // 6. An import that takes longer than 8 s: the slow line; closing the sheet still brings it in with a notice and »Ny«.
  await open();
  await page.evaluate(() => {
    Object.assign(window.fakeRecipes.addState, {slowMs: 9500, title: 'Langsom gryde'});
  });
  await send('https://mormor.dk/langsom');
  await statusIs('Henter opskriften fra siden …');
  await statusIs('Vi henter stadig opskriften. I kan lukke vinduet imens.');
  await close();
  await recipes.getByText('Gemt: Langsom gryde').waitFor({timeout: 15000});
  await recipes.getByRole('button', {name: /^Langsom gryde, ny,/}).waitFor({timeout: 5000});

  // 7. »Opsæt iPhone« is a sheet of its own; each moment of the iPhone; its recipe lands with no sheet open.
  await open();
  await sheet.getByRole('button', {name: 'Opsæt iPhone'}).tap();
  const phone = panel.getByRole('dialog', {name: 'Opsæt iPhone'});
  const qr = phone.getByRole('img', {name: 'QR-kode til genvejen'});
  await qr.waitFor();
  assert.match(await qr.getAttribute('data-qr'), /^https:\/\/hjem\.example\.org\/api\/podvoice\/g\/[\w-]{16,64}$/);
  await panel.getByRole('dialog', {name: 'Tilføj opskrift'}).waitFor({state: 'detached'});
  const shown = await phone.textContent();
  assert.ok(!shown.includes('hjem.example.org') && !shown.includes('uuuu'), 'the wall shows no address or code');
  const says = event => page.evaluate(value => window.fakeRecipes.phoneEvent(window.fakeHass, value), event);
  await says({event: 'scanned'});
  await phone.getByText('Fortsæt på iPhonen').waitFor();
  await says({event: 'connected', phones: ['Mors iPhone']});
  await phone.getByText('Mors iPhone er klar').waitFor();
  await sleep(400);
  await phone.getByRole('button', {name: 'Færdig'}).tap();
  await sheet.waitFor({state: 'detached'});
  await page.evaluate(() => {
    window.fakeRecipes.phoneEvent(window.fakeHass, window.fakeRecipes.phoneSaves('https://mormor.dk/is', 'Mormors is'));
  });
  await recipes.getByRole('button', {name: /^Mormors is, ny,/}).waitFor({timeout: 5000});
  await recipes.getByText('Gemt: Mormors is').waitFor();
}

module.exports = {recipeAddSteps};
