import { encodeSnapshot } from '@/lib/market/snapshot';
import { getMarketSnapshot } from '@/lib/server/market-snapshot';

export const maxDuration = 60;

/**
 * The ready copy of the Market, the same for every visitor. The answer is shared for a few
 * seconds, so the number of checks does not grow with the visitors.
 */
export async function GET() {
  const headers = { 'content-type': 'application/json; charset=utf-8' };
  try {
    return new Response(encodeSnapshot(await getMarketSnapshot()), {
      headers: { ...headers, 'cache-control': 'public, max-age=0, s-maxage=15, stale-while-revalidate=300' },
    });
  } catch {
    // No reading has ever succeeded here: the page asks again. Never the reason, it can hold the endpoint.
    return new Response(JSON.stringify({ error: 'not read yet' }), { status: 503, headers: { ...headers, 'cache-control': 'no-store' } });
  }
}
