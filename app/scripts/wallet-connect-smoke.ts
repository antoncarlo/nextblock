/**
 * Smoke: the wallet connection window.
 * Runs under `node --experimental-strip-types` — no network, uses the installed packages.
 *
 * RainbowKit draws its connection QR codes with `cuer`, which asks the `qr` library for a
 * grid without a border. A `qr` release that refuses a zero border throws while the window
 * renders, and because the window lives in the root layout the whole app falls to the
 * critical error screen. `cuer` accepts any 0.x of `qr`, so only a test notices.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${!cond && detail ? ` -> ${detail}` : ''}`);
  if (!cond) failures++;
}

const resolve = createRequire(import.meta.url).resolve;
const drawer = (await import(pathToFileURL(resolve('cuer/QrCode')).href)) as {
  create: (value: string, options?: { errorCorrection?: string }) => { edgeLength: number; finderLength: number; grid: unknown[][] };
};

// A pairing address shaped like the ones the window encodes (not a real one).
const PAIRING = `wc:${'a'.repeat(64)}@2?relay-protocol=irn&symKey=${'b'.repeat(64)}`;
for (const errorCorrection of ['low', 'medium', 'high']) {
  try {
    const code = drawer.create(PAIRING, { errorCorrection });
    check(
      `the connection QR code can be drawn (${errorCorrection})`,
      code.edgeLength > 20 && code.grid.length === code.edgeLength && code.grid.every((row) => row.length === code.edgeLength),
    );
  } catch (error) {
    check(`the connection QR code can be drawn (${errorCorrection})`, false, error instanceof Error ? error.message : 'threw');
  }
}

// The wallets offered. Without an explicit list RainbowKit offers neither Phantom nor Trust.
const config = readFileSync(fileURLToPath(new URL('../src/config/wagmi.ts', import.meta.url)), 'utf8');
const offered = /wallets:\s*\[([\s\S]*?)\]/.exec(config.slice(config.indexOf('groupName')))?.[1] ?? '';
for (const wallet of ['metaMaskWallet', 'baseAccount', 'phantomWallet', 'trustWallet', 'rainbowWallet', 'walletConnectWallet', 'safeWallet']) {
  check(`offers ${wallet}`, new RegExp(`\\b${wallet}\\b`).test(offered));
}

// The policy lets WalletConnect load the frame wallets use to confirm which site is asking,
// and frames nothing else.
const policy = readFileSync(fileURLToPath(new URL('../next.config.ts', import.meta.url)), 'utf8');
const frameSrc = /"frame-src ([^"]*)"/.exec(policy)?.[1] ?? '';
check('the policy allows the WalletConnect verify frame', frameSrc.includes('https://verify.walletconnect.org'), frameSrc);
check(
  'the policy frames nothing but this site and WalletConnect verify',
  frameSrc.split(' ').every((s) => s === "'self'" || /^https:\/\/verify\.walletconnect\.(org|com)$/.test(s)),
  frameSrc,
);
check("the app is still never embedded", policy.includes(`"frame-ancestors 'none'"`));

console.log(failures === 0 ? '\nwallet connect smoke: all checks passed' : `\nwallet connect smoke: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
