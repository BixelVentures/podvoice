// Pure helpers for the audio regression scenarios (scripts/green-scenarios.mjs, G1–G16 in the audio architecture's
// §5). No network, no browser, no secrets: unit-tested in scripts/green-scenarios-lib.test.mjs (Vitest).

// Speakers reloads the track when a resume comes after this long a pause (podconnect/manager/room_resume_sound.go,
// resumeReloadAfterPause). G4 pauses at least this long unless --long-pause names another number of minutes.
export const SPEAKERS_RELOAD_MIN = 10;
// The house rule: never above 10 % in a scenario. Every start is made at 8 %; G11 asks for 6 %.
export const MAX_VOLUME = 0.1;
export const START_VOLUME = 0.08;
// The spec's G12 window: 10 min with the queue open while music plays.
export const QUOTA_MINUTES = 10;

// `--long-pause [min]`: null without the flag (G4 is skipped), the reload threshold without a number, else the number.
export function longPauseMinutes(args) {
  const index = args.indexOf('--long-pause');
  if (index < 0) return null;
  const value = Number(args[index + 1]);
  return Number.isFinite(value) && value > 0 ? value : SPEAKERS_RELOAD_MIN;
}

// `--quota-min <min>`: how long G12 watches the budget; the spec's 10 min by default.
export function quotaMinutes(args) {
  const index = args.indexOf('--quota-min');
  const value = index < 0 ? NaN : Number(args[index + 1]);
  return Number.isFinite(value) && value > 0 ? value : QUOTA_MINUTES;
}

// Minutes left of today's sound window (08:00–17:59 Europe/Copenhagen); 0 outside it.
export function soundMinutesLeft(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      timeZone: 'Europe/Copenhagen'}).formatToParts(date).map(p => [p.type, p.value]),
  );
  const minute = Number(parts.hour) * 60 + Number(parts.minute);
  return minute >= 8 * 60 && minute < 18 * 60 ? 18 * 60 - minute : 0;
}

// The volume rule on one HA state (volume_level 0..1) or one /api/rooms row (volume 0..100, -1 unknown).
export function tooLoud(state) {
  if (!state) return false;
  if (typeof state.attributes?.volume_level === 'number') return state.attributes.volume_level > MAX_VOLUME + 1e-9;
  if (typeof state.volume === 'number' && state.volume >= 0) return state.volume > MAX_VOLUME * 100;
  return false;
}

// A /api/rooms row that makes sound or is about to: Spotify output, radio, or a start still connecting.
export function roomSounding(row) {
  return !!row && (row.playing === true || row.state === 'playing' || row.state === 'connecting');
}

// Rooms other than the kitchen that are playing for the family right now: the scenarios never touch them.
export function familyRooms(rows, kitchenId) {
  return (rows || []).filter(row => row.id !== kitchenId && roomSounding(row)).map(row => row.name || row.id);
}

// The kitchen row and the other (silent-only) rooms from /api/rooms, matched by name.
export function splitRooms(rows, kitchenName = /Køkkenalrum/i) {
  const kitchen = (rows || []).find(row => kitchenName.test(row.name || '')) || null;
  const others = (rows || []).filter(row => row !== kitchen);
  // G14 visits r7 and then r6 when they exist; any other silent room afterwards.
  const order = id => ({r7: 0, r6: 1})[id] ?? 2;
  return {kitchen, targets: [...others].sort((a, b) => order(a.id) - order(b.id))};
}

// /api/state describes the shared Spotify engine. A playing engine alone says nothing about which
// HomePod receives it. An exact output id is required here, even if a different device has the same name.
export function spotifyOutput({row, state}) {
  if (row?.source !== 'spotify' || !row.homepod_id || state?.owntone_up !== true ||
      state.playing !== true || state.sound_fault || !Array.isArray(state.devices)) return false;
  const selected = state.devices.filter(device => device.selected === true);
  return selected.length === 1 && selected[0].id === row.homepod_id;
}

// Spotify needs continuous agreement between /api/rooms and /api/state while the same track advances.
// Time starts at the first qualifying sample, never at an earlier, unrouted 'playing'. Radio has its own output.
export function soundEvidence(samples, {since = samples[0]?.at ?? 0, minAdvanceMs = 1000} = {}) {
  let first = null;
  for (const sample of samples) {
    const {at, row} = sample;
    if (!row || row.playing !== true || row.state !== 'playing' ||
        (typeof row.pipe_bytes === 'number' && row.pipe_bytes <= 0)) {
      first = null;
      continue;
    }
    if (row.source === 'radio') return {ok: true, ms: at - since, source: 'radio', advancedMs: null, row};
    if (!spotifyOutput(sample) || !row.track?.uri || !Number.isFinite(row.track.position_ms) ||
        row.track.position_ms < 0) {
      first = null;
      continue;
    }
    if (!first || first.row.track.uri !== row.track.uri || first.row.homepod_id !== row.homepod_id) {
      first = sample;
      continue;
    }
    const advanced = row.track.position_ms - first.row.track.position_ms;
    if (advanced >= minAdvanceMs)
      return {ok: true, ms: first.at - since, source: 'spotify', advancedMs: advanced, row: first.row};
  }
  return {ok: false, ms: null, source: null, advancedMs: null, row: null};
}

// What the Speakers and OwnTone log says over one scenario's window (the add-on's new lines). The 409 storm and the
// starve line are the two failure classes the architecture names; the rest are counted for the report.
const LOG_RULES = {
  conflict: /\b409\b/,
  serverError: /\bstatus[=: ]500\b|\b500 Internal\b|HTTP 500\b/i,
  starve: /not (?:providing )?sufficient data/i,
  watchdogReset: /watchdog\[[^\]]*\]: (?:engine reset|.* not healed)/i,
  webapiContext: /spotify:webapi:/i,
  trackMissing: /could not find track/i,
  rtspClosed: /closed RTSP connection/i,
  reload: /resume after a \d+ min pause; reloading/i,
  startFailed: /start failed/i,
  pauseError: /Error pausing/i,
};
export const STORM_409 = 3;

export function audioLogFindings(lines) {
  const counts = Object.fromEntries(Object.keys(LOG_RULES).map(key => [key, 0]));
  for (const line of lines || [])
    for (const [key, rule] of Object.entries(LOG_RULES)) if (rule.test(line)) counts[key]++;
  const problems = [];
  if (counts.conflict >= STORM_409) problems.push(`409-storm i Speakers-loggen (${counts.conflict} linjer)`);
  if (counts.starve) problems.push(`»sufficient data«-sult i loggen (${counts.starve} linjer)`);
  if (counts.watchdogReset) problems.push(`watchdog-reset i loggen (${counts.watchdogReset})`);
  if (counts.webapiContext) problems.push(`spotify:webapi:-kontekst i loggen (${counts.webapiContext})`);
  if (counts.trackMissing) problems.push(`»could not find track« i loggen (${counts.trackMissing})`);
  return {counts, problems};
}

// The selected OwnTone outputs (/api/state devices) as room ids, by HomePod id or name.
export function selectedRooms(devices, rooms) {
  const selected = (devices || []).filter(device => device.selected);
  return selected.map(device => {
    const owns = row => (row.homepod_id && row.homepod_id === device.id) ||
      (row.homepod_name && row.homepod_name === device.name);
    const room = (rooms || []).find(owns);
    return room?.id ?? `ukendt:${device.name || device.id}`;
  });
}

// The silent proof for a room the family must not hear (G14–G16): after a move to `targetId`, nothing makes sound
// anywhere, the engine's alias binding is the target, and (the spec's target) OwnTone's one selected output is the
// target's HomePod. `safe` is the no-PCM part; `problems` lists every unmet spec point.
export function silentProof({rows, devices, binding, targetId}) {
  const problems = [];
  const sounding = (rows || []).filter(roomSounding);
  if (sounding.length) problems.push(`lyd i ${sounding.map(row => `${row.id} (${row.state})`).join(', ')}`);
  const pipe = (rows || []).filter(row => typeof row.pipe_bytes === 'number' && row.pipe_bytes > 0);
  if (pipe.length) problems.push(`pipe-bytes > 0 i ${pipe.map(row => row.id).join(', ')}`);
  const safe = problems.length === 0;
  if (binding?.room_id !== targetId)
    problems.push(`alias-binding er ${binding?.room_id ?? 'ukendt'}, ikke ${targetId}`);
  const selected = selectedRooms(devices, rows);
  if (selected.length !== 1 || selected[0] !== targetId)
    problems.push(`OwnTone har valgt [${selected.join(', ') || 'intet'}], ikke præcis ${targetId}`);
  const pipeMeasured = (rows || []).some(row => typeof row.pipe_bytes === 'number');
  return {safe, problems, selected, pipeMeasured};
}

// Volume samples (0..100) over G11: the last wish must hold within ±1 and no step may jump more than 2 points.
// Compare the room and the routed level separately. The safety limit of 10 is not a successful volume wish.
export function volumeHeld(samples, wish, routed) {
  const problems = levelProblems(samples, wish);
  if (routed) problems.push(...levelProblems(routed, wish).map(problem => 'Output: ' + problem));
  return problems;
}

function levelProblems(samples, wish) {
  const problems = [];
  const known = samples.filter(value => typeof value === 'number' && value >= 0);
  const stuckAtLimit = wish !== MAX_VOLUME * 100 && known.every(value => value === MAX_VOLUME * 100);
  const off = known.filter(value => stuckAtLimit || Math.abs(value - wish) > 1);
  if (!known.length) problems.push('lydstyrken kunne ikke læses');
  else if (off.length) problems.push(`lydstyrken var ${[...new Set(off)].join('/')} % i stedet for ${wish} %`);
  if (known.length && known.length !== samples.length) problems.push('ufuldstændige målinger af lydstyrken');
  for (let i = 1; i < known.length; i++)
    if (Math.abs(known[i] - known[i - 1]) > 2) {
      problems.push(`spring fra ${known[i - 1]} % til ${known[i]} %`);
      break;
    }
  return problems;
}

// Control's budget state on its media_player entities: the account is rate limited while one says so.
export function quotaState(states) {
  const limited = (states || []).filter(state => state?.attributes?.stale_reason === 'rate_limited');
  return {limited: limited.length > 0, until: limited.map(state => state.attributes.rate_limited_until).find(Boolean)};
}

// One scenario's result line. Statuses: ok, fejl, sprunget, manuel, »afventer ejer«.
export function scenarioDetail(parts) {
  return [...new Set(parts.filter(Boolean))].join('; ');
}

// A radio takeover ends the Spotify session. A generic resume controls the active radio, not Spotify.
export function radioReturnTrack(row) {
  const uri = row?.track?.uri;
  if (!roomSounding(row) || row.source !== 'spotify' || !/^spotify:track:[a-zA-Z0-9]{22}$/.test(uri)) return null;
  return {media_content_id: uri, media_content_type: 'track'};
}

// A paused session still has a Native owner. An idle alias (no session) is not evidence of pause.
export function silentMoveState(initial, now, state, aliases, from, to) {
  const current = now.find(r => r.id === from);
  const matches = r => r.homepod_id && now.filter(v => v.id === r.id && v.homepod_id === r.homepod_id).length === 1;
  if (!current || from === to || !initial.some(r => r.id === to) || initial.length !== now.length ||
      !initial.every(matches) || !aliases?.binding?.ready || aliases.binding.room_id !== from ||
      state.playing !== false || now.some(r => roomSounding(r) || !['paused', 'idle'].includes(r.state) ||
        r.playing !== false || r.pipe_bytes > 0 || (r.id !== from && r.state !== 'idle'))) return null;
  if (current.state === 'idle' && !current.source) return 'idle';
  const outputs = state.devices?.filter(d => d.selected);
  return current.state === 'paused' && current.source === 'spotify' && current.track?.uri &&
    outputs?.length === 1 && outputs[0].id === current.homepod_id ? 'paused' : null;
}

// The room registry survives an AirPlay disappearance. Its IDs alone cannot prove availability.
export function outputsPresent(rooms, engine) {
  return rooms.length > 0 && Array.isArray(engine?.devices) &&
    new Set(rooms.map(r => r.homepod_id)).size === rooms.length &&
    rooms.every(r => !r.output_missing && r.homepod_id && engine.devices.filter(d => d.id === r.homepod_id).length === 1);
}

// A retired route can leave an empty player in place of the paused track. Do not send play to it.
export function retainedPause(before, after, speaker) {
  return !!before?.track?.uri && before.source === 'spotify' && after?.source === 'spotify' &&
    after.homepod_id === before.homepod_id && after.state === 'paused' && after.playing === false &&
    after.track?.uri === before.track.uri && speaker?.state === 'paused' && speaker.attributes?.podconnect_account === 'own';
}

// G16: the old catalogue identifies the requested HomePods, never the actor we can command.
// "idle" is the only permission for a new Find tap. A retained session must be ours and stay paused.
export function restartKitchen({rooms, now, old, fresh, engine, account, speaker, entryId, kitchen, target, track}) {
  const exact = c => c?.binding?.ready && c.binding.room_id === kitchen.id && c.binding.incarnation &&
    c.binding.registry && c.aliases?.length === rooms.length &&
    c.aliases.every(a => Number.isSafeInteger(a.id) && a.id > 0 && a.room_id && a.homepod_id) &&
    new Set(c.aliases.map(a => a.id)).size === rooms.length &&
    new Set(c.aliases.map(a => a.room_id)).size === rooms.length &&
    new Set(c.aliases.map(a => a.homepod_id)).size === rooms.length &&
    rooms.every(r => c.aliases.filter(a => a.room_id === r.id && a.homepod_id === r.homepod_id).length === 1);
  const selected = engine.devices?.filter(d => d.selected);
  const row = now.find(r => r.id === kitchen.id);
  if (!outputsPresent(rooms, engine) || !outputsPresent(now, engine) || !exact(old) || !exact(fresh) ||
      old.binding.registry !== fresh.binding.registry ||
      old.binding.incarnation === fresh.binding.incarnation || selected?.length !== 1 ||
      selected[0].id !== kitchen.homepod_id || !engine.owntone_up || engine.sound_fault ||
      !row || now.filter(r => /Køkkenalrum/i.test(r.name)).length !== 1 ||
      !/Køkkenalrum/i.test(row.name) || now.some(r => !r.owntone_up) || speaker.state !== row.state || !entryId ||
      !account?.ok || account.config_entry_id !== entryId || account.observation?.status !== 'fresh' ||
      !Number.isFinite(speaker.attributes?.volume_level) || tooLoud(speaker) || tooLoud(row)) return null;
  const mode = silentMoveState(rooms, now, engine, fresh, kitchen.id, target.id);
  if (mode === 'idle' && account.playback?.state === 'no_active_playback' &&
      speaker.attributes.volume_level === START_VOLUME && engine.volume === START_VOLUME * 100 &&
      row.volume === START_VOLUME * 100) return 'idle';
  const own = track && row.track?.uri === track && account.playback?.item?.uri === track &&
    account.playback.state === row.state && speaker.attributes.podconnect_account === 'own';
  if (own && mode === 'paused') return 'paused';
  if (own && row.state === 'playing' && row.playing && spotifyOutput({row, state: engine}) &&
      now.length === rooms.length && rooms.every(r => now.some(v => v.id === r.id && v.homepod_id === r.homepod_id &&
        (r.id === kitchen.id || (v.state === 'idle' && !v.playing))))) return 'playing';
  return null;
}

// G4 after a lost route: G16's exact new-engine, idle-account and 8 % checks also apply here.
// This is the original paused track, not a recent item with a similar name.
export function interruptedResume(input) {
  const {paused, now, kitchen, fresh, speaker, target} = input;
  const row = now.find(r => r.id === kitchen.id);
  const hint = row?.interrupted;
  const offer = speaker?.attributes?.podconnect_interrupted;
  const track = hint?.track;
  if (!target || !hint || !offer || !track || !paused?.track || paused.state !== 'paused' ||
      paused.homepod_id !== kitchen.homepod_id || paused.id !== kitchen.id || paused.source !== 'spotify' ||
      !/^[a-f0-9]{64}$/.test(paused.account_sha256) || hint.account_sha256 !== paused.account_sha256 ||
      !/^[a-f0-9]{32}$/.test(hint.id) || hint.id !== offer.id || !/^spotify:track:[a-zA-Z0-9]{22}$/.test(track.uri) ||
      track.uri !== paused.track.uri || track.duration_ms !== paused.track.duration_ms ||
      !Number.isSafeInteger(track.position_ms) || !Number.isSafeInteger(track.duration_ms) ||
      track.position_ms < 0 || track.position_ms >= track.duration_ms ||
      !Number.isSafeInteger(paused.track.position_ms) || Math.abs(track.position_ms - paused.track.position_ms) > 2000 ||
      typeof track.title !== 'string' || !track.title.trim() || ['uri', 'title', 'position_ms', 'duration_ms'].some(k => track[k] !== offer[k]) ||
      row.track || row.released || speaker.attributes.media_content_id || speaker.attributes.podconnect_source ||
      speaker.attributes.podconnect_account === 'other' || restartKitchen(input) !== 'idle' ||
      hint.registry !== fresh.binding.registry || hint.incarnation !== fresh.binding.incarnation) return null;
  const seconds = Math.floor(track.position_ms / 1000);
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return {id: hint.id, label: `Fortsæt ${track.title.trim()} fra ${clock}`, position: track.position_ms};
}
