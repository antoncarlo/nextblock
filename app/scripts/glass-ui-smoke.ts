/**
 * Smoke: the site's glass surfaces and buttons.
 * Runs under `node --experimental-strip-types` — no network, reads the sources.
 *
 * One material for cards and buttons, defined once, on every page of the site. Surfaces are
 * a single even tint: the colour comes from the light behind the page, and a white
 * reflection follows the mouse. It must stay readable where blur is not supported or
 * transparency is turned off, and text on it must have enough contrast.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${!cond && detail ? ` -> ${detail}` : ''}`);
  if (!cond) failures++;
}

const srcDir = fileURLToPath(new URL('../src/', import.meta.url));
const source = (path: string) => readFileSync(join(srcDir, path), 'utf8').replace(/\r\n/g, '\n');
const css = source('app/globals.css');

/** The body of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const at = css.indexOf(`\n  ${selector} {`);
  return at === -1 ? '' : css.slice(at, css.indexOf('\n  }', at));
}

// --- the material ----------------------------------------------------------------
const SURFACES = ['.glass', '.glass-tile', '.glass-note', '.glass-panel', '.glass-nav', '.glass-chip', '.glass-pill', '.glass-dark'];
const BUTTONS = ['.glass-btn', '.glass-btn-primary', '.glass-btn-secondary', '.glass-btn-danger', '.glass-btn-success', '.glass-btn-solid', '.glass-btn-clear'];
for (const name of [...SURFACES, ...BUTTONS]) {
  check(`${name} is defined once for the whole site`, rule(name) !== '');
}

// The blur lives on a layer under the content. On the surface itself Chromium painted the
// page over fields and animated buttons, and nested glass could not blur.
const blurLayer = /\.glass::before,[\s\S]{0,200}?\.card-institutional::before \{[^}]*-webkit-backdrop-filter: var\(--glass-blur\);\s*backdrop-filter: var\(--glass-blur\);/.test(css);
check('surfaces blur what is behind them, Safari included, on a layer of their own', blurLayer);
for (const name of ['.glass', '.glass-panel', '.glass-nav', '.glass-dark', '.glass-btn-secondary']) {
  check(`${name} does not blur itself`, !/backdrop-filter/.test(rule(name)));
}
check('the cards with the older class name are of the same material', /var\(--glass-fill\)/.test(/\n  \.card-institutional \{[\s\S]*?\n  \}/.exec(css)?.[0] ?? ''));

check('where blur is not supported they turn nearly solid', /@supports not \(\(backdrop-filter: blur\(1px\)\)/.test(css));
check('and solid when transparency is reduced', /@media \(prefers-reduced-transparency: reduce\) \{[\s\S]*?backdrop-filter: none/.test(css));
check('nothing moves when motion is reduced', /@media \(prefers-reduced-motion: reduce\)/.test(css));
check('buttons show where the keyboard is', /\.glass-btn:focus-visible \{[^}]*outline: 2px solid/.test(css));
check('buttons are big enough for a finger', /min-height: 44px/.test(rule('.glass-btn')));

// --- even fills: no colour fade inside a surface ---------------------------------------
check('the fill of a card is one even tint', /--glass-fill: rgba\([^)]*\);/.test(css));
for (const name of [...SURFACES.filter((s) => s !== '.glass' && s !== '.glass-dark'), ...BUTTONS]) {
  check(`${name} has no colour fade in its fill`, !/gradient\(/.test(rule(name)));
}
// On a card the only gradient allowed is the white reflection that follows the mouse.
for (const name of ['.glass', '.glass-dark']) {
  const fades = rule(name).match(/gradient\(/g) ?? [];
  check(
    `${name}: the only light on it is the white reflection`,
    fades.length === 1 && /radial-gradient\([^;]*var\(--glass-x[^;]*rgb\(255 255 255 \/ calc\(var\(--glass-light\)/.test(rule(name)),
    `${fades.length} gradients`,
  );
}
check('the colour comes from spots of light behind the page', /\.app-backdrop::before \{[^}]*radial-gradient[^}]*radial-gradient/.test(css));

// --- the reflection that follows the mouse ----------------------------------------------
check('the reflection is off at rest', /@property --glass-light \{[^}]*initial-value: 0;/.test(css));
const reflection = /\n@media \(hover: hover\) and \(pointer: fine\) and \(prefers-reduced-motion: no-preference\) \{\n  \.glass:hover:not\(:has\(\.glass:hover\)\),[\s\S]*?--glass-light: 1;/.exec(css);
check('it lights up under a mouse only, and not when motion is reduced', reflection !== null);
check(
  'its rule sits outside the layers, so every glass card gets it',
  reflection !== null && css.indexOf('@layer components {') < (reflection?.index ?? 0) && !/^  @media \(hover: hover\)/m.test(css),
);
const glassLight = source('components/shared/GlassLight.tsx');
check('the pointer position is written on the card under it', glassLight.includes("'--glass-x'") && glassLight.includes("'--glass-y'") && glassLight.includes(".closest<HTMLElement>('.glass, .card-institutional, .glass-dark')"));
check('it stands down on touch screens and with reduced motion', glassLight.includes('(hover: hover) and (pointer: fine)') && glassLight.includes('(prefers-reduced-motion: reduce)'));
check('and it is mounted once for the whole site', source('app/layout.tsx').includes('<GlassLight />'));

// --- the icon square is for icons -----------------------------------------------------
// .glass-chip is a 44px rounded square an icon sits in; a word put in it is squeezed into
// the square. Text labels (a status, a data origin) use the capsule, .glass-pill.
{
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? walk(p) : p.endsWith('.tsx') ? [p] : [];
    });
  const squeezed: string[] = [];
  for (const file of walk(srcDir)) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/className=(?:"|\{`)[^"`]*\bglass-chip\b[^"`]*(?:"|`\})[^>]*>\s*(\S)/g)) {
      if (m[1] !== '<') squeezed.push(`${relative(srcDir, file)}:${text.slice(0, m.index).split('\n').length}`);
    }
  }
  check('no text label is squeezed into the icon square', squeezed.length === 0, squeezed.join(', '));
}

// --- the market filters show where the keyboard is ---------------------------------------
{
  const controls = source('components/market/MarketControls.tsx');
  const material = source('app/nb.css');
  check(
    'the market search keeps a visible focus',
    !/(?<![\w:-])outline-none/.test(controls) && controls.includes('nb-control--search') && /\.nb-control--search:focus-within\s*\{[^}]*outline: 2px solid/.test(material),
  );
}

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
for (const fill of ['tint', 'tint-hover', 'danger', 'success']) {
  const colour = token(fill);
  check(`white on a ${fill} button reads: 4.5:1 or more`, colour !== '' && contrast('#FFFFFF', colour) >= 4.5, colour);
}
const ground = token('backdrop-base');
for (const ink of ['ink', 'ink-soft', 'text-muted', 'text-label']) {
  const colour = token(ink);
  // The surfaces are at least as light as the page behind them.
  check(`${ink} on the page behind the glass reads: 4.5:1 or more`, colour !== '' && ground !== '' && contrast(colour, ground) >= 4.5, colour);
}

// --- on every page ---------------------------------------------------------------------
const WITH_BACKDROP = {
  'the home page': 'app/page.tsx',
  'the legal pages': 'components/legal/LegalPage.tsx',
  'the blog': 'components/blog/BlogShell.tsx',
  'the error page': 'app/error.tsx',
  'the internal analytics': 'app/admin/analytics/page.tsx',
} as const;
for (const [where, path] of Object.entries(WITH_BACKDROP)) {
  check(`${where} has the light behind the glass`, source(path).includes('app-backdrop'));
}
// The e-mail sign-in pages belong to the application: its header and its card, no glass.
check('the sign-in pages are wrapped in the application design', source('app/auth/layout.tsx').includes('nb-app') && source('app/auth/layout.tsx').includes('nb-header'));
for (const [where, path] of Object.entries({ 'the sign-in page': 'app/auth/page.tsx', 'the sign-in return page': 'app/auth/callback/page.tsx' })) {
  check(`${where} is a card of the application, with no older surface class`, source(path).includes('nb-card') && !/app-backdrop|card-institutional|glass/.test(source(path)));
}
const docs = readFileSync(fileURLToPath(new URL('../public/docs/index.html', import.meta.url)), 'utf8');
check('the documentation has the same glass, in light and dark', /--g-fill:rgba\(255,255,255,\.\d+\);/.test(docs) && /\.card,\.pg,\.tbl,\.tabs,\.hint\{background:var\(--g-fill\)/.test(docs));
check('the critical error screen carries its own glass, without the stylesheet', /borderRadius: 22/.test(source('app/global-error.tsx')) && !source('app/global-error.tsx').includes('className='));

const files: string[] = [];
(function walk(dir: string) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (name.endsWith('.tsx')) files.push(path);
  }
})(srcDir);
const offenders = (test: RegExp) =>
  files
    .filter((f) => !f.replace(/\\/g, '/').includes('/components/landing/ui/') && test.test(readFileSync(f, 'utf8')))
    .map((f) => relative(srcDir, f).replace(/\\/g, '/'));
const yellow = offenders(/bg-(amber|yellow)-(50|100)\b|#FFFBEB|#FEF3C7/);
check('no yellow fill anywhere', yellow.length === 0, yellow.join(', '));
const violet = offenders(/bg-violet-(500|600|700)\b/);
check('no violet button or switch: the brand colour is navy', violet.length === 0, violet.join(', '));
const arrows = offenders(/→\s*<\/(Link|button|a)>/);
check('no arrow stuck to a link or button label', arrows.length === 0, arrows.join(', '));
const oldTokens = offenders(/--tint-(top|bottom)|--glass-sheen/);
check('nothing still asks for a colour the material no longer has', oldTokens.length === 0 && !/var\(--(tint-top|tint-bottom|glass-sheen|glass-rim)\)/.test(css), oldTokens.join(', '));

// --- the verification step looks like part of the product -------------------------------
const surfaces = {
  'the reminder under the header': 'components/kyb/VerificationReminder.tsx',
  'the notification bell': 'components/notifications/NotificationBell.tsx',
} as const;
for (const [where, path] of Object.entries(surfaces)) {
  check(`${where} is glass`, /\bglass(-panel|-btn|-pill|-chip)?\b/.test(source(path)));
}
const applyPage = source('app/app/apply/page.tsx');
// Get access is drawn with the new design system: no surface of the older look is left on it.
check('Get access uses no older surface class', !/className="[^"]*\bglass\b/.test(applyPage) && !applyPage.includes('card-institutional'));
check('the three roles are one choice', applyPage.includes('data-track-section="apply_role_cards"') && applyPage.includes('className="nb-option"'));
check('the form button is the primary button', /type="submit" className="nb-btn nb-btn--primary"/.test(applyPage));
// The two verification pieces live on Get access and follow it.
for (const [label, path] of [
  ['the step before sending', 'components/kyb/VerificationBeforeSubmit.tsx'],
  ['the verification button', 'components/kyb/IdentityVerificationAction.tsx'],
] as const) {
  const text = source(path);
  check(label + ' is drawn with the new design system', text.includes('nb-verify') && !/\bglass(-[a-z]+)?\b/.test(text.replace(/\/\*[\s\S]*?\*\//g, '')));
}

// --- and the frame around the pages ------------------------------------------------------
const header = source('components/shared/Header.tsx');
// The application has its own flat material (app/src/app/nb.css, checked by nb-ui-smoke.ts).
check('the application header is the navy one, with no blur', header.includes('nb-header') && !/backdropFilter|glass-header/.test(header));
check('the application wraps its pages in the new material', source('app/app/layout.tsx').includes('nb-app') && !source('app/app/layout.tsx').includes('app-backdrop'));
const landingHeader = source('components/landing/Header.tsx');
check('the home page menu and its buttons are glass too', landingHeader.includes('glass-nav') && landingHeader.includes('glass-btn glass-btn-primary') && !landingHeader.includes('onMouseEnter'));
const providers = source('components/shared/Providers.tsx');
check('the wallet button and window follow the same shapes', /borderRadius: 'large'/.test(providers) && /connectButton: '999px'/.test(providers));

console.log(failures === 0 ? '\nglass ui smoke: all checks passed' : `\nglass ui smoke: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
