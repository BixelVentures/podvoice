// The four ways a tap can end badly, in the same words on every screen (the owner, 22 Dec): what a control has room
// for, and the whole sentence. The reason follows when it is known. A tap is never sent again by itself.
export const OUTCOME = {
  not_sent: 'Ikke sendt',
  rejected: 'Blev afvist',
  unknown: 'Ikke bekræftet',
  offline: 'Ingen forbindelse',
} as const;

export const NOT_SENT_TEXT = `${OUTCOME.not_sent} – ingen forbindelse`;
export const UNKNOWN_TEXT = `${OUTCOME.unknown} · tjek, før du prøver igen`;
export const UNKNOWN_CAR_TEXT = `${OUTCOME.unknown} · kontrollér bilen.`;
export const OFFLINE_TEXT = `${OUTCOME.offline} til Home Assistant`;
/** »Noras«, »Jens'«. */
export const genitive = (name: string) => /[sxz]$/i.test(name) ? `${name}'` : `${name}s`;

// `where`: »Blev afvist på Stue«. A reason that is already the whole sentence is not said twice.
export const rejectedText = (reason = '', where = '') =>
  [`${OUTCOME.rejected}${where && ` på ${where}`}`, reason.replace(`${OUTCOME.rejected} · `, '')]
    .filter(Boolean).join(' · ');
