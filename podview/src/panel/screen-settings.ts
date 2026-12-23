// The wall's own screen settings (Skærm og enhed): Natskærm, on by default, and its hours (21:00–07:00 unless set
// otherwise). With it on, Ro is its night screen within those hours (Rest.tsx); off, Ro keeps its day look all night.
// The integration keeps them (podvoice.wall, lib/ha/wall.ts) and Ro's copy here follows it; it is kept in the browser
// (zustand's persist, localStorage) so Ro knows them before Home Assistant answers; blocked storage keeps it for the
// page only.
import {create} from 'zustand';
import {createJSONStorage, persist} from 'zustand/middleware';

export const NIGHT_FROM = '21:00';
export const NIGHT_UNTIL = '07:00';

export interface ScreenSettings {
  autoDim: boolean;
  webDimDeviceId: string | null;
  setWebDimDeviceId: (id: string | null) => void;
  /** »Dæmp iPad i Ro« was switched off here. Never chosen, Natskærm still sets the night's level (nightDim). */
  webDimOff: boolean;
  setWebDimOff: (off: boolean) => void;
  /** »HH:MM«, Copenhagen. */
  nightFrom: string;
  nightUntil: string;
  setAutoDim: (on: boolean) => void;
  setNight: (from: string, until: string) => void;
}

const storage = createJSONStorage(() => {
  try {
    return window.localStorage;
  } catch {
    return undefined as unknown as Storage;
  }
});

/**
 * The iPad whose light this page asks Home Assistant to hold. Chosen here (»Dæmp iPad i Ro«) it is asked for whenever Ro
 * is up. Never chosen, or chosen for a registration that is gone (the app installed again, its data cleared), Natskærm
 * still means the night's level: then the user's one iPad is asked for, at night only.
 */
export function dimDevice({chosen, off, own, night}: {chosen: string | null; off: boolean;
  own: string | null | undefined; night: boolean}): string | null {
  if (chosen && (!own || own === chosen)) return chosen;
  return night && !off && own ? own : chosen;
}

export const useScreenSettings = create<ScreenSettings>()(
  persist(
    set => ({
      autoDim: true,
      webDimDeviceId: null,
      setWebDimDeviceId: webDimDeviceId => { set({webDimDeviceId}); },
      webDimOff: false,
      setWebDimOff: webDimOff => { set({webDimOff}); },
      nightFrom: NIGHT_FROM,
      nightUntil: NIGHT_UNTIL,
      setAutoDim: autoDim => {
        set({autoDim});
      },
      setNight: (nightFrom, nightUntil) => {
        set({nightFrom, nightUntil});
      },
    }),
    {name: 'podview.screen-settings.v1', storage,
      partialize: state => ({webDimDeviceId: state.webDimDeviceId, webDimOff: state.webDimOff,
        autoDim: state.autoDim, nightFrom: state.nightFrom, nightUntil: state.nightUntil})},
  ),
);
