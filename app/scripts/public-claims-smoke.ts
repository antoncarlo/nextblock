/**
 * Smoke: what the site and the repository say about NextBlock must be true today.
 * Runs under `node --experimental-strip-types` — pure, reads repository files only.
 *
 * Plans are written as plans. A company, a registration, a banking relationship or the
 * terms agreed with a supplier appear only when the owner decides to publish them: change
 * the rule here in the same commit.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

let failures = 0;
function check(name: string, found: string[]): void {
  console.log(`${found.length === 0 ? 'PASS' : 'FAIL'} ${name}${found.length ? ` -> ${found.join(', ')}` : ''}`);
  if (found.length > 0) failures++;
}

const root = fileURLToPath(new URL('../../', import.meta.url));

function walk(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** Addresses on a page can be written as character references: read them as a visitor does. */
const decode = (text: string) =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)));

const published = [
  // The written pages of the public site, and the summary given to assistants.
  ...walk(join(root, 'app/content/site')).filter((path) => /\.(html|json)$/.test(path)),
  join(root, 'app/public/llms.txt'),
  join(root, 'README.md'),
  join(root, 'contracts/README.md'),
  ...walk(join(root, 'app/src')).filter((path) => /\.(ts|tsx)$/.test(path)),
  // The e-mails the site sends are published too.
  ...walk(join(root, 'supabase/functions')).filter((path) => path.endsWith('.ts')),
].map((path) => ({ name: relative(root, path).replaceAll('\\', '/'), text: decode(readFileSync(path, 'utf8')) }));

const filesMatching = (pattern: RegExp) => published.filter((file) => pattern.test(file.text)).map((file) => file.name);

check('no address that no longer receives mail', filesMatching(/financier\.com/i));
check('no company is named', filesMatching(/NextBlock\s+(Group|Ltd\b|Limited\b)/i));
check('no claim that a company is incorporated', filesMatching(/is a company incorporated/i));
check('no registration presented as under way', filesMatching(/preparing (its )?registration|registration[^.<]{0,80}in preparation/i));
check('no operation presented as already regulated', filesMatching(/(?<!will )\boperates under the Digital Assets/i));
check('no banking partner is named', filesMatching(/Equity Bank|NextBlock['’]s banking partner|the banking partner/i));
check('terms agreed with suppliers are not published', filesMatching(/under (a )?licen[cs]e\b|licen[cs]e agreement that covers/i));

const documentation = published.filter((file) => file.name.startsWith('app/content/site/')).map((file) => file.text).join('\n');
check('the plan to operate in The Bahamas is stated as a plan', /are planned under the Digital Assets and Registered Exchanges Act of The Bahamas/.test(documentation) ? [] : ['missing']);
check('and says that nothing has been granted', /holds no registration/i.test(documentation) ? [] : ['missing']);

console.log(failures === 0 ? '\npublic claims smoke: all checks passed' : `\npublic claims smoke: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
