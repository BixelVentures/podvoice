// The conversation as the open answer shows it: Chad sits in the picture there, so the answer has no voice column.
import {createContext, useContext} from 'react';
import type {ChadPhase} from '../ui/Chad';
import type {WallMicrophone} from '../ui/VoicePanel';

export interface AnswerVoiceControl {
  phase: ChadPhase;
  microphone: WallMicrophone;
  /** Start, stop or try again. */
  onPress: () => void;
  error: string | null;
  hint?: string;
  /** The error is closed instead of tried again (no microphone without HTTPS). */
  onDismiss?: () => void;
}

export const AnswerVoice = createContext<AnswerVoiceControl | null>(null);
export const useAnswerVoice = () => useContext(AnswerVoice);
