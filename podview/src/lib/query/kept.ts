// The last good answer of a read. A read is keyed by the link's generation (every reconnect and every wake reads
// again), so while a new one is on its way, or after it failed, its own key holds nothing. What was read last stays
// here meanwhile: a screen shows it until something newer arrives, and only what truly needs a fresh answer waits.
import {useQuery} from '@tanstack/react-query';
import type {QueryClient} from '@tanstack/react-query';

const keptKey = (name: string) => ['ha', 'kept', name] as const;

export function keep(client: QueryClient, name: string, value: unknown) {
  client.setQueryData(keptKey(name), value);
}

const never = () => Promise.reject(new Error('written by keep()'));

export function useKept(name: string): unknown {
  return useQuery({queryKey: keptKey(name), queryFn: never, enabled: false}).data;
}
