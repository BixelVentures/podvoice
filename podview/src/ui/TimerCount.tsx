import {cx} from './tv';

/** A running timer's time in a dark chip (the topbar's pill, a recipe step): »12:34« in the clock's figures;
 *  »1 t 29 min« in words, no wider than the chip's place. */
export const TimerCount = ({count, large = false}: {count: string; large?: boolean}) => (
  <span className={cx('whitespace-nowrap', count.includes(':') ? ['font-pv-mono font-medium tracking-[-0.03em]',
    large ? 'text-[22px]' : 'text-lg'] : ['font-semibold tabular-nums', large ? 'text-xl' : 'text-base'])}>{count}</span>
);
