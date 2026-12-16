// Favorites belong to this browser, not the Spotify account. Keep only the fields a tile needs.
import {useState, useSyncExternalStore} from 'react';
import {itemSchema} from '../../lib/ha/find-music';
import type {FindItem} from '../../lib/ha/find-music';
import {Glyph, Sheet, ToggleButton} from '../../ui';

const KEY = 'podview.find-favorites.v1';
const LIMIT = 100;
const listeners = new Set<() => void>();
let favorites: readonly FindItem[] | undefined;

function tile(value: unknown): FindItem | null {
  const item = itemSchema.safeParse(value);
  if (!item.success) return null;
  const {uri, kind, name, byline, artwork} = item.data;
  return {uri, kind, name, byline, artwork};
}

function read(): FindItem[] {
  const raw = localStorage.getItem(KEY);
  if (!raw || raw.length > 768_000) return [];
  let rows: unknown;
  try {
    rows = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const items = new Map<string, FindItem>();
  for (const row of rows.slice(0, LIMIT)) {
    const item = tile(row);
    if (item && !items.has(item.uri)) items.set(item.uri, item);
  }
  return [...items.values()];
}

function publish(items: FindItem[]) {
  favorites = items;
  for (const listener of listeners) listener();
}

function refresh(event?: StorageEvent) {
  if (event && event.key !== null && event.key !== KEY) return;
  try {
    publish(read());
  } catch {
    // Reading storage may be forbidden. Keep the last known shelf, report any failed write on press.
  }
}

function subscribe(listener: () => void) {
  if (!listeners.size) {
    window.addEventListener('storage', refresh);
    refresh();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.removeEventListener('storage', refresh);
      favorites = undefined;
    }
  };
}

// The first render must not briefly show an empty shelf while waiting for the subscription.
function snapshot(): readonly FindItem[] {
  if (!favorites) {
    try {
      favorites = read();
    } catch {
      favorites = [];
    }
  }
  return favorites;
}

export function useFavorites(): readonly FindItem[] {
  return useSyncExternalStore(subscribe, snapshot);
}

interface Props {
  item: FindItem;
  label?: boolean;
  onDone?: () => void;
}

export function FavoriteAction({item, label = false, onDone}: Props) {
  const selected = useFavorites().some(row => row.uri === item.uri);
  const [failure, setFailure] = useState<'full' | 'storage' | null>(null);
  const title = (selected ? 'Fjern fra favoritter' : 'Gem som favorit') + ' på denne skærm';
  const target = tile(item);
  if (!target) return null;

  const change = (save: boolean) => {
    try {
      const without = read().filter(row => row.uri !== target.uri);
      if (save && without.length >= LIMIT) {
        setFailure('full');
        return;
      }
      const next = save ? [target, ...without] : without;
      localStorage.setItem(KEY, JSON.stringify(next));
      publish(next);
    } catch {
      setFailure('storage');
      return;
    }
    onDone?.();
  };

  return (
    <>
      <ToggleButton size={44} variant={label ? 'sekundaer' : 'quiet'} iconOnly={!label}
        className={label ? 'w-full' : 'w-11'} isSelected={selected} onChange={change}
        aria-label={title + ' · ' + item.name}>
        <Glyph name="heart" size={20} className={selected ? 'fill-current' : ''} />
        {label ? title : null}
      </ToggleButton>
      {failure && (
        <Sheet isOpen title={failure === 'full' ? 'Du har 100 favoritter' : 'Favoritter kunne ikke ændres'}
          onClose={() => {setFailure(null);}}>
          <p className="text-pv-body text-pv-ink-2">
            {failure === 'full' ? 'Fjern en favorit på denne skærm for at få plads til en ny.'
              : 'Tjek, at denne skærm kan gemme data, og prøv igen.'}
          </p>
        </Sheet>
      )}
    </>
  );
}
