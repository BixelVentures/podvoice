'use strict';
// Robot and Bil in the HA panel journey (wired in by tests/browser/ha_panel_actual_e2e.cjs with the screen already
// open). Drives every new interaction against the fake hass (podview/src/lib/ha/fixtures/robot-vehicle.ts):
// - Robot, while it cleans: a setting rail is one podvoice.robot_setting, shown at once, confirmed by HA.
// - Robot, at rest: rooms, Antal gange and the hero's Start are one podvoice.robot_start from the offer the user
//   saw; »Vælg igen« in »Seneste ture« fills the draft from the journal and the next start names that recipe.
// - Tesla: the hero's dot car filled to the battery (its tone), the hero's lock key sent at once, »Lås op« and the
//   lid held until they are full (a tap or an early lift sends nothing), Klima »Til« through the dialog, then −/+
//   without one (a quick run of taps is one temperature command).
// Nothing is inert (but the stack's hidden screens, Ro and Chad's panel waiting unseen) or modal afterwards, and no tap waits for an earlier one.

const calls = (page, service) =>
  page.evaluate(name => window.fakeHass.calls.filter(c => c.service === name).map(c => c.data), service);

async function noModal(page, assert) {
  const frame = page.frames().find(item => item !== page.mainFrame());
  const left = await frame.evaluate(() => ({
    inert: document.querySelectorAll('[inert]:not([data-screen]:not([data-place=center]))' +
      ':not([data-rest][data-place=waiting]):not(:has(>[data-voice-panel]))').length,
    modal: document.querySelectorAll('dialog[open]').length,
  }));
  assert.deepEqual(left, {inert: 0, modal: 0}, 'nothing is inert or a native modal');
}

async function robotSteps(page, {sleep, assert}) {
  const panel = page.frameLocator('iframe');
  const frame = page.frames().find(item => item !== page.mainFrame());
  const robot = panel.locator('#robot-view');

  // While it cleans: Sugeevne Turbo is one robot_setting from the value the user saw; the rail shows it at once.
  const suction = robot.getByRole('radiogroup', {name: 'Sugeevne'});
  await suction.waitFor();
  const before = (await calls(page, 'robot_setting')).length;
  await suction.getByRole('radio', {name: 'Turbo'}).tap();
  await frame.waitForFunction(() => [...document.querySelectorAll('#robot-view [role=radio][aria-checked=true]')]
    .some(radio => radio.textContent === 'Turbo'), null, {timeout: 100});
  await page.waitForFunction(() => window.fakeHass.hass.states['vacuum.qrevo'].attributes.fan_speed === 'turbo');
  const setting = (await calls(page, 'robot_setting')).slice(before);
  assert.equal(setting.length, 1, 'one tap, one setting');
  assert.deepEqual(
    {key: setting[0].key, value: setting[0].value, expected: setting[0].expected_current},
    {key: 'suction', value: 'turbo', expected: 'balanced'},
  );

  // At rest: the rooms of the floor, Antal gange and Start, sent once.
  await page.evaluate(() => {
    window.fakeHass.patch('vacuum.qrevo', 'docked');
  });
  const rooms = robot.getByRole('group', {name: 'Vælg rum'});
  await rooms.getByRole('button', {name: 'Køkkenalrum'}).tap();
  await frame.waitForFunction(() => document.querySelector('#robot-view [data-room][aria-pressed=true]'), null,
    {timeout: 100});
  await robot.getByRole('radiogroup', {name: 'Antal gange'}).getByRole('radio', {name: '2×'}).tap();
  await robot.getByRole('button', {name: 'Start i Køkkenalrum'}).tap();
  await page.waitForFunction(() => window.fakeHass.hass.states['vacuum.qrevo'].state === 'cleaning');
  const [first] = await calls(page, 'robot_start');
  assert.deepEqual([first.area_ids, first.repeat, first.expected_state], [['kokken'], 2, 'docked']);
  assert.match(first.revision, /^[a-f0-9]{64}$/);
  assert.equal(first.recipe_id, undefined, 'a hand-picked start names no recipe');

  // Vælg igen: the newest start fills the draft; the start names it.
  await page.evaluate(() => {
    window.fakeHass.patch('vacuum.qrevo', 'docked');
  });
  await robot.getByRole('region', {name: 'Seneste ture'}).getByRole('button', {name: 'Vælg igen'}).first().tap();
  await robot.getByRole('button', {name: 'Valgt'}).waitFor();
  await robot.getByRole('button', {name: 'Start i Køkkenalrum'}).tap();
  await page.waitForFunction(() => window.fakeHass.calls.filter(c => c.service === 'robot_start').length === 2);
  // HA shows the start (the vacuum cleaning) before the next step docks it; else the start's effect lands after.
  await page.waitForFunction(() => window.fakeHass.hass.states['vacuum.qrevo'].state === 'cleaning');
  const second = (await calls(page, 'robot_start'))[1];
  assert.match(second.recipe_id, /^[0-9a-f]{32}$/);
  assert.deepEqual([second.area_ids, second.repeat], [['kokken'], 2]);
  await robot.getByRole('region', {name: 'Seneste ture'}).waitFor();

  // Basen (in Mere, docked): one tap is one robot_dock; HA's dock switch turning on is its proof, then only the stop.
  await page.evaluate(() => {
    window.fakeHass.patch('vacuum.qrevo', 'docked');
  });
  const more = robot.locator('#robot-hero').getByRole('button', {name: 'Mere'});
  await more.tap();
  await robot.getByRole('button', {name: 'Tøm støvbeholder'}).tap();
  await page.waitForFunction(() => window.fakeHass.hass.states['switch.qrevo_dock_dust_emptying'].state === 'on');
  const dock = await calls(page, 'robot_dock');
  assert.deepEqual(dock.map(call => [call.operation, call.expected_state]), [['empty_start', 'docked']]);
  await more.tap();
  await robot.getByText('Basen · tømmer støvbeholderen').waitFor();
  await robot.getByRole('button', {name: 'Stop tømning'}).waitFor();

  // Forstyr ikke is not PodView's (6 Dec 2026): Mere never offers it.
  assert.equal(await robot.getByText(/Forstyr ikke/).count(), 0);
  await more.tap();
  await sleep(200);
  await noModal(page, assert);
}

async function vehicleSteps(page, {sleep, assert}) {
  const panel = page.frameLocator('iframe');
  const frame = page.frames().find(item => item !== page.mainFrame());
  const car = panel.locator('#vehicle-view');

  // The hero: the dot car filled to the battery level, in the state's tone (A-Tesla).
  const hero = car.getByRole('region', {name: 'Bilens status'});
  await hero.waitFor();
  const drawn = await frame.evaluate(() => {
    const node = document.querySelector('#vehicle-view [data-car-tone]');
    return {
      tone: node?.getAttribute('data-car-tone'),
      level: node?.getAttribute('data-car-level'),
      dots: node ? node.querySelectorAll('svg circle').length : 0,
    };
  });
  assert.equal(drawn.level, '0.71');
  assert.ok(drawn.dots > 100, 'the dot car is drawn');
  assert.ok(['parked', 'climate', 'unknown'].includes(drawn.tone));

  // Locking needs no confirmation (the owner's rule): one press, one lock, and the hero confirms it.
  const door = hero.locator('[data-car-key=door]');
  // The key carries the state (the redesign v4c): its glyph »Ulåst« with the amber dot, its action »Lås«.
  const said = () => {
    const key = document.querySelector('#vehicle-view section[aria-label="Bilens status"] [data-car-key=door]');
    return `${key?.getAttribute('data-state') ?? ''}${key?.querySelector('[data-alert]') ? ' •' : ''} · `
      + `${key?.getAttribute('data-label') ?? ''}`;
  };
  await frame.waitForFunction(`(${said.toString()})() === 'Ulåst • · Lås'`, null, {timeout: 6000});
  const unlocked = door;
  const sent = (await calls(page, 'vehicle_command')).length;
  await unlocked.tap();
  await page.waitForFunction(n => window.fakeHass.calls.filter(c => c.service === 'vehicle_command').length > n, sent);
  const lock = (await calls(page, 'vehicle_command')).slice(sent);
  assert.equal(lock.length, 1, 'one press, one lock');
  assert.equal(lock[0].action, 'lock');
  assert.equal(lock[0].confirmation, undefined, 'the page itself asks nothing before a lock');
  // A lock never asks (the owner's rule, 2 Dec), not even after an earlier unlock: no dialog at all.
  assert.equal(await panel.getByRole('alertdialog').count(), 0, 'a lock never asks');
  await page.waitForFunction(() => window.fakeHass.hass.states['lock.model_y_lock'].state === 'locked');
  // The key itself carries it until the car confirms (no notice in the hero).
  await frame.waitForFunction(`/^(Låst|Ulåst)( •)? · (Låser…|Låst)$/.test((${said.toString()})())`);

  // »Lås op« and the lid are held until the key is full (the owner, 23 Dec). What may move the car carries a token.
  const confirmed = async () => (await calls(page, 'vehicle_command')).filter(c => c.confirmation !== undefined);
  const looks = (id, look) => frame.waitForFunction(([name, wanted]) => document.querySelector(
    `#vehicle-view section[aria-label="Bilens status"] [data-car-key=${name}]`)?.getAttribute('data-look') === wanted,
  [id, look], {timeout: 8000});
  const finger = async id => {
    await looks(id, 'rest');
    const box = await hero.locator(`[data-car-key=${id}]`).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await looks(id, 'held');
  };
  const before = (await confirmed()).length;
  await looks('door', 'rest');
  await door.tap();
  await frame.waitForFunction(`(${said.toString()})() === 'Låst · Hold nede'`, null, {timeout: 1000});
  await finger('door');
  await sleep(700);
  await page.mouse.up();
  await sleep(1000);
  assert.equal((await confirmed()).length, before, 'a tap and an early lift send nothing');
  await finger('door');
  await looks('door', 'done');
  await sleep(300);
  await page.mouse.up();
  for (const direction of ['open', 'close']) {
    await finger('trunk');
    await hero.getByText('Sørg for at ingen står ved bilen.').waitFor({timeout: 1000});
    await looks('trunk', 'done');
    await page.mouse.up();
    assert.equal((await confirmed()).at(-1).args.direction, direction);
    await hero.locator(`[data-lid=${direction === 'open' ? 'open' : 'closed'}]`).waitFor({state: 'attached'});
  }
  assert.deepEqual((await confirmed()).slice(before).map(c => c.action),
    ['unlock', 'rearTrunkToggle', 'rearTrunkToggle'], 'every full key is sent once');
  assert.equal(await panel.getByRole('alertdialog').count(), 0, 'the hold is the answer: no question');
  await looks('door', 'rest');
  await door.tap();
  await page.waitForFunction(() => window.fakeHass.hass.states['lock.model_y_lock'].state === 'locked');

  // Klima (the owner's rulings): off, nothing depends on it; its switch on asks first (the kit dialog).
  const on = car.getByRole('region', {name: 'Klima', exact: true}).getByRole('switch');
  if (!(await on.isChecked())) {
    // A finger taps the switch's label (its checkbox is visually hidden).
    const tapOn = on.locator('xpath=ancestor::label[1]');
    assert.equal(await car.getByRole('button', {name: 'Hæv temperatur'}).count(), 0, '−/+ waits for the climate');
    await tapOn.scrollIntoViewIfNeeded();
    await tapOn.tap();
    const ask = panel.getByRole('alertdialog', {name: 'Tænd klima?'});
    await ask.waitFor();
    await ask.getByRole('button', {name: 'Tænd klima'}).tap();
    await page.waitForFunction(() => window.fakeHass.hass.states['climate.model_y_climate'].state === 'heat_cool');
  }
  const climateSent = (await calls(page, 'vehicle_command')).length;
  // −/+: every tap shows its value within 100 ms; a quick run of taps is one temperature command, sent after the
  // last tap, with the value the user ended on.
  const raise = car.getByRole('button', {name: 'Hæv temperatur'});
  await frame.waitForFunction(() => !document.querySelector('#vehicle-view [aria-label="Hæv temperatur"]')
    ?.hasAttribute('disabled'));
  // Klima's ✓ notice under the card closes after 3 s and moves what is under it; wait for it, then bring −/+ to the
  // middle, so no tap lands on a page that moves.
  await car.getByText('Klimaet er tændt.').waitFor({state: 'detached', timeout: 5000}).catch(() => {});
  await raise.evaluate(node => {
    node.scrollIntoView({block: 'center'});
  });
  await sleep(800);
  const from = await page.evaluate(() => window.fakeHass.hass.states['climate.model_y_climate'].attributes.temperature);
  const shows = value => frame.waitForFunction(text => [...document.querySelectorAll('#vehicle-view [aria-live]')]
    .some(node => node.textContent === text), `${String(value).replace('.', ',')}°`, {timeout: 100});
  // A quick run of taps: the finger lands on + again and again where it stands (no checks between the taps).
  const key = await raise.boundingBox();
  for (let i = 1; i <= 3; i++) {
    await page.touchscreen.tap(key.x + key.width / 2, key.y + key.height / 2);
    await shows(from + i * 0.5);
  }
  await page.waitForFunction(t => window.fakeHass.hass.states['climate.model_y_climate'].attributes.temperature === t,
    from + 1.5);
  await sleep(1000);
  const climateCalls = (await calls(page, 'vehicle_command')).slice(climateSent);
  const temperatures = climateCalls.filter(c => c.action === 'temperature');
  assert.equal(temperatures.length, 1, 'three taps on + are one temperature command');
  assert.deepEqual(temperatures[0].args, {temperature: from + 1.5});
  assert.ok(climateCalls.every(c => c.confirmation === undefined), '−/+ asks for no confirmation');
  assert.equal(await panel.getByRole('alertdialog').count(), 0, 'and no dialog opened');
  await sleep(200);
  await noModal(page, assert);
}

module.exports = {robotSteps, vehicleSteps};
