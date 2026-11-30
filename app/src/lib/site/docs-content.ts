import fs from 'node:fs';
import path from 'node:path';

/**
 * The published documentation, read off disk at build time and split into its pages.
 *
 * public/docs/index.html holds every documentation page in one file, shown one at a time by
 * a script and addressed by a `#/path` fragment. A search engine or an assistant sees one
 * address for all of it. This module turns each page into data, so the site can serve it at
 * an address of its own (see app/learn and the topic pages). Nothing is rewritten: the words
 * served are the words already published.
 */

export interface DocPage {
  /** Path inside the documentation, e.g. `vaults/introduction`. */
  path: string;
  /** The group it belongs to, as printed above its title. */
  group: string;
  title: string;
  /** One or two plain sentences that say what the page is about. */
  summary: string;
  /** The body, without the group label, the title and the previous/next links. */
  html: string;
}

export interface FaqEntry {
  question: string;
  /** Plain text. */
  answer: string;
  /** The same answer, with its markup. */
  html: string;
}

const DOCS_FILE = path.join(process.cwd(), 'public', 'docs', 'index.html');
const FAQ_PATH = 'technical/faq';

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&nbsp;': ' ',
};

/** Tags out, entities decoded, whitespace collapsed. */
export function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
}

/** The first sentences of a text, kept under `max` characters, never cut inside a word. */
export function firstSentences(text: string, max = 300): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '));
  return end > 80 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}…`;
}

function parse(): DocPage[] {
  const file = fs.readFileSync(DOCS_FILE, 'utf8');
  const pages: DocPage[] = [];
  for (const match of file.matchAll(/<article class="doc" id="p-[^"]+" data-path="([^"]+)"(?: hidden)?>([\s\S]*?)<\/article>/g)) {
    const [, docPath, raw] = match;
    const group = plainText(/<p class="eyebrow">([\s\S]*?)<\/p>/.exec(raw)?.[1] ?? '');
    const title = plainText(/<h1>([\s\S]*?)<\/h1>/.exec(raw)?.[1] ?? '');
    const lead = /<p class="lead">([\s\S]*?)<\/p>/.exec(raw)?.[1];
    const firstParagraph = /<p>([\s\S]*?)<\/p>/.exec(raw)?.[1] ?? '';
    const html = raw
      .replace(/<p class="eyebrow">[\s\S]*?<\/p>/, '')
      .replace(/<h1>[\s\S]*?<\/h1>/, '')
      .replace(/<nav class="pager"[\s\S]*?<\/nav>/, '')
      // a tab had its title on a button drawn by the documentation's script: print it
      .replace(/<section class="tab" data-title="([^"]*)">/g, '<section class="tab"><h4>$1</h4>')
      .trim();
    pages.push({ path: docPath, group, title, summary: firstSentences(plainText(lead ?? firstParagraph)), html });
  }
  return pages;
}

let cache: DocPage[] | undefined;

export function getDocPages(): DocPage[] {
  cache ??= parse();
  return cache;
}

export function getDocPage(docPath: string): DocPage | undefined {
  return getDocPages().find((p) => p.path === docPath);
}

/** Pages in the order of the documentation, gathered under their group. */
export function getDocGroups(): { group: string; pages: DocPage[] }[] {
  const groups: { group: string; pages: DocPage[] }[] = [];
  for (const page of getDocPages()) {
    const last = groups[groups.length - 1];
    if (last && last.group === page.group) last.pages.push(page);
    else groups.push({ group: page.group, pages: [page] });
  }
  return groups;
}

/** The questions and answers of the published FAQ, in order. */
export function getFaq(): FaqEntry[] {
  const page = getDocPage(FAQ_PATH);
  if (!page) return [];
  const entries: FaqEntry[] = [];
  const parts = page.html.split(/<h4[^>]*>/).slice(1);
  for (const part of parts) {
    const close = part.indexOf('</h4>');
    if (close === -1) continue;
    const html = part.slice(close + 5).trim();
    entries.push({ question: plainText(part.slice(0, close)), answer: plainText(html), html });
  }
  return entries;
}

/**
 * Points the links between documentation pages at their addresses on the site.
 * `addressOf` says where a documentation path lives.
 */
export function withSiteLinks(html: string, addressOf: (docPath: string) => string): string {
  return html.replace(/href="#\/([^"]+)"/g, (_m, docPath: string) => `href="${addressOf(docPath)}"`);
}
