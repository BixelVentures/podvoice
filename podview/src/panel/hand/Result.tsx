// The test's result on one screen, to read aloud or photograph.
import type {Finished} from './session';
import {MARKS, verdictOf, wakeVerdictOf} from './trial';
import {metres, ROW, TIMES} from './words';
import {Button, cx} from '../../ui';

const percent = (value: number | null) => value === null ? '–' : `${String(value)} %`;
const comma = (value: number) => value.toFixed(1).replace('.', ',');

export function ResultView({result, onAgain, onDone}: {result: Finished; onAgain: () => void; onDone: () => void}) {
  const {rows, marks, wrong, missed, busy, wake, perSecond} = result;
  const facts = [
    ['Vækkede skærmen', `${String(wake.hits)} af ${String(wake.of)}`,
      wake.seconds === null ? 'gange' : `gange, typisk på ${comma(wake.seconds)} s`],
    ['Vågnede af sig selv', TIMES(busy.woke), 'med travle hænder i et minut'],
    ['Gjorde noget af sig selv', TIMES(busy.did), 'i samme minut'],
    ['Fejl i forsøgene', String(wrong + missed), `${String(wrong)} forkerte, ${String(missed)} for langsomme`],
    ['Billeder i sekundet', perSecond === null ? '–' : String(perSecond), 'mens den så en hånd'],
  ] as const;
  const head = 'pb-3 text-right text-[17px] font-semibold text-pv-ink-3';
  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label="Resultat">
      <h1 className="m-0 text-[44px] leading-[1.1] font-extrabold tracking-[-0.025em] text-balance">
        {verdictOf(result)}</h1>
      <p className="m-0 mt-2 text-[22px] leading-8 text-pv-ink-2">{wakeVerdictOf(result)}</p>
      <div className="mt-5 flex min-h-0 flex-1 gap-6">
        <div className="flex-1 rounded-pv-hero bg-pv-surface px-8 py-7 shadow-pv-edge">
          <table className="w-full table-fixed border-collapse">
            <thead>
              <tr>
                <th className={cx(head, 'w-1/4 text-left')} scope="col">Ramte rigtigt</th>
                {MARKS.map(mark => <th key={mark} className={head} scope="col">{metres(mark)}</th>)}
                <th className={head} scope="col">Tog</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ask, cells, seconds}) => (
                <tr key={ask} className="border-t border-pv-ink/8">
                  <th scope="row" className="h-[62px] text-left text-xl font-semibold">{ROW[ask]}</th>
                  {cells.map((cell, index) => (
                    <td key={MARKS[index]} className={cx('text-right text-2xl font-bold',
                      cell.percent !== null && cell.percent < 50 && 'text-pv-danger')}>{percent(cell.percent)}</td>
                  ))}
                  <td className="text-right text-xl text-pv-ink-3">
                    {seconds === null ? '–' : `${comma(seconds)} s`}</td>
                </tr>
              ))}
              <tr className="border-t-2 border-pv-ink">
                <th scope="row" className="h-[76px] text-left text-2xl font-extrabold">I alt</th>
                {marks.map((cell, index) => (
                  <td key={MARKS[index]} className={cx('text-right text-[32px] font-extrabold tracking-[-0.02em]',
                    cell.percent !== null && cell.percent < 50 && 'text-pv-danger')}>{percent(cell.percent)}</td>
                ))}
                <td />
              </tr>
            </tbody>
          </table>
        </div>
        <dl className="m-0 grid w-[372px] shrink-0 grid-rows-5 gap-3">
          {facts.map(([name, value, note]) => (
            <div key={name} className="flex items-center justify-between gap-4 rounded-pv-l bg-pv-surface px-6
              shadow-pv-edge">
              <dt className="text-lg leading-6 font-semibold">{name}
                <span className="block text-[15px] font-normal text-pv-ink-3">{note}</span></dt>
              <dd className="m-0 shrink-0 text-[28px] font-extrabold tracking-[-0.02em]">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="mt-6 flex items-center gap-3">
        <Button variant="primaer" onPress={onDone}>Færdig</Button>
        <Button variant="lys" onPress={onAgain}>Tag testen igen</Button>
        <p className="m-0 ml-3 text-[15px] text-pv-ink-3">
          Tag et billede. Resultatet forsvinder, når PodView genstarter.</p>
      </div>
    </section>
  );
}
