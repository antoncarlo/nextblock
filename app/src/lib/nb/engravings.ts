/**
 * The engraving behind each page header: which file, how visible, and how much of the part
 * that does not fit is hidden above (0 shows the top of the picture, 1 its bottom).
 * The ship is the default for every page that is not listed.
 */
export interface Engraving {
  src: string;
  opacity: number;
  shift: number;
  ratio: string;
}

const SHIP: Engraving = { src: '/nb/heroes/ship.webp', opacity: 0.2, shift: 0.42, ratio: '16 / 9' };

const ENGRAVINGS = {
  ship: SHIP,
  aviation: { src: '/nb/heroes/vault-aviation.webp', opacity: 0.26, shift: 0.12, ratio: '4 / 3' },
  cyber: { src: '/nb/heroes/vault-cyber.webp', opacity: 0.26, shift: 0.55, ratio: '4 / 3' },
  portfolio: { src: '/nb/heroes/portfolio.webp', opacity: 0.26, shift: 0.35, ratio: '4 / 3' },
  transparency: { src: '/nb/heroes/transparency.webp', opacity: 0.26, shift: 0.12, ratio: '4 / 3' },
  syndicate: { src: '/nb/heroes/syndicate.webp', opacity: 0.3, shift: 0.62, ratio: '4 / 3' },
  reinsurer: { src: '/nb/heroes/reinsurer.webp', opacity: 0.3, shift: 0.38, ratio: '4 / 3' },
} as const satisfies Record<string, Engraving>;

export type EngravingName = keyof typeof ENGRAVINGS;

export function engraving(name: EngravingName = 'ship'): Engraving {
  return ENGRAVINGS[name] ?? SHIP;
}

/** The engraving of a vault or portfolio page, from its main line of business. */
export function engravingForLine(line: string | undefined | null): EngravingName {
  const key = (line ?? '').toLowerCase();
  if (key.includes('aviation') || key.includes('flight')) return 'aviation';
  if (key.includes('cyber')) return 'cyber';
  return 'ship';
}
