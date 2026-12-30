/**
 * After a transaction of this visitor, the page does not wait for the copy: the vaults the
 * receipt names are read from the chain and put in the copy this page holds.
 *
 * Author: Anton Carlo Santoro
 */
import type { QueryClient } from '@tanstack/react-query';
import type { PublicClient, TransactionReceipt } from 'viem';
import { baseSepolia } from 'viem/chains';
import { CHAIN_ADDRESSES } from '@/config/contracts';
import { STRATEGY_FACTORY } from '@/lib/strategy/reads';
import { readEntries, readLists } from './read';
import { mergeReading, oldestBlock, touchedBy, type MarketSnapshot } from './snapshot';

/** Where the page keeps the copy. */
export const MARKET_COPY = ['market-copy'] as const;

const TRIES = 4;
const WAIT_MS = 2_000;

export async function refreshFromReceipt(client: PublicClient, cache: QueryClient, receipt: TransactionReceipt): Promise<void> {
  const copy = cache.getQueryData<MarketSnapshot>(MARKET_COPY);
  if (!copy) return;
  const factories = [CHAIN_ADDRESSES[baseSepolia.id]!.vaultFactory, STRATEGY_FACTORY].map((a) => a?.toLowerCase());
  const created = receipt.logs.some((l) => factories.includes(l.address.toLowerCase()));

  for (let i = 0; i < TRIES; i++) {
    try {
      const ask = touchedBy(copy, receipt.logs);
      if (created) {
        const known = new Set([...copy.vaults, ...copy.strategies].map((e) => e.address.toLowerCase()));
        const lists = await readLists(client);
        ask.vaults.push(...lists.vaults.filter((a) => !known.has(a.toLowerCase())));
        ask.strategies.push(...lists.strategies.filter((a) => !known.has(a.toLowerCase())));
      }
      if (ask.vaults.length === 0 && ask.strategies.length === 0 && !ask.leverage) return;
      const read = await readEntries(client, ask);
      // The node that answered may not have the transaction yet.
      if (oldestBlock(read) >= Number(receipt.blockNumber)) {
        cache.setQueryData<MarketSnapshot>(MARKET_COPY, (now) => {
          const base = now ?? copy;
          const sheets = new Map(base.strategies.map((s) => [s.address, s.sheetYield]));
          return { ...base, ...mergeReading(base, { ...read, strategies: read.strategies.map((s) => ({ ...s, sheetYield: sheets.get(s.address) ?? null })) }) };
        });
        return;
      }
    } catch {
      // The copy of the server will carry the change; what is shown stays.
    }
    await new Promise((r) => setTimeout(r, WAIT_MS));
  }
}
