// »Huset«: the family's own house as the owner's file describes it (PodVoice → Konfigurer → »Husets plan«,
// custom_components/podvoice/house.py). It is read when the house is opened and never before; names in it are only ever
// drawn as text. While Home Assistant is away the last house stands.
import {useQuery} from '@tanstack/react-query';
import {z} from 'zod';
import {queryFailure} from '../diagnostics/cause';
import {UNKNOWN_COMMAND} from './errors';
import {haKeys, readWs, useLink} from './transport';

const LIMIT = 1_000_000;
const number = z.number().min(-LIMIT).max(LIMIT);
const point = z.tuple([number, number]);
const outline = z.array(point).min(3).max(24);
const name = z.string().trim().min(1).max(40);
const planSchema = z.object({
  schema_version: z.literal(1),
  storeys: z.array(z.object({
    name,
    outline,
    rooms: z.array(z.object({name, outline, label: point.optional()})).min(1).max(30),
    stairs: z.array(outline).max(8),
    openings: z.array(outline).max(8),
  })).min(1).max(4),
  car: z.object({at: point, angle: z.number().min(-360).max(360), length: z.number().positive().max(LIMIT)}).optional(),
});

export type HousePlan = z.infer<typeof planSchema>;
export type Point = z.infer<typeof point>;

const answerSchema = z.looseObject({house: planSchema.nullable()});

/** `plan`: the house. `none`: no file is chosen. `old`: the integration does not know the house yet. */
export type House = {is: 'plan'; plan: HousePlan} | {is: 'none'} | {is: 'old'};

async function readHouse(): Promise<House> {
  const read = await readWs({type: 'podvoice/house_read'}, answerSchema);
  if (read.ok) return read.value.house ? {is: 'plan', plan: read.value.house} : {is: 'none'};
  if (read.reason === UNKNOWN_COMMAND) return {is: 'old'};
  throw queryFailure(read);
}

/** The house, read afresh every time it is opened (`open`): the owner may have chosen another file. */
export function useHouse(open: boolean): {house: House | null; failed: boolean; connected: boolean} {
  const {connected} = useLink();
  const {data, isError} = useQuery({
    queryKey: [...haKeys.read, 'house'],
    queryFn: readHouse,
    enabled: open && connected,
    staleTime: 0,
    refetchOnMount: 'always',
  });
  return {house: data ?? null, failed: isError, connected};
}
