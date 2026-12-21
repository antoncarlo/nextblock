/**
 * The Syndicate and Reinsurer workspaces: their menus, the gate in front of every page, the
 * figures they state and the words they use.
 * Run: node --experimental-strip-types app/scripts/workspaces-smoke.ts
 *
 * Author: Anton Carlo Santoro
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { areaForPath, isActive, menuFor } from '../src/lib/nav/areas.ts';
import { CLAIM, PORTFOLIO, awaitsReview, belowFloor, claimOpen, coverDays, lossBps, portfolioFacts, portfolioWord, premiumPaid } from '../src/lib/workspace/figures.ts';

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const read = (p: string) => readFileSync(path(p), 'utf8');

// --- menus, as the specification names them ---
assert.deepEqual(menuFor('syndicate').map((i) => i.label), ['Overview', 'Portfolios', 'Vaults', 'Strategies', 'Claims']);
assert.deepEqual(menuFor('reinsurer').map((i) => i.label), ['Overview', 'Portfolios', 'Premium', 'Claims']);
for (const area of ['syndicate', 'reinsurer'] as const) {
  for (const item of menuFor(area)) {
    assert.ok(existsSync(path('../src/app' + item.href + '/page.tsx')), item.href + ' has a page');
    assert.equal(areaForPath(item.href), area, item.href + ' belongs to its workspace');
  }
}
const [sOverview, sPortfolios, sVaults] = menuFor('syndicate');
assert.ok(isActive(sPortfolios!, '/app/syndicates/portfolios/12') && !isActive(sOverview!, '/app/syndicates/portfolios/12'), 'a review lights Portfolios only');
assert.ok(isActive(sVaults!, '/app/create-vault') && isActive(sVaults!, '/app/vault/0xabc/manage'), 'creating and managing a vault light Vaults');
const [rOverview, rPortfolios] = menuFor('reinsurer');
assert.ok(isActive(rPortfolios!, '/app/my-company/portfolios/new') && !isActive(rOverview!, '/app/my-company/portfolios/new'), 'a new portfolio lights Portfolios only');
assert.ok(isActive(rOverview!, '/app/my-company') && isActive(rOverview!, '/app/cedant/dashboard'));

// --- states and figures ---
const registry = read('../src/hooks/usePortfolioRegistry.ts');
for (const [name, n] of Object.entries(PORTFOLIO)) assert.ok(new RegExp(name + ' = ' + n + ',').test(registry), 'portfolio state ' + name + ' is ' + n);
const lifecycle = read('../src/hooks/useClaimLifecycle.ts');
for (const [name, n] of Object.entries(CLAIM)) assert.ok(new RegExp(name + ' = ' + n + ',').test(lifecycle), 'claim state ' + name + ' is ' + n);

assert.equal(portfolioWord(PORTFOLIO.ACTIVE), 'On cover');
assert.equal(portfolioWord(99), 'Not read');
assert.ok(awaitsReview(PORTFOLIO.SUBMITTED) && awaitsReview(PORTFOLIO.UNDER_REVIEW) && !awaitsReview(PORTFOLIO.APPROVED));
assert.ok(claimOpen(CLAIM.SUBMITTED) && claimOpen(CLAIM.APPROVED) && !claimOpen(CLAIM.PAID) && !claimOpen(CLAIM.REJECTED));

const day = 86_400n;
assert.equal(coverDays(0n, 101n * day), 101);
assert.equal(coverDays(10n, 10n), null);
const dot = String.fromCharCode(183);
assert.equal(portfolioFacts({ structure: 'Excess of loss', jurisdiction: 'Germany', inception: 0n, expiry: 101n * day }), 'Excess of loss ' + dot + ' Germany ' + dot + ' 101 days');
assert.equal(portfolioFacts({ structure: 'Quota share', jurisdiction: ' ', inception: 5n, expiry: 5n }), 'Quota share', 'an unknown part is left out');

assert.equal(premiumPaid([{ ceded: 100n, owed: 30n }, { ceded: 50n, owed: undefined }, { ceded: 20n, owed: 0n }]), 90n);
assert.equal(premiumPaid([{ ceded: 100n, owed: undefined }]), null, 'no standing read is not zero paid');
assert.equal(premiumPaid([{ ceded: 10n, owed: 25n }]), 0n);

assert.ok(belowFloor(0.084, 1_000n) && !belowFloor(0.125, 1_000n) && !belowFloor(null, 1_000n) && !belowFloor(0.01, null));
assert.equal(lossBps('35'), 3_500);
assert.equal(lossBps('12.5'), 1_250);
assert.equal(lossBps('100'), 10_000);
assert.equal(lossBps('100.01'), null);
assert.equal(lossBps(''), null);
assert.equal(lossBps('abc'), null);

// --- every workspace page stands behind the gate ---
const pagesUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = dir + '/' + name;
    return statSync(full).isDirectory() ? pagesUnder(full) : name === 'page.tsx' ? [full] : [];
  });
const pages = [...pagesUnder(path('../src/app/app/syndicates')), ...pagesUnder(path('../src/app/app/my-company'))];
assert.ok(pages.length >= 10, 'the workspace pages are there');
const dash = new RegExp('[' + String.fromCharCode(8211) + String.fromCharCode(8212) + ']');
const internal = /\b(curator|cedant|sentinel|claims committee|allocator|KYC|KYB|whitelist|epoch|ProtocolRoles|PortfolioRegistry|ClaimManager|_ROLE)\b/i;
for (const file of pages) {
  const src = readFileSync(file, 'utf8');
  if (/redirect\('\/app'\)/.test(src)) continue;
  assert.ok(src.includes('<WorkspaceGate area="'), file + ' is behind the gate');
  const text = src
    .split('\n')
    .filter((l) => !/^\s*(import|\/\/|\*|\/\*|\{\/\*)/.test(l))
    .join('\n');
  for (const w of [...(text.match(/>[^<>{}]*[A-Za-z][^<>{}]*</g) ?? []), ...(text.match(/'[^'\n]*[a-z] [a-z][^'\n]*'/g) ?? [])]) {
    assert.ok(!internal.test(w), file + ' shows an internal name: ' + w);
    assert.ok(!dash.test(w), file + ' has a dash in the copy: ' + w);
  }
}

const gate = read('../src/components/workspace/Gate.tsx');
assert.ok(gate.includes("router.replace('/app/apply?role=' + AREA_APPLICANT[area])"), 'a wallet without the role is taken to Get access with the role chosen');
assert.ok(gate.includes('useProtocolAccess()'), 'the role is read from the chain');

// --- the transactions are the existing ones ---
const review = read('../src/app/app/syndicates/portfolios/[id]/page.tsx');
for (const call of ['actions.startReview(', 'actions.approvePortfolio(', 'actions.rejectPortfolio(', 'actions.activatePortfolio(']) assert.ok(review.includes(call), 'the review page calls ' + call);
assert.ok(review.includes('mayKnowWhatIsOwed('), 'premium still to pay is shown only to who may know');
const fresh = read('../src/app/app/my-company/portfolios/new/page.tsx');
assert.ok(fresh.includes('usePortfolioDraft(actions.submitPortfolio)'), 'a new portfolio is submitted through the registry action');
const draft = read('../src/hooks/usePortfolioDraft.ts');
assert.ok(draft.includes("fetch('/api/portfolio/pin'") && draft.includes('validatePortfolioForm(form)'), 'the document is pinned and the form validated as before');

console.log('workspaces smoke: ok');
