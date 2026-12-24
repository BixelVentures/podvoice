'use strict';
// PodView's screens as pictures: every screen and its main states in WebKit at the wall iPad's 1180×820, compared
// with the committed baselines in tests/browser/ha_panel/screens/ (the same fake `hass` and built panel as
// ha_panel_actual_e2e.cjs). The clock is fixed, so the topbar, timers and forecasts draw the same every run.
// A screen differs when more than MAX_DIFF of its pixels move by more than TOLERANCE in a channel; the actual
// picture and a diff are written to PODVIEW_TEST_ARTIFACT_DIR. A screen without a baseline is told the same way.
// A deliberate change, seen and approved, updates the baselines:
//   UPDATE_BASELINES=1 node tests/browser/ha_panel_screens.cjs
// Baselines are drawn by Playwright's own Linux image (as CI runs it, PODVIEW_TEST_WEBKIT_ENDPOINT); a Mac's WebKit
// draws text differently.
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const env = require('./podview_actual_env.cjs');

const root = path.resolve(__dirname, '../..');
const esbuild = require(path.join(root, 'node_modules/esbuild'));
const BASELINES = path.join(__dirname, 'ha_panel/screens');
const UPDATE = process.env.UPDATE_BASELINES === '1';
const ONLY = process.env.SCREENS ? new Set(process.env.SCREENS.split(',')) : null;
const TOLERANCE = 40;
const MAX_DIFF = Number(process.env.MAX_DIFF ?? 0.002);
const NOW = new Date('2026-11-19T16:24:00+01:00');
const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.webp': 'image/webp', '.png': 'image/png', '.json': 'application/json'};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function serve() {
  const fixture = esbuild.buildSync({entryPoints: [path.join(root, 'podview/src/lib/ha/ha-fixture.ts')], bundle: true,
    format: 'esm', write: false, target: 'safari16'}).outputFiles[0].text;
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/ha_panel/fixture.js') {
      response.writeHead(200, {'Content-Type': 'text/javascript'});
      response.end(fixture);
      return;
    }
    const versioned = /^\/podvoice_static\/frontend\/[0-9a-f]{12}\/(.+)$/.exec(url.pathname);
    let file = null;
    if (versioned) file = path.join(root, 'custom_components/podvoice/frontend', versioned[1]);
    else if (url.pathname.startsWith('/ha_panel/')) file = path.join(__dirname, 'ha_panel', url.pathname.slice(10));
    try {
      if (!file || !path.resolve(file).startsWith(root)) throw Error('outside');
      const body = await fsp.readFile(file);
      response.writeHead(200, {'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream'});
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

// Pixels compared in the browser itself (canvas), so the journey needs no image library.
async function compare(page, actual, expected) {
  return page.evaluate(async ([a, b, tolerance]) => {
    const load = async data => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const [one, two] = await Promise.all([load(a), load(b)]);
    // A changed canvas is a failure of its own. No pixels have been compared yet.
    if (one.width !== two.width || one.height !== two.height)
      return {dimensions: `expected ${two.width}×${two.height}, got ${one.width}×${one.height}`};
    const pixels = bitmap => {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, bitmap.width, bitmap.height);
    };
    const x = pixels(one), y = pixels(two), out = new ImageData(one.width, one.height);
    let changed = 0;
    for (let i = 0; i < x.data.length; i += 4) {
      const delta = Math.max(Math.abs(x.data[i] - y.data[i]), Math.abs(x.data[i + 1] - y.data[i + 1]),
        Math.abs(x.data[i + 2] - y.data[i + 2]));
      const gray = (y.data[i] + y.data[i + 1] + y.data[i + 2]) / 12 + 160;
      if (delta > tolerance) {
        changed++;
        out.data.set([255, 0, 80, 255], i);
      } else out.data.set([gray, gray, gray, 255], i);
    }
    const canvas = new OffscreenCanvas(one.width, one.height);
    canvas.getContext('2d').putImageData(out, 0, 0);
    const blob = await canvas.convertToBlob({type: 'image/png'});
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return {ratio: changed / (x.data.length / 4), diff: btoa(binary)};
  }, [actual.toString('base64'), expected.toString('base64'), TOLERANCE]);
}

(async () => {
  let server, browser;
  const failures = [];
  try {
    server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    browser = await env.webkit();
    // Reduced motion: the screens are judged at rest. Springs and ambient loops run as JavaScript (motion/react), so
    // the run asks for the system's reduced motion: nothing moves by itself, a transition is a short fade, and a
    // loop stands still at its resting look. The motion itself is the journey's (ha_panel_actual_e2e.cjs).
    const context = await browser.newContext({hasTouch: true, viewport: {width: 1180, height: 820},
      timezoneId: 'Europe/Copenhagen', locale: 'da-DK', reducedMotion: 'reduce'});
    await context.clock.setFixedTime(NOW);
    const PIXEL = Buffer.from('R0lGODlhAQABAAAAACw=', 'base64');
    await context.route(url => url.protocol === 'https:', route =>
      route.request().resourceType() === 'image'
        ? route.fulfill({status: 200, contentType: 'image/gif', body: PIXEL}) : route.continue());
    // Ro's shared album: the integration's signed view answers with the cached photo; the panel's own photo stands in.
    const PHOTO = fs.readFileSync(path.join(__dirname, '../../podview/public/ambient.webp'));
    await context.route(url => url.pathname.startsWith('/api/podvoice/photos/'), route =>
      route.fulfill({status: 200, contentType: 'image/webp', body: PHOTO}));
    const page = await context.newPage();
    // A finger taps on a list at rest (podview_actual_env.cjs): a tap right after Playwright scrolled the list is the
    // panel's »stop the list«, never a choice, and the screens would be shot without it.
    await env.restingTaps(page);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const scratch = await context.newPage();
    await scratch.setContent('<!doctype html><title>diff</title>');
    await page.goto(base + '/ha_panel/host.html', {waitUntil: 'load'});
    const frame = await (await page.waitForSelector('iframe')).contentFrame();
    const panel = page.frameLocator('iframe');
    const home = () => panel.getByRole('heading', {level: 1, name: 'Køkkenalrum'}).waitFor();
    await home();
    await frame.waitForFunction(() => document.fonts.status === 'loaded');
    const back = async () => {
      await panel.getByRole('button', {name: 'Tilbage'}).tap();
      await sleep(150);
    };
    // Settled: no running finite animation, then two frames.
    let shown = frame;
    const settle = async () => {
      await sleep(250);
      await shown.waitForFunction(() => !document.getAnimations().some(animation =>
        animation.playState === 'running' && animation.effect?.getTiming().iterations !== Infinity), null,
      {timeout: 5000}).catch(() => {});
      await shown.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await sleep(150);
    };
    const shoot = async (name, capture = () => page.screenshot({animations: 'disabled', caret: 'hide',
      mask: [panel.locator('[data-diag]')], maskColor: '#888888'})) => {
      if (ONLY && !ONLY.has(name)) return;
      await settle();
      const actual = await capture();
      const file = path.join(BASELINES, `${name}.png`);
      if (UPDATE) {
        fs.mkdirSync(BASELINES, {recursive: true});
        fs.writeFileSync(file, actual);
        console.log(`  ${name}: baseline written`);
        return;
      }
      const out = env.artifactDir();
      if (!fs.existsSync(file)) {
        // A new screen has no picture to be judged by: it is told, never taken as its own baseline.
        fs.writeFileSync(path.join(out, `${name}.actual.png`), actual);
        console.log(`  ${name}: NO BASELINE (${out})`);
        failures.push(`${name} (no baseline)`);
        return;
      }
      const {ratio, diff, dimensions} = await compare(scratch, actual, fs.readFileSync(file));
      const percent = dimensions ? null : (ratio * 100).toFixed(3);
      if (!dimensions && ratio <= MAX_DIFF) {
        console.log(`  ${name}: ok (${percent} % differ)`);
        return;
      }
      fs.writeFileSync(path.join(out, `${name}.actual.png`), actual);
      if (diff) fs.writeFileSync(path.join(out, `${name}.diff.png`), Buffer.from(diff, 'base64'));
      const reason = dimensions ?? `${percent} % of the pixels`;
      console.log(`  ${name}: DIFFERS (${reason}; ${out})`);
      failures.push(name);
    };

    // Hjem.
    await panel.getByRole('button', {name: /^Vis kø · Holocene af Bon Iver/}).waitFor();
    // Hjem's three shortcuts are the add-on's picks for the moment.
    await panel.getByRole('button', {name: /^Musik, Forslag/}).waitFor();
    await shoot('hjem');
    // Lys.
    await panel.getByRole('button', {name: /^Lys/}).tap();
    // The lamp fold is closed whenever Lys opens (owner decision, 27 Nov).
    await panel.locator('[data-screen=lights]').getByRole('button', {name: /^Lamper/, expanded: false}).waitFor();
    await shoot('lys');
    // Lys: Stue (three lamps, two unplugged: the fold starts closed), »Sluk alt« → »Gendan lys«, and no link.
    const lys = panel.locator('[data-screen=lights]');
    await lys.locator('[data-room-id="stue"] button').first().tap();
    await lys.getByRole('region', {name: 'Stue'}).waitFor();
    await shoot('lys-stue');
    await lys.getByRole('button', {name: /^Lamper/}).tap();
    await lys.getByRole('switch', {name: /Mushroom/}).waitFor();
    await shoot('lys-stue-lamper');
    await lys.locator('[data-room-id="kokken"] button').first().tap();
    await lys.getByRole('button', {name: 'Sluk alle lys i hjemmet'}).tap();
    await lys.getByRole('button', {name: 'Gendan lyset i hjemmet som før slukning'}).waitFor();
    await page.waitForFunction(() => window.fakeHass.hass.states['light.stue_lampe'].state === 'off');
    await shoot('lys-slukket');
    await lys.getByRole('button', {name: 'Gendan lyset i hjemmet som før slukning'}).tap();
    await page.waitForFunction(() => window.fakeHass.hass.states['light.stue_lampe'].state === 'on');
    await lys.getByRole('button', {name: 'Sluk alle lys i hjemmet'}).waitFor();
    await page.evaluate(() => {
      window.fakeHass.setConnected(false);
    });
    // Without the link (after the 2 s grace) the rooms keep what HA last said, dimmed; the Svar key says it.
    await panel.locator('[data-svar-state=offline]').waitFor();
    await shoot('lys-ukendt');
    await page.evaluate(() => {
      window.fakeHass.setConnected(true);
    });
    await panel.locator('[data-svar-state=offline]').waitFor({state: 'detached'});
    await back();
    // One queue under Find musik, the room sheet, then Lyt nu and Radio from Hjem's tiles.
    await panel.getByRole('button', {name: /^Vis kø/}).first().tap();
    const music = panel.locator('[data-screen=find][data-place=center]');
    await music.getByRole('radio', {name: 'Kø', exact: true, checked: true}).waitFor();
    await music.getByRole('button', {name: /^Afspil 2 · /}).waitFor();
    await shoot('musik');
    await panel.getByRole('complementary', {name: 'Rummets musik'}).getByRole('button', {name: /^Højttaler: /}).tap();
    // The sheet's own »Luk« (React Aria's hidden dismiss button for screen readers has the same name).
    const close = panel.getByRole('dialog', {name: 'Afspil på'}).getByRole('button', {name: 'Luk'});
    await close.waitFor();
    await shoot('musik-afspil-paa');
    await close.tap();
    await close.waitFor({state: 'detached'});
    await back();
    await home();
    await panel.locator('#home-view').getByRole('button', {name: /^Musik, /}).locator('[data-widget-title]').tap();
    const find = panel.locator('[data-screen=find]');
    // Opening the music widget after a direct visit to Kø restores Lyt nu and the first collection.
    await find.getByRole('radio', {name: 'Lyt nu', exact: true, checked: true}).waitFor();
    await find.getByRole('button', {name: 'Åbn Rainy Jazz', exact: true}).waitFor();
    await find.getByRole('group', {name: 'Fortsæt', exact: true})
      .getByRole('button', {name: /^(Åbn|Afspil) /}).nth(5).waitFor();
    await shoot('find-musik');
    // A row scrolled into its middle fades at both ends, on its frame that does not scroll (owner, 30 Nov: while a
    // shelf was dragged both fades went; the fades follow the scroll position only).
    const masks = await frame.evaluate(async () => {
      const row = document.querySelector('[data-screen=find] [data-pv-fade] [data-pv-scroll=x]');
      row.scrollLeft = 160;
      for (let wait = 0; wait < 40 && row.parentElement.dataset.edge !== 'start end'; wait++)
        await new Promise(resolve => setTimeout(resolve, 25));
      const shown = [row.parentElement.dataset.edge, getComputedStyle(row.parentElement).maskImage,
        getComputedStyle(row).maskImage];
      row.scrollLeft = 0;
      return shown;
    });
    assert.equal(masks[0], 'start end');
    assert.match(masks[1], /gradient/, 'a row in its middle fades at both ends');
    assert.equal(masks[2], 'none', 'the scroller itself carries no mask');
    await back();
    await home();
    await panel.locator('#home-view').getByRole('button', {name: /^Radio, /}).tap();
    const radio = panel.locator('[data-screen=radio]');
    await radio.getByRole('button', {name: /^P3/}).waitFor();
    await shoot('radio');
    // A station plays: the hero in its colour, the needle on the scale, the player in radio mode.
    await radio.getByRole('button', {name: /^P8 Jazz/}).tap();
    await radio.locator('[data-radio-phase=spiller] [data-needle]').waitFor();
    await shoot('radio-spiller');
    await panel.getByRole('complementary', {name: 'Rummets musik'}).getByRole('button', {name: 'Stop'}).tap();
    // Stopped, the station stays for 10 minutes (»Stoppet«).
    await radio.locator('[data-radio-phase=stoppet]').waitFor();
    // The room's speaker plays its track again, as before the radio (the other screens are drawn with it).
    await page.evaluate(() => {
      window.fakeHass.patch('media_player.kokkenalrum', 'playing', {media_title: 'Holocene', media_artist: 'Bon Iver',
        media_content_id: 'spotify:track:0', volume_level: 0.3, podconnect_source: 'spotify',
        supported_features: 1 | 4 | 16 | 32 | 16384});
    });
    await panel.getByRole('button', {name: /^Vis kø · Holocene af Bon Iver/}).waitFor();
    await back();
    await home();
    // Vejr.
    await panel.getByRole('button', {name: /^Vejr, Let skyet/}).tap();
    await panel.locator('[data-screen=weather]').getByRole('heading').first().waitFor();
    // G7 #13: the add-on's AI advice (podvoice.weather_advice), started once on the visit, in A-Vejr's slot.
    await panel.locator('[data-screen=weather]').getByLabel(/^AI-råd baseret på vejrudsigten: /).waitFor();
    assert.deepEqual(await page.evaluate(() => window.fakeHass.calls.filter(call => call.service === 'weather_advice')
      .map(call => call.data)), [{start: true}]);
    // At the top, the hairline under the topbar is not there (owner, 30 Nov: only while content scrolls under it).
    // Hjem, scrolled, had one: it fades with the move to this screen.
    await frame.waitForFunction(() =>
      getComputedStyle(document.querySelector('[data-scroll-divider]')).opacity === '0', null, {timeout: 1000});
    // Owner, 30 Nov: no hour is ever cut (»21.«): every hour the row shows lies whole inside the hero's content box.
    const hours = await frame.evaluate(() => {
      const row = document.querySelector('[data-screen=weather] [role=list]');
      const hero = row.closest('[data-weather-state]').getBoundingClientRect();
      const inside = {left: hero.left + 32, right: hero.right - 32};
      const frame = row.getBoundingClientRect();
      return [...row.querySelectorAll('[role=listitem]')].map(cell => cell.getBoundingClientRect())
        .filter(cell => cell.right > frame.left + 0.5 && cell.left < frame.right - 0.5)
        .map(cell => ({left: cell.left - inside.left, right: inside.right - cell.right}));
    });
    assert.equal(hours.length, 5, 'five whole hours show');
    for (const cell of hours) assert(cell.left >= -0.5 && cell.right >= -0.5, `an hour is cut: ${JSON.stringify(cell)}`);
    await shoot('vejr');
    // The rest of Vejr under the fold: »De næste dage« and the source.
    await frame.evaluate(() => {
      const view = document.querySelector('#weather-view');
      for (let node = view?.parentElement; node; node = node.parentElement) {
        if (node.scrollHeight > node.clientHeight + 5 && /auto|scroll/.test(getComputedStyle(node).overflowY)) {
          node.scrollTop = node.scrollHeight;
          break;
        }
      }
    });
    await sleep(300);
    await shoot('vejr-dage');
    // D and E (owner, 30 Nov): while scrolled, the shell's one hairline lies exactly on the topbar's foot and runs the
    // stage's full width (edge to edge, over the player column); the screen's scroll indicator runs in its own lane
    // right of the content, never over a card.
    const lines = await frame.evaluate(() => {
      const bar = document.querySelector('nav[aria-label="Visning"]').getBoundingClientRect();
      const screen = document.querySelector('[data-screen=weather]');
      const dividers = document.querySelectorAll('[data-scroll-divider]');
      const divider = dividers[0];
      const line = divider.getBoundingClientRect();
      const stage = document.body.getBoundingClientRect();
      const content = document.querySelector('#weather-view').getBoundingClientRect();
      return {count: dividers.length, barFoot: bar.bottom, top: line.top, left: line.left, right: line.right,
        shown: getComputedStyle(divider).opacity, stageLeft: stage.left, stageRight: stage.right,
        lane: screen.getBoundingClientRect().right - content.right};
    });
    assert.equal(lines.count, 1, 'one hairline for every screen');
    assert.equal(Math.round(lines.top), Math.round(lines.barFoot), 'the hairline lies on the topbar\'s foot');
    assert.equal(lines.shown, '1', 'the hairline shows while the screen is scrolled');
    assert.deepEqual([Math.round(lines.left), Math.round(lines.right)],
      [Math.round(lines.stageLeft), Math.round(lines.stageRight)], 'the hairline spans the stage edge to edge');
    assert(lines.lane >= 12, `the scroll indicator has its own lane beside the content (${lines.lane} px)`);
    await back();
    // Timer: the draft, the full-screen alarm, the page's own done state, and running again (»Start igen«; the
    // running timer's chip stays in the topbar for the screens after it).
    await panel.getByRole('button', {name: /^Timer/}).tap();
    const timers = panel.locator('[data-screen=timers]');
    await timers.getByRole('button', {name: '5 min', exact: true}).tap();
    // G7 #15: the chosen preset reads as chosen, and the draft is the L hero's 458 (as the running face).
    assert.equal(await timers.getByRole('button', {name: '5 min', exact: true}).getAttribute('aria-pressed'), 'true');
    assert.equal(Math.round((await timers.getByRole('form', {name: 'Ny timer'}).boundingBox()).height), 458);
    await shoot('timer-ny');
    await timers.getByRole('button', {name: 'Start timer'}).tap();
    await timers.getByRole('article', {name: /^Timer · /}).waitFor();
    await page.evaluate(() => {
      window.fakeHass.finishTimers();
    });
    const alarm = panel.getByRole('alertdialog', {name: 'Tiden er gået'});
    await alarm.waitFor();
    await shoot('timer-alarm');
    await alarm.getByRole('button', {name: 'Luk visning'}).tap();
    await alarm.waitFor({state: 'detached'});
    await timers.getByRole('button', {name: /^Start igen/}).waitFor();
    await shoot('timer-faerdig');
    await timers.getByRole('button', {name: /^Start igen/}).tap();
    await timers.getByText(/5:00|4:59/).first().waitFor();
    // G7 #15: the running time is in PodView's own type, in figures of one width; ±1 min is one
    // stepper, − before + (owner, 6 Dec).
    const face = timers.locator('article[data-status=running]');
    assert.match(await face.locator('[data-pv-digit]').first().evaluate(node => getComputedStyle(node)
      .fontVariantNumeric), /tabular-nums/);
    assert.deepEqual(await face.getByRole('button', {name: /^1 minut m/})
      .evaluateAll(keys => keys.map(key => key.getAttribute('aria-label'))), ['1 minut mindre', '1 minut mere']);
    await shoot('timer');
    await back();
    // Robot while it cleans, and its confirmation step.
    await page.evaluate(() => {
      window.fakeHass.patch('vacuum.qrevo', 'cleaning');
    });
    await panel.locator('#home-robot').tap();
    const robot = panel.locator('[data-screen=robot]');
    await robot.getByRole('radiogroup', {name: 'Sugeevne'}).waitFor();
    await shoot('robot');
    // 30 Nov: while it cleans, »Rum« is the same room chips as when choosing, locked, the trip's rooms chosen.
    const top = robot.getByRole('heading', {name: 'Rengør', exact: true});
    await robot.getByRole('group', {name: 'Rum på denne tur'}).scrollIntoViewIfNeeded();
    await shoot('robot-rum-laast');
    await top.scrollIntoViewIfNeeded();
    // »Mere ▾« folds out what else is possible now (A-Robot, Robot-Mere).
    await robot.getByRole('button', {name: 'Mere'}).tap();
    await robot.getByRole('button', {name: 'Kør til basen'}).waitFor();
    await sleep(400);
    await shoot('robot-mere');
    await robot.getByRole('button', {name: 'Kør til basen'}).tap();
    const ask = panel.getByRole('alertdialog', {name: 'Kør til basen?'});
    await ask.waitFor();
    await shoot('robot-bekraeft');
    await ask.getByRole('button', {name: 'Behold turen'}).tap();
    await ask.waitFor({state: 'detached'});
    // The robot's other states (A-Robot, Robot-Pause/Fejl/Ukendt): the hero says each as its title.
    for (const [state, name, title] of [['docked', 'robot-oplader', 'I basen'], ['paused', 'robot-pause', 'På pause'],
      ['error', 'robot-fejl', 'Robotten melder en fejl'], ['unavailable', 'robot-ukendt', 'Status ukendt']]) {
      await page.evaluate(value => {
        window.fakeHass.patch('vacuum.qrevo', value);
      }, state);
      await robot.getByRole('heading', {name: title, exact: true}).waitFor();
      await sleep(300);
      if (state === 'docked') {
        // G7 #6/#17: docked, the hero has a primary that starts (every room, once) and »Mere ▾« beside it.
        const start = robot.locator('#robot-hero [data-action-id=start]');
        assert.equal(await start.textContent(), 'Start · alle rum');
        assert.equal(await start.isDisabled(), false);
        await robot.locator('#robot-hero').getByRole('button', {name: 'Mere'}).waitFor();
      }
      await shoot(name);
      if (state === 'docked') {
        // 30 Nov: choosing rooms, and each Type with the pre-React screen's choices; every row's segments share
        // one width (the longest row's options across the width).
        const rooms = robot.getByRole('group', {name: 'Vælg rum'});
        await rooms.getByRole('button', {name: 'Køkkenalrum'}).tap();
        await robot.getByRole('heading', {name: 'Rengøringsvalg'}).scrollIntoViewIfNeeded();
        await shoot('robot-valg');
        for (const [type, shot] of [['Støvsug', 'robot-valg-stoevsug'], ['Vask', 'robot-valg-vask'],
          ['Støvsug og vask', null]]) {
          await robot.getByRole('group', {name: 'Type'}).getByRole('button', {name: type, exact: true}).tap();
          if (shot) await shoot(shot);
          const cut = await robot.getByRole('radio').evaluateAll(radios => radios
            .map(radio => radio.querySelector('span:last-child'))
            .filter(span => span && span.scrollWidth > span.clientWidth + 0.5).map(span => span.textContent));
          assert.deepEqual(cut, [], `every choice stands whole in ${type}`);
        }
        await rooms.getByRole('button', {name: 'Køkkenalrum'}).tap();
        await robot.getByRole('heading', {name: title, exact: true}).scrollIntoViewIfNeeded();
      }
    }
    await page.evaluate(() => {
      window.fakeHass.patch('vacuum.qrevo', 'cleaning');
    });
    await robot.getByRole('heading', {name: 'Rengør', exact: true}).waitFor();
    await back();
    await home();
    // Tesla (A-Tesla, Tesla-Handling, Tesla-Lader; the redesign v4, 2 Dec: Robot's L anatomy).
    await panel.locator('#home-vehicle').tap();
    const car = panel.locator('[data-screen=vehicle]');
    const heroBox = car.getByRole('region', {name: 'Bilens status'});
    await heroBox.locator('[data-car-key=door]').waitFor();
    // The hero's foot as Robot's: the facts at the left, two K-Btn 56 at the right (the primary last, 32 from the
    // edge); every word stands whole and the car rides above them (no key on a wheel). Its words are black.
    const cutKeys = await heroBox.locator('[data-car-key]').evaluateAll(keys => keys
      .flatMap(key => [...key.querySelectorAll('span')])
      .filter(span => !span.children.length && span.scrollWidth > span.clientWidth + 0.5)
      .map(span => span.textContent));
    assert.deepEqual(cutKeys, [], 'the hero keys\' words are not cut');
    const [keys, art] = await Promise.all([heroBox.locator('[data-hero-footer]').boundingBox(),
      heroBox.locator('svg[viewBox="0 0 540 168"]').boundingBox()]);
    assert.ok(keys.y >= art.y + art.height - 1, 'the car rides above the hero\'s keys');
    const [hero, lock, trunkKey] = await Promise.all([heroBox.boundingBox(),
      heroBox.locator('[data-car-key=door]').boundingBox(), heroBox.locator('[data-car-key=trunk]').boundingBox()]);
    assert.ok(Math.abs(hero.x + hero.width - 32 - (lock.x + lock.width)) < 0.5 && lock.height === 56
      && trunkKey.x + trunkKey.width + 12 <= lock.x + 0.5,
    'the lock\'s key last, 32 from the edge, 12 after the trunk\'s');
    assert.equal(await heroBox.getByRole('heading').evaluate(node => getComputedStyle(node).color),
      'rgb(23, 23, 26)');
    await shoot('bil');
    // Klima (the owner, 2 Dec v3: before the events): its switch in the head; while it is on, the kit's 44 stepper
    // and segments of one width (the seats' four levels; Fra/Til and the stepper take two of them), labels on one
    // line, the seats' words whole.
    await page.evaluate(() => {
      window.fakeHass.patch('climate.model_y_climate', 'heat_cool');
    });
    await car.getByRole('heading', {name: 'Klima tændt', exact: true}).waitFor();
    const climate = car.getByRole('region', {name: 'Klima', exact: true});
    await climate.getByRole('radiogroup', {name: 'Afrim ruder'}).scrollIntoViewIfNeeded();
    const cutSeats = await climate.getByRole('radio').evaluateAll(radios => radios
      .map(radio => radio.querySelector('span'))
      .filter(span => span && span.scrollWidth > span.clientWidth + 0.5).map(span => span.textContent));
    assert.deepEqual(cutSeats, [], 'seat levels are not ellipsised');
    const labels = await climate.locator('[id]').evaluateAll(nodes => nodes
      .filter(node => node.closest('[role=radiogroup]') === null && node.tagName === 'SPAN')
      .filter(node => node.getBoundingClientRect().height > 1.5 * parseFloat(getComputedStyle(node).lineHeight))
      .map(node => node.textContent));
    assert.deepEqual(labels, [], 'Klima\'s labels stand on one line');
    assert.deepEqual(await climate.getByRole('radiogroup').evaluateAll(groups => groups
      .map(group => group.getAttribute('data-slots'))), ['4/4', '4/4', '2/4']);
    // The stepper is »Afrim ruder«'s twin: as wide and as high, on one left edge.
    const [stepper, defrost] = await Promise.all([climate.locator('[data-stepper-size="44"]').boundingBox(),
      climate.getByRole('radiogroup', {name: 'Afrim ruder'}).boundingBox()]);
    assert.ok(Math.abs(stepper.width - defrost.width) < 0.5 && Math.abs(stepper.height - defrost.height) < 0.5
      && Math.abs(stepper.x - defrost.x) < 0.5, 'the stepper lines up with »Afrim ruder«');
    await shoot('bil-klima');
    await page.evaluate(() => {
      window.fakeHass.patch('climate.model_y_climate', 'off');
    });
    await car.getByRole('heading', {name: 'Sover', exact: true}).waitFor();
    await heroBox.scrollIntoViewIfNeeded();
    await sleep(300);
    // A finger holds the key; the question is VoiceOver's and the keyboard's.
    await heroBox.locator('[data-car-key=door]').press('Enter');
    const unlock = panel.getByRole('alertdialog', {name: 'Lås bilen op?'});
    await unlock.waitFor();
    await shoot('bil-bekraeft');
    await unlock.getByRole('button', {name: 'Annuller'}).tap();
    await unlock.waitFor({state: 'detached'});
    // Charging is the status line under the car's own state (the owner, 2 Dec v3), never the title.
    await page.evaluate(() => {
      window.fakeHass.patch('sensor.model_y_charging', 'charging');
    });
    await heroBox.getByText(/^Lader · 11 kW/).waitFor();
    await car.getByRole('heading', {name: 'Parkeret', exact: true}).waitFor();
    await sleep(300);
    await shoot('bil-lader');
    await page.evaluate(() => {
      window.fakeHass.patch('sensor.model_y_charging', 'disconnected');
    });
    // The fake car sleeps when it neither charges nor heats: the Tesla app's »Sover«.
    await car.getByRole('heading', {name: 'Sover', exact: true}).waitFor();
    // Tesla-RobotFejl: another domain's fault is the red badge by the clock; a press goes there.
    await page.evaluate(() => {
      window.fakeHass.patch('vacuum.qrevo', 'error');
    });
    await panel.getByRole('button', {name: 'Robotfejl. Gå til Robotstøvsuger'}).waitFor();
    await sleep(500);
    await shoot('bil-robotfejl');
    await page.evaluate(() => {
      window.fakeHass.patch('vacuum.qrevo', 'cleaning');
    });
    await panel.getByRole('button', {name: 'Robotfejl. Gå til Robotstøvsuger'}).waitFor({state: 'detached'});
    // The trunk asks in the unlock dialog's words: the question and the action, the outline red key because it opens
    // the car.
    await heroBox.locator('[data-car-key=trunk]').press('Enter');
    const trunk = panel.getByRole('alertdialog', {name: 'Åbn bagagerummet?'});
    await trunk.waitFor();
    await shoot('bil-bagagerum-bekraeft');
    await trunk.getByRole('button', {name: 'Annuller'}).tap();
    await trunk.waitFor({state: 'detached'});
    await back();
    // Svar.
    await panel.getByRole('button', {name: 'Se tidligere svar'}).tap();
    await panel.locator('[data-screen=answers]').getByRole('button', {name: /En rolig morgen/}).waitFor();
    await shoot('svar');
    // Svar's states (A-SvarKort, Kit-SvarKnap): a follow-up as a card of its own in the session's stack, the card being built, the voice
    // listening and a failed answer in the key, every answer form, and the empty history beside the player.
    const answers = panel.locator('[data-screen=answers]');
    const addon = async (change, check, arg = null) => {
      await page.evaluate(change, arg);
      await check();
    };
    const moon = answers.getByRole('button', {name: /Hvor langt er der til Månen/});
    const phase = value => window.fakeHass.patch('sensor.podvoice_voice_phase', value, {rooms: {kokken: value}});
    await addon(() => {
      window.addonAnswers.followUp = true;
      window.fakeHass.pushAll('podvoice/answers_subscribe');
    }, async () => {
      // An answer from another conversation never opens by itself: its row says »2 svar«, and a tap opens it.
      await answers.getByRole('button', {name: /^Vis nyeste svar/}).waitFor();
      await moon.tap();
      await answers.locator('[data-answer-session="2"]').waitFor();
    });
    await shoot('svar-opfoelg');
    // A session of three visual answers (text, weather, music): three whole cards, the newest on top.
    await addon(() => {
      window.addonAnswers.session = true;
      window.fakeHass.pushAll('podvoice/answers_subscribe');
    }, async () => {
      await answers.getByRole('button', {name: /^Vis nyeste svar/}).tap();
      await answers.locator('[data-answer-session="3"]').waitFor();
    });
    await sleep(300);
    await shoot('svar-samtale');
    await addon(() => {
      window.addonAnswers.session = false;
      window.fakeHass.pushAll('podvoice/answers_subscribe');
    }, () => answers.locator('[data-answer-session="3"]').waitFor({state: 'detached'}));
    await addon(phase, () => panel.locator('[data-svar-state=lytter]').waitFor(), 'listening');
    await shoot('svar-lytter');
    await addon(() => {
      window.addonAnswers.pending = true;
      window.fakeHass.patch('sensor.podvoice_voice_phase', 'thinking', {rooms: {kokken: 'thinking'}});
      window.fakeHass.pushAll('podvoice/answers_subscribe');
    }, () => answers.getByText('Svarer…').waitFor());
    await shoot('svar-bygger');
    await moon.tap();
    await answers.locator('[data-answer-session="2"]').waitFor();
    await addon(() => {
      window.addonAnswers.pending = false;
      window.addonAnswers.followUp = false;
      window.fakeHass.patch('sensor.podvoice_voice_phase', 'error', {rooms: {kokken: 'error'}});
      window.fakeHass.pushAll('podvoice/answers_subscribe');
    }, () => answers.getByText('Svaret kom ikke frem').waitFor());
    await shoot('svar-fejl');
    await addon(() => {
      window.fakeHass.patch('sensor.podvoice_voice_phase', 'rest', {rooms: {kokken: 'rest'}});
      window.addonAnswers.forms = true;
      window.fakeHass.pushAll('podvoice/answers_subscribe');
    }, () => answers.getByRole('button', {name: /El Clásico/}).waitFor());
    for (const [name, title] of [['resultat', 'El Clásico'], ['billede', 'En pause ved vandet'],
      ['diagram', 'Gear ændrer'], ['trin', 'Fold et papirfly'], ['tjekliste', 'Klar til at lave et kort'],
      ['tekst', 'Skal jeg tage en jakke med']]) {
      await answers.getByRole('button', {name: new RegExp(title)}).tap();
      await answers.locator('[data-answer-card]').filter({hasText: title}).waitFor();
      await shoot(`svar-${name}`);
    }
    await addon(() => {
      window.addonAnswers.forms = false;
      window.addonAnswers.state = 'empty';
      window.fakeHass.pushAll('podvoice/answers_subscribe');
    }, () => answers.getByText('Ingen svar endnu').waitFor());
    await shoot('svar-tom');
    await page.evaluate(() => {
      window.addonAnswers.state = 'ready';
      window.fakeHass.pushAll('podvoice/answers_subscribe');
    });
    await back();
    // Opskrifter (A-Opskrifter, Opskrifter-Bog, A-Opskrift, Opskrift-TimerKoerer): the catalogue, a recipe before
    // and while it is cooked (step 2 with its timer key, a step timer running), Udforsk, and the catalogue's band.
    await panel.locator('#home-recipes').tap();
    const recipes = panel.locator('[data-screen=recipes]');
    await recipes.getByRole('button', {name: /^Burgerboller/}).waitFor();
    await shoot('opskrifter');
    await recipes.getByRole('button', {name: /^Burgerboller/}).tap();
    const recipeView = panel.locator('[data-screen=recipe]');
    await recipeView.getByRole('button', {name: 'Start opskrift'}).waitFor();
    await shoot('opskrift');
    // »Slet opskrift« (owner, 30 Nov): a quiet key at the very bottom of the page, and the kit's confirmation.
    await recipeView.getByRole('button', {name: 'Slet opskrift'}).scrollIntoViewIfNeeded();
    await sleep(300);
    await shoot('opskrift-bund');
    await recipeView.getByRole('button', {name: 'Slet opskrift'}).tap();
    const deleteAsk = panel.getByRole('alertdialog', {name: 'Slet "Burgerboller"?'});
    await deleteAsk.waitFor();
    await sleep(400);
    await shoot('opskrift-slet');
    await deleteAsk.getByRole('button', {name: 'Annuller'}).tap();
    await deleteAsk.waitFor({state: 'detached'});
    await frame.evaluate(() => {
      document.querySelector('[data-screen=recipe]').scrollTop = 0;
    });
    await sleep(300);
    await recipeView.getByRole('button', {name: 'Markér trin 1 færdigt'}).tap();
    await recipeView.getByRole('button', {name: '350 ml koldt vand'}).tap();
    await recipeView.getByRole('button', {name: 'Start timer på 30 min'}).waitFor();
    await shoot('opskrift-igang');
    await recipeView.getByRole('button', {name: 'Start timer på 30 min'}).tap();
    await recipeView.getByRole('button', {name: /^Timer kører/}).waitFor();
    await shoot('opskrift-timer');
    await back();
    await recipes.locator('#recipe-resume').waitFor();
    await shoot('opskrifter-igang');
    await recipes.getByRole('radio', {name: 'Udforsk', checked: false}).tap();
    await recipes.getByRole('group', {name: 'Udforsk opskrifter'}).waitFor();
    await shoot('opskrifter-udforsk');
    await recipes.getByRole('radio', {name: 'Katalog', checked: false}).tap();
    await recipes.getByRole('list', {name: 'Alle opskrifter'}).waitFor();
    await back();
    await home();
    // Skærm og enhed (A-Skaerm) from the clock: the wall's brightness through the Companion app's kiosk mode.
    await panel.getByRole('button', {name: /Skærm og enhed$/}).tap();
    const sheet = panel.getByRole('dialog', {name: 'Skærm og enhed'});
    await sheet.waitFor();
    await sheet.locator('[data-photo-album]').getByText(/billeder · opdateret/).waitFor();
    // »Om skærmen« is closed when the sheet opens.
    await shoot('skaerm');
    // Natskærm's own view, pushed inside the sheet; »Tilbage« returns.
    await sheet.getByRole('button', {name: /^Natskærm, /}).tap();
    const nightView = panel.getByRole('dialog', {name: 'Natskærm'});
    await nightView.getByRole('slider', {name: 'Lysstyrke om natten'}).waitFor();
    await shoot('skaerm-natskaerm');
    await nightView.getByRole('button', {name: 'Tilbage'}).tap();
    await sheet.waitFor();
    await sheet.getByRole('button', {name: 'Om skærmen'}).tap();
    // G7 #23: the room row says »Rum«; the build is the labelled »Version« row.
    await sheet.getByText('Rum', {exact: true}).waitFor();
    await sheet.getByText('Version', {exact: true}).waitFor();
    await new Promise(resolve => setTimeout(resolve, 600));
    await shoot('skaerm-om');
    await page.keyboard.press('Escape');
    await panel.getByRole('dialog', {name: 'Skærm og enhed'}).waitFor({state: 'detached'});
    // Ro.
    await panel.getByRole('button', {name: 'Gå til Ro'}).tap();
    await frame.waitForSelector('#photo-view', {state: 'visible'});
    await sleep(800);
    await shoot('ro');
    // Lys without lights in HA: »Ikke forbundet« with »Opdater lys«.
    // Ro opens Hjem with a tap or a swipe up.
    await page.mouse.move(600, 560);
    await page.mouse.down();
    await page.mouse.move(600, 160, {steps: 10});
    await page.mouse.up();
    await home();
    await page.evaluate(() => {
      window.fakeHass.removeEntities(Object.keys(window.fakeHass.hass.states).filter(id => id.startsWith('light.')));
    });
    await panel.getByRole('button', {name: /^Lys, Ikke forbundet/}).tap();
    await panel.getByRole('button', {name: 'Opdater lys'}).waitFor();
    await shoot('lys-ikke-forbundet');

    // Find musik without AI (the add-on is away): the day part's own theme under the same title, no tag;
    // then a search with mixed results (a top result and songs, then playlists, albums and artists). A fresh page,
    // so the AI picks are read again (they are kept per day part).
    await page.goto(base + '/ha_panel/host.html', {waitUntil: 'load'});
    shown = await (await page.waitForSelector('iframe')).contentFrame();
    await home();
    await page.evaluate(() => {
      window.fakeFindMusic.addon = 'down';
    });
    await panel.locator('#home-view').getByRole('button', {name: /^Musik, /}).locator('[data-widget-title]').tap();
    const plain = panel.locator('[data-screen=find]');
    await plain.getByRole('group', {name: 'Til torsdag eftermiddag'}).getByRole('button').first().waitFor();
    await plain.getByRole('group', {name: 'Fortsæt', exact: true})
      .getByRole('button', {name: /^(Åbn|Afspil) /}).nth(5).waitFor();
    await page.waitForFunction(() => window.fakeHass.calls.some(call => call.service === 'music_picks'));
    await shoot('find-musik-uden-ai');
    const field = plain.getByRole('searchbox', {name: 'Søg efter musik'});
    await field.tap();
    await field.fill('bon iver');
    await field.press('Enter');
    await plain.getByRole('group', {name: 'Kunstnere'}).or(plain.getByRole('group', {name: 'Albums'})).first()
      .waitFor();
    await field.blur();
    await shoot('find-musik-soeg');

    // Opskrifter's »Tilføj opskrift« (RECIPES-12E): the catalogue's foot, the sheet at the top in each state, its
    // »Uploadhistorik«, »Opsæt iPhone« with the code and ready, a new card marked »Ny«, the empty catalogue and the
    // toolbar with five categories, on their own loads, so nothing above sees the added recipes.
    const addShots = ['opskrifter-bund', 'opskrift-tilfoej', 'opskrift-fejl', 'opskrift-fejl-proev-igen',
      'opskrift-gemt', 'opskrifter-ny', 'opskrift-henter', 'opskrift-historik', 'opskrift-fra-iphone',
      'opskrift-iphone-klar'];
    // Their own browser context: a page loaded again under the fixed clock starts motion's animations in the future
    // (the clock counts from the context's first page), so a sheet could never close; a new context starts at zero.
    const addContext = await browser.newContext({hasTouch: true, viewport: {width: 1180, height: 820},
      timezoneId: 'Europe/Copenhagen', locale: 'da-DK', reducedMotion: 'reduce'});
    await addContext.clock.setFixedTime(NOW);
    await addContext.route(url => url.protocol === 'https:', route =>
      route.request().resourceType() === 'image'
        ? route.fulfill({status: 200, contentType: 'image/gif', body: PIXEL}) : route.continue());
    const addPage = await addContext.newPage();
    await env.restingTaps(addPage);
    addPage.on('pageerror', error => errors.push(error.message));
    const addPanel = addPage.frameLocator('iframe');
    const addShoot = name => shoot(name, () => addPage.screenshot({animations: 'disabled', caret: 'hide',
      mask: [addPanel.locator('[data-diag]')], maskColor: '#888888'}));
    const recipesPage = async query => {
      await addPage.goto(base + '/ha_panel/host.html' + query, {waitUntil: 'load'});
      const own = await (await addPage.waitForSelector('iframe')).contentFrame();
      shown = own;
      await own.waitForFunction(() => document.fonts.status === 'loaded');
      await addPanel.getByRole('heading', {level: 1, name: 'Køkkenalrum'}).waitFor();
      await addPanel.locator('#home-recipes').tap();
      return own;
    };
    if (!ONLY || addShots.some(name => ONLY.has(name))) {
      const own = await recipesPage('');
      const list = addPanel.locator('[data-screen=recipes]');
      await list.getByRole('list', {name: 'Alle opskrifter'}).waitFor();
      await own.evaluate(() => {
        const scroller = document.querySelector('[data-screen=recipes] [data-pv-scroll]')
          ?? document.querySelector('[data-screen=recipes]');
        scroller.scrollTop = scroller.scrollHeight;
      });
      await sleep(300);
      await addShoot('opskrifter-bund');
      await own.evaluate(() => {
        const scroller = document.querySelector('[data-screen=recipes] [data-pv-scroll]')
          ?? document.querySelector('[data-screen=recipes]');
        scroller.scrollTop = 0;
      });
      await sleep(200);
      const addSheet = addPanel.getByRole('dialog');
      const field = addSheet.getByRole('textbox', {name: 'Opskriftens link'});
      const status = addSheet.locator('[data-add-status]');
      const send = async (link, text) => {
        await field.fill(link);
        await addSheet.getByRole('button', {name: /^(Tilføj|Prøv igen)$/}).tap();
        await status.filter({hasText: text}).waitFor({timeout: 10000});
      };
      await list.getByRole('button', {name: 'Tilføj opskrift'}).tap();
      await addPanel.getByRole('dialog', {name: 'Tilføj opskrift'}).waitFor();
      await addShoot('opskrift-tilfoej');
      await send('https://www.valdemarsro.dk/ikke-opskrift', 'Jeg kunne ikke læse opskriften.');
      await addShoot('opskrift-fejl');
      await send('https://www.valdemarsro.dk/afvist', 'Siden lader mig ikke hente opskriften.');
      await addShoot('opskrift-fejl-proev-igen');
      await addPage.evaluate(() => {
        window.fakeRecipes.addState.title = 'Æblekage';
      });
      await send('https://www.valdemarsro.dk/aeblekage', 'Gemt: Æblekage');
      await addShoot('opskrift-gemt');
      await addSheet.getByRole('button', {name: 'Færdig'}).tap();
      await addSheet.waitFor({state: 'detached'});
      await list.getByRole('button', {name: /^Æblekage, ny,/}).waitFor();
      await addShoot('opskrifter-ny');
      await list.getByRole('button', {name: 'Tilføj opskrift'}).tap();
      await addPanel.getByRole('dialog', {name: 'Tilføj opskrift'}).waitFor();
      await addPage.evaluate(() => {
        Object.assign(window.fakeRecipes.addState, {slowMs: 600000, title: 'Langsom gryde'});
      });
      await send('https://www.valdemarsro.dk/langsom', 'Henter opskriften fra siden …');
      await addShoot('opskrift-henter');
      await addSheet.getByRole('button', {name: /^Uploadhistorik/}).tap();
      await addPanel.getByRole('dialog', {name: 'Uploadhistorik'}).getByRole('list', {name: 'Seneste uploads'}).waitFor();
      await addShoot('opskrift-historik');
      await addSheet.getByRole('button', {name: 'Tilbage'}).tap();
      await addPanel.getByRole('dialog', {name: 'Tilføj opskrift'}).waitFor();
      await addSheet.getByRole('button', {name: 'Opsæt iPhone'}).tap();
      const phone = addPanel.getByRole('dialog', {name: 'Opsæt iPhone'});
      await phone.getByRole('img').waitFor();
      await addPanel.getByRole('dialog', {name: 'Tilføj opskrift'}).waitFor({state: 'detached'});
      await addShoot('opskrift-fra-iphone');
      await addPage.evaluate(() => {
        window.fakeRecipes.phoneEvent(window.fakeHass, {event: 'connected', phones: ['Mors iPhone']});
      });
      await phone.getByText('Mors iPhone er klar').waitFor();
      await addShoot('opskrift-iphone-klar');
    }
    if (!ONLY || ONLY.has('opskrifter-tom')) {
      await recipesPage('?recipes=empty');
      await addPanel.locator('[data-screen=recipes]').getByRole('button', {name: 'Tilføj opskrift'}).waitFor();
      await addShoot('opskrifter-tom');
    }
    if (!ONLY || ONLY.has('opskrifter-5-kategorier')) {
      await recipesPage('?recipes=five');
      await addPanel.locator('[data-screen=recipes]').getByRole('radio', {name: 'Kager'}).waitFor();
      await addShoot('opskrifter-5-kategorier');
    }
    await addContext.close();

    // The kit (src/ui, docs/PODVIEW-PARITY.md G1): every piece of the kit gallery at the stage's own size, without
    // safe areas, as it was laid next to the design canvas's boards (the canvas pictures are in
    // tests/browser/ha_panel/reference/). A kit piece that drifts from its baseline fails here.
    await page.goto(base + '/ha_panel/host.html?kit=1&safeTop=0px&safeBottom=0px', {waitUntil: 'load'});
    const kitFrame = await (await page.waitForSelector('iframe')).contentFrame();
    shown = kitFrame;
    await kitFrame.waitForSelector('[data-gallery="vejr-frisk"]');
    await kitFrame.waitForFunction(() => document.fonts.status === 'loaded');
    // No widget title is cut short at any size (K-Widget: »Opskrifter ›« stands whole in an S widget).
    const cut = await kitFrame.evaluate(() => [...document.querySelectorAll('[data-widget-title]')]
      .filter(node => node.scrollWidth > node.clientWidth + 0.5).map(node => node.textContent));
    assert.deepEqual(cut, [], 'widget titles are not ellipsised');
    // G7 #18: the Musik widget's lines stand whole too (»Regnvejr og t…«, »Dagens AI-valg · …« and »Fortsæt og
    // playli…« were cut): the copy fits the S widget, as on the canvas.
    // Tesla too, in every state (W-tesla-*): on Green »Status ukend…« stood cut beside a lone amber dot.
    const cutLines = await kitFrame.evaluate(() => [...document.querySelectorAll(
      '[data-kind=musik] [data-widget-prim], [data-kind=musik] [data-widget-ctx], ' +
      '[data-kind=tesla] [data-widget-prim], [data-kind=tesla] [data-widget-ctx]')]
      // The large Musik card's words are never clipped: »Find musik« may reach 1 px past its own column.
      .filter(node => node.scrollWidth > node.clientWidth + (getComputedStyle(node).overflowX === 'visible' ? 2 : 0.5)).map(node => node.textContent));
    assert.deepEqual(cutLines, [], 'Musik and Tesla widget lines are not ellipsised');
    // »Tiden er gået« is the timer card's widest title: it ends inside the card's own padding, as every other.
    const past = await kitFrame.evaluate(() => [...document.querySelectorAll('[data-timer-title]')]
      .filter(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const card = node.closest('article');
        return range.getBoundingClientRect().right > card.getBoundingClientRect().right
          - parseFloat(getComputedStyle(card).paddingRight) + 0.5;
      }).map(node => node.textContent));
    assert.deepEqual(past, [], 'a timer\'s title ends inside its card\'s padding');
    const teslaStates = await kitFrame.evaluate(() => [...document.querySelectorAll('[data-gallery-kind=tesla] [data-kind=tesla]')]
      .map(node => node.getAttribute('data-state')));
    assert.deepEqual(teslaStates, ['sidstkendt', 'lader', 'klima', 'laast', 'ikkeforbundet'], 'every Tesla state is in the gallery');
    // No dot without words: a context line that carries the amber dot also has text.
    const loneDots = await kitFrame.evaluate(() => [...document.querySelectorAll('[data-widget-ctx]')]
      .filter(node => node.querySelector('i') && !node.textContent.trim()).length);
    assert.equal(loneDots, 0, 'a widget dot always stands beside its words');
    // A primary line that may wrap (Musik's AI pick, up to 48 characters) stands whole in its up to three lines.
    const clipped = await kitFrame.evaluate(() => [...document.querySelectorAll('[data-widget-prim="wrap"]')]
      .filter(node => node.scrollHeight > node.clientHeight + 0.5 || node.scrollWidth > node.clientWidth + 0.5)
      .map(node => node.textContent));
    assert.deepEqual(clipped, [], 'a wrapping widget title is never cut');
    // A shelf heading with a key at its right is as tall as one without: the same title-to-subtitle spacing.
    const spacing = await kitFrame.evaluate(() => [...document.querySelectorAll('[data-gallery="find-musik"] section')]
      .map(section => {
        const title = section.querySelector('h2').getBoundingClientRect();
        const line = section.querySelector('h2').parentElement.nextElementSibling.getBoundingClientRect();
        return Math.round((line.top - title.top) * 10) / 10;
      }));
    assert.equal(spacing.length, 2);
    assert.equal(spacing[0], spacing[1], `a heading key adds no height (${spacing.join(' vs ')})`);
    const pieces = await kitFrame.evaluate(() => [...document.querySelectorAll('[data-gallery]')]
      .map(node => node.getAttribute('data-gallery')).filter(name => name !== 'notice-lifecycle'));
    for (const piece of pieces) {
      const element = kitFrame.locator(`[data-gallery="${piece}"]`);
      await shoot(`kit-${piece}`, async () => {
        await element.scrollIntoViewIfNeeded();
        return element.screenshot({animations: 'disabled', caret: 'hide'});
      });
    }

    // Kit-Kontroller's dialog and the sheet, each open over a fresh gallery (React Aria ignores a press it reads as
    // the opening one while the test's clock stands still, so the overlay is left open rather than closed).
    for (const [key, name, role] of [['Vis dialog', 'kit-dialog', 'alertdialog'], ['Vis ark', 'kit-sheet', 'dialog'],
      ['Vis ark øverst', 'kit-sheet-top', 'dialog']]) {
      if (ONLY && !ONLY.has(name)) continue;
      await page.goto(base + '/ha_panel/host.html?kit=1&safeTop=0px&safeBottom=0px', {waitUntil: 'load'});
      const gallery = await (await page.waitForSelector('iframe')).contentFrame();
      shown = gallery;
      await gallery.waitForFunction(() => document.fonts.status === 'loaded');
      const open = gallery.getByRole('button', {name: key, exact: true});
      await open.scrollIntoViewIfNeeded();
      await open.tap();
      await gallery.getByRole(role).first().waitFor();
      await shoot(name);
    }

    assert.deepEqual(errors, []);
    assert.deepEqual(failures, [], 'screens differ from their baselines');
    console.log('ha_panel_screens: ok');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    await browser?.close();
    server?.close();
  }
})();
