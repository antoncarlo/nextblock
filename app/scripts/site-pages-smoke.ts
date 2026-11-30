/**
 * Smoke: the public pages of the site.
 * Runs under `node --experimental-strip-types` — no network, reads the sources.
 *
 * The menu must lead to pages of their own, each with the published documentation as its
 * body, an address search engines are told about, and no claim the documentation does not
 * make. If the documentation changes shape, this fails before the site ships empty pages.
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

// --- the documentation, as the site reads it ------------------------------------------
const docs = read('public/docs/index.html');
const articles = new Map<string, string>();
for (const m of docs.matchAll(/<article class="doc" id="p-[^"]+" data-path="([^"]+)"(?: hidden)?>([\s\S]*?)<\/article>/g)) {
  articles.set(m[1], m[2]);
}
check('the documentation splits into its pages', articles.size >= 40, `${articles.size} pages`);
check('every page has a title', [...articles.values()].every((html) => /<h1>[^<]+<\/h1>/.test(html)));
check('and names its group', [...articles.values()].every((html) => /<p class="eyebrow">[^<]+<\/p>/.test(html)));
const linked = [...articles.values()].flatMap((html) => [...html.matchAll(/href="#\/([^"]+)"/g)].map((m) => m[1]));
const dangling = [...new Set(linked)].filter((path) => !articles.has(path));
check('links between documentation pages all lead somewhere', dangling.length === 0, dangling.join(', '));

// --- the topics ------------------------------------------------------------------------
const topicsSource = read('src/lib/site/topics.ts');
const topics = [...topicsSource.matchAll(/href: '(\/[a-z-]+)',[\s\S]*?primary: '([^']+)',\s*related: \[([^\]]*)\]/g)].map((m) => ({
  href: m[1],
  primary: m[2],
  related: [...m[3].matchAll(/'([^']+)'/g)].map((r) => r[1]),
}));
check('there are six topic pages', topics.length === 6, `${topics.length}`);
for (const topic of topics) {
  check(`${topic.href} serves a documentation page that exists`, articles.has(topic.primary), topic.primary);
  const missing = topic.related.filter((r) => !articles.has(r));
  check(`${topic.href} offers pages that exist`, topic.related.length >= 3 && missing.length === 0, missing.join(', '));
  check(`${topic.href} has a route`, existsSync(at(`src/app${topic.href}/page.tsx`)) && read(`src/app${topic.href}/page.tsx`).includes(`'${topic.href}'`));
}
check('no two topics serve the same page', new Set(topics.map((t) => t.primary)).size === topics.length);

// --- the FAQ ---------------------------------------------------------------------------
const faq = articles.get('technical/faq') ?? '';
const questions = [...faq.matchAll(/<h4[^>]*>([^<]+)<\/h4>/g)].map((m) => m[1]);
check('the FAQ has its questions', questions.length >= 8, `${questions.length}`);
check('and says what NextBlock is, for the summary given to assistants', questions.some((q) => /^What is NextBlock/i.test(q)));
const faqPage = read('src/app/faq/page.tsx');
check('the FAQ page tells search engines it is one', faqPage.includes("'@type': 'FAQPage'") && faqPage.includes("'@type': 'Question'"));

// --- the menu leads to pages ---------------------------------------------------------------
const header = read('src/components/landing/Header.tsx');
const menu = [...(/const NAV_LINKS[\s\S]*?\];/.exec(header)?.[0] ?? '').matchAll(/href: "([^"]+)"/g)].map((m) => m[1]);
check('the menu has its entries', menu.length === 5, menu.join(' '));
check('none of them is a place on the home page', menu.every((href) => href.startsWith('/') && !href.includes('#')), menu.join(' '));
const routeOf = (href: string) => (href === '/docs' ? 'public/docs/index.html' : `src/app${href}/page.tsx`);
const dead = menu.filter((href) => !existsSync(at(routeOf(href))));
check('each one is a page that exists', dead.length === 0, dead.join(' '));
check('the logo leads home from every page', /<motion\.a\s+href="\/"/.test(header));
const footer = read('src/components/landing/Footer.tsx');
const footerLinks = [...footer.matchAll(/href: "(\/[^"#]*)"/g)].map((m) => m[1]);
const deadFooter = footerLinks.filter((href) => !existsSync(at(routeOf(href))));
check('the footer links to the topic pages, the FAQ and the index', ['/protocol', '/reinsurers', '/syndicates', '/liquidity-providers', '/faq', '/learn'].every((h) => footerLinks.includes(h)) && deadFooter.length === 0, deadFooter.join(' '));

// --- found by search engines and assistants --------------------------------------------------
const sitemap = read('src/app/sitemap.ts');
check('the sitemap lists the topics, the FAQ and every documentation page', sitemap.includes('TOPICS.map') && sitemap.includes('FAQ_HREF') && sitemap.includes('getLearnPages().map'));
const helper = read('src/lib/site/topic-page.tsx');
check('every page states its own address', helper.includes('alternates: { canonical: href }'));
check('a page served as a topic is not served twice', topicsSource.includes("TOPICS.find((t) => t.primary === docPath)?.href ??") && read('src/app/learn/[...slug]/page.tsx').includes('getLearnPages()'));
check('addresses outside the list do not exist', read('src/app/learn/[...slug]/page.tsx').includes('export const dynamicParams = false;'));
const layout = read('src/app/layout.tsx');
check('the site says who it is', layout.includes("'@type': 'Organization'") && layout.includes('metadataBase: new URL(SITE)') && layout.includes('info@nextblock.finance'));
check('there is a map for assistants', read('src/app/llms.txt/route.ts').includes("export const dynamic = 'force-static';"));
const shell = read('src/components/site/SitePage.tsx');
check('the pages are rendered on the server, with the text in the HTML', !shell.startsWith("'use client'") && !read('src/lib/site/topic-page.tsx').includes("'use client'"));
check('structured data cannot close its own tag', shell.includes(".replace(/</g, '\\\\u003c')"));

// --- nothing the documentation does not say ---------------------------------------------------
const descriptions = [...topicsSource.matchAll(/description:\s*\n?\s*'([^']+)'/g)].map((m) => m[1]).join(' ');
for (const word of ['audited', 'licensed', 'regulated', 'guaranteed', 'risk-free', 'qualified custody', 'real-time']) {
  check(`the page descriptions do not say "${word}"`, !new RegExp(`\\b${word}\\b`, 'i').test(descriptions));
}

console.log(failures === 0 ? '\nsite pages smoke: all checks passed' : `\nsite pages smoke: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
