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

export const useScreenSettings = create<ScreenSettings>()(
  persist(
    set => ({
      autoDim: true,
      webDimDeviceId: null,
      setWebDimDeviceId: webDimDeviceId => { set({webDimDeviceId}); },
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
