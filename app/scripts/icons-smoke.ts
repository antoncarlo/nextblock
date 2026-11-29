/**
 * Smoke: the site's icons.
 * Runs under `node --experimental-strip-types` — no network.
 *
 * One icon style across the site, no emoji standing in for icons, and the conditions the
 * icons come with: the artwork is not committed to this public repository (the site's
 * server fetches it), and every part of the site that shows it carries the credit link.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ICONS, ICON_CREDIT, iconUrl, type IconName } from '../src/lib/icons/icons8.ts';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${!cond && detail ? ` -> ${detail}` : ''}`);
  if (!cond) failures++;
}

const app = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(join(app, path), 'utf8');
function files(dir: string): string[] {
  return readdirSync(join(app, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    return statSync(join(app, path)).isDirectory() ? files(path) : [path];
  });
}

// --- no emoji as icons --------------------------------------------------------
const textMarks = new Set(['©', '®', '™']);
const emoji = files('src')
  .filter((f) => /\.(ts|tsx|css)$/.test(f))
  .flatMap((f) => (read(f).match(/\p{Extended_Pictographic}/gu) ?? []).filter((c) => !textMarks.has(c)).map((c) => `${f} ${c}`));
check('no emoji or pictograph stands in for an icon', emoji.length === 0, emoji.join(', '));

const providers = read('src/components/shared/Providers.tsx');
check("the wallet button shows no emoji avatar (the library's default is one)", /avatar=\{WalletAvatar\}/.test(providers));

// --- one style, recorded ------------------------------------------------------
const lock = JSON.parse(read('icons8.json')) as {
  version: number;
  icons: { pack: string; items: Record<string, { id: string; commonName: string }> };
};
check('the style is recorded', lock.version === 2 && lock.icons.pack === 'ios7');
const names = Object.keys(ICONS) as IconName[];
check(
  'the code uses exactly the recorded icons',
  names.length > 0 &&
    names.length === Object.keys(lock.icons.items).length &&
    names.every((n) => lock.icons.items[n]?.id === ICONS[n]),
);
check('no two uses share one drawing', new Set(Object.values(ICONS)).size === names.length);

// The protocol runs on Ethereum (Base). Icons8's plain "blockchain" drawings are the
// Bitcoin mark, which must not appear on this site.
const BITCOIN_DRAWINGS = new Set(['24455', '77003']);
check(
  'no icon shows Bitcoin',
  Object.values(ICONS).every((id) => !BITCOIN_DRAWINGS.has(id)) &&
    Object.values(lock.icons.items).every((i) => !/bitcoin|\bbtc\b|^blockchain$|^blockchain-new-logo$/i.test(i.commonName)),
);

const url = new URL(iconUrl('reinsurer', '1B3A6B'));
check(
  'an icon address names the drawing, the colour and a size sharp on phones',
  url.origin === 'https://img.icons8.com' &&
    url.pathname === '/' &&
    url.searchParams.get('id') === ICONS.reinsurer &&
    url.searchParams.get('format') === 'png' &&
    url.searchParams.get('color') === '1B3A6B' &&
    Number(url.searchParams.get('size')) >= 96,
);
let refused = false;
try {
  iconUrl('reinsurer', '1B3A6B&id=other');
} catch {
  refused = true;
}
check('a colour that is not a colour is refused', refused);

const used = files('src')
  .filter((f) => f.endsWith('.tsx'))
  .flatMap((f) => [...read(f).matchAll(/<AppIcon\b[^>]*?\bname="([A-Za-z]+)"/g)].map((m) => m[1]));
check('every icon asked for by name exists', used.length > 0 && used.every((n) => n in ICONS), used.filter((n) => !(n in ICONS)).join());

// --- the conditions -----------------------------------------------------------
const artwork = [...files('public'), ...files('src')].filter((f) => /icons8[-_].*\.(png|svg|gif|jpe?g|webp)$/i.test(f));
check('no Icons8 artwork file is committed', artwork.length === 0, artwork.join());
check('nor embedded in the code', !files('src').filter((f) => /\.(ts|tsx|css)$/.test(f)).some((f) => /icons8[^\n]{0,80}data:image\//i.test(read(f))));

const config = read('next.config.ts');
check(
  "the site's server fetches the icons, from that host and path only",
  /remotePatterns:\s*\[\s*\{\s*protocol:\s*["']https["'],\s*hostname:\s*["']img\.icons8\.com["'],\s*pathname:\s*["']\/["']\s*\},?\s*\]/.test(config),
);
const component = read('src/components/shared/AppIcon.tsx');
check('so visitors do not contact Icons8 to see them', component.includes("from 'next/image'") && !component.includes('unoptimized'));

check('the credit is a link to Icons8', ICON_CREDIT.href === 'https://icons8.com' && ICON_CREDIT.label === 'Icons by Icons8');
const credit = read('src/components/shared/IconsCredit.tsx');
check('shown as a visible, clickable link', credit.includes('href={ICON_CREDIT.href}') && credit.includes('{ICON_CREDIT.label}'));
for (const [where, file] of [
  ['every app page', 'src/app/app/layout.tsx'],
  ['the home page', 'src/components/landing/Footer.tsx'],
] as const) {
  check(`the credit is on ${where}`, read(file).includes('<IconsCredit'));
}
// Icons may only appear where one of those two footers is.
const covered = (f: string) =>
  f.startsWith('src/app/app/') ||
  f.startsWith('src/components/landing/') ||
  ['src/components/shared/', 'src/components/admin/', 'src/components/claims/', 'src/components/notifications/', 'src/components/kyb/'].some((p) => f.startsWith(p));
const uncovered = files('src').filter((f) => f.endsWith('.tsx') && /<AppIcon\b/.test(read(f)) && !covered(f));
check('and nowhere is an icon used outside the pages that carry it', uncovered.length === 0, uncovered.map((f) => relative('src', f)).join());

console.log(failures === 0 ? '\nicons smoke: all checks passed' : `\nicons smoke: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
