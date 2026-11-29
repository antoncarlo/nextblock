/**
 * Smoke: the waitlist welcome e-mail (Supabase function `send-welcome-email`).
 * Runs under `node --experimental-strip-types` — no network, nothing is sent: the
 * database and the mail provider are stand-ins that record what they are asked.
 *
 * The function is called by browsers without a login, so it must not let a caller decide
 * what the message says or send it to an address that did not just join the waitlist.
 */
import { handleRequest } from '../../supabase/functions/send-welcome-email/handler.ts';
import { safeFirstName, welcomeEmail } from '../../supabase/functions/send-welcome-email/message.ts';

let failures = 0;
function check(name: string, cond: boolean): void {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
  if (!cond) failures++;
}

const ENV: Record<string, string> = {
  RESEND_API_KEY: 'test-mail-key',
  SUPABASE_URL: 'https://project.test',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
};

type Call = { url: string; method: string; headers: Record<string, string>; body: string };
function world(options: { rows?: { full_name: string }[]; dbStatus?: number; mailStatus?: number; mailBody?: unknown; env?: Record<string, string> } = {}) {
  const calls: Call[] = [];
  const logs: string[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    calls.push({
      url: target,
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])),
      body: String(init?.body ?? ''),
    });
    if (target.startsWith('https://project.test/')) {
      return new Response(JSON.stringify(options.rows ?? [{ full_name: 'Ada Lovelace' }]), { status: options.dbStatus ?? 200 });
    }
    return new Response(JSON.stringify(options.mailBody ?? { id: 'mail-1' }), { status: options.mailStatus ?? 200 });
  }) as typeof fetch;
  const env = options.env ?? ENV;
  const deps = { env: (name: string) => env[name], fetch: fetchImpl, log: (line: string) => logs.push(line), now: () => Date.parse('2026-01-31T12:00:00Z') };
  return {
    calls,
    logs,
    mail: () => calls.filter((c) => c.url.startsWith('https://api.resend.com/')),
    call: (body: unknown, method = 'POST') =>
      handleRequest(
        new Request('https://project.test/functions/v1/send-welcome-email', {
          method,
          body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
        }),
        deps,
      ),
  };
}

const HOSTILE = '<a/href=//attacker.example>Verify-your-wallet</a> now';

// --- what the caller sends never reaches the message ---
{
  const w = world();
  const response = await w.call({ email: 'ada@example.com', fullName: HOSTILE });
  const sent = JSON.parse(w.mail()[0]?.body ?? '{}');
  check('a waitlist address gets the message', response.status === 200 && w.mail().length === 1);
  check("the caller's name is ignored: the one stored with the signup is used", String(sent.html).includes('Hi Ada,') && !String(sent.html).includes('attacker'));
  check('the recipient is the address alone', Array.isArray(sent.to) && sent.to.length === 1 && sent.to[0] === 'ada@example.com');
}
{
  const w = world({ rows: [{ full_name: HOSTILE }] });
  await w.call({ email: 'ada@example.com' });
  const html = String(JSON.parse(w.mail()[0]?.body ?? '{}').html);
  check('a hostile stored name is dropped, not repeated', html.includes('Hello,') && !/attacker|Verify-your-wallet/.test(html));
}
for (const [label, name, expected] of [
  ['an ordinary name', 'Ada Lovelace', 'Ada'],
  ['accents and apostrophes', "  Niccolò D'Angelo", 'Niccolò'],
  ['a hyphen', 'Jean-Paul Sartre', 'Jean-Paul'],
  ['non-Latin letters', 'Ольга Иванова', 'Ольга'],
  ['a web address', 'www.attacker.example', null],
  ['markup', '<b>x</b>', null],
  ['digits', 'Ada99', null],
  ['an over-long word', 'a'.repeat(41), null],
  ['nothing', '   ', null],
  ['not a string', 42, null],
] as const) {
  check(`first name: ${label}`, safeFirstName(name) === expected);
}

// --- only an address that has just joined the waitlist ---
{
  const w = world({ rows: [] });
  const response = await w.call({ email: 'stranger@example.com' });
  check('an address that is not on the waitlist is refused', response.status === 403);
  check('and nothing is sent', w.mail().length === 0);
}
{
  const w = world();
  await w.call({ email: 'ada+list@example.com' });
  const query = new URL(w.calls[0]?.url ?? 'https://none.test');
  check('the lookup is the waitlist table, with the exact address', query.pathname === '/rest/v1/waitlist_submissions' && query.searchParams.get('email') === 'eq.ada+list@example.com');
  check('limited to signups of the last ten minutes', query.searchParams.get('created_at') === 'gte.2026-01-31T11:50:00.000Z');
  check('read with the server key', w.calls[0]?.headers.apikey === 'test-service-key' && w.calls[0]?.headers.authorization === 'Bearer test-service-key');
}
for (const email of ['', 'no-at-sign', 'a@b', 'one@example.com,two@example.com', 'Name <a@example.com>', 'a@example.com\nbcc:x@example.com', `${'a'.repeat(250)}@example.com`]) {
  const w = world();
  const response = await w.call({ email });
  check(`refused before any lookup: ${JSON.stringify(email).slice(0, 44)}`, response.status === 400 && w.calls.length === 0);
}
{
  const w = world();
  check('a body that is not JSON is refused', (await w.call('not json')).status === 400 && w.calls.length === 0);
  check('only POST sends', (await w.call(null, 'GET')).status === 405 && w.calls.length === 0);
  const preflight = await w.call(null, 'OPTIONS');
  check('the browser preflight is answered', preflight.status < 300 && preflight.headers.get('access-control-allow-origin') === '*');
}

// --- one welcome per address per day ---
{
  const a = world();
  const b = world();
  await a.call({ email: 'Ada@Example.com' });
  await b.call({ email: 'ada@example.com' });
  const key = a.mail()[0]?.headers['idempotency-key'] ?? '';
  check('each send carries an idempotency key', /^welcome\/[0-9a-f]{64}$/.test(key));
  check('the same address gives the same key, whatever its capitals', key === b.mail()[0]?.headers['idempotency-key']);
  check('the key does not contain the address', !key.includes('ada'));
}
{
  const w = world({ mailStatus: 409, mailBody: { name: 'invalid_idempotent_request', message: 'x' } });
  const response = await w.call({ email: 'ada@example.com' });
  check('a repeat the provider refuses is not reported as a failure', response.status === 200);
}

// --- failures say nothing about the person ---
{
  const w = world({ mailStatus: 422, mailBody: { name: 'validation_error', message: 'bad recipient ada@example.com' } });
  const response = await w.call({ email: 'ada@example.com' });
  const text = await response.text();
  check('a provider failure is a 502', response.status === 502);
  check("the provider's message is not passed to the caller", !text.includes('ada@') && !text.includes('bad recipient'));
  check('nor written to the log with the address', w.logs.length > 0 && !w.logs.join(' ').includes('ada@'));
}
{
  const w = world({ dbStatus: 401 });
  const response = await w.call({ email: 'ada@example.com' });
  check('if the waitlist cannot be read, nothing is sent', response.status === 500 && w.mail().length === 0);
}
{
  const w = world({ env: { SUPABASE_URL: 'https://project.test' } });
  check('missing settings: nothing is sent', (await w.call({ email: 'ada@example.com' })).status === 500 && w.calls.length === 0);
}

// --- the message itself ---
const message = welcomeEmail('Ada');
check('it gives the working address', (message.html.match(/mailto:info@nextblock\.finance/g) ?? []).length === 2);
check('and not the one that no longer receives mail', !/financier\.com/.test(message.html));

console.log(failures === 0 ? '\nwelcome e-mail smoke: all checks passed' : `\nwelcome e-mail smoke: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
