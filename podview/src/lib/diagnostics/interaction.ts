// Reuse the on-device meter. A tap with no movement is normal, not evidence the control failed.
import type {MeteredSession} from './frame-meter';
import {recordFault} from './faults';

type Interaction = Pick<MeteredSession, 'kind' | 'from' | 'to' | 'maxFrameMs' | 'frames' | 'over50'>;

export function observeInteraction({kind, from, to, maxFrameMs, frames, over50}: Interaction) {
  if (!frames || maxFrameMs === null) return;
  const action = kind === 'ro-close' ? 'ro_close' : kind === 'ro-open' ? 'ro_open'
    : kind === 'push' || kind === 'pop' ? 'navigation' : kind;
  if (action === 'tap') return;
  const delayed = maxFrameMs >= 70 || over50 >= 2;
  recordFault(action, delayed ? 'slow' : 'ok', Math.round(maxFrameMs), to ?? from ?? 'other');
}
