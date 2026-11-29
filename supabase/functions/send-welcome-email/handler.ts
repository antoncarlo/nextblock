/**
 * Sends the waitlist welcome message. Browsers call it without a login, so:
 *   - the only thing taken from the caller is an address;
 *   - it must have joined the waitlist in the last minutes, and the greeting comes from
 *     that signup, reduced to a single word of letters;
 *   - the mail provider is given one idempotency key per address, so an address gets at
 *     most one welcome in 24 hours however often the function is called;
 *   - no answer and no log line carries a name or an address.
 *
 * Settings, `fetch`, the log and the clock are parameters so that this can be tested
 * without a network (app/scripts/welcome-email-smoke.ts).
 */
import { safeFirstName, singleAddress, welcomeEmail } from './message.ts';

export const SIGNUP_WINDOW_MINUTES = 10;
const FROM = 'NextBlock <info@nextblock.finance>';

export interface Deps {
  env: (name: string) => string | undefined;
  fetch: typeof fetch;
  log: (line: string) => void;
  now: () => number;
}

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
};

const answer = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

async function idempotencyKey(address: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(address.toLowerCase()));
  return `welcome/${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export async function handleRequest(request: Request, deps: Deps): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (request.method !== 'POST') return answer(405, { error: 'method not allowed' });

  try {
    const body = await request.json().catch(() => null);
    const address = singleAddress((body as { email?: unknown } | null)?.email);
    if (!address) return answer(400, { error: 'a valid email is required' });

    const mailKey = deps.env('RESEND_API_KEY');
    const projectUrl = deps.env('SUPABASE_URL');
    const serverKey = deps.env('SUPABASE_SERVICE_ROLE_KEY');
    if (!mailKey || !projectUrl || !serverKey) {
      deps.log('send-welcome-email: a required setting is missing');
      return answer(500, { error: 'server configuration error' });
    }

    const since = new Date(deps.now() - SIGNUP_WINDOW_MINUTES * 60_000).toISOString();
    const query = new URLSearchParams({
      select: 'full_name',
      email: `eq.${address}`,
      created_at: `gte.${since}`,
      // The first signup of the window, so that a later one cannot change the message.
      order: 'created_at.asc',
      limit: '1',
    });
    const lookup = await deps.fetch(`${projectUrl}/rest/v1/waitlist_submissions?${query}`, {
      headers: { apikey: serverKey, authorization: `Bearer ${serverKey}` },
    });
    if (!lookup.ok) {
      deps.log(`send-welcome-email: waitlist lookup failed with HTTP ${lookup.status}`);
      return answer(500, { error: 'server configuration error' });
    }
    const rows = (await lookup.json()) as { full_name?: unknown }[];
    if (!Array.isArray(rows) || rows.length === 0) return answer(403, { error: 'this address has not just joined the waitlist' });

    const message = welcomeEmail(safeFirstName(rows[0].full_name));
    const sent = await deps.fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${mailKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': await idempotencyKey(address),
      },
      body: JSON.stringify({ from: FROM, to: [address], subject: message.subject, html: message.html }),
    });

    // 409: the provider already took this address's welcome today, or is taking it now.
    if (sent.status === 409) return answer(200, { success: true, alreadySent: true });
    const result = (await sent.json().catch(() => ({}))) as { id?: string; name?: string };
    if (!sent.ok) {
      deps.log(`send-welcome-email: mail provider answered HTTP ${sent.status} (${/^[a-z_]{1,60}$/.test(result.name ?? '') ? result.name : 'unknown'})`);
      return answer(502, { error: 'the message could not be sent' });
    }
    return answer(200, { success: true, id: result.id });
  } catch (error) {
    deps.log(`send-welcome-email: ${error instanceof Error ? error.name : 'unknown error'}`);
    return answer(500, { error: 'internal server error' });
  }
}
