'use strict';
// Find musik in the HA panel journey (wired in by tests/browser/ha_panel_actual_e2e.cjs with Find musik already
// open). Drives every new interaction against the fake hass (podview/src/lib/ha/fixtures/music.ts):
// - The AI's shelf: the moment as its title with the kit's »AI« tag and the add-on's short why; a tap opens the mix,
//   »Afspil alle« starts it as a context, once.
// - Fortsæt: the six latest first on the page, all of the history behind »Vis alle«; »Jeres musik« is one row.
// - Humør: one row of moods, the AI's first; a theme chip opens a shelf of real playlists, read once; the chip shows the choice at once.
// - Search: a submitted query is one podvoice.music_search (mixed: a top result, songs, playlists, albums,
//   artists); a result tap starts the track on the room's speaker; the × clears it and the shelves come back.
// - A tap's item shows in the player at once with its loading mark (pending), then the speaker's own state
//   (confirmed, the same cover); a start PodConnect refuses brings the previous state back with »Blev afvist
//   på …« in the player and where it was tapped (failed).
// Nothing is inert (but the stack's hidden screens, Ro and Chad's panel waiting unseen) or modal afterwards, and no tap waits for an earlier one.

async function findMusicSteps(page, {sleep, assert}) {
  const panel = page.frameLocator('iframe');
  const frame = page.frames().find(item => item !== page.mainFrame());
  const find = panel.locator('#find-view');
  const calls = service => page.evaluate(name => window.fakeHass.calls.filter(c => c.service === name)
    .map(c => ({entityId: c.entityId, data: c.data})), service);

  const views = find.getByRole('radiogroup', {name: 'Visning'});
  async function selected(name) {
    await views.getByRole('radio', {name, checked: true, exact: true}).waitFor();
    assert.equal(await views.getByRole('radio', {checked: true}).count(), 1, 'one music view is selected');
  }
  const before = (await calls('play_media')).length;
  await selected('Lyt nu');
  await views.getByRole('radio', {name: 'Kø', exact: true}).tap();
  await selected('Kø');
  await find.getByRole('group', {name: 'Kø', exact: true}).waitFor();
  await views.getByRole('radio', {name: 'Lyt nu'}).tap();
  await selected('Lyt nu');

  const latest = find.getByRole('group', {name: 'Fortsæt', exact: true});
  // The six themselves (»Åbn Kind of Blue · Album · i går«); a cover's own play key (»Afspil Kind of Blue«) is beside.
  const picks = latest.getByRole('button', {name: /^(Åbn|Afspil) .+ · /});
  await picks.nth(5).waitFor();
  assert.equal(await picks.count(), 6);
  assert.equal(await picks.first().getAttribute('aria-label'), 'Åbn Kind of Blue · Album · i går');
  const top = await latest.boundingBox();
  const heading = await find.locator('#find-moment').boundingBox();
  assert.ok(top.y + top.height < heading.y, 'what was heard last precedes the AI mixes');
  const own = find.getByRole('group', {name: 'Playlister', exact: true});
  // A cover opens the selected playlist. Browsing its songs leaves the room alone.
  const reads = (await calls('music_collection')).length;
  await own.getByRole('button', {name: 'Åbn Fredagsbar · Playliste', exact: true}).tap();
  const playAll = find.getByRole('button', {name: 'Afspil alle', exact: true});
  await playAll.waitFor();
  await find.getByRole('group', {name: 'Sange', exact: true})
    .getByRole('button', {name: 'Afspil Flume · Bon Iver', exact: true}).waitFor();
  assert.equal((await calls('play_media')).length, before);
  assert.deepEqual((await calls('music_collection')).slice(reads).map(c => c.data),
    [{uri: 'spotify:playlist:' + '1'.padStart(22, 'O'), offset: 0}]);
  await panel.getByRole('button', {name: 'Tilbage', exact: true}).tap();
  await latest.waitFor();
  await selected('Lyt nu');
  const searchTop = (await find.getByRole('searchbox').boundingBox()).y;
  const more = find.getByRole('button', {name: 'Vis alle', exact: true});
  await more.evaluate(el => el.scrollIntoView({block: 'center'}));
  await sleep(250);
  assert.equal((await find.getByRole('searchbox').boundingBox()).y, searchTop, 'search stays pinned over Fortsæt');
  await more.tap();
  await find.getByRole('heading', {name: 'Fortsæt', exact: true}).waitFor();
  await selected('Lyt nu');
  assert.equal(await picks.count(), 8, 'three contexts and five songs');
  // The same cover opens Kø within the existing Find screen and Back returns to this exact collection.
  await panel.getByRole('button', {name: /^Vis kø/}).first().tap();
  await selected('Kø');
  assert.equal(await panel.locator('#queue').count(), 1);
  assert.equal(await panel.locator('#find-view').count(), 1);
  await panel.getByRole('button', {name: 'Tilbage', exact: true}).tap();
  await selected('Lyt nu');
  await find.getByRole('heading', {name: 'Fortsæt', exact: true}).waitFor();
  assert.equal(await picks.count(), 8, 'three contexts and five songs');
  await panel.getByRole('button', {name: 'Tilbage', exact: true}).tap();
  await latest.waitFor();
  assert.equal(await picks.count(), 6);

  // The AI's first shelf opens a mix without interrupting the speaker, even when a second AI shelf is present.
  const shelf = find.locator('section:has(h2 [data-badge="ai"])').first();
  const moment = shelf.getByRole('group');
  await moment.getByRole('button', {name: 'Åbn Rainy Jazz'}).waitFor();
  assert.equal((await shelf.locator('h2 [data-badge="ai"]').textContent()).trim(), 'AI');
  assert.match(await shelf.locator('h2').first().textContent(), /^Til |^Tid på dagen/);
  await shelf.getByText('Hygge i regnvejret', {exact: true}).waitFor();
  await find.getByRole('group', {name: 'Fordi I hører Bon Iver'}).waitFor();
  assert.equal((await calls('music_picks')).length, 1, 'AI picks are read once');
  await moment.evaluate(el => el.scrollIntoView({block: 'center'}));
  await sleep(250);
  await moment.getByRole('button', {name: 'Åbn Rainy Jazz'}).tap();
  await selected('Lyt nu');
  const playMix = find.getByRole('button', {name: 'Afspil alle', exact: true});
  await playMix.waitFor();
  assert.equal((await calls('play_media')).length, before, 'browsing and opening a mix never start it');
  await playMix.tap();
  await page.waitForFunction(n => window.fakeHass.calls.filter(c => c.service === 'play_media').length === n + 1,
    before);
  const started = (await calls('play_media')).at(-1);
  assert.equal(started.data.media_content_type, 'playlist');
  assert.equal(started.data.media_content_id, 'spotify:playlist:' + '1'.padStart(22, 'P'));
  await panel.getByRole('button', {name: 'Tilbage', exact: true}).tap();
  await selected('Lyt nu');

  // The AI's first mood is chosen before any tap, with its playlists, and costs no search.
  const moods = find.getByRole('radiogroup', {name: 'Humør'});
  assert.equal(await moods.getByRole('radio', {name: 'Køkkenhygge'}).getAttribute('aria-checked'), 'true');
  await find.getByRole('group', {name: 'Køkkenhygge', exact: true}).getByRole('button').first().waitFor();
  // »Jeres musik«: one row, switched in place without a read.
  const library = find.getByRole('radiogroup', {name: 'Jeres musik'});
  await library.getByRole('radio', {name: 'Kunstnere', exact: true}).tap();
  await find.getByRole('group', {name: 'Kunstnere', exact: true}).getByRole('button').first().waitFor();
  await library.getByRole('radio', {name: 'Playlister', exact: true}).tap();
  await own.waitFor();
  // The chip shows the choice within 100 ms; its playlists are read once.
  const chip = moods.getByRole('radio', {name: 'Rolig aften', exact: true});
  // The moods stand at the bottom of the long page (Hylder): the finger reaches them after the scroll settles, so the
  // 100 ms measures the chip's answer, not the scroll.
  // The return scroll from the rows below used to put a chip beneath the sticky search field.
  await chip.evaluate(node => node.scrollIntoView({block: 'start', inline: 'nearest'}));
  await sleep(300);
  assert(await chip.evaluate(node => {
    const box = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }), 'the sticky search field must leave a scrolled-to chip tappable');
  await sleep(300);
  await chip.tap();
  await frame.waitForFunction(() => [...document.querySelectorAll('[role=radio]')].some(node =>
    node.textContent === 'Rolig aften' && node.getAttribute('aria-checked') === 'true'), null, {timeout: 100});
  await find.getByRole('group', {name: 'Rolig aften', exact: true}).getByRole('button').first().waitFor();
  await moods.getByRole('radio', {name: 'Lounge', exact: true}).tap();
  await find.getByRole('group', {name: 'Lounge', exact: true}).getByRole('button').first().waitFor();
  await chip.tap();
  await find.getByRole('group', {name: 'Rolig aften', exact: true}).waitFor();
  assert.deepEqual((await calls('music_search')).map(c => c.data.theme).sort(),
    ['indie', 'evening_jazz', 'lounge'].sort(),
    'each theme is read once (the cache answers the second visit)');

  // Search: one Spotify search per submitted query; a result starts the track on the room's speaker.
  const field = find.getByRole('searchbox', {name: 'Søg efter musik'});
  // Check before Playwright scrolls a hidden control back into view. Both controls must stay reachable at depth.
  for (const control of [field, views]) {
    assert(await control.evaluate(node => {
      const owner = node.closest('[data-screen="find"]');
      const box = node.getBoundingClientRect();
      const bounds = owner.getBoundingClientRect();
      return owner.scrollTop > 0 && box.top >= bounds.top && box.bottom <= bounds.bottom;
    }), 'search and the queue switch remain visible while the shelves scroll');
  }
  await field.tap();
  await field.fill('flume');
  await field.press('Enter');
  const results = find.getByRole('group', {name: 'Søgeresultater'});
  const aside = panel.getByRole('complementary', {name: 'Rummets musik'});
  // Pending → confirmed: the speaker holds its answer; the player shows Flume at once, then the speaker's state.
  await page.evaluate(() => { window.fakeHass.mode = 'silent'; });
  await results.getByRole('button', {name: 'Afspil Flume · Bon Iver'}).tap();
  const pending = aside.getByRole('article', {name: /: Flume · Starter afspilning$/});
  await pending.waitFor({timeout: 100});
  assert.equal(await pending.getAttribute('aria-busy'), 'true');
  const art = await pending.locator('img').first().getAttribute('src');
  await page.waitForFunction(() => window.fakeHass.calls.some(c => c.service === 'play_media'
    && c.data.media_content_type === 'music'));
  await page.evaluate(() => {
    const call = window.fakeHass.calls.filter(c => c.service === 'play_media').at(-1);
    window.fakeHass.mode = 'confirm';
    window.fakeHass.patch(call.entityId, 'playing', {media_title: 'Flume', media_artist: 'Bon Iver',
      media_content_id: call.data.media_content_id, podconnect_source: 'spotify'});
  });
  const confirmed = aside.getByRole('article', {name: /: Spiller$/});
  await confirmed.waitFor({timeout: 1000});
  assert.equal(await confirmed.locator('img').first().getAttribute('src'), art,
    'the hand-over keeps the tapped cover (no second picture)');
  await page.waitForFunction(() =>
    Object.values(window.fakeHass.hass.states).some(state => state.attributes.media_title === 'Flume'));
  // Pending → failed: PodConnect refuses the start (Green: »r7: start failed«); Flume plays on, and both the player
  // and the playlist detail say so; nothing spins.
  await page.evaluate(() => { window.fakeSpeakers.failStart.add('media_player.kokkenalrum'); });
  const beforeRefusal = (await calls('play_media')).length;
  await results.getByRole('group', {name: 'Playlister'})
    .getByRole('button', {name: 'Åbn Rainy Jazz · Playliste', exact: true}).tap();
  await playAll.waitFor();
  assert.equal((await calls('play_media')).length, beforeRefusal, 'opening a search result leaves Flume playing');
  await playAll.tap();
  await aside.getByText('Blev afvist på Køkkenalrum').waitFor({timeout: 2000});
  await find.getByText('Blev afvist på Køkkenalrum').waitFor({timeout: 1000});
  assert.match(await aside.getByRole('article').first().getAttribute('aria-label'), /: Spiller$/,
    'the previous state comes back after a failed start');
  assert.equal(await frame.evaluate(() => document.querySelectorAll('[aria-busy="true"]').length), 0,
    'nothing spins after a failed start');
  assert.deepEqual((await calls('play_media')).slice(beforeRefusal), [{
    entityId: 'media_player.kokkenalrum',
    data: {media_content_id: 'spotify:playlist:' + '1'.padStart(22, 'P'), media_content_type: 'playlist'},
  }]);
  await page.evaluate(() => { window.fakeSpeakers.failStart.clear(); });
  await panel.getByRole('button', {name: 'Tilbage', exact: true}).tap();
  await results.waitFor();
  assert.equal(await field.inputValue(), 'flume');
  const searches = (await calls('music_search')).filter(c => c.data.query !== undefined);
  assert.deepEqual(searches.map(c => c.data), [{query: 'flume', kind: 'all'}]);
  // The × clears the search; the shelves come back.
  await find.getByRole('button', {name: 'Ryd', exact: true}).tap();
  await results.waitFor({state: 'detached', timeout: 1000});
  await latest.waitFor();
  await find.getByRole('button', {name: 'Luk', exact: true}).tap();
  await selected('Lyt nu');
  await latest.waitFor();
  assert.equal(await picks.count(), 6);
  assert.equal(await find.getByRole('radio', {name: 'Mest spillet'}).count(), 0);
  assert.equal((await calls('music_top_artists')).length, 1, 'the artists are read once');
  assert.equal((await calls('music_playlists')).length, 1, 'the playlists are read once');

  await sleep(200);
  assert.deepEqual(await frame.evaluate(() => [...document.querySelectorAll('[inert]:not([data-screen]:not([data-place=center])):not([data-rest][data-place=waiting]):not(:has(>[data-voice-panel])),dialog[open]')]
    .map(node => `${node.tagName}#${node.id}`)), [],
  'nothing inert after Find musik');
}

module.exports = {findMusicSteps};
