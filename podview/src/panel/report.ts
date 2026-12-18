// What goes wrong on the wall reaches HA's log: JS errors (window error, unhandledrejection), a screen or the root
// recovering from a render error, a watchdog remount and frame-meter summaries, through the integration's
// rate-limited websocket command podvoice/panel_report (custom_components/podvoice/panel_ws.py). The page limits
// itself too: the same message once a minute, at most a few a minute, a short queue while HA is away. A report never
// throws and never waits; it is best effort, and it carries no entity data or user details.
import {causeOf, traceSchema} from '../lib/diagnostics/cause';
import {recordFault} from '../lib/diagnostics/faults';
import type {HaTransport} from '../lib/ha/transport';
import {transport as appTransport} from '../lib/ha/transport';

export type ReportKind = 'error' | 'unhandledrejection' | 'boundary' | 'remount' | 'frames' | 'load';

export interface Report {
  kind: ReportKind;
  message: string;
  detail?: string;
}

export interface ReporterOptions {
  source?: HaTransport;
  // Context sent with every report: the bundle digest the wall runs and its room.
  context?: () => {bundle?: string; room?: string | null};
  now?: () => number;
  perMinute?: number;
  queueMax?: number;
}

const exceptionKind = (kind: ReportKind) =>
  kind === 'boundary' || kind === 'unhandledrejection' || kind === 'error' || kind === 'load';

const clip = (value: string, max: number) => value.slice(0, max);

export function createReporter({
  source = appTransport,
  context = () => ({}),
  now = () => Date.now(),
  perMinute = 6,
  queueMax = 20,
}: ReporterOptions = {}) {
  const queue: Report[] = [];
  const lastSent = new Map<string, number>();
  let sentAt: number[] = [];

  const deliver = (report: Report) => {
    const hass = source.current();
    if (!hass || !source.connected()) return false;
    const {bundle, room} = context();
    const message: Record<string, unknown> = {
      type: 'podvoice/panel_report',
      kind: report.kind,
      message: clip(report.message, 500) || report.kind,
    };
    if (report.detail) message.detail = clip(report.detail, 2000);
    if (bundle) message.bundle = clip(bundle, 64);
    if (room && !exceptionKind(report.kind)) message.room = clip(room, 128);
    try {
      void Promise.resolve(hass.callWS(message)).catch(() => undefined);
    } catch {
      return false;
    }
    return true;
  };

  const allowed = (report: Report) => {
    const at = now();
    const id = `${report.kind}\u0000${report.message}`;
    const last = lastSent.get(id);
    if (last !== undefined && at - last < 60_000) return false;
    sentAt = sentAt.filter(time => at - time < 60_000);
    if (sentAt.length >= perMinute) return false;
    sentAt.push(at);
    lastSent.set(id, at);
    if (lastSent.size > 200) lastSent.delete(lastSent.keys().next().value ?? '');
    return true;
  };

  return {
    report(input: Report) {
      // Count before throttling. Also close the old report channel to arbitrary JS text, stacks and URLs,
      // including callers that construct a report directly. Keep watchdog and frame summaries separate.
      let report = input;
      if (exceptionKind(input.kind)) {
        const cause = traceSchema.shape.cause.safeParse(input.message).data ?? 'other';
        report = {kind: input.kind, message: cause};
        recordFault('render', input.kind, 0, undefined, {stage: 'render', cause});
      } else if (input.kind === 'remount' && !input.message.startsWith('Page reloaded (upkeep, daily')) {
        recordFault('render', input.kind);
      }
      if (!allowed(report)) return;
      if (deliver(report)) return;
      queue.push(report);
      if (queue.length > queueMax) queue.splice(0, queue.length - queueMax);
    },
    // Called when HA is back: what happened while it was away is sent now.
    flush() {
      while (queue.length) {
        const next = queue[0];
        if (!next || !deliver(next)) return;
        queue.shift();
      }
    },
    pending: () => queue.length,
  };
}

export type Reporter = ReturnType<typeof createReporter>;

// Existing boundary callers also supply component stacks. Do not retain them.
export function errorReport(kind: ReportKind, error: unknown, extra?: string): Report;
export function errorReport(kind: ReportKind, error: unknown): Report {
  return {kind, message: causeOf(error)};
}

// The panel window's uncaught errors and unhandled promise rejections.
export function installErrorReporting(reporter: Reporter, win: Window = globalThis.window): () => void {
  const onError = (event: ErrorEvent) => {
    reporter.report(errorReport('error', event.error ?? event.message));
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    reporter.report(errorReport('unhandledrejection', event.reason));
  };
  win.addEventListener('error', onError);
  win.addEventListener('unhandledrejection', onRejection);
  return () => {
    win.removeEventListener('error', onError);
    win.removeEventListener('unhandledrejection', onRejection);
  };
}
