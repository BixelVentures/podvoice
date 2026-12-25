// Structural labels only. No constructor names, stacks, messages, query keys, hashes or payloads.
import {z} from 'zod';

export const traceSchema = z.strictObject({
  stage: z.enum(['command_check', 'command_send', 'command_reply', 'command_confirm', 'read', 'read_reply',
    'read_page', 'render']),
  cause: z.enum([
    'type_error', 'syntax_error', 'range_error', 'reference_error', 'network', 'abort', 'timeout',
    'validation', 'permission', 'ha_service', 'ha_other', 'exception', 'object', 'text', 'number',
    'empty', 'other', 'unobserved', 'offline', 'service',
    'not_recipe', 'incomplete', 'ambiguous', 'unreadable', 'unsafe_url', 'blocked', 'not_found', 'paywall',
    'unavailable', 'interrupted', 'card_absent', 'page_hidden', 'dialog_open', 'pointer_down', 'recent_input',
  ]),
});
export type FaultTrace = z.infer<typeof traceSchema>;
type Cause = FaultTrace['cause'];

// The transport only annotates. Its caller owns visibility, retries, confirmation and the single final count.
// Keep provenance off the wire and out of the public outcome, even when a query wraps a failure in an Error.
const causes = new WeakMap<object, Cause>();

export function causeOf(error: unknown): Cause {
  try {
    if (error == null) return 'empty';
    if (typeof error === 'number') return error === 1 || error === 3 ? 'network' : 'number';
    if (typeof error === 'string') return 'text';
    if (typeof error !== 'object') return 'other';
    const remembered = causes.get(error);
    if (remembered) return remembered;
    if (error instanceof DOMException) {
      switch (error.name) {
        case 'AbortError': return 'abort';
        case 'TimeoutError': return 'timeout';
        case 'NetworkError': return 'network';
        case 'NotAllowedError': case 'SecurityError': return 'permission';
      }
    }
    const code: unknown = Object.getOwnPropertyDescriptor(error, 'code')?.value;
    switch (code) {
      case 3: case 'not_connected': return 'network';
      case 'timeout': return 'timeout';
      case 'service_validation_error': case 'invalid_format': return 'validation';
      case 'not_allowed': case 'unauthorized': return 'permission';
      case 'home_assistant_error': return 'ha_service';
    }
    if (error instanceof TypeError) return 'type_error';
    if (error instanceof SyntaxError) return 'syntax_error';
    if (error instanceof RangeError) return 'range_error';
    if (error instanceof ReferenceError) return 'reference_error';
    if (typeof code === 'string') return 'ha_other';
    if (error instanceof Error) return 'exception';
    return 'object';
  } catch {
    return 'other';
  }
}

export function withCause<T extends object>(result: T, error: unknown): T {
  causes.set(result, causeOf(error));
  return result;
}

interface Failure {
  outcome: string;
  reason: string;
}

export function readTrace(result: Failure): FaultTrace {
  const stage = result.reason === 'unreadable' ? 'read_reply' : 'read';
  const cause = causes.get(result) ?? (result.reason === 'unreadable' ? 'validation' :
    result.outcome === 'not_sent' ? 'offline' : 'service');
  return {stage, cause};
}

export function queryFailure(result: Failure, wrapper = new Error(result.reason || result.outcome)): Error {
  const {cause} = readTrace(result);
  causes.set(wrapper, cause);
  return wrapper;
}

export function commandTrace(result: Failure): FaultTrace {
  const cause = causes.get(result);
  if (cause) return {stage: 'command_send', cause};
  if (result.outcome === 'not_sent') return {stage: 'command_check', cause: 'offline'};
  if (result.reason === 'invalid_command') return {stage: 'command_check', cause: 'validation'};
  return {stage: 'command_reply', cause: result.reason === 'unreadable' ? 'validation' : 'service'};
}
