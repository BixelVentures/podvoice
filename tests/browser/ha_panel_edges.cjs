'use strict';
// The wall's edges: what HA itself paints around PodView never shows. The built panel is loaded in a page that paints
// as HA 2026.11's ha-panel-custom does (ha_panel/ha-host.html: the host and the iframe on the theme's near-white
// --primary-background-color, the iframe 100dvh, the insets copied onto the iframe's root, HA's body colour injected
// into the panel's document), at the wall iPad's 1180×820 with its home-bar inset. Every pixel of the bottom rows must
// be PodView's own background (no white strip under the home bar), with handle_safe_area (what
// panel.py registers) and without it (HA then pads the iframe with the insets, the 23 Nov strip).
//   node tests/browser/ha_panel_edges.cjs   (PODVIEW_TEST_WEBKIT_ENDPOINT as the other WebKit journeys)
const http = require('node:http');
const fsp = require('node:fs/promises');
const path = require('node:path');
const env = require('./podview_actual_env.cjs');

const root = path.resolve(__dirname, '../..');
const esbuild = require(path.join(root, 'node_modules/esbuild'));
const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.webp': 'image/webp', '.png': 'image/png', '.json': 'application/json'};
// The rows checked: the home bar's inset and the canvas's 24 px margin under it.
const ROWS = 24;
const TOLERANCE = 6;
const CASES = [
  {name: 'the wall (handle_safe_area, home bar 20)', query: 'safeTop=0px&safeBottom=20px'},
  {name: 'status bar shown (handle_safe_area, 24 / 20)', query: 'safeTop=24px&safeBottom=20px'},
  {name: 'HA pads the iframe (no handle_safe_area)', query: 'handle=0&safeTop=0px&safeBottom=20px'},
];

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

// The bottom rows of a screenshot that are not `colour` (more than TOLERANCE in a channel), counted in the browser.
async function strayRows(scratch, png, colour) {
  return scratch.evaluate(async ([data, rows, want, tolerance]) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, bitmap.height - rows, bitmap.width, rows).data;
    const stray = [];
    for (let row = 0; row < rows; row++) {
      let off = 0;
      let sample = null;
      for (let x = 0; x < bitmap.width; x++) {
        const i = (row * bitmap.width + x) * 4;
        const delta = Math.max(...[0, 1, 2].map(c => Math.abs(pixels[i + c] - want[c])));
        if (delta > tolerance) {
          off++;
          sample ??= `rgb(${String(pixels[i])}, ${String(pixels[i + 1])}, ${String(pixels[i + 2])}) at x ${String(x)}`;
        }
      }
      if (off) stray.push(`y ${String(bitmap.height - rows + row)}: ${String(off)} px, first ${sample}`);
    }
    return stray;
  }, [png.toString('base64'), ROWS, colour, TOLERANCE]);
}

(async () => {
  let server, browser;
  const failures = [];
  try {
    server = await serve();
    const base = `http://127.0.0.1:${String(server.address().port)}`;
    browser = await env.webkit();
    const context = await browser.newContext({viewport: {width: 1180, height: 820}, timezoneId: 'Europe/Copenhagen',
      locale: 'da-DK', reducedMotion: 'reduce'});
    const scratch = await context.newPage();
    await scratch.setContent('<!doctype html><title>pixels</title>');
    for (const {name, query} of CASES) {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`${base}/ha_panel/ha-host.html?${query}`, {waitUntil: 'load'});
      const frame = await (await page.waitForSelector('iframe')).contentFrame();
      await page.frameLocator('iframe').getByRole('heading', {level: 1, name: 'Køkkenalrum'}).waitFor();
      await frame.waitForFunction(() => document.fonts.status === 'loaded');
      // HA's fade-in of the iframe is over, and two frames drawn.
      await page.waitForFunction(() => getComputedStyle(document.querySelector('iframe')).opacity === '1');
      await frame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const background = await frame.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
      const colour = (/\d+/g[Symbol.match](background) ?? []).slice(0, 3).map(Number);
      const stray = await strayRows(scratch, await page.screenshot(), colour);
      if (errors.length) failures.push(`${name}: page errors ${errors.join(' | ')}`);
      if (stray.length) failures.push(`${name}: ${String(stray.length)} of the bottom ${String(ROWS)} rows are not `
        + `PodView's ${background}: ${stray.slice(0, 3).join('; ')}`);
      else console.log(`  ${name}: the bottom ${String(ROWS)} rows are PodView's ${background}`);
      await page.close();
    }
  } finally {
    await browser?.close();
    server?.close();
  }
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exit(1);
  }
  console.log('ha_panel_edges: HA never shows around the panel');
})().catch(error => {
  console.error(error);
  process.exit(1);
});
