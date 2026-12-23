// »Mål kameraet«: one tap, under a minute, and what this iPad's camera gives the hand finder stands as one list that
// fits in one picture. The numbers come from camera-measure.ts; here is only how they are shown.
import {Button} from '../../ui';
import type {Line, Say} from './camera-measure';
import {MEASURE, PRIVACY} from './words';

export function Measuring({say}: {say: Say | null}) {
  return (
    <section className="flex flex-1 flex-col items-center justify-center pb-16 text-center" role="status">
      <h1 className="m-0 max-w-[900px] text-[56px] leading-[1.05] font-extrabold tracking-[-0.03em] text-balance">
        {say?.title ?? 'Gør klar'}</h1>
      <p className="m-0 mt-5 min-h-8 text-[22px] leading-8 text-pv-ink-2">{say ? say.text : PRIVACY}</p>
      <div className="mt-10 h-2 w-[420px] overflow-hidden rounded-full bg-pv-ink/10">
        <div className="h-full origin-left rounded-full bg-pv-ink transition-transform duration-(--duration-pv-quick)"
          style={{transform: `scaleX(${String(say?.part ?? 0)})`}} />
      </div>
    </section>
  );
}

export function MeasureResult({lines, onAgain, onDone}: {lines: readonly Line[]; onAgain: () => void;
  onDone: () => void}) {
  return (
    <section className="flex flex-1 flex-col rounded-pv-hero bg-pv-surface p-7 shadow-pv-edge"
      aria-label={MEASURE.title}>
      <div className="mb-3 flex items-center gap-3">
        <h1 className="m-0 flex-1 text-[26px] leading-8 font-extrabold tracking-[-0.02em]">{MEASURE.title}
          <span className="ml-3 text-[17px] font-semibold tracking-normal text-pv-ink-2">{MEASURE.line}</span></h1>
        <Button variant="lys" size={44} onPress={onAgain}>{MEASURE.again}</Button>
        <Button variant="primaer" size={44} onPress={onDone}>{MEASURE.done}</Button>
      </div>
      <dl className="m-0 grid min-h-0 flex-1 content-start gap-y-1.5 overflow-y-auto" data-measure>
        {lines.map(({name, value}) => (
          <div key={name} className="flex gap-4 text-[15px] leading-5">
            <dt className="w-[220px] shrink-0 font-semibold text-pv-ink-2">{name}</dt>
            <dd className="m-0 min-w-0 flex-1 font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
