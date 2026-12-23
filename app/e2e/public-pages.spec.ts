import { test, expect } from '@playwright/test';

/**
 * The public site: the surface a prospect sees before any wallet.
 */

test('the home page shows its title and both actions at once', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Institutional capital for reinsurance, onchain');
  await expect(page.locator('.hero').getByRole('link', { name: 'Open app' })).toBeVisible();
  await expect(page.locator('.hero').getByRole('link', { name: 'Request access' })).toBeVisible();
  await expect(page.locator('h1')).toHaveCount(1);
});

test('the opening plays once per visit and never hides the page', async ({ page }) => {
  await page.goto('/');
  // The title is readable while the ship is being drawn.
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  // The drawing itself must start: a canvas is laid over the ship while it is cut.
  await expect(page.locator('.hero .eng canvas.cut')).toBeAttached();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('nb-engraving'))).toBe('1');
  await expect(page.locator('.hero .eng canvas.cut')).toHaveCount(0);
  await page.reload();
  // Second visit: the finished ship, with nothing held back.
  expect(await page.evaluate(() => document.documentElement.classList.contains('nb-cut'))).toBe(false);
  await expect(page.locator('.hero .eng img')).toBeVisible();
});

test('a small device or a slow link gets the finished ship at once', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'deviceMemory', { get: () => 2 }));
  await page.goto('/');
  expect(await page.evaluate(() => document.documentElement.classList.contains('nb-cut'))).toBe(false);
  await expect(page.locator('.hero .eng img')).toBeVisible();
  await expect(page.locator('.hero .eng canvas.cut')).toHaveCount(0);
});

test('the menu opens with the keyboard and closes with Escape', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const solutions = page.getByRole('button', { name: 'Solutions' });
  await solutions.focus();
  await page.keyboard.press('Enter');
  await expect(solutions).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('link', { name: /Investors/ }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(solutions).toHaveAttribute('aria-expanded', 'false');
  await expect(solutions).toBeFocused();
});

test('on a phone the menu is a sheet that leads to a page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: /menu/i }).click();
  await page.locator('.sheet summary', { hasText: 'Solutions' }).click();
  await page.locator('.sheet').getByRole('link', { name: /Reinsurers/ }).click();
  await expect(page).toHaveURL(/\/reinsurers$/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

test('the old addresses are sent on in one step', async ({ request }) => {
  for (const [from, to] of [
    ['/docs', '/learn'],
    ['/learn/introduction/status', '/status'],
    ['/learn/introduction/gettingstarted', '/learn'],
    ['/learn/legal/terms', '/terms'],
    ['/learn/legal/privacy', '/privacy'],
  ]) {
    const first = await request.get(from, { maxRedirects: 0 });
    expect(first.status(), from).toBe(308);
    expect(first.headers()['location'], from).toMatch(new RegExp(`${to}$`));
    const second = await request.get(to, { maxRedirects: 0 });
    expect(second.status(), to).toBe(200);
  }
});

test('an old documentation link with a # lands on its page', async ({ page }) => {
  await page.goto('/docs#/framework/nav');
  await expect(page).toHaveURL(/\/learn\/framework\/nav$/);
});

test('a wrong address says so, with ways on', async ({ page }) => {
  const response = await page.goto('/no-such-page');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This page does not exist');
  await expect(page.locator('main').getByRole('link', { name: 'Back to home' })).toBeVisible();
});

test('the contact form checks what is written before sending', async ({ page }) => {
  await page.goto('/app/contact');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.locator('.form .e').first()).toBeVisible();
  await expect(page.locator('.form').getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', '/privacy');
});

test('when the site cannot send a message, the form hands it to the mail program', async ({ page }) => {
  await page.route('**/api/contact', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"not_sent"}' }));
  await page.goto('/app/contact');
  await page.locator('[name="name"]').fill('Ada Rossi');
  await page.locator('[name="company"]').fill('Example Re');
  await page.locator('[name="email"]').fill('ada@example.com');
  await page.locator('[name="message"]').fill('We hold a marine portfolio and would like to talk.');
  await page.getByRole('button', { name: 'Send message' }).click();
  const link = page.locator('.form .note.err').getByRole('link', { name: 'Send it from your mail program' });
  await expect(link).toBeVisible();
  const href = (await link.getAttribute('href')) ?? '';
  expect(href.startsWith('mailto:info@nextblock.finance?subject=')).toBe(true);
  expect(decodeURIComponent(href)).toContain('We hold a marine portfolio and would like to talk.');
  // What was written stays in the form.
  await expect(page.locator('[name="message"]')).toHaveValue('We hold a marine portfolio and would like to talk.');
});

test('privacy policy is live and discloses analytics', async ({ page }) => {
  await page.goto('/privacy');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy policy');
  await expect(page.getByText(/nb_sid|analytics/i).first()).toBeVisible();
});

test('terms are live, and the risk section can be linked', async ({ page }) => {
  await page.goto('/terms#risk');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Terms of service');
  await expect(page.locator('#risk')).toBeVisible();
});

test('the CSP allows the indexer the app actually reads', async ({ page }) => {
  // Every indexed read — LP exit history, epoch settlements, NAV series — is a
  // browser fetch to the subgraph. Goldsky was missing from connect-src, so the
  // policy blocked them all and the UI reported "Failed to fetch" while the
  // endpoint was healthy and answered curl normally. A missing origin here is
  // invisible until a user opens the page, so it is asserted.
  const response = await page.goto('/');
  const csp = response?.headers()['content-security-policy'] ?? '';
  const connectSrc = csp.split(';').find((d) => d.trim().startsWith('connect-src')) ?? '';
  expect(connectSrc, 'connect-src must allow the subgraph host').toContain('https://api.goldsky.com');
  expect(csp, 'no typeface comes from an outside host').not.toContain('fonts.g');
});

test('the public site does not load the wallet', async ({ page }) => {
  const outside: string[] = [];
  page.on('request', (request) => {
    if (/walletconnect|web3modal|alchemy|base\.org/.test(request.url())) outside.push(request.url());
  });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  expect(outside, outside.join(', ')).toHaveLength(0);
});

test('the home page states no yield range', async ({ page }) => {
  // A range on a public page becomes a second source of truth that can
  // contradict the offering documents the moment either one moves — and the
  // page is what reaches people first. Per-vault targets belong on the vault,
  // next to the terms that qualify them.
  await page.goto('/');
  const body = await page.locator('body').innerText();
  const ranges = body.match(/\d{1,2}\s*[-–—]\s*\d{1,2}\s*%/g) ?? [];
  expect(ranges, `the home page must not quote a yield range, found: ${ranges.join(', ')}`).toHaveLength(0);
});

test('the footer carries the current handle, year and the risk page', async ({ page }) => {
  await page.goto('/');
  // Case matters: the handle is NextBlockRWA, not Nextblockrwa.
  await expect(page.locator('footer a[href*="x.com"]')).toHaveAttribute('href', 'https://x.com/NextBlockRWA');
  await expect(page.locator('footer a[href="/learn/legal/risks"]')).toBeVisible();
  await expect(page.locator('footer a[href="/privacy"]')).toBeVisible();
  await expect(page.locator('footer a[href="/terms"]')).toBeVisible();
  await expect(page.getByText(`© ${new Date().getFullYear()} NextBlock`)).toBeVisible();
});

test('the footer has its four groups, on two columns on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('footer .nbf__h')).toHaveText(['Products', 'Solutions', 'Resources', 'Company']);
  const first = await page.locator('footer .nbf__col').first().locator('a').evaluateAll((links) =>
    links.slice(0, 2).map((a) => {
      const box = a.getBoundingClientRect();
      return { left: box.left, top: box.top, height: box.height };
    }),
  );
  expect(first[0].top).toBe(first[1].top);
  expect(first[1].left).toBeGreaterThan(first[0].left);
  expect(first[0].height).toBeGreaterThanOrEqual(44);
});

test('Borrow is now a side of Lend: the old address leads there and each tab has its link', async ({ page }) => {
  await page.goto('/app/borrow');
  await expect(page).toHaveURL(/\/app\/lend$/);
  await expect(page).toHaveTitle('Lend and Borrow USDC, NextBlock');
  await expect(page.locator('h1')).toHaveText('Lend');
  await expect(page.getByRole('tab')).toHaveText(['Lend', 'Borrow']);
  await expect(page.getByRole('tab', { name: 'Lend' })).toHaveAttribute('aria-selected', 'true');
  // The list comes from the factory on Base: one row for each market, with its figures.
  const row = page.getByRole('row').nth(1);
  await expect(row).toContainText('%');
  await expect(row.getByRole('button', { name: /^Lend in the market of/ })).toBeVisible();
  await page.goto('/app/lend?tab=borrow');
  await expect(page.getByRole('tab', { name: 'Borrow' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Borrow USDC' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Post collateral' }).first()).toBeVisible();
});

test('the Market sends its title and the vault names before any script runs', async ({ request }) => {
  const html = await (await request.get('/app')).text();
  expect(html).toContain('Reinsurance vaults</h1>');
  expect(html).toContain('"@type":"WebPage"');
});

test('in the phone menu of the app a second entry opens while another is open', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await page.goto('/app');
  await page.locator('.nb-header .nb-menu-toggle').tap();
  const entries = page.locator('.nb-header .nb-navgroup__button');
  await entries.nth(0).tap();
  await expect(entries.nth(0)).toHaveAttribute('aria-expanded', 'true');
  // The first closes and the second opens: the press must not land on a list that has moved.
  await entries.nth(1).tap();
  await expect(entries.nth(1)).toHaveAttribute('aria-expanded', 'true');
  await expect(entries.nth(0)).toHaveAttribute('aria-expanded', 'false');
  await context.close();
});

test('the e-mail sign-in page fits a phone and has its own title', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/auth');
  await expect(page).toHaveTitle('Sign In or Register | NextBlock');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test('a page reached by a link opens from its top', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const link = page.locator('main a.lk[href="/how-it-works"]');
  await link.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  await link.click();
  await expect(page).toHaveURL(/\/how-it-works$/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  // From the footer of one page to the top of the next, and from the application back to the site.
  await page.locator('footer a[href="/status"]').click();
  await expect(page).toHaveURL(/\/status$/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await page.goto('/app');
  await page.locator('footer a[href="/protocol"]').click();
  await expect(page).toHaveURL(/\/protocol$/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});

test('the home scrolls at one pace: no section holds the page still', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const run = page.locator('.run');
  const box = await run.boundingBox();
  expect(box?.height ?? 0).toBeLessThan(1200);
  expect(await page.locator('.run .hold').evaluate((el) => getComputedStyle(el).position)).not.toBe('sticky');
});

test('the wordmark stands alone in the header, and every page ends with the full footer', async ({ page }) => {
  for (const path of ['/', '/faq', '/app/contact', '/privacy', '/app', '/app/transparency', '/auth']) {
    await page.goto(path);
    await expect(page.locator('header').first().locator('img[alt="NextBlock"]').first()).toBeVisible();
    await expect(page.locator('header').first()).not.toContainText('Powered by Wavenure');
    const footer = page.locator('footer.nbf');
    await expect(footer).toHaveCount(1);
    await expect(footer).toContainText('Powered by Wavenure');
    await expect(footer.locator('a[href*="linkedin.com"]')).toBeVisible();
    await expect(footer.locator('a[href="mailto:antoncarlo@nextblock.finance"]')).toBeVisible();
  }
});

test('no title ends with a full stop', async ({ page }) => {
  for (const path of ['/', '/about', '/faq', '/how-it-works', '/liquidity-providers', '/reinsurers', '/syndicates', '/protocol', '/status', '/market', '/learn', '/blog']) {
    await page.goto(path);
    const titles = await page.locator('main :is(h1, h2, h3)').allInnerTexts();
    expect(titles.filter((t) => /[.:;]\s*$/.test(t))).toEqual([]);
  }
});

test('a field shows one contour when it is written in', async ({ page }) => {
  await page.goto('/app/contact');
  const field = page.locator('.form [name="company"]');
  await field.focus();
  expect(await field.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none');
  await page.goto('/app/apply');
  const first = page.locator('main input:not([type="checkbox"]):not([type="radio"])').first();
  await first.focus();
  expect(await first.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none');
});

test('the home does not fetch the pages behind its links until one is reached', async ({ page }) => {
  const fetched: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('_rsc=')) fetched.push(new URL(request.url()).pathname);
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/', { waitUntil: 'load' });
  await page.locator('footer.nbf').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  expect(fetched).toEqual([]);
  await page.locator('footer a[href="/status"]').hover();
  await expect.poll(() => fetched.includes('/status')).toBe(true);
  await page.locator('main a[href="/app"]').first().hover();
  await expect.poll(() => fetched.includes('/app')).toBe(true);
});
