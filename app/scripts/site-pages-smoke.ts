/**
 * Smoke: the public pages of the site.
 * Runs under `node --experimental-strip-types` — no network, reads the sources.
 *
 * The site is written as pages in content/site: one HTML body and one structured-data file
 * per page, listed in index.json. This checks that every page is whole, that every link and
 * image inside it leads somewhere, that the menu, the footer, the sitemap and the summary for
 * assistants agree with the list, and that the old addresses are sent on in one step.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${!cond && detail ? ` -> ${detail}` : ''}`);
  if (!cond) failures++;
}

const at = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const read = (path: string) => readFileSync(at(path), 'utf8').replace(/\r\n/g, '\n');

interface Entry {
  path: string;
  slug: string;
  title: string;
  description: string;
  canonical: string;
  h1: string;
  image: string;
}
const SITE = 'https://www.nextblock.finance';
const pages = JSON.parse(read('content/site/index.json')) as Entry[];
const paths = new Set(pages.map((p) => p.path));

// --- the list ---------------------------------------------------------------------------
check('the site has its pages', pages.length === 65, `${pages.length}`);
check('no address is listed twice', paths.size === pages.length);
check('every title is its own', new Set(pages.map((p) => p.title)).size === pages.length);
check('every description is its own', new Set(pages.map((p) => p.description)).size === pages.length);
const badCanonical = pages.filter((p) => p.canonical !== SITE + p.path).map((p) => p.path);
check('every page states its own address', badCanonical.length === 0, badCanonical.join(' '));

// --- each page ----------------------------------------------------------------------------
// Pages of the application and the legal pages are routes of their own.
const routes = new Set(['/app', '/app/lend', '/app/portfolio', '/app/apply', '/app/transparency', '/privacy', '/terms']);
const redirected = ['/app/borrow', '/docs', '/learn/introduction/status', '/learn/introduction/gettingstarted', '/learn/legal/terms', '/learn/legal/privacy'];
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const problems: Record<string, string[]> = { h1: [], title: [], links: [], images: [], alt: [], schema: [], preview: [], anchors: [], viaRedirect: [] };
for (const page of pages) {
  const html = read(`content/site/pages/${page.slug}.html`);
  const h1 = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)].map((m) => text(m[1]));
  // The contact page is built from a component, which prints the title of the list.
  if (page.path !== '/app/contact' && (h1.length !== 1 || h1[0] !== page.h1)) problems.h1.push(page.path);
  if (page.title.trim() === '' || page.h1.trim() === '') problems.title.push(page.path);
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  for (const m of html.matchAll(/<a\s[^>]*href="([^"]*)"/g)) {
    const href = m[1];
    if (/^(https?:|mailto:)/.test(href)) continue;
    if (href.startsWith('#')) {
      if (href.length > 1 && !ids.has(href.slice(1))) problems.anchors.push(`${page.path} ${href}`);
      continue;
    }
    const target = href.split('#')[0];
    if (redirected.includes(target)) problems.viaRedirect.push(`${page.path} ${href}`);
    else if (!paths.has(target) && !routes.has(target)) problems.links.push(`${page.path} ${href}`);
  }
  for (const m of html.matchAll(/<(?:img|source)\s[^>]*>/g)) {
    if (m[0].startsWith('<img') && !/\salt="/.test(m[0])) problems.alt.push(page.path);
    const sources = [/\ssrc="([^"]+)"/.exec(m[0])?.[1] ?? '', ...(/\ssrcset="([^"]+)"/.exec(m[0])?.[1] ?? '').split(',').map((s) => s.trim().split(' ')[0])].filter(Boolean);
    for (const src of sources) if (!existsSync(at(`public${src}`))) problems.images.push(`${page.path} ${src}`);
  }
  if (!existsSync(at(`public/site/og/${page.image}.jpg`))) problems.preview.push(page.path);
  try {
    const schema = JSON.parse(read(`content/site/pages/${page.slug}.schema.json`)) as { '@context'?: string };
    if (schema['@context'] !== 'https://schema.org') problems.schema.push(page.path);
  } catch {
    problems.schema.push(page.path);
  }
}
check('every page has one main title, the one in the list', problems.h1.length === 0, problems.h1.join(' '));
check('no page is missing its title', problems.title.length === 0, problems.title.join(' '));
check('every link between pages leads to a page', problems.links.length === 0, problems.links.join(' | '));
check('no link goes through an old address', problems.viaRedirect.length === 0, problems.viaRedirect.join(' | '));
check('every link to a section finds it', problems.anchors.length === 0, problems.anchors.join(' | '));
check('every picture is in the repository, at every size', problems.images.length === 0, problems.images.slice(0, 8).join(' | '));
check('every picture says whether it carries meaning', problems.alt.length === 0, problems.alt.join(' '));
check('every page has its preview picture', problems.preview.length === 0, problems.preview.join(' '));
check('every page has its structured data', problems.schema.length === 0, problems.schema.join(' '));

// --- the FAQ ---------------------------------------------------------------------------
const faqSchema = read('content/site/pages/faq.schema.json');
const questions = (faqSchema.match(/"@type":\s*"Question"/g) ?? []).length;
check('the FAQ tells search engines it is one', /"@type":\s*"FAQPage"/.test(faqSchema) && questions >= 8, `${questions} questions`);
const homeSchema = read('content/site/pages/home.schema.json');
check('the home page says who NextBlock is', /"@type":\s*"Organization"/.test(homeSchema) && /"@type":\s*"WebSite"/.test(homeSchema));

// --- the menu and the footer lead to pages ------------------------------------------------
const nav = read('src/lib/site/nav.ts');
const navLinks = [...nav.matchAll(/href: '([^']+)'/g)].map((m) => m[1]).filter((href) => href.startsWith('/'));
const deadNav = [...new Set(navLinks)].filter((href) => !paths.has(href.split(/[?#]/)[0]) && !routes.has(href.split(/[?#]/)[0]));
check('the menu and the footer have their entries', navLinks.length >= 30, `${navLinks.length}`);
check('each one is a page that exists', deadNav.length === 0, deadNav.join(' '));
const header = read('src/components/site/SiteHeader.tsx');
check('the menu opens with the keyboard and closes with Escape', header.includes('aria-expanded') && header.includes("'Escape'"));

// --- found by search engines and assistants --------------------------------------------------
const sitemap = read('src/app/sitemap.ts');
check('the sitemap lists every page of the site and the legal pages', sitemap.includes('SITE_PAGES') && sitemap.includes('/privacy') && sitemap.includes('/terms'));
const route = read('src/app/[[...slug]]/page.tsx');
check('the pages are rendered on the server, with the text in the HTML', !route.startsWith("'use client'") && !read('src/components/site/SiteShell.tsx').startsWith("'use client'"));
check('addresses outside the list do not exist', route.includes('export const dynamicParams = false;'));
check('structured data cannot close its own tag', route.includes('u003c'));
check('a title is published as written, with nothing added', read('src/lib/site/pages.ts').includes('title: { absolute:'));
const llms = read('public/llms.txt');
const llmsLinks = [...llms.matchAll(/https:\/\/www\.nextblock\.finance(\/[^\s)]*)?/g)].map((m) => m[1] ?? '/');
const deadLlms = [...new Set(llmsLinks)].filter((href) => !paths.has(href) && !routes.has(href));
check('there is a map for assistants, and its links exist', llmsLinks.length >= 40 && deadLlms.length === 0, deadLlms.join(' '));
const config = read('next.config.ts');
const missingRedirect = redirected.filter((source) => !config.includes(`source: '${source}'`));
check('the old addresses are sent on, for good, in one step', missingRedirect.length === 0 && (config.match(/permanent: true/g) ?? []).length >= redirected.length, missingRedirect.join(' '));
check('no old address is still a page', redirected.every((source) => !paths.has(source)));

// --- nothing the pages do not support -----------------------------------------------------------
const descriptions = pages.map((p) => `${p.title} ${p.description}`).join(' ');
for (const word of ['licensed', 'regulated', 'guaranteed', 'risk-free', 'qualified custody', 'real-time']) {
  check(`the titles and descriptions do not say "${word}"`, !new RegExp('\\b' + word + '\\b', 'i').test(descriptions));
}

console.log(failures === 0 ? '\nsite pages smoke: all checks passed' : `\nsite pages smoke: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
