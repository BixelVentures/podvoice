// The last good answer of a read. A read is keyed by the link's generation (every reconnect and every wake reads
// again), so while a new one is on its way, or after it failed, its own key holds nothing. What was read last stays
// here meanwhile: a screen shows it until something newer arrives, and only what truly needs a fresh answer waits.
import {useQuery, useQueryClient} from '@tanstack/react-query';
import type {QueryClient} from '@tanstack/react-query';
import {useEffect} from 'react';

const keptKey = (name: string) => ['ha', 'kept', name] as const;

export function keep(client: QueryClient, name: string, value: unknown) {
  client.setQueryData(keptKey(name), value);
}

/** What was kept, outside a component. */
export const kept = (client: QueryClient, name: string): unknown => client.getQueryData(keptKey(name));

const never = () => Promise.reject(new Error('written by keep()'));

export function useKept(name: string): unknown {
  return useQuery({queryKey: keptKey(name), queryFn: never, enabled: false}).data;
}

/** What a read says now, else what it last said (`good`: undefined while it is on its way or has failed). */
export function useLast<T>(name: string, good: T | undefined): T | undefined {
  const client = useQueryClient();
  const last = useKept(name) as T | undefined;
  useEffect(() => {
    if (good !== undefined && good !== last) keep(client, name, good);
  }, [client, name, good, last]);
  return good ?? last;
}
