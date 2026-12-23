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
  /** The iPad chosen with »Dæmp iPad i Ro«, a key that is gone (23 Dec 2026): it still saves its battery by day. */
  webDimDeviceId: string | null;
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
 * The iPad whose light this page asks Home Assistant to hold: Natskærm is the one key for the night, so at night it is
 * the user's one iPad, whatever was chosen before (the app may have been installed again since).
 */
export const dimDevice = ({chosen, own, night}: {chosen: string | null; own: string | null | undefined;
  night: boolean}): string | null => night && own ? own : chosen;

export const useScreenSettings = create<ScreenSettings>()(
  persist(
    set => ({
      autoDim: true,
      webDimDeviceId: null,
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
      partialize: state => ({webDimDeviceId: state.webDimDeviceId,
        autoDim: state.autoDim, nightFrom: state.nightFrom, nightUntil: state.nightUntil})},
  ),
);
