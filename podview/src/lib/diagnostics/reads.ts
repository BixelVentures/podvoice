// Only observed reads on the visible surface. Query keys contain rooms, track names and search text.
// Keep failure state on the query object, never on a serialized key or a shared action name.
import {causeOf, traceSchema} from './cause';
import {CancelledError} from '@tanstack/react-query';
import type {QueryClient} from '@tanstack/react-query';
import {recordFault} from './faults';

function visibleRead(kind: unknown, part: unknown) {
  if (typeof kind !== 'string' || document.hidden) return;
  const rest = document.querySelector('[data-rest][data-place="center"]');
  if (kind === 'photos') return rest || document.getElementById('screen-settings') ? 'photos' : undefined;
  if (rest) return;
  const active = document.querySelector<HTMLElement>('[data-screen][data-place="center"]');
  const screen = active?.dataset.screen;
  if (!screen) return;
  const home = screen === 'home';
  switch (kind) {
    case 'wall': return document.getElementById('screen-settings') ? 'wall' : undefined;
    case 'speaker-rooms': return home || screen === 'find' || screen === 'music' ? 'speaker_rooms' : undefined;
    case 'radio': return home || screen === 'radio' ? 'radio_read' : undefined;
    case 'forecast': return home || screen === 'weather' ? 'weather' : undefined;
    case 'queue': return screen === 'find' && active.querySelector('#queue') ? 'queue_read' : undefined;
    case 'find':
    case 'shelf':
      if (home && kind === 'find' && part === 'picks' && active.querySelector('[data-kind="musik"]')) return 'picks';
      if (home && kind === 'find' && part === 'playlists') return 'library';
      if (screen !== 'find' || active.querySelector('#queue')) return;
      // A collection is mounted only on its own detail where Find's overview is hidden.
      if (kind === 'find' && part === 'collection') return 'library';
      if (part !== 'search' && active.querySelector('#find-view > [hidden]')) return;
      if (kind === 'shelf') return 'library';
      switch (part) {
        case 'search': return 'search';
        case 'picks': return 'picks';
        case 'theme': case 'playlists': case 'top-artists': case 'recent': case 'moods': return 'library';
      }
      return 'read';
    case 'weather_place': case 'weather_advice': return screen === 'weather' ? 'weather' : undefined;
    case 'recipes': return home || screen === 'recipes' || screen === 'recipe' ? 'recipes' : undefined;
    case 'recipe-uploads': return screen === 'recipes' ? 'recipes' : undefined;
    case 'answers': return screen === 'answers' ? 'answers' : undefined;
    case 'robot': return home || screen === 'robot' ? 'robot' : undefined;
    case 'robot-cleaning': return screen === 'robot' ? 'robot' : undefined;
    case 'vehicle': return home || screen === 'vehicle' ? 'vehicle_status' : undefined;
    case 'vehicle-history': return screen === 'vehicle' ? 'vehicle_history' : undefined;
    case 'timers': return home || screen === 'timers' ? 'timer' : undefined;
    case 'tasks': return; // Owns a separate live subscription and counter.
    default: return 'read';
  }
}

// Match exact bridge codes only. Neither free-form text from HA nor arbitrary service fields can escape.
function reason(value: unknown) {
  switch (value) {
    case 'not_connected': case 'offline': return 'offline';
    case 'account_unavailable': case 'login': return 'login';
    case 'addon_refused': case 'rejected': return 'rejected';
    case 'unavailable': case 'service_unavailable': case 'addon_unavailable':
    case 'podconnect_unavailable': return 'unavailable';
    case 'timeout': return 'timeout';
    case 'not_sent': return 'not_sent';
    case 'unreadable': return 'unreadable';
    case 'rate_limited': return 'rate_limited';
    case 'pending': case 'unobserved': return 'unconfirmed';
    case 'elsewhere': return 'conflict';
    case 'unknown': return 'unknown';
    default: return 'error';
  }
}

// Some query functions resolve with a typed failure. A pending result is neither a failure nor a recovery.
function result(kind: unknown, data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return 'ok';
  const row = data as Record<string, unknown>;
  if (kind === 'find' && row.picksError) return reason(row.picksError);
  if (row.ok === false) return reason(row.error);
  if (kind === 'timers') return result('status', row.status);
  if (kind === 'vehicle-history' && (row.status === 'unknown' || row.status === 'unavailable'))
    return reason(row.status);
  if (kind === 'recipe-uploads' && row.failed === true) return 'unavailable';
  if (kind === 'photos' && row.last_error) return reason(row.last_error);
  if (kind === 'queue' && row.wait === 'rate_limited') return 'rate_limited';
  if (kind === 'weather_advice' || kind === 'queue') {
    if (row.status === 'pending' || row.status === 'idle') return;
    if (row.status === 'error' || row.status === 'unavailable') return reason(row.status);
  }
  return 'ok';
}

// Only these owners also deliver real replies via setQueryData. A local edit of the recipe cache, for
// example, cannot confirm recovery. The subscription-only readers deliberately use disabled observers.
const pushes = new Set(['answers', 'robot', 'vehicle', 'timers', 'photos', 'forecast', 'radio']);

export function installReadDiagnostics(client: QueryClient): () => void {
  const start = new WeakMap<object, number>();
  const failed = new WeakMap<object, string>();
  let online = client.getQueryData<{connected: boolean}>(['ha', 'link'])?.connected;
  let lost = false;
  return client.getQueryCache().subscribe(event => {
    if (event.type !== 'updated') return;
    const {query, action} = event;
    const [source, family, kind, part] = query.queryKey as readonly unknown[];
    if (source !== 'ha') return;
    // The transport writes this transition after its disconnect grace, not for every websocket blink.
    if (family === 'link' && action.type === 'success') {
      const connected = (action.data as {connected?: unknown} | undefined)?.connected;
      if (typeof connected !== 'boolean' || connected === online) return;
      if (!document.hidden) {
        if (connected && lost) recordFault('link', 'recovered');
        if (!connected && online) recordFault('link', 'offline');
      }
      lost = !document.hidden && !connected && online === true;
      online = connected;
      return;
    }
    if (family !== 'read' || typeof kind !== 'string' || !query.getObserversCount()) return;
    if (action.type === 'fetch') {
      start.set(query, performance.now());
      return;
    }
    if (action.type !== 'error' && action.type !== 'success') return;
    const manual = action.type === 'success' && action.manual;
    if ((manual || !query.isActive()) && !pushes.has(kind)) return;
    const error = action.type === 'error' ? action.error as {code?: unknown; name?: unknown; message?: unknown} : null;
    if (error instanceof CancelledError || error?.name === 'AbortError') return;
    const code = action.type === 'success' ? result(kind, action.data) : reason(error?.code ?? error?.message);
    // The common success path never touches the DOM.
    if (!code || (code === 'ok' && !failed.delete(query))) return;
    const name = visibleRead(kind, part);
    if (!name) return;
    const at = manual ? undefined : start.get(query);
    const elapsed = at === undefined ? undefined : performance.now() - at;
    if (code === 'ok') {
      recordFault(name, 'recovered', elapsed);
    } else {
      const reply = action.type === 'success'
        ? action.data as {error?: unknown; status?: unknown; trace?: unknown} | null : null;
      const trace = kind === 'recipes' && reply?.trace ? traceSchema.safeParse(reply.trace).data : undefined;
      const stage = trace?.stage ?? (query.state.fetchMeta?.fetchMore ? 'read_page'
        : action.type === 'error' ? 'read' : 'read_reply');
      const cause = trace?.cause ?? (code === 'unreadable' ? 'validation' : code === 'timeout' ? 'timeout'
        : code === 'offline' ? 'offline'
        : causeOf(action.type === 'error' ? error : reply?.error ?? reply?.status ?? reply));
      const signature = [stage, cause, code].join(':');
      if (!manual || failed.get(query) !== signature) recordFault(name, code, elapsed, undefined, {stage, cause});
      failed.set(query, signature);
    }
  });
}
