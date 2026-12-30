'use client';

import { useMemo } from 'react';
import { useReadContracts } from 'wagmi';
import { COMPLIANCE_REGISTRY_ABI } from '@/config/contracts';
import { REDEMPTION_QUEUE_ABI } from '@/config/redemption';
import { useAddresses } from '@/hooks/useAddresses';
import { queueCadence } from '@/lib/portfolio/sheets';

const ZERO = /^0x0{40}$/;

/**
 * How often the exit queue of these vaults pays ("weekly", "5-day"), read from the queue
 * bound to each one. Null while it is read, when a vault has no queue or its queue does not
 * answer, and when the vaults differ: the text then says only that there is a queue.
 */
export function useExitCadence(vaults: readonly `0x${string}`[] | undefined): string | null {
  const { complianceRegistry } = useAddresses();
  const asked = vaults ?? [];
  const bound = useReadContracts({
    contracts: asked.map((vault) => ({ address: complianceRegistry, abi: COMPLIANCE_REGISTRY_ABI, functionName: 'exitQueue' as const, args: [vault] as const })),
    query: { enabled: Boolean(complianceRegistry) && asked.length > 0 },
  });
  const queues = useMemo(
    () => (bound.data ?? []).map((r) => (r.status === 'success' && !ZERO.test(String(r.result)) ? (r.result as `0x${string}`) : null)),
    [bound.data],
  );
  const known = queues.length > 0 && queues.every((q) => q !== null);
  const durations = useReadContracts({
    contracts: (known ? queues : []).map((queue) => ({ address: queue as `0x${string}`, abi: REDEMPTION_QUEUE_ABI, functionName: 'epochDuration' as const })),
    query: { enabled: known },
  });
  if (!known || !durations.data?.length) return null;
  const read = durations.data.map((r) => (r.status === 'success' ? Number(r.result) : 0));
  return read.every((s) => s > 0 && s === read[0]) ? queueCadence(read[0]) : null;
}
