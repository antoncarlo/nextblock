/**
 * Smoke: the site's glass surfaces and buttons.
 * Runs under `node --experimental-strip-types` — no network, reads the sources.
 *
 * One material for cards and buttons, defined once. It must stay readable where blur is
 * not supported or transparency is turned off, and text on it must have enough contrast.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${!cond && detail ? ` -> ${detail}` : ''}`);
  if (!cond) failures++;
}

const source = (path: string) => readFileSync(fileURLToPath(new URL(`../src/${path}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const css = source('app/globals.css');

/** The body of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const at = css.indexOf(`\n  ${selector} {`);
  return at === -1 ? '' : css.slice(at, css.indexOf('\n  }', at));
}

// --- the material ----------------------------------------------------------------
for (const name of ['.glass', '.glass-panel', '.glass-chip', '.glass-pill', '.glass-btn', '.glass-btn-primary', '.glass-btn-secondary']) {
  check(`${name} is defined once for the whole site`, rule(name) !== '');
}
check(
  'surfaces blur what is behind them, Safari included',
  /-webkit-backdrop-filter: var\(--glass-blur\)/.test(rule('.glass')) && /[^-]backdrop-filter: var\(--glass-blur\)/.test(rule('.glass')),
);
check('where blur is not supported they turn nearly solid', /@supports not \(\(backdrop-filter: blur\(1px\)\)/.test(css));
check('and solid when transparency is reduced', /@media \(prefers-reduced-transparency: reduce\)/.test(css));
check('pressing does not move anything when motion is reduced', /@media \(prefers-reduced-motion: reduce\)/.test(css));
check('buttons show where the keyboard is', /\.glass-btn:focus-visible \{[^}]*outline: 2px solid/.test(css));
check('buttons are big enough for a finger', /min-height: 44px/.test(rule('.glass-btn')));
check('the cards used across the site are of the same material', /backdrop-filter: var\(--glass-blur\)/.test(rule('.card-institutional')));

// --- readable -----------------------------------------------------------------------
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}
const contrast = (a: string, b: string) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};
const token = (name: string) => new RegExp(`--${name}: (#[0-9A-Fa-f]{6});`).exec(css)?.[1] ?? '';
for (const stop of ['tint-top', 'tint-bottom', 'tint-hover-top', 'tint-hover-bottom']) {
  const colour = token(stop);
  check(`white on the primary button (${stop}) reads: 4.5:1 or more`, colour !== '' && contrast('#FFFFFF', colour) >= 4.5, colour);
}
for (const ink of ['ink', 'ink-soft']) {
  const colour = token(ink);
  // The surfaces are at least as light as the page behind them.
  check(`${ink} on the page behind the glass reads: 4.5:1 or more`, colour !== '' && contrast(colour, token('backdrop-base') || '#000000') >= 4.5, colour);
}

// --- the verification step looks like part of the product -------------------------------
const surfaces = {
  'the reminder under the header': 'components/kyb/VerificationReminder.tsx',
  'the step before sending': 'components/kyb/VerificationBeforeSubmit.tsx',
  'the verification button': 'components/kyb/IdentityVerificationAction.tsx',
  'the notification bell': 'components/notifications/NotificationBell.tsx',
} as const;
for (const [where, path] of Object.entries(surfaces)) {
  const text = source(path);
  check(`${where} is glass`, /\bglass(-panel|-btn|-pill|-chip)?\b/.test(text));
  check(`${where} has no yellow fill`, !/bg-amber-(50|100)|#FFFBEB|text-amber-900|#FCD34D/.test(text));
  check(`${where} has no arrow stuck to a label`, !/\} →|→\s*<\/(Link|button|span)>/.test(text));
}
const applyPage = source('app/app/apply/page.tsx');
const tracker = applyPage.slice(applyPage.indexOf('Existing applications for the connected wallet'), applyPage.indexOf('{/* Hero */}'));
check('the applications box is glass', /className="[^"]*\bglass\b/.test(tracker));
check('with no yellow fill', !/bg-amber-(50|100)|text-amber-900/.test(applyPage));
check('and no developer label', !tracker.includes('source="backend"'));
check('the three role cards are glass', (applyPage.match(/className="glass glass-hover flex flex-col items-stretch justify-start"/g) ?? []).length === 3);
check('the form buttons are the glass button', (applyPage.match(/type="submit"[\s\S]{0,200}?className="glass-btn glass-btn-primary/g) ?? []).length === 3);

// --- and the frame around the pages ------------------------------------------------------
check('there is soft light behind the glass', source('app/app/layout.tsx').includes('app-backdrop'));
const header = source('components/shared/Header.tsx');
check('the header does not blur itself, so the menus that open from it can blur the page', header.includes('glass-header') && !/<header[sS]{0,300}?backdropFilter/.test(header));
check('the menu is glass', /<nav[\s\S]{0,400}?glass-nav/.test(source('components/shared/Header.tsx')));
const providers = source('components/shared/Providers.tsx');
check('the wallet button and window follow the same shapes', /borderRadius: 'large'/.test(providers) && /connectButton: '999px'/.test(providers));

console.log(failures === 0 ? '\nglass ui smoke: all checks passed' : `\nglass ui smoke: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
