/**
 * Smoke: who can read a cedant's record.
 * Runs under `node --experimental-strip-types` — no network. Signatures are real ones,
 * made by keys generated here and checked by the same cryptography the server uses.
 *
 * Regression for N-07: GET /api/cedant/by-wallet answered anyone who knew a wallet
 * address, which is public on-chain, with the company's contact name and e-mail, its
 * underwriting profile and its sanctions screening result.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { verifyMessage } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { authorizeCedantRead, cedantProofHeaders, cedantReadMessage } from '../src/lib/cedant/access.ts';
import { OPERATOR_AUTH_WINDOW_SECONDS } from '../src/lib/kyb/schema.ts';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${!cond && detail ? ` -> ${detail}` : ''}`);
  if (!cond) failures++;
}

const owner = privateKeyToAccount(generatePrivateKey());
const stranger = privateKeyToAccount(generatePrivateKey());
const NOW = 1_800_000_000;

async function read(wallet: string, headers: Record<string, string>) {
  return authorizeCedantRead({
    wallet,
    headers: new Headers(headers),
    now: NOW,
    verifySignature: (input) => verifyMessage(input),
  });
}
const proof = async (signer: typeof owner, wallet: string, at: number) =>
  cedantProofHeaders(at, await signer.signMessage({ message: cedantReadMessage(wallet, at) }));

check('without a signature nothing is read', !(await read(owner.address, {})).ok);
check("the wallet's own recent signature reads it", (await read(owner.address, await proof(owner, owner.address, NOW))).ok);
check(
  'in any letter case of the address',
  (await read(owner.address.toLowerCase(), await proof(owner, owner.address, NOW))).ok,
);
check("another wallet's signature does not", !(await read(owner.address, await proof(stranger, owner.address, NOW))).ok);
check(
  "nor the owner's signature for another wallet",
  !(await read(stranger.address, await proof(owner, owner.address, NOW))).ok,
);
check(
  'an old signature does not',
  !(await read(owner.address, await proof(owner, owner.address, NOW - OPERATOR_AUTH_WINDOW_SECONDS - 1))).ok,
);
check('nor one dated in the future', !(await read(owner.address, await proof(owner, owner.address, NOW + 3600))).ok);
check(
  'a changed time breaks the signature',
  !(await read(owner.address, { ...(await proof(owner, owner.address, NOW - 100)), 'x-wallet-timestamp': String(NOW - 50) })).ok,
);
check('a malformed signature is refused', !(await read(owner.address, cedantProofHeaders(NOW, 'not-a-signature'))).ok);
const broken = await authorizeCedantRead({
  wallet: owner.address,
  headers: new Headers(await proof(owner, owner.address, NOW)),
  now: NOW,
  verifySignature: async () => {
    throw new Error('rpc down');
  },
});
check('if it cannot be checked, it is refused', !broken.ok);
check(
  'the signature travels in headers, never in the address of the request',
  Object.keys(cedantProofHeaders(NOW, '0x00')).join() === 'x-wallet-timestamp,x-wallet-signature',
);

// --- a Reinsurer's company name is read only by a Syndicate that signs ------------------
{
  const { approvedName, readNameProof, reinsurerNameAction } = await import('../src/lib/cedant/names.ts');
  check('the name request is bound to the wallet that asks', reinsurerNameAction('0xAbC') === 'reinsurer:name:read:0xabc');
  check('no headers, no proof', readNameProof(new Headers({})) === null);
  check('a malformed signature is no proof', readNameProof(new Headers(cedantProofHeaders(NOW, 'nope'))) === null);
  check('a signed request carries its time', readNameProof(new Headers(cedantProofHeaders(NOW, '0xab')))?.timestamp === NOW);
  check('no application, no name', approvedName([]) === null && approvedName(null) === null);
  check('a blank name is no name', approvedName([{ company_name: '  ' }, { company_name: null }]) === null);
  check('the name is returned trimmed', approvedName([{ company_name: ' Example Re ' }]) === 'Example Re');
  const nameRoute = readFileSync(fileURLToPath(new URL('../src/app/api/cedant/name/route.ts', import.meta.url)), 'utf8');
  check(
    'the name route checks the Syndicate before it reads',
    nameRoute.indexOf('verifyOfferingCurator(') > 0 && nameRoute.indexOf('verifyOfferingCurator(') < nameRoute.indexOf(".from('kyb_applications')"),
  );
  check('it reads approved applications only', nameRoute.includes(".eq('status', 'approved')"));
  check('and returns the name alone', /\.select\('company_name'\)/.test(nameRoute));
  const publicStatus = readFileSync(fileURLToPath(new URL('../src/app/api/kyb/applications/status/route.ts', import.meta.url)), 'utf8');
  check('the public status answer still holds no company name', !publicStatus.includes('company_name'));
}

// --- both routes ask for it before they read anything ---------------------------------
const source = (path: string) => readFileSync(fileURLToPath(new URL(`../src/${path}`, import.meta.url)), 'utf8');
for (const [name, path] of [
  ['by wallet', 'app/api/cedant/by-wallet/route.ts'],
  ['by application id', 'app/api/cedant/[id]/route.ts'],
] as const) {
  const code = source(path);
  const guard = code.indexOf('await authorizeCedantRead(');
  const firstRead = code.indexOf('.from(');
  check(`the lookup ${name} checks the signature before reading`, guard > 0 && firstRead > guard);
  check(`and stops there when it fails`, /if \(!access\.ok\) return [^;]*401/.test(code));
  check(`it returns no contact name or e-mail`, !/contact_name|contact_email|contactName|contactEmail/.test(code));
  check(`and nothing may cache what it returns`, code.includes("'Cache-Control': 'private, no-store'"));
}

// --- and the pages still work -------------------------------------------------------------
const menu = source('hooks/useCedantStatus.ts');
check('the menu asks the public status only, which has no personal data', menu.includes('useApplicantApplications') && !menu.includes('/api/cedant/'));
for (const path of ['app/app/cedant/dashboard/page.tsx', 'components/cedant/CedantStatusPanel.tsx']) {
  const code = source(path);
  check(`${path.split('/').pop()} reads the record with the wallet's signature`, code.includes('useCedantRecord'));
}
const hook = source('hooks/useCedantRecord.ts');
check('the wallet is asked only when the person presses the button', !/useEffect\([^]*?unlock\(\)[^]*?\}, \[/.test(hook));

console.log(failures === 0 ? '\ncedant access smoke: all checks passed' : `\ncedant access smoke: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
