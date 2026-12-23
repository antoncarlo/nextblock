import { test, expect } from '@playwright/test';

/**
 * Investor read path — REAL on-chain data through the public RPC, no wallet.
 *
 * The vault table reads Base Sepolia client-side: rows appearing means the
 * chain read path (wagmi → RPC → VaultFactory/Lens) works end-to-end in a
 * production build. The compliance footnote and honest empty/error states
 * are part of the contract these tests enforce.
 */

test('vault list renders real vaults from Base Sepolia', async ({ page }) => {
  await page.goto('/app');

  // The title is there at once, with nothing above the products but the title and its facts.
  await expect(page.getByRole('heading', { level: 1, name: 'Reinsurance vaults' })).toBeVisible();
  await expect(page.getByText(/how to read this market/i)).toHaveCount(0);

  // Real chain read: at least one card links to its vault, and every card states its yield.
  const vaultLinks = page.locator('article h3 a[href^="/app/vault/0x"]');
  await expect(vaultLinks.first()).toBeVisible({ timeout: 45_000 });
  await expect(page.locator('article').first().getByText('Expected yield')).toBeVisible();
  // The totals appear only when every vault was read.
  await expect(page.getByText(/vaults? live/)).toBeVisible({ timeout: 45_000 });

  // The silent-fallback ban: the failure line must NOT be shown alongside cards.
  await expect(page.getByText('We could not load this.')).toHaveCount(0);

  // The same products as a list, in the standard table.
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(page.locator('tbody a[href^="/app/vault/0x"]').first()).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Exit liquidity' })).toBeVisible();

  // Only real data is on screen: no invented yield, no placeholder or test wording.
  await expect(page.getByText(/illustrative|not published|mock/i)).toHaveCount(0);
});

test('vault detail shows its four tabs, the cover timeline and the deposit panel gate', async ({ page }) => {
  await page.goto('/app');
  const firstVault = page.locator('article h3 a[href^="/app/vault/0x"]').first();
  await expect(firstVault).toBeVisible({ timeout: 45_000 });
  await firstVault.click();

  await expect(page).toHaveURL(/\/app\/vault\/0x/);
  // Four tabs took the place of the seven older ones.
  await expect(page.getByRole('tablist', { name: 'Vault sections' }).getByRole('tab')).toHaveText(
    ['Overview', 'Portfolios', 'Risk', 'Activity'],
    { timeout: 45_000 },
  );
  // The way back, and the four key figures read from the chain.
  await expect(page.getByRole('link', { name: 'Market' }).first()).toBeVisible();
  await expect(page.getByText('NAV per share').first()).toBeVisible();
  // The signature card, from the vault's own portfolios.
  await expect(page.getByRole('region', { name: 'Cover timeline' })).toBeVisible({ timeout: 45_000 });
  // A visitor without a wallet is led to Sign in, not to a broken form.
  const panel = page.getByRole('region', { name: 'Deposit and withdraw' });
  await expect(panel.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(panel.getByText('Approved investors only, checked on chain')).toBeVisible();
  // No contract or role name reaches the page.
  await expect(page.getByText(/whitelist|ComplianceRegistry|_ROLE|Claims Committee/)).toHaveCount(0);
});

test('vault Portfolios, Risk and Activity tabs read the registry and the index, not a placeholder', async ({ page }) => {
  await page.goto('/app');
  const firstVault = page.locator('article h3 a[href^="/app/vault/0x"]').first();
  await expect(firstVault).toBeVisible({ timeout: 45_000 });
  const href = await firstVault.getAttribute('href');

  // A link to one of the older tabs opens the tab that took its content.
  await page.goto(`${href}?tab=policies`);
  await expect(page).toHaveURL(/tab=portfolios/, { timeout: 45_000 });
  await expect(page.getByRole('heading', { name: 'Portfolios on cover' })).toBeVisible({ timeout: 45_000 });
  // Either the covered portfolios or the honest empty state.
  await expect(
    page.getByText('No portfolio on cover yet').or(page.getByRole('columnheader', { name: 'Cover', exact: true })).first(),
  ).toBeVisible({ timeout: 45_000 });

  await page.goto(`${href}?tab=risk`);
  await expect(page.getByRole('heading', { name: 'Risks' })).toBeVisible({ timeout: 45_000 });
  await expect(page.locator('.nb-risks li')).toHaveCount(5);

  await page.goto(`${href}?tab=activity`);
  await expect(page.getByRole('heading', { name: 'Activity', exact: true })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole('group', { name: 'Filter activity' }).getByRole('button')).toHaveText(['All', 'Deposits', 'Premiums', 'Claims']);
  // What a company still owes in premium never reaches the investor's page.
  await expect(page.getByText(/offset against premium|premium still owed/i)).toHaveCount(0);
});

test('a visitor without a role sees the five investor entries, and only those', async ({ page }) => {
  await page.goto('/app');
  const nav = page.locator('header nav');
  await expect(nav.locator(':scope > a, :scope > .nb-navgroup > button')).toHaveText(['Market', 'Lend', 'Portfolio', 'Transparency', 'Docs']);
  const market = nav.getByRole('button', { name: 'Market', exact: true });
  await expect(market).toHaveAttribute('data-current', 'true');
  // Passing over an entry opens its panel, and the next one takes its place.
  const open = nav.locator('.nb-navgroup[data-open="true"]');
  await expect(open).toHaveCount(0);
  await market.hover();
  await expect(open.locator('.nb-navcard__title')).toHaveText(['Vaults', 'Strategies', 'Get access']);
  await nav.getByRole('button', { name: 'Lend', exact: true }).hover();
  await expect(open.locator('.nb-navpanel__title')).toHaveText(['Lend', 'Borrow', 'How Lend works']);
  await nav.getByRole('button', { name: 'Transparency', exact: true }).hover();
  await expect(open).toHaveCount(1);
  await expect(open.locator('.nb-navpanel__title')).toHaveText(['Vaults', 'Claims', 'Contracts and audits', 'How to read the labels']);
  await page.mouse.move(5, 700);
  await expect(open).toHaveCount(0);
  // The keyboard opens it too, and Escape gives the focus back.
  await market.focus();
  await page.keyboard.press('Enter');
  await expect(open).toHaveCount(1);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  await expect(open).toHaveCount(0);
  await expect(market).toBeFocused();
  // What the redesign took out of the menu must not come back.
  for (const gone of ['Get started', 'Apply', 'Admin', 'Testnet', 'Syndicates']) {
    await expect(nav.getByRole('link', { name: gone, exact: true })).toHaveCount(0);
  }
});

test('Portfolio in the menu opens Sign in for a visitor without a wallet', async ({ page }) => {
  await page.goto('/app');
  const nav = page.locator('header nav');
  await nav.getByRole('button', { name: 'Portfolio', exact: true }).hover();
  await expect(nav.locator('.nb-navgroup[data-open="true"] .nb-navpanel__title')).toHaveText(['Your positions', 'Exit requests', 'Statements', 'Your access']);
  await nav.getByRole('link', { name: /^Your positions/ }).click();
  await expect(page.getByRole('dialog', { name: 'Sign in' })).toBeVisible();
  await expect(page).toHaveURL(/\/app$/);
});

test('portfolio gates on wallet and offers the market as the next step', async ({ page }) => {
  await page.goto('/app/portfolio');
  await expect(page.getByRole('heading', { name: 'Your positions' })).toBeVisible();
  await expect(page.getByText(/sign in to see your positions/i)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Browse the market' })).toBeVisible();
});

test('legacy redeem and money-flow URLs redirect to their new homes', async ({ page }) => {
  await page.goto('/app/redeem');
  await expect(page).toHaveURL(/\/app\/portfolio/);
  await page.goto('/app/money-flow');
  await expect(page).toHaveURL(/\/app\/transparency/);
});

test('claims control room renders', async ({ page }) => {
  await page.goto('/app/claims');
  await expect(page.getByRole('heading').first()).toBeVisible();
});

test('governance console renders with zero-authority note', async ({ page }) => {
  await page.goto('/app/admin/governance');
  await expect(page.getByText('Safe → timelock execution')).toBeVisible();
  await expect(page.getByText(/only timelock proposers can schedule/i)).toBeVisible();
});

test('governance console accepts a pre-filled curation request', async ({ page }) => {
  // A syndicate asking to curate a free vault arrives here with the operation
  // already encoded; the console must seed the form and hash the operation.
  const target = '0x47b1F34b0f2BD9c8b8b1E4A1f7D4c9c0b3A5E6d7';
  const data = '0xe1aae2770000000000000000000000001234567890abcdef1234567890abcdef12345678';
  await page.goto(`/app/admin/governance?kind=raw&label=assign-syndicate-test&target=${target}&data=${data}`);

  await expect(page.locator('#gov-target')).toHaveValue(target);
  await expect(page.locator('#gov-data')).toHaveValue(data);
  await expect(page.getByText(/Operation id: 0x[0-9a-f]{64}/i)).toBeVisible();
});

test('a mistyped address in the console reports, it does not crash the page', async ({ page }) => {
  // Same 40 hex characters with one case flipped: the EIP-55 checksum no
  // longer matches. This used to throw inside hashOperation and take the whole
  // console down, and the throw was reachable from a link.
  const bad = '0x47b1F34b0F2Bd9C8b8B1E4A1f7d4c9C0b3A5e6D7';
  await page.goto(`/app/admin/governance?kind=raw&label=typo&target=${bad}&data=0xe1aae277`);

  await expect(page.getByText('Safe → timelock execution')).toBeVisible();
  await expect(page.getByText(/fails its EIP-55 checksum/i)).toBeVisible();
});

test('transparency states the vaults, the claims record and the proofs', async ({ page }) => {
  await page.goto('/app/transparency');
  await expect(page.getByRole('heading', { name: 'Transparency', level: 1 })).toBeVisible();
  for (const figure of ['In vaults', 'Vaults', 'Portfolios on cover', 'Claims on record']) {
    await expect(page.locator('.nb-figures').getByText(figure, { exact: true })).toBeVisible();
  }

  // The vault table is read through the factory, not a hardcoded list.
  await expect(page.getByRole('heading', { name: 'Largest vaults' })).toBeVisible();
  await expect(page.locator('table a[href^="/app/vault/0x"]').first()).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeEnabled();

  await expect(page.getByRole('heading', { name: 'Claims record' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Proofs' })).toBeVisible();
  await expect(page.getByText('Reports and testing')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'How to read the labels' })).toBeVisible();
});

test('transparency and the market state the same total', async ({ page }) => {
  const total = async (label: string) => {
    const figure = page.locator('.nb-figures > div', { has: page.getByText(label, { exact: true }) }).locator('dd');
    await expect(figure).toHaveText(/^\$/, { timeout: 45_000 });
    return (await figure.innerText()).trim();
  };
  await page.goto('/app/transparency');
  const here = await total('In vaults');
  await page.goto('/app');
  await expect(page.locator('.nb-intro')).toContainText(here, { timeout: 45_000 });
});

test('a workspace asks to sign in, with no dead end', async ({ page }) => {
  for (const [path, name] of [
    ['/app/syndicates/dashboard', 'Syndicate workspace'],
    ['/app/syndicates/portfolios', 'Syndicate workspace'],
    ['/app/my-company', 'Reinsurer workspace'],
    ['/app/my-company/portfolios/new', 'Reinsurer workspace'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
    await expect(page.getByText('Sign in to open the ' + name)).toBeVisible();
    await expect(page.locator('main').getByRole('button', { name: 'Sign in' })).toBeVisible();
  }
  // Without the role, the workspace menu is not shown: the visitor keeps the investor's four entries.
  await expect(page.locator('header nav').getByRole('button', { name: 'Market', exact: true })).toBeVisible();
  await expect(page.locator('header nav').getByRole('link', { name: 'Premium' })).toHaveCount(0);
});

test('the old grid of syndicates leads to the market', async ({ page }) => {
  await page.goto('/app/syndicates');
  await expect(page).toHaveURL(/\/app$/);
});

test('apply presents the three roles side by side', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/app/apply');
  const cards = page.locator('[data-track-section="apply_role_cards"] > button');
  await expect(cards).toHaveCount(3);

  // Same row on desktop: all three share a vertical position (the 2+1 wrap the
  // owner reported would put the third card lower).
  const tops = await cards.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(8);
});
