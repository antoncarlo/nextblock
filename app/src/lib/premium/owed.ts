/**
 * What a cedant still owes on a portfolio, and what follows from it.
 *
 * The numbers shown come from the contracts (`PremiumDistributor.premiumOwed`,
 * `isUnsettled`, `claimOffset`, `previewDays`). The functions here only read
 * those answers and say them in words; where one recomputes a figure it is to
 * check the page against the contract in the smoke script, not to replace it.
 *
 * A deployment made before these rules has none of the views: every read fails,
 * and the page then says nothing rather than a zero that would look like "paid".
 *
 * Author: Anton Carlo Santoro
 */

/** Mirror of PortfolioRegistry.PortfolioStatus (the values the premium route cares about). */
const APPROVED = 2;
const ACTIVE = 3;
const EXPIRED = 5;

/** What the distributor says of a portfolio's premium. */
export interface PremiumStanding {
  /** Ceded premium not yet received, whoever paid and however. */
  owed: bigint;
  /** The cover has ended and premium is still owed. */
  unsettled: boolean;
  /** Part of the LP quota set aside for who held the shares on days already covered. */
  setAside: bigint;
  /** Premium that was taken out of claims instead of being paid. */
  offset: bigint;
}

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

function asBigint(value: unknown): bigint | undefined {
  return typeof value === 'bigint' ? value : undefined;
}

/**
 * The standing of a portfolio from the four reads, in the order
 * premiumOwed, isUnsettled, pastPremium, premiumOffset. Undefined when the
 * contract does not answer the first two: an older deployment, or a read still
 * on its way. Never a zero in their place.
 */
export function premiumStanding(reads: readonly unknown[] | undefined): PremiumStanding | undefined {
  if (!reads || reads.length < 4) return undefined;
  const owed = asBigint(reads[0]);
  const unsettled = reads[1];
  if (owed === undefined || typeof unsettled !== 'boolean') return undefined;
  return { owed, unsettled, setAside: asBigint(reads[2]) ?? 0n, offset: asBigint(reads[3]) ?? 0n };
}

/**
 * Who is shown what a cedant still owes: the cedant itself, governance, and
 * the claims committee, which decides the claims it is taken out of. Nobody
 * else, and in particular no investor: a premium known to be on its way is a
 * reason to enter a vault just before it and leave just after. The figure is
 * public on the chain all the same; the interface does not advertise it.
 */
export function mayKnowWhatIsOwed(who: {
  viewer?: string;
  cedant?: string;
  isOwner?: boolean;
  isCommittee?: boolean;
}): boolean {
  if (who.isOwner || who.isCommittee) return true;
  return Boolean(who.viewer && who.cedant && who.viewer.toLowerCase() === who.cedant.toLowerCase());
}

/** The contract's own rule, for the smoke script to hold the page against. */
export function premiumOwed(ceded: bigint, grossReceived: bigint): bigint {
  return ceded > grossReceived ? ceded - grossReceived : 0n;
}

/** How a claim is paid to a cedant that owes `owed`: what is kept as premium, what it receives. */
export function claimAfterOffset(claim: bigint, kept: bigint): { kept: bigint; paid: bigint } {
  const k = kept > claim ? claim : kept < 0n ? 0n : kept;
  return { kept: k, paid: claim - k };
}

/** True when the distributor names a pool: the generation that pays past premium. */
export function poolNamed(pool: unknown): pool is `0x${string}` {
  return typeof pool === 'string' && /^0x[0-9a-fA-F]{40}$/.test(pool) && pool.toLowerCase() !== ZERO_ADDRESS;
}

/**
 * Whether a premium can be paid on a portfolio in this state. APPROVED and
 * ACTIVE always; EXPIRED only where a pool is named, because only there the
 * premium of a cover that has ended has somewhere to go.
 */
export function takesPremium(status: number, hasPool: boolean): boolean {
  if (status === APPROVED || status === ACTIVE) return true;
  return status === EXPIRED && hasPool;
}

/** True once the cover has ended, marked or not. */
export function coverEnded(expiryTime: bigint, nowSeconds: bigint): boolean {
  return nowSeconds >= expiryTime;
}

/**
 * The two parts of an LP quota from `previewDays`: undefined when the contract
 * has no such view or the answer is malformed.
 */
export function daysSplit(read: unknown): { past: bigint; future: bigint } | undefined {
  if (!Array.isArray(read) || read.length < 2) return undefined;
  const past = asBigint(read[0]);
  const future = asBigint(read[1]);
  if (past === undefined || future === undefined) return undefined;
  return { past, future };
}

/** One amount set aside in the pool, as `getSetAside` returns it. */
export interface SetAsideView {
  id: bigint;
  vault: `0x${string}`;
  portfolioId: bigint;
  from: bigint;
  to: bigint;
  amount: bigint;
  paid: bigint;
  /** What the connected address would be paid now. */
  owed: bigint;
}

/**
 * The amounts the pool owes an address, from paired reads
 * (getSetAside(id), owedTo(id, holder)) for consecutive ids starting at
 * `firstId`. An id whose read failed is left out; one owed nothing is too.
 */
export function owedSetAsides(firstId: bigint, reads: readonly unknown[] | undefined): SetAsideView[] {
  if (!reads) return [];
  const out: SetAsideView[] = [];
  for (let i = 0; i + 1 < reads.length; i += 2) {
    const s = reads[i] as Partial<Record<string, unknown>> | undefined;
    const owed = asBigint(reads[i + 1]);
    if (!s || owed === undefined || owed === 0n) continue;
    const amount = asBigint(s.amount);
    const paid = asBigint(s.paid);
    const portfolioId = asBigint(s.portfolioId);
    if (amount === undefined || paid === undefined || portfolioId === undefined || typeof s.vault !== 'string') continue;
    out.push({
      id: firstId + BigInt(i / 2),
      vault: s.vault as `0x${string}`,
      portfolioId,
      from: BigInt(s.from as bigint | number),
      to: BigInt(s.to as bigint | number),
      amount,
      paid,
      owed,
    });
  }
  return out;
}

/** The most amounts the page asks the pool about at once: the latest ones. */
export const SET_ASIDE_WINDOW = 50n;

/** The first id to ask about, given how many amounts exist. */
export function firstIdToRead(count: bigint): bigint {
  return count > SET_ASIDE_WINDOW ? count - SET_ASIDE_WINDOW : 0n;
}

export const PREMIUM_TEXT = {
  unsettled: 'Not settled: the cover has ended and premium is still owed.',
  afterTheEnd:
    'The cover of this portfolio has ended. A premium paid now is all for the days already covered: after the fees, it is set aside and paid in USDC to who held the shares of the vault during the cover. None of it enters the vault.',
  offsetNote:
    'The Reinsurer still owes premium on this portfolio. A claim is paid less what is owed; the part kept is treated as premium received.',
} as const;
