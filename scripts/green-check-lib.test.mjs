// @vitest-environment node
// The Green check's own rules (scripts/green-check-lib.mjs): flash detection, log diffing,
// the sound window and picking the rollback backup.
import {test} from 'vitest';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  ROBOT_CONTROLS, PERSISTENT_ERROR, flashOf, flashes, isProblemLine, newLogLines, newSystemLogEntries, redact, rollbackBackup,
  occupiedRooms, soundAllowed, summary,
} from './green-check-lib.mjs';

test('one change per action is not a flash; back-and-forth or a second change is', () => {
  assert.equal(flashOf(['Pause', 'Pause', 'Fortsæt']), null);
  assert.deepEqual(flashOf(['normal', 'låst', 'normal']), ['normal', 'låst', 'normal']);
  assert.deepEqual(flashOf(['Afspil', 'arbejder', 'Pause']), ['Afspil', 'arbejder', 'Pause']);
  assert.equal(flashOf(['Afspil', 'arbejder', 'Pause'], 2), null);
  assert.deepEqual(
    flashes({'#play-pause': ['a', 'b'], '#output': ['x', 'låst', 'x']}).map(f => f.control),
    ['#output'],
  );
});

test('persistent error text from today is recognised', () => {
  for (const text of ['Højttaleren afviste handlingen', 'Sidste musikhandling har ukendt udfald',
    'Dine tidligere valg kunne ikke genskabes. Vælg rum og indstillinger igen.'])
    assert.match(text, PERSISTENT_ERROR);
  // The panel's wording (podview/src/panel/ui.tsx, boundary.tsx, Shell.tsx and the screens).
  for (const text of ['Udfald ukendt · handlingen gentages ikke', 'Home Assistant afviste handlingen',
    'Køen kunne ikke hentes', 'Køen svarer ikke lige nu · prøver igen', 'Skærmen kunne ikke vises', 'Ikke sendt – ingen forbindelse',
    'Sidst kendt · ingen forbindelse til Home Assistant'])
    assert.match(text, PERSISTENT_ERROR);
  for (const text of ['Spiller på Køkkenalrum', 'Tesla · Status ukendt', 'Forbinder til Home Assistant …'])
    assert.doesNotMatch(text, PERSISTENT_ERROR);
});

test('a paused queue refusal and a bound-state 409 are red again; OwnTone retirement 409 stays allowed', () => {
  assert.ok(isProblemLine('2026 room_queue_state event=rejected stage=output_room_queue_unavailable status=409 WARNING'));
  assert.ok(isProblemLine('[WARN] JSON api request failed with error code 409 (/api/outputs/4722/transport/bound-state)'));
  assert.ok(!isProblemLine('[WARN] JSON api request failed with error code 409 (/api/outputs/4722/retire)'));
});

test('only new WARNING/ERROR log lines outside the allowlist count', () => {
  const before = 'a INFO start\nb WARNING old\n';
  const after = before + 'c ERROR r0: pause failed\nd INFO ok\n' +
    'e WARNING device_registry.async_update_device deprecated\n';
  const fresh = newLogLines(before, after);
  assert.deepEqual(fresh.filter(isProblemLine), ['c ERROR r0: pause failed']);
  assert.deepEqual(newLogLines('', 'x\ny'), ['x', 'y']);
  assert.deepEqual(newLogLines('gone', 'x'), ['x'], 'anchor scrolled out: everything is new');
  assert.ok(isProblemLine('time=1 level=error msg="room_queue_read failed"'));
  assert.ok(!isProblemLine('level=warn msg="retirement_prepare outcome=request_failed"'));
});

test('HA system log: only new warnings and errors outside the allowlist', () => {
  const entries = [
    {level: 'ERROR', timestamp: 200, name: 'custom_components.podconnect', message: ['pause failed']},
    {level: 'WARNING', timestamp: 50, name: 'old', message: ['before the run']},
    {level: 'INFO', timestamp: 300, name: 'x', message: ['info']},
    {level: 'WARNING', timestamp: 300, name: 'homeassistant.helpers.frame',
      message: ['calls device_registry.async_update_device']},
  ];
  assert.deepEqual(newSystemLogEntries(entries, 100).map(e => e.name), ['custom_components.podconnect']);
});

test('sound only between 08 and 18 Copenhagen time', () => {
  assert.equal(soundAllowed(new Date('2026-11-13T07:30:00Z')), true); // 08:30 CET
  assert.equal(soundAllowed(new Date('2026-11-13T06:59:00Z')), false); // 07:59 CET
  assert.equal(soundAllowed(new Date('2026-11-13T17:00:00Z')), false); // 18:00 CET
  assert.equal(soundAllowed(new Date('2026-07-01T15:59:00Z')), true); // 17:59 CEST
});

test('rollback picks the newest update backup of an older version', () => {
  const podvoice = {name: 'PodVoice', slug: '23375871_podvoice'};
  const part = (slug, name, date, addons = [podvoice.slug]) => ({slug, type: 'partial', name, date, content: {addons}});
  const backups = [
    part('aa', 'PodVoice 2.0.187', '2026-11-12T10:00:00Z'),
    part('bb', 'PodVoice 2.0.188', '2026-11-13T10:36:29Z'),
    part('cc', 'Automatic backup 2026.8.2', '2026-11-13T12:00:00Z'),
    part('dd', 'addon_23375871_podvoice_2.0.186', '2026-11-01T00:00:00Z'),
    part('ee', 'PodConnect Speakers 0.26.99', '2026-11-13T11:00:56Z', ['85b5674b_podconnect']),
    {slug: 'ff', type: 'full', name: 'PodVoice 2.0.185', date: '2026-11-13T13:00:00Z', content: {addons: []}},
  ];
  assert.equal(rollbackBackup(backups, {...podvoice, version: '2.0.189'}).slug, 'bb');
  assert.equal(rollbackBackup(backups, {...podvoice, version: '2.0.188'}).slug, 'aa');
  assert.equal(rollbackBackup(backups.slice(3, 4), {...podvoice, version: '2.0.189'}).slug, 'dd');
  const speakers = {name: 'PodConnect Speakers', slug: '85b5674b_podconnect', version: '0.26.100'};
  assert.equal(rollbackBackup(backups, speakers).version, '0.26.99');
  assert.equal(rollbackBackup(backups, {name: 'X', slug: 'missing', version: '1'}), null);
});

test('the token never reaches output', () => {
  assert.equal(redact('Bearer abc.def fejlede', 'abc.def'), 'Bearer *** fejlede');
  const source = readFileSync(new URL('./green-check.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /console\.\w+\([^)]*[,(]\s*token\s*[,)]/, 'no console line prints the token variable');
  assert.doesNotMatch(source, /writeFileSync\([^)]*[,(]\s*token\s*[,)]/, 'the token is never written to disk');
});

test('summary is red when one check fails', () => {
  assert.equal(summary([{status: 'ok'}, {status: 'sprunget'}]).green, true);
  const red = summary([{status: 'ok'}, {status: 'fejl'}]);
  assert.equal(red.green, false);
  assert.match(red.line, /^RØD: 1 af 2/);
});

test('the panel\'s speaker picker is only opened and closed, and the silent check sends no command', () => {
  const source = readFileSync(new URL('./green-check.mjs', import.meta.url), 'utf8');
  const picker = source.slice(source.indexOf('async function speakerPicker'),
    source.indexOf('async function queueProblems'));
  assert.ok(picker.includes('button[data-opens="player"]'), 'only the quiet panel’s open-player key');
  assert.match(picker, /await openPlayer\.tap\(\)[\s\S]*await chip\.waitFor[\s\S]*await chip\.tap/);
  assert.match(picker, /locator\(ROOM_CHIP\)/, 'the player\'s room chip opens the sheet');
  assert.match(source, /const ROOM_CHIP = `\$\{PLAYER\} button\[aria-haspopup="dialog"\]`/);
  assert.match(picker, /locator\(SHEET_CLOSE\)\.tap\(\)/, 'the sheet is closed with Luk');
  assert.match(source, /const SHEET_CLOSE = `\$\{SHEET\} button\[aria-label="Luk"\]`/);
  assert.match(picker, /ændrede rummet eller højttaleren/, 'opening the sheet must not move the music');
  assert.doesNotMatch(picker, /\[data-speaker-id[^\]]*\]['"`]\)\.(first\(\)\.)?tap/, 'no speaker row is tapped');
  const silent = source.slice(source.indexOf('async function silentChecks'), source.indexOf('// ---------- Sound'));
  for (const command of ['aria-label="Afspilning"', 'data-station]:not', 'data-action-id]\').tap', 'data-kind]:not'])
    assert.ok(!silent.includes(command), `the silent check never taps ${command}`);
});

test('manual steps and the owner\'s physical test are neither green nor red', () => {
  const result = summary([{status: 'ok'}, {status: 'manuel'}, {status: 'afventer ejer'}, {status: 'sprunget'}]);
  assert.equal(result.green, true);
  assert.equal(result.line, 'GRØN: 1 tjek bestået, 1 sprunget, 2 manuelle/afventer ejer');
});

test('the first sound needs every room idle, including the kitchen; only the test kitchen can then play', () => {
  const snapshot = (kitchen, other) => [{entity_id: 'k', state: kitchen}, {entity_id: 'o', state: other}];
  assert.deepEqual(occupiedRooms(snapshot('idle', 'paused')), []);
  for (const state of ['playing', 'buffering', 'connecting', 'unknown', 'unavailable', undefined]) {
    assert.deepEqual(occupiedRooms(snapshot(state, 'idle')), ['k']);
    assert.deepEqual(occupiedRooms(snapshot('playing', state), 'k'), ['o']);
  }
  assert.deepEqual(occupiedRooms(snapshot('playing', 'idle'), 'k'), []);
  assert.deepEqual(occupiedRooms(snapshot('unavailable', 'idle'), 'k'), ['k']);
});

test('robot trip rooms are read-only, but transport and editable room controls must stay responsive', async () => {
  const {Window} = await import('happy-dom');
  const win = new Window();
  try {
    const {document} = win;
    document.body.innerHTML = `
      <div id="robot-view">
        <button data-action-id="pause" disabled>Pause</button>
        <div role="group" aria-label="Rum på denne tur"><button data-room="a" disabled>Tur</button></div>
        <div role="group" aria-label="Vælg rum"><button data-room="b" disabled>Valg</button></div>
      </div>`;
    assert.deepEqual(Array.from(document.querySelectorAll(ROBOT_CONTROLS), el => el.textContent), ['Pause', 'Valg']);
  } finally {
    await win.happyDOM.close();
  }
});
