// Whose Spotify it is, as one round picture: the account's own picture, else its first letter on a calm tint, for
// Standard and guests alike. The name always stands in words beside it, or in its button's label.
import {useState} from 'react';
import {cx} from './tv';

const TINT = ['bg-pv-robot', 'bg-pv-tasks', 'bg-pv-light-strong', 'bg-pv-weather', 'bg-pv-tesla'] as const;

// The first whole character, also of a name that starts with an emoji.
const letters = new Intl.Segmenter('da');
const initial = (name: string) =>
  letters.segment(name.trim())[Symbol.iterator]().next().value?.segment.toLocaleUpperCase('da') ?? '?';

export interface ProfileMarkProps {
  name: string;
  picture: string | null;
  /** The account's place among the others: its tint. */
  order: number;
  size: 36 | 48;
}

export function ProfileMark({name, picture, order, size}: ProfileMarkProps) {
  // A picture that cannot be loaded gives its place back to the letter.
  const [broken, setBroken] = useState<string | null>(null);
  const shown = picture && picture !== broken ? picture : null;
  const small = size === 36;
  return (
    <span aria-hidden="true" data-profile-mark={shown ? 'picture' : 'letter'}
      className={cx('relative flex shrink-0 items-center justify-center overflow-hidden rounded-full font-bold',
        small ? 'size-9 text-[15px]' : 'size-12 text-[20px]',
        TINT[order % TINT.length], 'text-pv-ink')}>
      {initial(name)}
      {shown ? <img src={shown} alt="" draggable={false} className="absolute inset-0 size-full object-cover"
        onError={() => { setBroken(shown); }} /> : null}
    </span>
  );
}
