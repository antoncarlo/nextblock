import { getDocGroups, getFaq } from '@/lib/site/docs-content';
import { addressOf, FAQ_HREF, SITE_URL, TOPICS } from '@/lib/site/topics';

/**
 * /llms.txt: a plain map of the site for AI assistants, in the llmstxt.org layout.
 * Built from the same published pages as the site, so it cannot drift from them.
 */
export const dynamic = 'force-static';

export function GET() {
  const faq = getFaq();
  const whatIs = faq.find((f) => /^what is nextblock/i.test(f.question))?.answer ?? '';
  const lines = [
    '# NextBlock',
    '',
    `> ${whatIs}`,
    '',
    '## Main pages',
    ...TOPICS.map((t) => `- [${t.title}](${SITE_URL}${t.href}): ${t.description}`),
    `- [Frequently asked questions](${SITE_URL}${FAQ_HREF}): ${faq.length} questions with plain answers.`,
    `- [Insights](${SITE_URL}/blog): market notes on reinsurance and insurance-linked securities.`,
    '',
    ...getDocGroups().flatMap(({ group, pages }) => [
      `## ${group}`,
      ...pages.map((p) => `- [${p.title}](${SITE_URL}${addressOf(p.path)}): ${p.summary}`),
      '',
    ]),
  ];
  return new Response(lines.join('\n'), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
