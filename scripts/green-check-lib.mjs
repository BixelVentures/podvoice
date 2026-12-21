// Pure helpers for scripts/green-check.mjs. No network, no browser, no secrets: unit-tested in
// scripts/green-check-lib.test.mjs (Vitest).

// Text the user must never see standing in PodView (music-player rule 3, robot regression 13 Nov), with the
// panel's own wording (podview/src/panel/ui.tsx, boundary.tsx, Shell.tsx): »Udfald ukendt«,
// »… kunne ikke hentes«, »Køen svarer ikke lige nu«, »Skærmen kunne ikke vises«, »Ikke sendt – ingen forbindelse«,
// »Sidst kendt · ingen forbindelse til Home Assistant«.
export const PERSISTENT_ERROR =
  /afvist|ukendt udfald|udfald ukendt|kunne ikke (?:genskabes|hentes|vises)|svarer ikke lige nu|ingen forbindelse/i;

// Known, harmless log lines from the 13 Nov notes. Everything else at WARNING/ERROR is red.
export const LOG_ALLOWLIST = [
  /device_registry\.async_update_device/i, // deprecation warning from podconnect, harmless
  /ClientConnectionResetError: Cannot write to closing transport/i, // iPad websocket closed
  /retirement_prepare outcome=request_failed/i, // old hand-over remnant, step 4B/5 removes it
  // The room's queue no longer refuses while paused (PodConnect Speakers 0.26.113): its 409 is red again.
  // OwnTone retirement 409; never bound-state (no reads while paused or during a heal, Speakers 0.26.113).
  /^(?=.*\b409\b)(?!.*bound-state).*\/api\/outputs\//i,
];

const LEVEL = /\b(WARNING|WARN|ERROR|CRITICAL|FATAL)\b|level=(warn|warning|error|fatal)\b/i;

export function isProblemLine(line) {
  return LEVEL.test(line) && !LOG_ALLOWLIST.some(rule => rule.test(line));
}

// Lines that appeared in `after` since `before` was read. Add-on logs are a rolling tail, so the
// last line of `before` is the anchor; when it has scrolled out, every line in `after` is new.
export function newLogLines(before, after) {
  const old = before.split('\n').filter(Boolean);
  const now = after.split('\n').filter(Boolean);
  if (!old.length) return now;
  const anchor = old.at(-1);
  const index = now.lastIndexOf(anchor);
  return index < 0 ? now : now.slice(index + 1);
}

// Home Assistant system_log entries newer than the start of the run.
export function newSystemLogEntries(entries, startedAtSeconds) {
  return entries.filter(entry => {
    const level = String(entry.level || '').toUpperCase();
    if (!['WARNING', 'ERROR', 'CRITICAL'].includes(level)) return false;
    if ((entry.timestamp ?? entry.last_occurred ?? 0) < startedAtSeconds) return false;
    const text = `${entry.name || ''} ${[].concat(entry.message || []).join(' ')} ${entry.exception || ''}`;
    return !LOG_ALLOWLIST.some(rule => rule.test(text));
  });
}

// One control's observed state signatures over one action, in order. A flash is a state that comes
// back after something else (A→B→A) or more than `maxChanges` changes ("wish → confirmed" is one).
export function flashOf(sequence, maxChanges = 1) {
  const changes = [];
  for (const value of sequence) if (changes.at(-1) !== value) changes.push(value);
  const reverted = changes.some((value, index) => changes.indexOf(value) < index);
  return reverted || changes.length - 1 > maxChanges ? changes : null;
}

export function flashes(history, maxChanges = 1) {
  const found = [];
  for (const [control, sequence] of Object.entries(history)) {
    const changes = flashOf(sequence, maxChanges);
    if (changes) found.push({control, changes});
  }
  return found;
}

// Sound is only allowed 08:00–17:59 Europe/Copenhagen.
export function soundAllowed(date = new Date()) {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Copenhagen'}).format(date),
  );
  return hour >= 8 && hour < 18;
}

// The add-on backup that `update.install` with `backup: true` made right before the current version.
// Supervisor names it "<add-on name> <version>" (older: "addon_<slug>_<version>"); the newest one
// with another version than the installed one wins. Backups with other names are never picked.
export function rollbackBackup(backups, addon) {
  const escape = text => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const named = new RegExp(`^(?:${escape(addon.name)} |addon_${escape(addon.slug)}_)(\\d+(?:\\.\\d+)+[\\w.-]*)$`, 'i');
  return (
    backups
      .filter(b => b.type === 'partial' && (b.content?.addons || []).includes(addon.slug))
      .map(b => ({...b, version: String(b.name || '').match(named)?.[1] || null}))
      .filter(b => b.version && b.version !== addon.version)
      .sort((x, y) => String(y.date).localeCompare(String(x.date)))[0] || null
  );
}

export function redact(text, secret) {
  return secret ? String(text).split(secret).join('***') : String(text);
}

export function summary(results) {
  const red = results.filter(r => r.status === 'fejl');
  const skipped = results.filter(r => r.status === 'sprunget');
  // Not run by the check: manual steps (»manuel«) and the owner's own physical test (»afventer ejer«). Never green.
  const open = results.filter(r => r.status === 'manuel' || r.status === 'afventer ejer');
  const rest = [
    skipped.length ? `, ${skipped.length} sprunget` : '',
    open.length ? `, ${open.length} manuelle/afventer ejer` : '',
  ].join('');
  return {
    green: red.length === 0,
    line: red.length
      ? `RØD: ${red.length} af ${results.length} tjek fejlede${rest}`
      : `GRØN: ${results.length - skipped.length - open.length} tjek bestået${rest}`,
  };
}

// Until the first test start even the kitchen belongs to the family. Unknown states are never permission.
export function occupiedRooms(states, testKitchen = null) {
  return states.filter(({entity_id, state}) =>
    !['idle', 'paused', 'off', 'standby', 'stopped'].includes(state)
    && !(entity_id === testKitchen && ['playing', 'buffering', 'connecting'].includes(state))
  ).map(row => row.entity_id);
}

// TripRoomsSection shows the current trip as deliberately locked chips. Keep checking all commands
// and every room button outside that read-only grid.
export const ROBOT_CONTROLS =
  '#robot-view [data-action-id], #robot-view :not([role="group"][aria-label="Rum på denne tur"]) > [data-room]';
