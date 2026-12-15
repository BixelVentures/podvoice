// @vitest-environment node
// The audio scenarios' own rules (scripts/green-scenarios-lib.mjs): flags, the house rules, sound evidence from
// /api/rooms and /api/state, the log findings and the silent proof for the children's rooms.
import {test} from 'vitest';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  SPEAKERS_RELOAD_MIN, audioLogFindings, familyRooms, longPauseMinutes, quotaMinutes, quotaState, roomSounding,
  interruptedResume, outputsPresent, radioReturnTrack, restartKitchen, retainedPause, selectedRooms, silentMoveState, silentProof, soundEvidence, soundMinutesLeft, splitRooms, tooLoud, volumeHeld,
} from './green-scenarios-lib.mjs';

const KITCHEN = {id: 'r0', name: 'Køkkenalrum', homepod_id: 'hp0', homepod_name: 'Køkkenalrum HomePod'};
const FRIDA = {id: 'r7', name: 'Frida\'s værelse', homepod_id: 'hp7', alias: true};
const SVEND = {id: 'r6', name: 'Svend\'s værelse', homepod_id: 'hp6', alias: true};
const row = (base, extra) => ({...base, playing: false, state: 'idle', source: '', volume: 8, ...extra});
const spotify = (position, extra) =>
  row(KITCHEN, {playing: true, state: 'playing', source: 'spotify', track: {uri: 'spotify:track:a', position_ms: position},
    ...extra});

test('G4 runs only with --long-pause, at Speakers\' reload threshold unless a number is given', () => {
  assert.equal(longPauseMinutes(['--sound', '--scenarios']), null);
  assert.equal(longPauseMinutes(['--long-pause']), SPEAKERS_RELOAD_MIN);
  assert.equal(SPEAKERS_RELOAD_MIN, 10);
  assert.equal(longPauseMinutes(['--long-pause', '--sound']), 10);
  assert.equal(longPauseMinutes(['--long-pause', '30']), 30);
  assert.equal(quotaMinutes([]), 10);
  assert.equal(quotaMinutes(['--quota-min', '2']), 2);
});

test('the sound window is 08–18 Copenhagen time and counts down to 18:00', () => {
  assert.equal(soundMinutesLeft(new Date('2026-11-30T07:59:00+01:00')), 0);
  assert.equal(soundMinutesLeft(new Date('2026-11-30T08:00:00+01:00')), 600);
  assert.equal(soundMinutesLeft(new Date('2026-11-30T17:45:00+01:00')), 15);
  assert.equal(soundMinutesLeft(new Date('2026-11-30T18:00:00+01:00')), 0);
  assert.equal(soundMinutesLeft(new Date('2026-07-01T17:30:00+02:00')), 30, 'summer time');
});

test('the volume guard trips above 10 % on HA\'s level and on the HomePod\'s own volume', () => {
  assert.equal(tooLoud({attributes: {volume_level: 0.1}}), false);
  assert.equal(tooLoud({attributes: {volume_level: 0.11}}), true);
  assert.equal(tooLoud({volume: 10}), false);
  assert.equal(tooLoud({volume: 35}), true);
  assert.equal(tooLoud({volume: -1}), false, 'unknown is not a reading');
  assert.equal(tooLoud(null), false);
});

test('a room playing for the family is found, the kitchen is not one of them', () => {
  const rows = [spotify(0), row(FRIDA, {source: 'radio', playing: true, state: 'playing'}), row(SVEND)];
  assert.deepEqual(familyRooms(rows, 'r0'), ['Frida\'s værelse']);
  assert.deepEqual(familyRooms([spotify(0), row(FRIDA), row(SVEND, {state: 'connecting'})], 'r0'),
    ['Svend\'s værelse'], 'a start on its way counts');
  assert.equal(roomSounding(row(KITCHEN, {state: 'paused', source: 'spotify'})), false);
});

test('the kitchen is found by name and the silent rooms are visited r7, then r6', () => {
  const {kitchen, targets} = splitRooms([row(SVEND), row(KITCHEN), row(FRIDA)]);
  assert.equal(kitchen.id, 'r0');
  assert.deepEqual(targets.map(t => t.id), ['r7', 'r6']);
  assert.equal(splitRooms([row(FRIDA)]).kitchen, null);
});

const output = {owntone_up: true, playing: true, devices: [{id: 'hp0', selected: true}], volume: 8};
const sample = (at, state = output) => ({at, row: spotify(at), state});

test('sound evidence needs playing output and an advancing position, and reports the time to sound', () => {
  const since = 1000;
  const samples = [
    {at: 1400, row: row(KITCHEN, {state: 'connecting', source: 'spotify'})},
    {at: 2000, state: output, row: spotify(5000)},
    {at: 2600, state: output, row: spotify(5300)},
    {at: 3200, state: output, row: spotify(6200)},
  ];
  const evidence = soundEvidence(samples, {since});
  assert.equal(evidence.ok, true);
  assert.equal(evidence.ms, 1000, 'from the tap to the first playing sample');
  assert.equal(evidence.advancedMs, 1200);
  assert.equal(soundEvidence(samples.slice(0, 3), {since}).ok, false, '300 ms is not proof of sound');
  const stuck = [{at: 2000, state: output, row: spotify(5000)}, {at: 4000, state: output, row: spotify(5000)}];
  assert.equal(soundEvidence(stuck, {since}).ok, false, 'playing without progress is the silent-starve case');
  const newTrack = [{at: 2000, state: output, row: spotify(90000)},
    {at: 2500, state: output, row: spotify(0, {track: {uri: 'spotify:track:b', position_ms: 0}})},
    {at: 4000, state: output, row: spotify(0, {track: {uri: 'spotify:track:b', position_ms: 1500}})}];
  assert.equal(soundEvidence(newTrack, {since}).ms, 1500, 'a track change restarts the measurement');
  const radio = [{at: 1800, row: row(KITCHEN, {playing: true, state: 'playing', source: 'radio'})}];
  assert.deepEqual([soundEvidence(radio, {since}).ok, soundEvidence(radio, {since}).source], [true, 'radio']);
  const noBytes = [{at: 2000, state: output, row: spotify(0, {pipe_bytes: 0})},
    {at: 4000, state: output, row: spotify(3000, {pipe_bytes: 0})}];
  assert.equal(soundEvidence(noBytes, {since}).ok, false, 'Speakers\' pipe bytes, once exposed, must flow');
});

test('Spotify progress before selection, across a lost route or with a reported sound fault is not evidence', () => {
  const wrong = {...output, devices: [{id: 'hp7', name: KITCHEN.homepod_name, selected: true}]};
  for (const state of [null, wrong, {...output, devices: []}, {...output, playing: false},
    {...output, devices: [...output.devices, ...wrong.devices]}, {...output, sound_fault: 'output_silent'}]) {
    assert.equal(soundEvidence([sample(100, state), sample(1300, state)]).ok, false);
    assert.equal(soundEvidence([sample(100), sample(500, state), sample(1300)]).ok, false);
  }
  const routeLate = [sample(100, wrong), sample(3500), sample(4700)];
  assert.equal(soundEvidence(routeLate, {since: 0}).ms, 3500);
});

test('G11 rejects a routed volume stuck at 10 even when room readings say 6', () => {
  assert.deepEqual(volumeHeld([6, 6], 6, [6, 6]), []);
  assert.match(volumeHeld([6, 6], 6, [10, 10]).join(' '), /10 % i stedet for 6 %/);
  assert.match(volumeHeld([10, 10], 9).join(' '), /10 % i stedet for 9 %/);
  assert.notDeepEqual(volumeHeld([6, 6], 6, [-1, -1]), []);
  assert.notDeepEqual(volumeHeld([8, 8], 8, [8, 10]), []);
  assert.deepEqual(volumeHeld([9, 10, 9], 9, [9, 9, 9]), []);
  assert.deepEqual(volumeHeld([10, 10], 10, [10, 10]), []);
});

test('the log findings: a 409 storm, a starve, a webapi context and the reload are read from Speakers\' lines', () => {
  const quiet = audioLogFindings(['2026/11/30 10:00:00 room-control: resume', 'one 409 is not a storm']);
  assert.deepEqual(quiet.problems, []);
  assert.equal(quiet.counts.conflict, 1);
  const bad = audioLogFindings([
    'bound-state 409', 'bound-state 409', 'bound-state 409',
    '[ player] Source is not providing sufficient data, temporarily suspending playback',
    'station-resolve 400 for spotify:webapi:abc',
    'watchdog[r0]: engine reset; playback resumed',
    'room-control: resume after a 12 min pause; reloading the track at its position',
    'Device \'Køkkenalrum HomePod\' closed RTSP connection',
  ]);
  assert.equal(bad.problems.length, 4);
  assert.match(bad.problems.join(' '), /409-storm.*sult.*watchdog.*webapi/);
  assert.equal(bad.counts.reload, 1);
  assert.equal(bad.counts.rtspClosed, 1);
});

test('the silent proof: nothing sounds, the alias is the target and OwnTone has exactly its HomePod selected', () => {
  const rows = [row(KITCHEN, {state: 'idle'}), row(FRIDA), row(SVEND)];
  const devices = [{id: 'hp0', selected: false}, {id: 'hp7', selected: true}, {id: 'hp6', selected: false}];
  const ok = silentProof({rows, devices, binding: {room_id: 'r7'}, targetId: 'r7'});
  assert.deepEqual([ok.safe, ok.problems, ok.pipeMeasured], [true, [], false]);

  const stillKitchen = silentProof({rows, devices: [{id: 'hp0', selected: true}], binding: {room_id: 'r7'},
    targetId: 'r7'});
  assert.equal(stillKitchen.safe, true, 'a wrong selection with nothing playing makes no sound');
  assert.match(stillKitchen.problems[0], /OwnTone har valgt \[r0\], ikke præcis r7/);

  const two = [{id: 'hp0', selected: true}, {id: 'hp7', selected: true}];
  assert.match(silentProof({rows, devices: two, binding: {room_id: 'r7'}, targetId: 'r7'}).problems[0], /\[r0, r7\]/);

  const sounding = [row(KITCHEN), row(FRIDA, {playing: true, state: 'playing', source: 'spotify'}), row(SVEND)];
  const loud = silentProof({rows: sounding, devices, binding: {room_id: 'r7'}, targetId: 'r7'});
  assert.equal(loud.safe, false);
  assert.match(loud.problems[0], /lyd i r7/);

  const bytes = silentProof({rows: [row(FRIDA, {pipe_bytes: 4096})], devices, binding: {room_id: 'r7'}, targetId: 'r7'});
  assert.deepEqual([bytes.safe, bytes.pipeMeasured], [false, true]);
  assert.match(silentProof({rows, devices, binding: {room_id: 'r0'}, targetId: 'r7'}).problems[0], /alias-binding/);
});

test('selected outputs map to rooms by HomePod id or name', () => {
  const devices = [{id: 'x', name: 'Køkkenalrum HomePod', selected: true}, {id: 'hp6', selected: true},
    {id: 'zz', name: 'Stue', selected: true}, {id: 'hp7', selected: false}];
  assert.deepEqual(selectedRooms(devices, [KITCHEN, FRIDA, SVEND]), ['r0', 'r6', 'ukendt:Stue']);
});

test('G11: the last wish must hold ±1 and no sample may jump more than 2 points', () => {
  assert.deepEqual(volumeHeld([6, 6, 7, 6, 5, 6], 6), []);
  assert.match(volumeHeld([6, 6, 35, 6], 6).join(' '), /35 % i stedet for 6 %.*spring fra 6 % til 35 %/);
  assert.match(volumeHeld([9, 9, 9], 6)[0], /9 % i stedet for 6 %/);
  assert.deepEqual(volumeHeld([-1, -1], 6), ['lydstyrken kunne ikke læses']);
});

test('G12 reads Control\'s budget state from its entities and never needs a Web API call for it', () => {
  assert.deepEqual(quotaState([{attributes: {}}, {attributes: null}]), {limited: false, until: undefined});
  const limited = quotaState([{attributes: {stale_reason: 'rate_limited', rate_limited_until: '2026-11-30T12:00:00Z'}}]);
  assert.deepEqual(limited, {limited: true, until: '2026-11-30T12:00:00Z'});
});

test('the runner enforces the house rules itself', () => {
  const source = readFileSync(new URL('./green-scenarios.mjs', import.meta.url), 'utf8');
  assert.match(source, /if \(!soundAllowed\(\)\) return skipAll\('lyd er kun tilladt kl\. 08–18'\)/);
  assert.match(source, /if \(family\.length\) return skipAll/, 'a room playing for the family stops everything');
  assert.match(source, /Køkkenalrum spiller allerede for familien/);
  assert.match(source, /tooLoud\(state\) \|\| tooLoud\(kitchenRow\)/, 'the guard reads HA and the HomePod');
  assert.match(source, /if \(!shared.restartAccepted\) throw new Stop/, 'an unknown restart cannot authorize a start');
  assert.doesNotMatch(source, /switchIdle|idle_only|call\('POST'/, 'no unverified idle alias writes');
  assert.match(source, /if \(violation \|\| mode !== 'paused'\)/, 'only a retained paused track can move');
  assert.match(source, /`\/addons\/\$\{speakers\.slug\}\/restart`/, 'G9 restarts only the PodConnect add-on');
  // Play, resume and volume commands only ever address the kitchen's entity.
  for (const call of source.matchAll(/'(media_play|volume_set|media_next_track)', \{entity_id: (\w+)/g))
    assert.equal(call[2], 'kitchenEntity', `${call[1]} goes to ${call[2]}`);
  assert.doesNotMatch(source, /'media_play', \{entity_id: (?!kitchenEntity)/);
  const restore = source.slice(source.indexOf('} finally {'));
  assert.match(restore, /media_pause/, 'the kitchen ends paused');
  assert.match(restore, /moveIdle\(kitchen\.id\)/, 'and the session bound to Køkkenalrum');
});

test('G6 must explicitly start the same Spotify track in the kitchen, never resume the active radio', () => {
  const uri = 'spotify:track:1234567890123456789012';
  const playing = row(KITCHEN, {source: 'spotify', playing: true, state: 'playing', track: {uri}});
  assert.deepEqual(radioReturnTrack(playing), {media_content_id: uri, media_content_type: 'track'});
  assert.equal(radioReturnTrack({...playing, source: 'radio'}), null);
  assert.equal(radioReturnTrack({...playing, track: {uri: 'spotify:playlist:other'}}), null);
  assert.equal(radioReturnTrack(null), null);
});

test('a silent move distinguishes a retained paused track from idle and refuses uncertain or changed rooms', () => {
  const initial = [row(KITCHEN), row(SVEND)];
  const paused = row(KITCHEN, {source: 'spotify', state: 'paused', track: {uri: 'spotify:track:fixture'}});
  const state = {playing: false, devices: [{id: 'hp0', selected: true}]};
  const aliases = {binding: {ready: true, room_id: 'r0'}};
  const check = (a, b = row(SVEND), engine = state) =>
    silentMoveState(initial, [a, b], engine, aliases, 'r0', 'r6');
  assert.equal(check(paused), 'paused');
  assert.equal(check(row(KITCHEN)), 'idle');
  assert.equal(check(paused, row(SVEND, {state: 'connecting'})), null);
  assert.equal(check(paused, row(SVEND, {homepod_id: 'changed'})), null);
  assert.equal(check({...paused, track: null}), null);
  assert.equal(check(paused, row(SVEND), {...state, playing: true}), null);
  assert.equal(check(paused, row(SVEND), {...state, devices: [{id: 'other', selected: true}]}), null);
});

test('G16 starts only on the verified idle kitchen, with the same HomePods, new owner and fresh quiet account', () => {
  const rooms = [row(KITCHEN), row(FRIDA), row(SVEND)].map(r => ({...r, owntone_up: true}));
  const entries = rooms.map((r, i) => ({id: i + 1, room_id: r.id, homepod_id: r.homepod_id}));
  const old = {binding: {room_id: 'r0', ready: true, incarnation: 'old', registry: 'same'}, aliases: entries};
  const fresh = {...old, binding: {...old.binding, incarnation: 'new'}};
  const engine = {owntone_up: true, playing: false, volume: 8,
    devices: [{id: 'hp0', selected: true}, {id: 'hp7'}, {id: 'hp6'}]};
  const account = {ok: true, config_entry_id: 'account', observation: {status: 'fresh'},
    playback: {state: 'no_active_playback'}};
  const speaker = {state: 'idle', attributes: {volume_level: 0.08}};
  const check = delta => restartKitchen({rooms, now: rooms, old, fresh, engine, account, speaker,
    entryId: 'account', kitchen: KITCHEN, target: FRIDA, ...delta});
  assert.equal(check({}), 'idle');
  for (const delta of [
    {fresh: old}, {fresh: {...fresh, binding: {...fresh.binding, registry: 'new'}}},
    {fresh: {...fresh, binding: {...fresh.binding, room_id: 'r7'}}},
    {fresh: {...fresh, aliases: [entries[0], entries[0], entries[2]]}},
    {engine: {...engine, devices: [{id: 'hp7', selected: true}]}},
    {engine: {...engine, devices: [...engine.devices, {id: 'hp7', selected: true}]}},
    {engine: {...engine, volume: 9}}, {speaker: {...speaker, attributes: {volume_level: 0.1}}},
    {now: [rooms[0], {...rooms[1], homepod_id: 'other'}, rooms[2]]},
    {now: [rooms[0], {...rooms[1], name: 'Køkkenalrum'}, rooms[2]]},
    {now: [rooms[0], rooms[1], {...rooms[2], playing: true}]},
    {entryId: 'other'}, {account: {...account, observation: {status: 'stale'}}},
    {account: {...account, playback: {state: 'playing'}}}, {account: {...account, playback: {state: 'paused'}}},
  ]) assert.equal(check(delta), null);
  const paused = {...rooms[0], state: 'paused', source: 'spotify', track: {uri: 'spotify:track:abc'}};
  const retained = {now: [paused, ...rooms.slice(1)], speaker: {state: 'paused',
    attributes: {...speaker.attributes, podconnect_account: 'own'}},
    account: {...account, playback: {state: 'paused', item: paused.track}}, track: paused.track.uri};
  assert.equal(check(retained), 'paused');
  assert.equal(check({...retained, track: 'another'}), null);
  assert.equal(check({...retained, speaker}), null);
});


test('a paused session must still be ours and reachable after a long wait', () => {
  const rooms = [KITCHEN, FRIDA, SVEND];
  const devices = rooms.map(r => ({id: r.homepod_id}));
  assert.equal(outputsPresent(rooms, {devices}), true);
  assert.equal(outputsPresent(rooms, {devices: [devices[0], devices[2], {name: FRIDA.name}]}), false);
  assert.equal(outputsPresent(rooms, {devices: [...devices, devices[1]]}), false);
  assert.equal(outputsPresent([KITCHEN, {...FRIDA, output_missing: true}, SVEND], {devices}), false);
  const own = {state: 'paused', attributes: {podconnect_account: 'own'}};
  const before = spotify(2300);
  const paused = {...before, playing: false, state: 'paused'};
  assert.equal(retainedPause(before, paused, own), true);
  assert.equal(retainedPause(before, row(KITCHEN), own), false);
  assert.equal(retainedPause(before, {...paused, track: {uri: 'different'}}, own), false);
  assert.equal(retainedPause(before, paused, {...own, attributes: {podconnect_account: 'other'}}), false);
});

test('G4 permits one explicit continuation only for the same interruption and a fresh idle kitchen', () => {
  const rooms = [KITCHEN, FRIDA, SVEND].map(r => row(r, {owntone_up: true}));
  const track = {uri: 'spotify:track:' + 'x'.repeat(22), title: 'Song', position_ms: 83123, duration_ms: 180000};
  const paused = {...rooms[0], source: 'spotify', state: 'paused', track, account_sha256: 'b'.repeat(64)};
  const hint = {id: 'a'.repeat(32), registry: 'rooms', incarnation: 'new', track, account_sha256: paused.account_sha256};
  const attrs = {volume_level: 0.08, podconnect_account: 'unknown', podconnect_interrupted: {id: hint.id, ...track}};
  const speaker = {state: 'idle', attributes: attrs};
  const account = {ok: true, config_entry_id: 'entry', observation: {status: 'fresh'},
    playback: {state: 'no_active_playback'}};
  const old = {binding: {room_id: 'r0', ready: true, registry: 'rooms', incarnation: 'old'},
    aliases: rooms.map((r, i) => ({room_id: r.id, homepod_id: r.homepod_id, id: i + 1}))};
  const fresh = {...old, binding: {...old.binding, incarnation: 'new'}};
  const devices = rooms.map(r => ({id: r.homepod_id, selected: r.id === 'r0'}));
  const engine = {owntone_up: true, playing: false, volume: 8, devices};
  const check = (delta = {}, interrupted = hint) => interruptedResume({rooms, old, fresh, engine, account,
    entryId: 'entry', kitchen: KITCHEN, target: FRIDA, paused, speaker,
    now: [{...rooms[0], interrupted}, rooms[1], rooms[2]], ...delta});
  assert.deepEqual(check(), {id: hint.id, label: 'Fortsæt Song fra 1:23', position: 83123});
  for (const change of [{id: 'b'.repeat(32)}, {account_sha256: 'c'.repeat(64)}, {registry: 'other'},
    {incarnation: 'old'}, {track: {...track, position_ms: 0}}, {track: {...track, uri: 'spotify:track:' + 'y'.repeat(22)}}])
    assert.equal(check({}, {...hint, ...change}), null);
  for (const delta of [{account: {...account, config_entry_id: 'other'}}, {account: {...account, playback: {state: 'paused'}}},
    {account: {...account, observation: {status: 'stale'}}}, {fresh: old}, {engine: {...engine, volume: 9}},
    {engine: {...engine, devices: [...devices, devices[0]]}}, {engine: {...engine, devices: devices.slice(0, 2)}},
    {speaker: {...speaker, attributes: {...attrs, podconnect_account: 'other'}}},
    {speaker: {...speaker, attributes: {...attrs, volume_level: 0.09}}},
    {speaker: {...speaker, attributes: {...attrs, podconnect_interrupted: null}}},
    {now: [{...rooms[0], interrupted: hint}, {...rooms[1], output_missing: true}, rooms[2]]},
    {now: [{...rooms[0], interrupted: hint}, {...rooms[1], state: 'playing'}, rooms[2]]}])
    assert.equal(check(delta), null);
});
