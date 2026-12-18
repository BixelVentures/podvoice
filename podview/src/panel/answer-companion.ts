import {createContext, useContext} from 'react';

export const AnswerCompanion = createContext(false);
export const useAnswerCompanion = () => useContext(AnswerCompanion);
