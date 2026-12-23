// Which room's answers this wall shows, and what the topbar's Svar key says: what the page needs before anyone opens
// Svar. The screen itself (Answers.tsx) is not part of the page's start (panel/screen-chunks.ts).
import {panelEndpoints} from '../../lib/ha/timers';
import {useCatalog, useEntity, useLink, usePanelConfig} from '../../lib/ha/transport';
import type {SvarPillState, VoicePhase} from '../../ui';
import {useRoom} from '../room';
import {svarPill, voicePhase} from './svar-model';

export const VOICE_PHASE_ENTITY = 'sensor.podvoice_voice_phase';

// The PodVoice endpoint of the page's room (its HA device's area), else the first one: the add-on's room id.
export function useAnswerRoom(): string | null {
  const endpoints = panelEndpoints(usePanelConfig());
  const {room} = useRoom();
  const {deviceAreas} = useCatalog();
  const inRoom = endpoints.find(item => room && deviceAreas[item.device_id] === room.id);
  return (inRoom ?? endpoints[0])?.endpoint ?? null;
}

/** The Svar key's state: the add-on's voice phase for this room (no unread state: answers open Svar by themselves). */
export function useSvarPill(): {state: SvarPillState; voice?: VoicePhase} {
  const room = useAnswerRoom();
  const phase = voicePhase(useEntity(VOICE_PHASE_ENTITY), room);
  const {connected} = useLink();
  return svarPill(phase, connected);
}
