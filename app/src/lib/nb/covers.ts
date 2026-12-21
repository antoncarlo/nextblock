/**
 * The cover of a vault card, chosen by its main line of business: the first entry of
 * "Main lines". One row per line, so a new line is one more row. A line with no row has no
 * picture: the card shows a plain lavender band, and no cover is made up for it.
 */
export interface Cover {
  src: string;
  /** CSS object-position */
  position: string;
}

const COVERS: ReadonlyArray<{ match: readonly string[]; cover: Cover }> = [
  { match: ['aviation', 'flight'], cover: { src: '/nb/covers/aviation.webp', position: 'center 30%' } },
  { match: ['surety'], cover: { src: '/nb/covers/surety.webp', position: 'center' } },
  { match: ['marine'], cover: { src: '/nb/covers/marine.webp', position: 'center 62%' } },
  // Catastrophe comes before property: a property catastrophe book is a catastrophe book.
  { match: ['catastroph', 'property cat', 'nat cat'], cover: { src: '/nb/covers/catastrophe.webp', position: 'center 55%' } },
  { match: ['casualty', 'liability'], cover: { src: '/nb/covers/casualty.webp', position: 'center 42%' } },
  { match: ['agricultur', 'crop'], cover: { src: '/nb/covers/agriculture.webp', position: 'center 40%' } },
  { match: ['d&o', 'directors'], cover: { src: '/nb/covers/directors-officers.webp', position: 'center' } },
  { match: ['cyber'], cover: { src: '/nb/covers/cyber.webp', position: 'right center' } },
  { match: ['property'], cover: { src: '/nb/covers/property.webp', position: 'center' } },
];

export function coverForLine(line: string | null | undefined): Cover | null {
  const key = (line ?? '').trim().toLowerCase();
  if (!key) return null;
  return COVERS.find((row) => row.match.some((word) => key.includes(word)))?.cover ?? null;
}
