import {create} from 'zustand';

// Only motion follows this local observation. Green decides whether to dim the screen.
export const useIdleHomeOnBattery = create<boolean>(() => false);
