// Entry of podview-loader.js (built separately by build/panel-loader.mjs; see src/panel/loader.ts).
import {attemptUrl, loadWithRetry} from '../panel/loader';

const bundle = new URL('./podview-panel.js', import.meta.url);
// The bundle's files are asked for together, instead of each one when the one before it has named it. A browser without
// modulepreload, or a file that fails here, changes nothing: the import below asks again.
for (const file of __PODVIEW_AHEAD__) {
  const link = document.createElement('link');
  link.rel = 'modulepreload';
  link.href = new URL(file, import.meta.url).href;
  document.head.append(link);
}
const style = document.createElement('link');
style.rel = 'preload';
style.as = 'style';
style.href = new URL('podview-panel.css', import.meta.url).href;
document.head.append(style);

const shown: {status: HTMLElement | null} = {status: null};

const wake = (resume: () => void) => {
  const visible = () => {
    if (document.visibilityState === 'visible') resume();
  };
  window.addEventListener('online', resume);
  document.addEventListener('visibilitychange', visible);
  return () => {
    window.removeEventListener('online', resume);
    document.removeEventListener('visibilitychange', visible);
  };
};

await loadWithRetry(attempt => import(/* @vite-ignore */ attemptUrl(bundle, attempt)), {
  wake,
  onFailure(failures, error) {
    console.warn(`PodView: the panel could not load (attempt ${String(failures)}); trying again`, error);
    const status = shown.status ?? document.createElement('p');
    if (!shown.status) {
      status.setAttribute('role', 'status');
      status.style.cssText = 'font:16px system-ui,sans-serif;color:#555;margin:32px;text-align:center';
      document.body.append(status);
      shown.status = status;
    }
    status.textContent = `Henter PodView … (forsøg ${String(failures + 1)})`;
  },
});
shown.status?.remove();
