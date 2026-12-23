// What a failed Home Assistant call means to the user, in one table. HA answers a call it could not do with an error
// ({code, message, translation_domain?, translation_key?, translation_placeholders?}); the user sees the short Danish
// reason for it. The rule:
//   1. No answer (the socket dropped with the call in flight, HA's own timeout, a message saying the outcome is not
//      known, or HA's catch-all `unknown_error` for an exception it did not expect) is an unknown outcome: »Ikke
//      bekræftet«, with the reason NO_ANSWER. Nothing else is.
//   2. Any other error HA sent is an answer: the call was refused. Its reason is the first row of RULES that matches
//      (an integration's translation key, a known message, HA's own error code), else HA's own message, trimmed:
//      »Blev afvist · <kort besked>«. Never a stack or an id, never a reason HA did not give.
// A call the websocket library never sent (it throws a bare number) is »not sent«, not a failure of HA.
import {genitive, rejectedText} from './outcome';

export interface HaFailure {
  outcome: 'rejected' | 'unknown' | 'not_sent';
  reason: string;
  // Keep the UI reason private, especially when HA names a room.
  fault?: 'unavailable' | 'offline' | 'rate_limited' | 'policy' | 'conflict' | 'login'
    | 'unknown_service' | 'unknown_low_soc' | 'unknown_no_response' | 'unknown_wake_failed' | 'unknown_vehicle_offline'
    | 'unknown_rate_limited' | 'unknown_policy';
}

export function failureCode(failure: HaFailure) {
  return failure.reason === 'unreadable' ? 'unreadable' : failure.fault ?? failure.outcome;
}

export const NO_ANSWER = 'timeout';
// The integration in Home Assistant is older than this page.
export const UNKNOWN_COMMAND = 'Home Assistant kender ikke kommandoen';
// A refusal that is about whose Spotify it is, not about the speaker: said alone, so the player's line has room for it.
export const aboutProfile = (reason: string) =>
  / et andet sted$|profilen er ledig$|Spotify-profil$|^Standardkontoen |Spotify skal logges ind igen$/.test(reason);

interface HaError {
  code: string;
  message: string;
  domain: string;
  key: string;
  placeholders: Record<string, string>;
}

interface Rule {
  // Matches when every given field matches.
  code?: string;
  domain?: string;
  key?: string;
  outcome?: string;
  message?: RegExp;
  fault?: NonNullable<HaFailure['fault']>;
  // The reason shown; null: the outcome is unknown (no answer).
  text: string | null | ((error: HaError) => string);
}

/** Why a start plays on Standard and not on the profile it was for (gaveWay, profile.ts), as a refusal says it. */
export const profileReason = (key: string, name: string) => key === 'profile_plays_elsewhere'
  // An older PodConnect calls the Standard account »Huset« whatever its name is.
  ? `${name === 'Huset' ? 'Standardkontoen' : name || 'Profilen'} hører musik et andet sted`
  : 'Kan ikke se, om profilen er ledig';

/** Somebody's login at Spotify has ended. An older PodConnect does not say whose. */
export const loginText = (name = '') => `${name ? `${genitive(name)} ` : ''}Spotify skal logges ind igen`;

const place = (error: HaError, name: string) => error.placeholders[name] ?? '';
// » i <rum>« when HA named the room.
const inRoom = (error: HaError) => (place(error, 'room') ? ` i ${place(error, 'room')}` : '');

// PodConnect's codes for a start, a room command or a move that did nothing (custom_components/podconnect/reasons.py).
const PODCONNECT = {
  spotify_paused: 'Spotify holder en pause · prøv igen om lidt',
  spotify_unreachable: 'Spotify svarer ikke lige nu',
  spotify_login_needed: loginText(),
  spotify_refused: 'Spotify sagde nej',
  speaker_not_on_spotify: 'Spotify kan ikke se højttaleren lige nu',
  speaker_unreachable: 'Højttaleren svarer ikke',
  speaker_not_ready: 'Højttaleren er ikke klar',
  other_room_busy: 'Der spilles allerede i et andet rum',
  room_not_playing: 'Der spilles ikke noget i rummet',
  not_for_radio: 'Det kan radioen ikke',
  superseded: 'Et nyere tryk tog over',
  home_cannot_play: 'Standardkontoen kan ikke spille den musik',
  offer_gone: 'Musikken venter ikke her længere',
};

export const RULES: readonly Rule[] = [
  // ---- PodConnect's own codes say whether anything happened, so its message is never guessed from ------------
  {domain: 'podconnect', outcome: 'unknown', text: null},

  // ---- PodConnect: the family's speaker rules (ServiceValidationError with a translation key) -------------------
  {fault: 'policy', domain: 'podconnect', key: 'room_action_not_allowed',
    text: error => `Familiens højttalerregler tillader det ikke${inRoom(error)}`},
  {fault: 'policy', domain: 'podconnect', key: 'other_account_playing',
    text: error => `En anden Spotify-konto spiller${inRoom(error)}`},
  {domain: 'podconnect', key: 'room_unknown', text: 'PodConnect kan ikke se, hvilket rum højttaleren spiller i'},

  // ---- PodConnect: the Spotify profiles --------------------------------------------------------------------------
  // A start on a profile that hears music elsewhere is refused, so nobody's music is taken.
  {fault: 'conflict', domain: 'podconnect', key: 'profile_plays_elsewhere',
    text: error => profileReason(error.key, place(error, 'name'))},
  {domain: 'podconnect', key: 'profile_unconfirmed', text: error => profileReason(error.key, '')},
  {fault: 'login', domain: 'podconnect', key: 'profile_login_failed', text: 'Kunne ikke skifte Spotify-profil'},

  {fault: 'login', domain: 'podconnect', key: 'spotify_login_needed',
    text: error => loginText(place(error, 'account').trim())},

  // ---- PodConnect: why nothing happened -------------------------------------------------------------------------
  {fault: 'rate_limited', domain: 'podconnect', key: 'spotify_paused', text: error => {
    const until = new Date(place(error, 'until'));
    return Number.isNaN(until.getTime()) ? PODCONNECT.spotify_paused
      : `Spotify holder pause til kl. ${until.toLocaleTimeString('da-DK', {hour: '2-digit', minute: '2-digit'})}`;
  }},
  ...Object.entries(PODCONNECT).map(([key, text]): Rule => ({domain: 'podconnect', key, text,
    ...(key === 'superseded' ? {fault: 'conflict'}
      : /_unreachable$|^speaker_not/.test(key) ? {fault: 'unavailable'} : {})})),

  // ---- No answer: the outcome is not known --------------------------------------------------------------------
  {code: 'timeout', text: null},
  {code: 'unknown_error', text: null},
  // PodConnect's »Native command rejected or outcome unknown« (and move/content): it cannot say which.
  {message: /outcome unknown/i, text: null},
  {message: /\btime(d)? ?out\b|\btimeout\b/i, text: null},

  // ---- HA's own lack of access (before any message about access from a cloud service) -----------------------
  {fault: 'policy', code: 'unauthorized', text: 'Ingen adgang i Home Assistant'},

  // ---- PodConnect: media_player commands (HomeAssistantError messages) -----------------------------------------
  {message: /^Spotify rejected the command/i, text: 'Spotify afviste kommandoen'},
  {message: /^(No Spotify match for|Nothing on Spotify matches)/i, text: 'Spotify fandt intet, der passer'},
  {fault: 'unavailable', message: /^Spotify target unavailable/i, text: 'Spotify kan ikke se højttaleren lige nu'},
  {message: /^Current (Spotify play\/pause|playback) state/i, text: 'PodConnect kender ikke afspilningen lige nu'},
  {message: /^Selected content is unavailable on Native output/i, text: 'Det valgte kan ikke spilles på højttaleren'},
  {fault: 'conflict',
    message: /^(PodConnect|Native|Configured output|External source)\b.*changed$|^Superseded by a newer/i,
    text: 'Afspilningen skiftede imens · prøv igen'},
  {fault: 'unavailable', message: /^PodConnect account entry unavailable/i, text: 'PodConnect er ikke klar lige nu'},
  {fault: 'unavailable', message: /^(Native|Configured output|External source|Source selection)\b.*unavailable$/i,
    text: 'PodConnect kan ikke nå højttaleren lige nu'},
  {message: /: start failed$/i, text: 'Højttaleren startede ikke'},

  // ---- Cloud services behind integrations (Tesla Fleet, Roborock, Spotify) ------------------------------------
  {fault: 'rate_limited', message: /rate.?limit|too many requests|\b429\b/i,
    text: 'For mange forespørgsler lige nu · prøv igen om lidt'},
  {message: /(could not|failed to|unable to) wake|wake.?up failed/i, text: 'Bilen kunne ikke vækkes'},
  {fault: 'offline', message: /\b(vehicle|car)\b.*\b(offline|asleep)\b|\b(offline|asleep)\b.*\b(vehicle|car)\b/i,
    text: 'Bilen er ikke online'},
  {fault: 'offline', message: /\boffline\b/i, text: 'Enheden er offline'},
  {fault: 'policy', message: /missing (the )?scope|unauthori[sz]ed|forbidden|permission denied|access denied/i,
    text: 'Ingen adgang · tilladelsen mangler'},

  // ---- HA's own codes, whose messages say nothing more ----------------------------------------------------------
  {fault: 'policy', code: 'not_allowed', text: 'Home Assistant tillader ikke handlingen'},
  {code: 'not_found', message: /entity/i, text: 'Enheden findes ikke i Home Assistant'},
  {code: 'not_found', text: 'Funktionen findes ikke i Home Assistant'},
  {code: 'unknown_command', text: UNKNOWN_COMMAND},
  {code: 'invalid_format', text: 'Home Assistant afviste kommandoens data'},
];

// HA's own message, short: its first line, without ids (entity ids, long hex or uuids) and never a stack.
export function shortMessage(message: string): string {
  const line = message.split('\n')[0] ?? '';
  if (/Traceback|File "/.test(line)) return '';
  const text = line
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
    .replace(/\b[0-9a-f]{16,}\b/gi, '')
    .replace(/\b[a-z_]+\.[a-z0-9_]+\b/g, '')
    .replace(/[\s'"`]*\(\s*\)|''|""/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s:,.;-]+$/, '');
  return text.length > 80 ? `${text.slice(0, 79).trimEnd()}…` : text;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

function readError(error: unknown): HaError | null {
  if (typeof error !== 'object' || error === null) return null;
  const raw = error as Record<string, unknown>;
  if (typeof raw.code !== 'string') return null;
  const placeholders = typeof raw.translation_placeholders === 'object' && raw.translation_placeholders !== null
    ? Object.fromEntries(Object.entries(raw.translation_placeholders).map(([name, value]) => [name, text(value)]))
    : {};
  return {code: raw.code, message: text(raw.message), domain: text(raw.translation_domain),
    key: text(raw.translation_key), placeholders};
}

const matches = (rule: Rule, error: HaError) =>
  (rule.code === undefined || rule.code === error.code) &&
  (rule.domain === undefined || rule.domain === error.domain) &&
  (rule.key === undefined || rule.key === error.key) &&
  (rule.outcome === undefined || rule.outcome === place(error, 'outcome')) &&
  (rule.message === undefined || rule.message.test(error.message));

// home-assistant-js-websocket's ERR_CANNOT_CONNECT and ERR_CONNECTION_LOST, thrown as bare numbers before sending.
const NOT_SENT_CODES = new Set([1, 3]);

export function readHaError(error: unknown): HaFailure {
  if (typeof error === 'number' && NOT_SENT_CODES.has(error)) return {outcome: 'not_sent', reason: 'not_connected'};
  const known = readError(error);
  // Not an answer from HA (the library's {code: 3, message: 'Connection lost'} with the call in flight).
  if (!known) return {outcome: 'unknown', reason: NO_ANSWER};
  const rule = RULES.find(row => matches(row, known));
  if (rule) {
    if (rule.text === null) return {outcome: 'unknown', reason: NO_ANSWER};
    const reason = typeof rule.text === 'function' ? rule.text(known) : rule.text;
    return rule.fault ? {outcome: 'rejected', reason, fault: rule.fault} : {outcome: 'rejected', reason};
  }
  const message = shortMessage(known.message);
  const failure: HaFailure = {outcome: 'rejected', reason: message ? rejectedText(message) : ''};
  if (known.code === 'conflict') failure.fault = 'conflict';
  if (known.code === 'storage_unavailable') failure.fault = 'unavailable';
  if (known.code === 'login_required' || known.code === 'reauth_required') failure.fault = 'login';
  return failure;
}

// The integration bridges' closed refusal codes (podvoice's music bridge: queue rows, moves), in the same words.
export const REASON_CODES: Record<string, string> = {
  ...PODCONNECT,
  // The family's speaker rules, from a bridge that does not name the room.
  room_action_not_allowed: 'Familiens højttalerregler tillader det ikke',
  other_account_playing: 'En anden Spotify-konto spiller der',
  room_unknown: 'PodConnect kan ikke se, hvilket rum højttaleren spiller i',
  // The family's Spotify profiles, from a bridge that does not name the person.
  profile_plays_elsewhere: 'Kontoen er i brug på en anden enhed',
  profile_unconfirmed: 'Kan ikke se, om profilen er ledig',
  profile_login_failed: 'Kunne ikke skifte Spotify-profil',
  not_podconnect: 'Højttaleren styres ikke af PodConnect',
  other_account: 'En anden Spotify-konto spiller der',
  same_room: 'Musikken spiller allerede der',
  unavailable: 'PodConnect kan ikke nås lige nu',
  queue_changed: 'Køen skiftede imens · prøv igen',
  read_only: 'Køen kan ikke ændres lige nu',
  not_prepared: 'PodConnect kunne ikke gøre sangen klar',
  paused: 'Musikken blev sat på pause imens',
  resume_failed: 'Musikken kunne ikke genoptages',
  invalid: 'PodConnect afviste kommandoen',
  // The radio (PodConnect Speakers' own codes, and the bridge's to it).
  pending: 'Radioen er i gang med noget andet · prøv igen om lidt',
  unreachable: 'PodConnect Speakers svarer ikke',
  unreadable: 'Svaret fra PodConnect kunne ikke læses',
  unauthorized: 'PodConnect Speakers afviste adgangen',
  destination: 'Højttaleren kan ikke bruges til radio lige nu',
  not_offered: 'Radioen kan ikke det lige nu',
  not_playing: 'Radioen spiller ikke',
};

// A code this page does not know is never shown: the refusal is then told without a reason. Danish text passes.
export const reasonText = (code: string) => REASON_CODES[code] ?? (/^[a-z0-9_.-]*$/.test(code) ? '' : code);
