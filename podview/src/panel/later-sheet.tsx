// A sheet whose code is not part of the page's start (screen-chunks.ts). It is built the first time it is opened and
// stays, so it also closes with its own motion. If its code cannot be fetched, the boundary's card says so over the
// page: the kit's sheet is part of what is missing.
import {Suspense, useState} from 'react';
import type {ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {ScreenBoundary} from './boundary';

export function LaterSheet({name, isOpen, onClose, children}: {name: string; isOpen: boolean; onClose: () => void;
  children: ReactNode}) {
  const [asked, setAsked] = useState(isOpen);
  if (isOpen && !asked) setAsked(true);
  if (!asked) return null;
  return (
    <ScreenBoundary name={name} within={card => isOpen ? createPortal(
      <div className="fixed inset-0 z-20 grid place-content-center bg-pv-scrim p-6" onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}>{card}</div>, document.body) : null}>
      <Suspense fallback={null}>{children}</Suspense>
    </ScreenBoundary>
  );
}
