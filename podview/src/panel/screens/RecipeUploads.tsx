// Opskrifter's foot (the old wall's catalogue, Catalog.tsx 2.0.x): how a recipe is added, Uploadhistorik (the add-on's
// upload journal through podvoice.recipe_uploads, the latest first with their status) and »Tilføj opskrift-genvej til
// iPhone« (the PodView address and the upload code the shortcut asks for when it is added, and the shortcut itself).
// When an iPhone posted with an older shortcut, »Ny version af genvejen« offers the new one. The upload code is only
// sent to a Home Assistant administrator and is hidden until »Vis«.
import {useState} from 'react';
import {useRecipeUploads} from '../../lib/ha/recipes';
import type {RecipeShortcut, RecipeUpload} from '../../lib/ha/recipes';
import {useLink} from '../../lib/ha/transport';
import {Button, button, FoldRow} from '../../ui';

export const ADD_HELP = 'Tilføj opskrift: Del → Home Assistant fra Safari eller Chrome på iPhone.';
export const UPLOAD_LABELS: Record<string, string> = {
  saved: 'Gemt',
  duplicate: 'Findes allerede',
  received: 'Modtaget',
  importing: 'Henter',
  rejected: 'Afvist',
  failed: 'Mislykkedes',
};
export const HISTORY_FAILED = 'Uploadhistorikken kunne ikke hentes. De viste oplysninger kan være ældre.';
export const NO_UPLOADS = 'Der er ingen uploads endnu.';
const SHORTCUT_FILE = 'Opskrifter til PodView.shortcut';
// Served with the panel (vite.panel.config.ts copies it); relative to the bundle's own directory (<base>).
export const SHORTCUT_ASSET = 'assets/opskrifter-til-podview.shortcut';
const SUBMISSIONS_PATH = '/api/podvoice/recipe-submissions';
const historyDate = new Intl.DateTimeFormat('da-DK', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Copenhagen',
});

const meta = 'm-0 text-[15px] leading-5 text-pv-ink-3';

function UploadRow({upload}: {upload: RecipeUpload}) {
  const at = upload.updatedAt ?? upload.receivedAt;
  const label = UPLOAD_LABELS[upload.status ?? ''] ?? 'Ukendt status';
  const message = upload.message?.trim() ?? '';
  const same = !message || message.toLocaleLowerCase('da') === label.toLocaleLowerCase('da');
  return (
    <li className="flex min-w-0 flex-col gap-0.5 border-t border-pv-ink/7 py-2.5">
      <span className="flex min-w-0 items-baseline justify-between gap-4">
        <span className="truncate text-[17px] leading-6 font-semibold text-pv-ink">
          {upload.title || upload.url || 'Opskriftslink'}
        </span>
        {typeof at === 'number' ? (
          <time className="shrink-0 font-pv-mono text-[15px] text-pv-ink-3" dateTime={new Date(at).toISOString()}>
            {historyDate.format(at)}
          </time>
        ) : null}
      </span>
      <span className={meta}>{same ? label : `${label} · ${message}`}</span>
    </li>
  );
}

function Download({label}: {label: string}) {
  return (
    <a className={button({variant: 'sekundaer', size: 44, className: 'self-start'})} href={SHORTCUT_ASSET}
      download={SHORTCUT_FILE}>
      {label}
    </a>
  );
}

// A value to copy into the iPhone shortcut; a hidden value (the upload code) reads »Skjult« until »Vis«.
function CopyRow({title, value, hidden = false}: {title: string; value: string; hidden?: boolean}) {
  const [revealed, setRevealed] = useState(!hidden);
  const [label, setLabel] = useState('Kopiér');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setLabel('Kopieret');
    } catch {
      // No clipboard (an insecure page): the value stands to be marked by hand.
      setRevealed(true);
      setLabel('Markér og kopiér');
    }
  };
  return (
    <div className="flex min-w-0 items-center gap-3 border-t border-pv-ink/7 py-2">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-[17px] leading-6 font-semibold text-pv-ink">{title}</span>
        <span className={`${meta} break-all select-all`}>{revealed ? value : 'Skjult'}</span>
      </span>
      {revealed ? null : (
        <Button variant="kant" size={44} onPress={() => {
          setRevealed(true);
        }}>Vis</Button>
      )}
      <Button variant="sekundaer" size={44} onPress={() => void copy()}>{label}</Button>
    </div>
  );
}

function ShortcutPanel({shortcut}: {shortcut: RecipeShortcut}) {
  const address = shortcut.address ?? new URL(SUBMISSIONS_PATH, location.origin).href;
  return (
    <div className="flex flex-col gap-2 pb-3">
      <p className={meta}>
        {'Del en opskrift fra Safari eller en anden app med genvejen. ' +
          'Når du tilføjer den, spørger iPhone om to ting. Kopiér dem herfra.'}
      </p>
      <CopyRow title="1. PodView-adresse" value={address} />
      {shortcut.uploadCode ? <CopyRow title="2. Uploadkode" value={shortcut.uploadCode} hidden /> : (
        <p className={`${meta} border-t border-pv-ink/7 py-2`}>
          {shortcut.uploadCodeSet
            ? '2. Uploadkode: vises kun for en Home Assistant-administrator.'
            : '2. Uploadkode: ikke sat. Angiv recipe_upload_token (mindst 32 tegn) i PodVoice-indstillingerne.'}
        </p>
      )}
      <Download label="Hent genvejen" />
    </div>
  );
}

export function RecipeUploads() {
  const {generation} = useLink();
  const read = useRecipeUploads(generation);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [shortcutOpen, setShortcutOpen] = useState(false);
  const data = read.data;
  if (!data) return null;
  const uploads = data.uploads ?? [];
  const shortcut = data.shortcut;
  return (
    <section className="flex flex-col gap-2 pt-4" aria-label="Tilføj opskrifter">
      <p className={meta} id="recipe-add-help">{ADD_HELP}</p>
      <FoldRow title="Uploadhistorik" isExpanded={historyOpen} onExpandedChange={setHistoryOpen}
        count={data.failed ? 'Kunne ikke opdateres' : uploads.length ? `${String(uploads.length)} seneste uploads` : ''}>
        <div className="flex flex-col gap-2 pb-3">
          {uploads.length ? (
            <ul className="m-0 flex list-none flex-col p-0" aria-label="Seneste uploads">
              {uploads.map(upload => <UploadRow key={upload.id} upload={upload} />)}
            </ul>
          ) : null}
          {data.failed ? (
            <div className="flex items-center gap-4">
              <p className={meta}>{HISTORY_FAILED}</p>
              <Button variant="sekundaer" size={44} onPress={() => {
                void read.refetch();
              }}>Prøv igen</Button>
            </div>
          ) : uploads.length ? null : <p className={meta}>{NO_UPLOADS}</p>}
        </div>
      </FoldRow>
      {shortcut?.outdated ? (
        <div className="flex items-center gap-4 border-t border-pv-ink/7 py-2" role="status">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-[17px] leading-6 font-semibold text-pv-ink">Ny version af genvejen</span>
            <span className={meta}>En iPhone brugte en ældre genvej. Hent den nye, og erstat den gamle.</span>
          </span>
          <Download label="Hent ny version" />
        </div>
      ) : null}
      {shortcut ? (
        <FoldRow title="Tilføj opskrift-genvej til iPhone" isExpanded={shortcutOpen}
          onExpandedChange={setShortcutOpen} count={shortcut.outdated ? 'Ny version af genvejen' : ''}>
          <ShortcutPanel shortcut={shortcut} />
        </FoldRow>
      ) : null}
    </section>
  );
}
