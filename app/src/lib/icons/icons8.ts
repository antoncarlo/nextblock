/**
 * The site's icons: one Icons8 style (iOS Outlined, `ios7`), by what each one means here.
 * The ids are recorded in app/icons8.json, which keeps later additions in the same style.
 *
 * The artwork is not in this repository: Icons8's licence does not allow publishing it as
 * downloadable files. The site's own server fetches each icon and serves it
 * (next/image), so visitors do not contact Icons8. The free licence also requires a
 * visible link to Icons8 wherever the icons are used (ICON_CREDIT, IconsCredit).
 *
 * Pure: also read by app/scripts/icons-smoke.ts.
 */

export const ICONS = {
  reinsurer: 'Vull6bP79jrQ',
  syndicate: '123803',
  liquidityProvider: '59049',
  premium: '484',
  onChain: '86079',
  custody: '7156',
  compliance: '2606',
  settlement: '61743',
  notification: '11642',
  externalLink: '742',
  wallet: '209',
  mail: '53388',
  linkedin: '447',
  x: '6Fsj3rv2DCmG',
} as const;

export type IconName = keyof typeof ICONS;

export const ICON_CREDIT = { href: 'https://icons8.com', label: 'Icons by Icons8' } as const;

/** The pixels fetched: enough to stay sharp at twice the largest size used. */
const SOURCE_PIXELS = 100;

/** `color` is six hexadecimal digits without "#". */
export function iconUrl(name: IconName, color: string): string {
  if (!/^[0-9A-Fa-f]{6}$/.test(color)) throw new Error('an icon colour is six hexadecimal digits');
  return `https://img.icons8.com/?id=${ICONS[name]}&format=png&size=${SOURCE_PIXELS}&color=${color}`;
}
