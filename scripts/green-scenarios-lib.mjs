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

// Sound evidence from /api/rooms samples of one room ({at, row}), oldest first. Spotify plays when the HomePod is the
// selected output, OwnTone plays and the track position advances (≥ minAdvanceMs between two samples of the same
// track); radio plays when the room's source is radio and its row says playing. A future `pipe_bytes` field from
// Speakers (R6) must also be > 0. `ms` is the time from `since` to the first sample that proved sound.
export function soundEvidence(samples, {since = samples[0]?.at ?? 0, minAdvanceMs = 1000} = {}) {
  let first = null;
  for (let i = 0; i < samples.length; i++) {
    const {at, row} = samples[i];
    if (!row || row.playing !== true || row.state !== 'playing') continue;
    if (typeof row.pipe_bytes === 'number' && row.pipe_bytes <= 0) continue;
    if (row.source === 'radio') return {ok: true, ms: at - since, source: 'radio', advancedMs: null, row};
    first ??= samples[i];
    const uri = row.track?.uri;
    const advanced = (row.track?.position_ms ?? 0) - (first.row.track?.position_ms ?? 0);
    if (first.row.track?.uri !== uri) first = samples[i];
    else if (advanced >= minAdvanceMs)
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
export function volumeHeld(samples, wish) {
  const problems = [];
  const known = samples.filter(value => typeof value === 'number' && value >= 0);
  const off = known.filter(value => Math.abs(value - wish) > 1);
  if (!known.length) problems.push('lydstyrken kunne ikke læses');
  else if (off.length) problems.push(`lydstyrken var ${[...new Set(off)].join('/')} % i stedet for ${wish} %`);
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
