/**
 * Smoke: the areas of the application and their menus.
 * Runs under `node --experimental-strip-types`, no network.
 *
 * An investor sees five entries, a workspace never more than five, and a wallet sees a
 * workspace only when it holds that role. Every entry leads to a page that exists.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { areaForPath, availableAreas, childrenOf, isActive, menuFor, AREA_HOME, type Area } from '../src/lib/nav/areas.ts';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${!cond && detail ? ` -> ${detail}` : ''}`);
  if (!cond) failures++;
}

const investor = menuFor('investor');
check('the investor menu is Market, Lend, Portfolio, Transparency, Docs', investor.map((i) => i.label).join(', ') === 'Market, Lend, Portfolio, Transparency, Docs');
for (const area of ['syndicate', 'reinsurer'] as const) {
  check(`the ${area} workspace has at most five entries`, menuFor(area).length >= 1 && menuFor(area).length <= 5);
  check(`a ${area} panel always offers a choice`, menuFor(area).filter((i) => i.groups).every((i) => childrenOf(i).length > 1));
}

const gone = ['Get started', 'Apply', 'Testnet', 'Claims', 'Borrow', 'Multiply', 'Syndicates', 'Admin', 'My Company', 'My Dashboard'];
check('the entries the redesign removed are not in the investor menu', investor.every((i) => !gone.includes(i.label)));

check('a wallet without roles has the investor area only', availableAreas({ syndicate: false, reinsurer: false, operator: false }).join() === 'investor');
check('a Syndicate wallet also has its workspace', availableAreas({ syndicate: true, reinsurer: false, operator: false }).join() === 'investor,syndicate');
check('a Reinsurer wallet also has its workspace', availableAreas({ syndicate: false, reinsurer: true, operator: false }).join() === 'investor,reinsurer');
check('an operator sees every area', availableAreas({ syndicate: false, reinsurer: false, operator: true }).length === 3);

check('the market is the investor area', areaForPath('/app') === 'investor' && areaForPath('/app/vault/0xabc') === 'investor');
check('managing a vault is the Syndicate workspace', areaForPath('/app/vault/0xabc/manage') === 'syndicate');
check('the strategy desk is the Syndicate workspace', areaForPath('/app/syndicate/strategy/new') === 'syndicate');
check('the company pages are the Reinsurer workspace', areaForPath('/app/my-company') === 'reinsurer' && areaForPath('/app/cedant/dashboard') === 'reinsurer');

const market = investor[0];
check(
  'the Market panel offers vaults, strategies and the way in',
  childrenOf(market).map((c) => c.label).join(', ') === 'Vaults, Strategies, Get access' && childrenOf(market).every((c) => c.image && c.action),
);
check('a panel entry says what is there', investor.flatMap(childrenOf).every((c) => c.hint.length > 10));
check('Market is lit on a vault page, and not on Portfolio', isActive(market, '/app/vault/0xabc') && isActive(market, '/app') && !isActive(market, '/app/portfolio'));
check(
  'lending is an entry of its own, with its two sides',
  childrenOf(investor[1]).slice(0, 2).map((c) => c.href).join(' ') === '/app/lend /app/lend?tab=borrow' && isActive(investor[1], '/app/lend') && !isActive(market, '/app/lend') && !isActive(investor[2], '/app/lend'),
);
check('a leveraged vault belongs with the strategies, under Market', isActive(market, '/app/multiply') && !isActive(investor[2], '/app/multiply'));
check('Docs is never lit: it is outside the application', !isActive(investor[4], '/learn'));

// Every entry, and every area home, leads to a page that exists.
const appDir = fileURLToPath(new URL('../src/app/', import.meta.url));
const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
// The pages of the public site are listed in content/site/index.json.
const sitePages = new Set(
  (JSON.parse(readFileSync(fileURLToPath(new URL('../content/site/index.json', import.meta.url)), 'utf8')) as { path: string }[]).map((p) => p.path),
);
const exists = (href: string) =>
  existsSync(`${appDir}${href.slice(1)}/page.tsx`) ||
  existsSync(`${publicDir}${href.slice(1)}/index.html`) ||
  sitePages.has(href);

// A link to a section leads to a section that exists: its id is written in the page or in a component.
const sources = [`${appDir}app`, fileURLToPath(new URL('../src/components/', import.meta.url))].flatMap((dir) =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx')).map((f) => readFileSync(`${dir}/${f}`, 'utf8')),
);
for (const area of ['investor', 'syndicate', 'reinsurer'] as Area[]) {
  const children = menuFor(area).flatMap((i) => childrenOf(i).map((c) => c.href.split(/[?#]/)[0]));
  const dead = [...menuFor(area).map((i) => i.href), ...children, AREA_HOME[area]].filter((href) => !exists(href));
  check(`every ${area} entry leads to a page`, dead.length === 0, dead.join(' '));
  const lost = menuFor(area).flatMap(childrenOf).map((c) => c.href.split('#')[1]).filter((id) => id && !sources.some((text) => text.includes(`id="${id}"`)));
  check(`every ${area} link to a section finds it`, lost.length === 0, lost.join(' '));
  const pictures = menuFor(area).flatMap(childrenOf).map((c) => c.image).filter((src) => src && !existsSync(`${publicDir}${src.slice(1)}`));
  check(`every ${area} picture exists`, pictures.length === 0, pictures.join(' '));
}

console.log(failures === 0 ? '\nnav areas smoke: all checks passed' : `\nnav areas smoke: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
