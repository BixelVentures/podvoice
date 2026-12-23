'use strict';
// »Nye svar« in the HA panel journey (wired in by tests/browser/ha_panel_actual_e2e.cjs on a fresh load of the host
// page): Chad stands bottom right on every open answer, at the same place and size, and nothing of the answer lies
// under him or under the keys. Measured in the browser, for every saved answer form the project has (svar-boards.json,
// tests/fixtures/answers_before_board.json) and for the longest ones a board may hold, by what is painted: the lines
// of text, the keys, the pictures and the dots of a drawing.
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const json = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const boards = json('podview/src/lib/ha/fixtures/svar-boards.json');
const AI = {provenance: {kind: 'ai_explanation'}, family: 'board'};
const three = [{kind: 'timer', seconds: 1800, label: 'Dejen hviler'}, {kind: 'light', room: 'Stuen', percent: 40},
  {kind: 'page', page: 'opskrifter'}];
const board = (title, hero, more = {}) => ({...AI, title, content: {summary: 'Det korte svar på det hele', topic: 'mad',
  hero, facts: [], actions: [], ...more}});
const times = (count, make) => Array.from({length: count}, (_, index) => make(index));
const facts = times(4, i => ({label: `Oplysning ${String(i + 1)}`, value: `${String(i + 1)}0 min`}));
const goods = ['hvedemel', 'mælk', 'æg', 'salt', 'sukker', 'kardemomme, stødt', 'smør til panden', 'citronskal, revet'];

/** The longest a board may be (lib/answers/board.ts), one for each way it is laid out. */
const LONG = [
  board('Mange ingredienser', {kind: 'quantity', portions: 4, of: 'personer',
    items: goods.map((label, i) => ({label, amount: 25 * (i + 1), unit: 'g'}))}, {facts, actions: three,
    summary: 'Rør mælken i lidt ad gangen, og lad dejen hvile en halv time i køleskabet'}),
  board('Tre ingredienser', {kind: 'quantity', portions: 2, of: 'personer',
    items: goods.slice(0, 3).map(label => ({label, amount: 2, unit: 'dl'}))}, {facts: facts.slice(0, 1)}),
  board('Mange trin', {kind: 'steps', steps: times(8, i => ({seconds: i ? null : 600,
    text: `Trin ${String(i + 1)}: rør forsigtigt i gryden, til det hele er varmt, og smag til med salt og peber`}))},
  {actions: three}),
  board('Fem på vejen', {kind: 'timeline', events: times(5, i => ({time: `1${String(i)}.30`, label: 'Gå en lang tur',
    detail: 'Husk varmt tøj og vand'}))}, {topic: 'tid',
    summary: 'Der er god tid til det hele, hvis I begynder i dag'}),
  board('Seks søjler', {kind: 'comparison', columns: ['Højde'], rows: times(6, i => ({label: `Top ${String(i + 1)}`,
    values: [`${String(8 - i)}.849 m`]}))}, {topic: 'natur', facts: facts.slice(0, 2)}),
  board('Fem søjler', {kind: 'comparison', columns: ['Højde'], rows: times(5, i => ({label: 'Mount Everest nord',
    values: [`${String(8 - i)}.849 m`]}))}, {topic: 'hjem'}),
  board('Bred tabel', {kind: 'comparison', columns: ['At købe', 'Om året', 'Holder'], rows: times(6, i => ({
    label: `Varmepumpe ${String(i + 1)}`, values: ['100.000 kr.', '5.000 kr.', '15 år']}))}, {topic: 'hjem', facts}),
  board('Mange mål', {kind: 'match', home: 'Borussia Mönchengladbach', away: 'FC Midtjylland', homeScore: 7,
    awayScore: 5, date: 'I går', scorers: times(12, i => ({team: i < 7 ? 'home' : 'away', name: `Spiller Nummer ${
      String(i + 1)}`, minute: String(7 * i + 3)}))}, {topic: 'sport'}),
  board('Fire mål', {kind: 'match', home: 'Real Madrid', away: 'FC København', homeScore: 0, awayScore: 4,
    date: 'I går', scorers: times(4, i => ({team: 'away', name: `Spiller Nummer ${String(i + 1)}`, minute: '9'}))},
  {topic: 'sport'}),
  board('Lang tjekliste', {kind: 'list', check: true, items: times(8, i => ({label: `Pak ${goods[i]}`,
    detail: 'I den store taske'}))}, {topic: 'natur', facts, actions: three}),
  board('Lang liste', {kind: 'list', check: false, items: times(8, i => ({label: `Pasta med ${goods[i]}`,
    detail: 'Tager 25 minutter'}))}, {facts, actions: three}),
  board('Et stort tal', {kind: 'number', value: '12.345.678', unit: 'kilometer', label: 'i gennemsnit om året',
    total: null}, {topic: 'viden', facts, actions: three}),
  board('Mange ord', null, {topic: 'krop', facts, summary: `${'Drik vand, og hvil dig lidt. '.repeat(20)}`.trim()}),
];

const rows = [...boards, ...json('tests/fixtures/answers_before_board.json'), ...LONG].map((item, index) => {
  const receiptId = (index + 1).toString(16).padStart(32, '0');
  const ai = [{id: `source:${receiptId}`, kind: 'owner_receipt', receiptId, label: 'AI-forklaring fra PodVoice',
    scope: 'conversation_answer'}];
  const was = item.receiptId;
  const content = JSON.parse(JSON.stringify(item.content).replaceAll(was ?? '\0', receiptId));
  return {family: item.family, title: item.title, provenance: item.provenance, receiptId, sessionId: 'session-alt',
    content: {...content, sources: content.sources ?? ai}, name: `${item.title} (${item.family})`};
});

/** Runs in the page: Chad's box, and everything that is painted under him, under a key or outside the table. */
function measure() {
  const card = document.querySelector('[data-answer-card]');
  const chad = document.querySelector('#chad-panel-action');
  const box = node => {
    const {left, top, right, bottom} = node.getBoundingClientRect();
    return {left, top, right, bottom};
  };
  const cut = (a, b) => ({left: Math.max(a.left, b.left), top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom)});
  const size = ({left, top, right, bottom}) => Math.min(right - left, bottom - top);
  const table = box(card);
  // What is scrolled out of its list, or clipped by its own line, is not seen.
  const seen = (rect, node) => {
    let shown = rect;
    for (let at = node; at && at !== card; at = at.parentElement) {
      if (getComputedStyle(at).overflow !== 'visible') shown = cut(shown, box(at));
    }
    return shown;
  };
  const parts = [];
  const add = (what, rect, node) => {
    const shown = seen(rect, node);
    if (size(shown) > 1) parts.push({what, rect: shown, key: node.closest('[data-answer-strip] button'),
      strip: !!node.closest('[data-answer-strip]')});
  };
  const live = node => !node.closest('#chad-panel-action, [inert], [data-answer-table]') &&
    getComputedStyle(node).visibility !== 'hidden';
  const texts = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const node = texts.currentNode;
    if (!node.data.trim() || !live(node.parentElement) || node.parentElement.closest('.sr-only')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) add(`»${node.data.trim().slice(0, 40)}«`, rect, node.parentElement);
  }
  for (const node of card.querySelectorAll('button, img')) {
    if (live(node)) add(node.getAttribute('aria-label') ?? (node.textContent || node.alt), box(node), node);
  }
  for (const node of card.querySelectorAll('canvas')) {
    if (!live(node) || !node.width) continue;
    // The painted dots, each row of them for itself: a round thing has no corners.
    const at = box(node);
    const {width, height} = node;
    const {data} = node.getContext('2d').getImageData(0, 0, width, height);
    const scale = (at.right - at.left) / width;
    for (let y = 0; y < height; y += 8) {
      let from = -1;
      let to = -1;
      for (let x = 0; x < width; x += 2) {
        if (data[(y * width + x) * 4 + 3] < 24) continue;
        if (from < 0) from = x;
        to = x;
      }
      if (to > from) add('a drawing', {left: at.left + from * scale, right: at.left + to * scale,
        top: at.top + y * scale, bottom: at.top + (y + 4) * scale}, node);
    }
  }
  const him = box(chad);
  const wrong = [];
  const keys = parts.filter(part => part.key && part.what && !part.what.startsWith('»'));
  for (const label of card.querySelectorAll('[data-answer-strip] .truncate')) {
    if (label.scrollWidth > label.clientWidth + 1 && !label.closest('[data-brief]')) {
      wrong.push(`the key »${label.textContent}« is cut`);
    }
  }
  for (const part of parts) {
    if (size(cut(part.rect, him)) > 0) wrong.push(`${part.what} is under Chad`);
    if (part.rect.right > table.right + 1 || part.rect.left < table.left - 1 || part.rect.bottom > table.bottom + 1) {
      wrong.push(`${part.what} is outside the table`);
    }
    for (const {rect, key, what} of keys) {
      if (part.key !== key && size(cut(part.rect, rect)) > 0) wrong.push(`${part.what} is under ${what}`);
    }
  }
  return {chad: [him.left - table.left, him.top - table.top, him.right - him.left,
    him.bottom - him.top].map(Math.round),
    drawn: parts.length, wrong: [...new Set(wrong)]};
}

/** Runs in the page: the microphone, the audio and the add-on's voice socket, so a real talk runs without any of them
 *  (panel/wall-talk.ts, the path without Live). `window.engine` is what the add-on says. */
function fakeTalk() {
  const track = {enabled: true, muted: false, readyState: 'live', getSettings: () => ({}), stop() { /* a fake */ }};
  const stream = {getAudioTracks: () => [track], getTracks: () => [track]};
  Object.defineProperty(navigator, 'mediaDevices', {configurable: true,
    value: {getUserMedia: () => Promise.resolve(stream)}});
  const node = () => ({connect() { /* silent */ }, disconnect() { /* silent */ }, gain: {value: 0}, port: {}});
  window.RTCPeerConnection = undefined;
  window.AudioWorkletNode = function worklet() { return node(); };
  window.AudioContext = function audio() {
    return {state: 'running', sampleRate: 48000, currentTime: 0, destination: {}, createMediaStreamSource: node,
      createGain: node, createBuffer: () => ({}), createBufferSource: () => ({...node(), start() { /* silent */ }}),
      audioWorklet: {addModule: () => Promise.resolve()}, resume: () => Promise.resolve(),
      close: () => Promise.resolve()};
  };
  window.WebSocket = function socket() {
    window.engine.socket = this;
    this.readyState = 1;
    this.send = data => {
      const message = typeof data === 'string' ? JSON.parse(data) : {};
      if (message.type !== 'wake') return;
      window.engine.wakes++;
      window.engine.say({type: 'command_result', command_id: message.command_id, status: 'accepted'});
    };
    this.close = () => { this.readyState = 3; };
    setTimeout(() => window.engine.say({type: 'hello', rate: 24000, answer_context: true}), 0);
  };
  window.engine = {socket: null, wakes: 0,
    say(message) { this.socket.onmessage?.({data: JSON.stringify(message)}); }};
}

async function answerSteps(page, base, {sleep, assert, look}) {
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.goto(base + '/ha_panel/host.html', {waitUntil: 'load'});
  const panel = page.frameLocator('iframe');
  const frame = await (await page.waitForSelector('iframe')).contentFrame();
  await panel.getByRole('heading', {level: 1, name: 'Køkkenalrum'}).waitFor();
  const feed = list => page.evaluate(next => {
    Object.assign(window.addonAnswers, {rows: next, newAnswers: true});
    window.fakeHass.pushAll('podvoice/answers_subscribe');
  }, list);
  const wrong = [];
  const places = new Set();
  const check = async name => {
    const found = await frame.evaluate(measure);
    assert(found.drawn > 1, `${name} is drawn`);
    places.add(found.chad.join());
    wrong.push(...found.wrong.map(what => `${name}: ${what}`));
    await look?.(name);
  };
  // The turns of one conversation (the add-on keeps 20 answers): its own keys lead from one to the next.
  const open = async part => {
    await feed(part);
    await panel.locator(`[data-answer-row][data-answer-id$="${part.at(-1).receiptId}"]`).click();
  };
  const turnTo = async (part, {receiptId, name}) => {
    // The rows come newest first, the keys oldest first.
    const at = part.findIndex(item => item.receiptId === receiptId);
    await panel.locator('[data-answer-turn]').nth(part.length - 1 - at).click();
    const card = panel.locator(`[data-answer-card][data-answer-id$="${receiptId}"]`);
    await card.waitFor();
    assert.equal(await card.getAttribute('data-answer-state'), 'ready', name);
    await sleep(450);
  };
  await panel.locator('#open-history').click();
  for (let from = 0; from < rows.length; from += 14) {
    const part = rows.slice(from, from + 14);
    await open(part);
    for (const row of part) {
      await turnTo(part, row);
      await check(row.name);
    }
    await panel.getByRole('button', {name: 'Tilbage'}).click();
    await panel.getByRole('region', {name: 'Samtaler'}).waitFor();
  }
  // The longest answers again while Chad listens, thinks and answers, with the microphone off, and when it went wrong.
  const part = rows.slice(-LONG.length);
  await page.evaluate(() => { window.fakeHass.commands.set('auth/sign_path', ({path: signed}) => ({path: signed})); });
  await frame.evaluate(fakeTalk);
  await open(part);
  const chad = panel.locator('#chad-panel-action');
  const say = message => frame.evaluate(next => { window.engine.say(next); }, message);
  const phase = async value => {
    await panel.locator(`#chad-panel-action[data-chad-phase="${value}"]`).waitFor({timeout: 5000});
    for (const row of part) {
      await turnTo(part, row);
      await check(`${row.name}, ${value}`);
    }
  };
  const begin = async count => {
    await chad.click();
    await frame.waitForFunction(wanted => window.engine.wakes === wanted, count);
  };
  await begin(1);
  await say({type: 'mic', on: true});
  await phase('listening');
  for (const [state, value] of [['THINKING', 'thinking'], ['AI_SPEAKING', 'speaking'], ['LOUNGE_WINDOW', 'followup']]) {
    await say({type: 'state', state});
    await phase(value);
  }
  await panel.getByRole('button', {name: 'Slå mikrofon fra'}).click();
  await panel.getByText('Mikrofon slukket').first().waitFor();
  await phase('followup');
  await chad.click();
  await panel.locator('#chad-panel-action[data-chad-phase=ready]').waitFor();
  // A long reason, and it stands until someone moves on.
  await begin(2);
  await say({type: 'error', code: 'invalid_key'});
  await phase('error');
  await panel.getByText('Nøglen til OpenAI blev afvist. Ret den i PodVoice.').first().waitFor();
  assert.deepEqual(wrong, [], 'nothing lies under Chad or a key');
  assert.equal(places.size, 1, `Chad stands still (${[...places].join(' | ')})`);
  await page.evaluate(() => { Object.assign(window.addonAnswers, {rows: [], newAnswers: false}); });
  await page.emulateMedia({reducedMotion: 'no-preference'});
}

module.exports = {answerSteps};
