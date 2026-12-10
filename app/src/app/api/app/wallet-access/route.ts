import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseServerClient } from '@/lib/supabase-server';
import { clientIp, createSupabaseRateLimitStore, rateLimit } from '@/lib/rate-limit';
import { logApiError } from '@/lib/api-log';
import {
  canReviewKybAsLinkedWallet,
  createSupabaseLinkedWalletStore,
  linkedWalletRoles,
  type LinkedWalletSupabase,
} from '@/lib/app-auth/linked-wallet';

/**
 * GET /api/app/wallet-access?address=0x...
 *
 * Whether a wallet is linked to an account with an application admin role, so the admin
 * page can open for it. Only yes or no, never the account or its e-mail. It grants nothing
 * by itself: every action behind the page is checked again on the server against a fresh
 * signature of the wallet (lib/kyb/auth.ts) or on-chain.
 */
export async function GET(request: NextRequest) {
  const supabase = getSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json({ error: 'unavailable' }, { status: 503 });
  }

  try {
    const limited = await rateLimit('wallet-access', clientIp(request), 60, 10 * 60 * 1000, createSupabaseRateLimitStore(supabase));
    if (!limited.allowed) {
      return NextResponse.json(
        { error: 'too many requests' },
        { status: 429, headers: { 'Retry-After': String(limited.retryAfterSeconds) } },
      );
    }
  } catch (error) {
    logApiError('app/wallet-access', 'rate_limit_storage_error', { code: error instanceof Error ? error.name : 'unknown' });
    return NextResponse.json({ error: 'storage error' }, { status: 502 });
  }

  const address = request.nextUrl.searchParams.get('address') ?? '';
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    return NextResponse.json({ error: 'invalid address' }, { status: 400 });
  }

  const roles = await linkedWalletRoles(
    address,
    createSupabaseLinkedWalletStore(supabase as unknown as LinkedWalletSupabase),
  );
  return NextResponse.json(
    { isAppAdmin: roles.includes('admin'), canOperateKyb: canReviewKybAsLinkedWallet(roles) },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
