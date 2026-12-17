// Local, reversible illustrations. Both history and detail only see the same closed, validated content.
// Never infer a consumption split, portions or a live reading from the question alone.
import {
  isTypedFamily,
  isVisualFamily,
  validateTypedAnswerContent,
  validateVisualContent,
} from '../../lib/answers/content';
import type {Interaction, TypedContent, VisualContent} from '../../lib/answers/content';
import type {Answer} from '../../screens/answers/types';
import {SvarThumbnail} from '../../ui/SvarArt';

export {AnswerArt, ART_HEADER, TOPICS} from '../../ui/SvarArt';

type Admitted = {typed: false; content: VisualContent} | {typed: true; content: TypedContent} | null;

export function admit(answer: Answer): Admitted {
  const options = {
    ownerReceiptIds: answer.ownerReceiptIds ?? [],
    allowConversation: answer.provenance?.kind === 'ai_explanation',
  };
  try {
    if (isVisualFamily(answer.kind)) {
      return {typed: false, content: validateVisualContent(answer.kind, answer.content, options)};
    }
    if (isTypedFamily(answer.kind)) {
      return {typed: true, content: validateTypedAnswerContent(answer.kind, answer.content, options)};
    }
  } catch {
    return null;
  }
  return null;
}

export function artFor(answer: Answer, data: Admitted): Interaction | null {
  if (
    !data?.typed ||
    answer.kind !== 'concise' ||
    answer.hidden ||
    answer.exampleOnly ||
    answer.provenance?.kind === 'home_result' ||
    answer.provenance?.kind === 'ha_weather' ||
    answer.weatherPresentation?.kind === 'local-weather'
  )
    return null;
  return data.content.interaction ?? null;
}
export const answerArtKind = (answer: Answer) => artFor(answer, admit(answer))?.kind ?? null;

export function AnswerThumbnail({answer}: {answer: Answer}) {
  const art = artFor(answer, admit(answer));
  return art ? <SvarThumbnail art={art} /> : null;
}
