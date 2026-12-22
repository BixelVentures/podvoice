import {ClockTime} from './ClockTime';
import {cx} from './tv';

/** A running timer's time in a dark chip (the topbar's pill, a recipe step): »12:34« in the clock's figures;
 *  »1 t 29 min« in words, no wider than the chip's place. */
export const TimerCount = ({count, large = false}: {count: string; large?: boolean}) => (
  <ClockTime time={count} className={cx('font-semibold', count.includes(':') ? large ? 'text-[22px]' : 'text-lg'
    : large ? 'text-xl' : 'text-base')} />
);
