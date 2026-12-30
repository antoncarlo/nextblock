/**
 * The one copy of the Market every visitor is given.
 *
 * It is read in full once an hour, by the server, and kept in the shared cache of the
 * deployment. In between, the indexer says which vaults had an event after their reading, and
 * only those are read again: each event is read once, whoever asks and however many ask. When a
 * reading fails the previous one stays, and `checkedAt` says how old it is.
 *
 * Events the indexer does not record (a pause, a new deposit limit, the money lent by Lend)
 * are picked up by the hourly reading.
 *
 * Author: Anton Carlo Santoro
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { unstable_cache } from 'next/cache';
import { getAddress, type PublicClient } from 'viem';
import { NEXTBLOCK_DEPLOYMENT } from '@/config/generated/addressBook';
import { readEntries, readMarket } from '@/lib/market/read';
import {
  decodeSnapshot,
  encodeSnapshot,
  INVESTORS_CAP,
  mergeReading,
  oldestBlock,
  staleEntries,
  type MarketChanges,
  type MarketReading,
  type MarketSnapshot,
  type StaleEntry,
  type StrategyEntry,
} from '@/lib/market/snapshot';
import { getProtocolSubgraphUrl, queryProtocolSubgraph, WHITELISTED_QUERY } from '@/lib/protocol-subgraph';
import { verifiedFigures } from '@/lib/strategy/sheet';
import { createChainClient, describeRpcFailure } from './chain-client';

const HOUR = 3_600;
/** Without the indexer nothing says what changed, so the whole copy is read more often. */
const FULL_EVERY = getProtocolSubgraphUrl() ? HOUR : 300;
/** Entries read again in one request; the others wait for the next one. */
const PER_PASS = 12;
const PAGE = 1_000;

const KEY = ['market', NEXTBLOCK_DEPLOYMENT, 'v1'];
const client = () => createChainClient() as PublicClient;

/** The expected return of a strategy's published sheet, only when it matches the hash in the mandate. */
async function withSheet(s: StrategyEntry): Promise<StrategyEntry> {
  const hash = s.row.mandate?.sheetHash;
  if (!hash) return s;
  try {
    const text = await readFile(path.join(process.cwd(), 'public', 'strategy-sheets', `${s.address.toLowerCase()}.json`), 'utf8');
    return { ...s, sheetYield: verifiedFigures(text, hash)?.expectedReturn ?? null };
  } catch {
    return s; // no sheet published
  }
}

const pack = async (r: MarketReading) => encodeSnapshot({ ...r, strategies: await Promise.all(r.strategies.map(withSheet)) });

const fullCopy = unstable_cache(async () => pack(await readMarket(client())), [...KEY, 'full'], { revalidate: FULL_EVERY });

/** One entry after one event. The block is part of the key, so an event is read once for everybody. */
const entryAfter = unstable_cache(
  async (kind: StaleEntry['kind'], address: string, block: number) => {
    const a = getAddress(address);
    const read = await readEntries(client(), {
      vaults: kind === 'vault' ? [a] : [],
      strategies: kind === 'strategy' ? [a] : [],
      leverage: kind === 'leverage',
    });
    // A node that has not seen the event yet would give the figures of before.
    if (oldestBlock(read) < block) throw new Error('the node is behind the event');
    return pack(read);
  },
  [...KEY, 'entry'],
  { revalidate: 2 * HOUR },
);

const CHANGES_QUERY = `query MarketChanges($n: Int!, $after: BigInt!) {
  _meta { block { number timestamp } hasIndexingErrors }
  vaults(first: $n) { id }
  strategies(first: $n) { id }
  events: protocolEvents(first: $n, orderBy: blockNumber, orderDirection: desc, where: { blockNumber_gt: $after }) {
    vault portfolioId blockNumber
  }
}`;

const ON_COVER_QUERY = `query OnCover($n: Int!, $after: String!) {
  _meta { block { number timestamp } hasIndexingErrors }
  portfolios(first: $n, orderBy: id, where: { status: "ACTIVE", id_gt: $after }) { id }
}`;

/** Two counts that need no reading of the chain, from the indexer. */
const counts = unstable_cache(
  async () => {
    let onCover = 0;
    for (let after = ''; ; ) {
      const { data } = await queryProtocolSubgraph<{ portfolios: { id: string }[] }>(ON_COVER_QUERY, { n: PAGE, after });
      onCover += data.portfolios.length;
      if (data.portfolios.length < PAGE) break;
      after = data.portfolios[data.portfolios.length - 1]!.id;
    }
    const { data } = await queryProtocolSubgraph<{ complianceAccounts: { id: string }[] }>(WHITELISTED_QUERY, { n: INVESTORS_CAP });
    return { onCover, investors: data.complianceAccounts.length };
  },
  [...KEY, 'counts'],
  { revalidate: 300 },
);

/** The latest reading this process has given, so that a failure never takes the page back in time. */
let last: MarketReading | null = null;

const warn = (what: string, error: unknown) => console.warn(`market copy: ${what}: ${describeRpcFailure(error)}`);

async function build(): Promise<MarketSnapshot> {
  let copy: MarketReading;
  try {
    const full = decodeSnapshot<MarketReading>(await fullCopy());
    copy = last ? mergeReading(full, last) : full;
  } catch (error) {
    if (!last) throw error;
    warn('the full reading failed', error);
    copy = last;
  }

  const totals = getProtocolSubgraphUrl() ? await counts().catch(() => null) : null;
  // Without an answer of the indexer, the figures are known to be good only up to their reading.
  const readAt = (r: MarketReading) => Math.min(...[...r.vaults, ...r.strategies].map((e) => e.at));
  let checkedAt = readAt(copy);

  if (getProtocolSubgraphUrl()) {
    try {
      const asked = Math.floor(Date.now() / 1000);
      const { data, meta } = await queryProtocolSubgraph<MarketChanges>(CHANGES_QUERY, { n: PAGE, after: String(oldestBlock(copy)) });
      const stale = staleEntries(copy, data);
      const failed: StaleEntry[] = stale.slice(PER_PASS);
      await Promise.all(
        stale.slice(0, PER_PASS).map(async (s) => {
          try {
            const entry = decodeSnapshot<MarketReading>(await entryAfter(s.kind, s.address, s.block));
            copy = mergeReading(copy, entry);
          } catch (error) {
            failed.push(s);
            warn(`${s.kind} ${s.address} not read again`, error);
          }
        }),
      );
      if (failed.length === 0 && !meta.hasIndexingErrors) checkedAt = Math.max(checkedAt, asked);
    } catch {
      console.warn('market copy: the indexer did not answer');
    }
  }

  last = copy;
  return { ...copy, checkedAt, onCover: totals?.onCover ?? null, investors: totals?.investors ?? null };
}

let running: Promise<MarketSnapshot> | null = null;

/** The copy, as of now. Requests that arrive together share one check. Throws only when there has never been a reading. */
export function getMarketSnapshot(): Promise<MarketSnapshot> {
  running ??= build().finally(() => {
    running = null;
  });
  return running;
}
