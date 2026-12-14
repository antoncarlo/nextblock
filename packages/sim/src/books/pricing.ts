/**
 * Prices the test portfolios of NEXTBLOCK/portafogli-test the way the market prices
 * this kind of risk, and builds the strategies on them. Pure, no network.
 *
 * Parametric tranche: premium = MULTIPLE x expected annual loss, the loss being the
 * whole limit times the probability the tranche is hit in a year. Expected return on
 * fully collateralised capital = premium - probability; the bad year loses the limit
 * and keeps the premium. The probability comes from the file's history where it has
 * several years (smoothed, (k + 0.5) / (n + 1)); a single year chosen for its event
 * says nothing about frequency, so then a return period by layer is assumed.
 * Surety: the premium is the file's, the capital the 99.5% figure the file computes.
 *
 * TESTNET ASSUMPTIONS, NOT QUOTES. Expected figures are model outputs and are shown
 * with the bad year next to them, never alone.
 *
 * Author: Anton Carlo Santoro
 */

export const MULTIPLE = 2.5;
/** Assumed annual probability of hitting a catastrophe tranche, by layer. */
export const CAT_RETURN_PERIOD: Record<string, number> = { A: 10, B: 25, C: 100 };
/** Probabilities above this are a working layer, not a cover: not priced. */
export const MAX_INSURABLE_P = 0.35;

export interface PricedBook {
  id: string;
  name: string;
  kind: 'parametric' | 'quota share' | 'excess of loss';
  line: string;
  /** probability the book loses its limit in a year (parametric) */
  p: number | null;
  /** how p was obtained */
  basis: string;
  /** premium as a share of the capital at risk, per year */
  rateOnLine: number;
  expectedReturn: number;
  /** return in the bad year: the limit lost (parametric), the 1-in-200 year (surety) */
  badYear: number;
  insurable: boolean;
  /** for the chain: coverage and premium per unit of capital */
  coveragePerCapital: number;
  premiumPerCapital: number;
}

type Raw = Record<string, unknown>;

export function priceTranche(v: Raw, t: Raw): PricedBook {
  const years = Object.values(t.per_anno as Record<string, { pagata: boolean }>);
  const k = years.filter((y) => y.pagata).length;
  const n = years.length;
  const layer = String(t.tranche);
  let p: number;
  let basis: string;
  if (n >= 3) {
    p = (k + 0.5) / (n + 1);
    basis = `history: hit ${k} of ${n} years`;
  } else {
    p = 1 / (CAT_RETURN_PERIOD[layer] ?? 25);
    basis = `assumed: 1 year in ${CAT_RETURN_PERIOD[layer] ?? 25} (the file has ${n} year chosen for its event)`;
  }
  const insurable = p <= MAX_INSURABLE_P;
  const rateOnLine = Math.min(MULTIPLE * p, 0.9);
  return {
    id: `${v.id}${layer}`,
    name: `${english(v)}, tranche ${layer}`,
    kind: 'parametric',
    line: english(v),
    p,
    basis,
    rateOnLine,
    expectedReturn: rateOnLine - p,
    badYear: rateOnLine - 1,
    insurable,
    coveragePerCapital: 1,
    premiumPerCapital: rateOnLine,
  };
}

export function priceSurety(v: Raw): PricedBook {
  const scen = v.scenari as Record<string, Record<string, Record<string, number>>>;
  const qs = v.tipo === 'quota share';
  const capKey = qs ? 'capitale_al_99_5' : 'capitale_pieno';
  const capital = qs ? Number(v.capitale_99_5_eur) : Number(v.limite_annuo_eur);
  const exposure = qs ? Number(v.esposizione_ceduta_eur) : Number(v.limite_annuo_eur);
  const premium = Number(v.premio_annuo_eur);
  const medio = scen.medio![capKey]!;
  const basso = scen.basso![capKey]!;
  return {
    id: String(v.id),
    name: english(v),
    kind: qs ? 'quota share' : 'excess of loss',
    line: 'Surety',
    p: null,
    basis: `file: premium ${Math.round(premium)}, capital ${qs ? 'at 99.5%' : 'full limit'} ${Math.round(capital)}; favourable year ${(basso.rendimento_medio! * 100).toFixed(1)}%`,
    rateOnLine: premium / capital,
    expectedReturn: medio.rendimento_medio!,
    badYear: medio.peggiore_1_su_200!,
    insurable: true,
    coveragePerCapital: exposure / capital,
    premiumPerCapital: premium / capital,
  };
}

export function priceAll(files: Raw[]): PricedBook[] {
  const out: PricedBook[] = [];
  for (const v of files) {
    if (Array.isArray(v.tranche)) for (const t of v.tranche as Raw[]) out.push(priceTranche(v, t));
    else if (v.scenari) out.push(priceSurety(v));
  }
  return out;
}

export interface Strategy {
  id: string;
  name: string;
  weights: Record<string, number>;
  expectedReturn: number;
  /** every parametric tranche hit in the same year, surety at its 1-in-200 */
  badYear: number;
  /** probability that at least one parametric tranche is hit in a year */
  pAnyHit: number;
  maxWeightBps: number;
}

/**
 * The book's name as the site and the contracts show it. The test files are written in
 * Italian; everything published is in English (owner, 14 December).
 */
const ENGLISH: Record<string, string> = {
  V01: 'Surety 2016, quota share 25%',
  V02: 'Surety 2017, quota share 25%',
  V03: 'Surety 2016, excess of loss 8M xs 2M',
  V04: 'Italy catastrophe 2023',
  V05: 'US catastrophe 2022, Hurricane Ian',
  V06: 'Marine, Baltimore bridge 2024',
  V07: 'Flight cancellations 2018 to 2022',
  V08: 'Flight delays 2018 to 2022',
};
function english(v: Raw): string {
  const n = ENGLISH[String(v.id)];
  if (!n) throw new Error(`no English name for book ${String(v.id)}`);
  return n;
}

export const STRATEGIES: { id: string; name: string; weights: Record<string, number> }[] = [
  { id: 'yield', name: 'Yield', weights: { V04A: 0.25, V05A: 0.25, V06A: 0.25, V08C: 0.25 } },
  { id: 'high-yield', name: 'High Yield', weights: { V04A: 0.2, V05A: 0.2, V06A: 0.2, V08C: 0.2, V07B: 0.2 } },
  // The surety quota shares (V01, V02) are out: at the file's premium they lose money
  // in the medium scenario. The excess of loss and the higher tranches stay.
  { id: 'prudent', name: 'Prudent', weights: { V03: 0.3, V04B: 0.2, V05B: 0.2, V06B: 0.15, V04C: 0.15 } },
];

export function buildStrategy(s: (typeof STRATEGIES)[number], books: PricedBook[]): Strategy {
  const byId = new Map(books.map((b) => [b.id, b]));
  let er = 0;
  let bad = 0;
  let pNone = 1;
  for (const [id, w] of Object.entries(s.weights)) {
    const b = byId.get(id);
    if (!b) throw new Error(`strategy ${s.id}: no book ${id}`);
    er += w * b.expectedReturn;
    bad += w * b.badYear;
    if (b.p !== null) pNone *= 1 - b.p;
  }
  const maxW = Math.max(...Object.values(s.weights));
  return { ...s, expectedReturn: er, badYear: bad, pAnyHit: 1 - pNone, maxWeightBps: Math.round(maxW * 10_000) };
}
