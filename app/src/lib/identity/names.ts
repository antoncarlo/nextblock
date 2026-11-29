/** Pure, with no server imports: the review screen uses it too. */

const nameKey = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Is the registry's company the one that applied? Case, accents and punctuation are
 * ignored and nothing else: "Ltd" against "Limited" is left for a person to judge.
 */
export function sameCompanyName(declared: string, registry: string | null): boolean {
  const a = nameKey(declared);
  return a.length > 0 && registry !== null && nameKey(registry) === a;
}
