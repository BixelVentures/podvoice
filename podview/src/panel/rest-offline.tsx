// Ro without the link to Home Assistant (#8): Ro has no topbar and its cards would look live, so one quiet line above
// »Tryk for at åbne« says what is true (link.ts: »Forbinder til Home Assistant …« or »Ingen forbindelse til
// Home Assistant«). Nothing while the link is there; it never takes a tap (the photo under it wakes the panel).
import {cx} from '../ui';
import {useLinkState} from './link';

export function RestOffline({raised = false}: {raised?: boolean}) {
  const {state, text} = useLinkState();
  if (state === 'live') return null;
  return (
    <span className={cx('pointer-events-none absolute inset-x-0 flex justify-center', raised ? 'bottom-[340px]'
      : 'bottom-24')} data-rest-link={state}
      role="status">
      <span className="flex items-center gap-2 text-[15px] font-semibold [text-shadow:0_1px_10px_rgba(0,0,0,.45)]">
        <i className="block size-2 rounded-full bg-white/70" aria-hidden="true" />
        {text}
      </span>
    </span>
  );
}
