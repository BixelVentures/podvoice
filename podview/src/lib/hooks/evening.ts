// Whether the page wears the evening look (panel/evening.tsx sets data-evening). The colour tokens change by
// themselves; only what is painted on a canvas has to know, to paint itself again.
import {useSyncExternalStore} from 'react';

const worn = () => document.documentElement.hasAttribute('data-evening');
function watch(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, {attributes: true, attributeFilter: ['data-evening']});
  return () => { observer.disconnect(); };
}
export const useEveningLook = () => useSyncExternalStore(watch, worn);
