/**
 * Writes PREZZI.md and prezzi.json next to the portfolio files.
 *   node --experimental-strip-types src/bin/price-portfolios.ts <portafogli-test dir>
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { priceAll, STRATEGIES, buildStrategy, MULTIPLE, CAT_RETURN_PERIOD } from '../books/pricing.ts';

const dir = process.argv[2];
if (!dir) throw new Error('usage: price-portfolios.ts <dir>');
const files = readdirSync(dir).filter((f) => /^V\d+\.json$/.test(f)).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
const books = priceAll(files);
const strategies = STRATEGIES.map((s) => buildStrategy(s, books));
writeFileSync(join(dir, 'prezzi.json'), JSON.stringify({ etichetta: 'TESTNET, DATI SIMULATI', multiplo: MULTIPLE, books, strategies }, null, 2));

const pct = (x: number) => `${(x * 100).toFixed(1).replace('.', ',')}%`;
const md = [
  '# Prezzi dei portafogli di test',
  '',
  '*TESTNET, DATI SIMULATI. Rendimenti attesi da modello, non track record: non vanno mostrati agli investitori come risultati.*',
  '',
  `Regola: premio = ${MULTIPLE} volte la perdita attesa annua. Rendimento atteso = premio meno probabilità di essere colpiti, su capitale pieno. Catastrofi: probabilità ipotizzata per tranche (A 1 anno su ${CAT_RETURN_PERIOD.A}, B 1 su ${CAT_RETURN_PERIOD.B}, C 1 su ${CAT_RETURN_PERIOD.C}), perché il file ha un solo anno scelto per il suo evento. Voli: dalla storia 2018-2022. Cauzioni: premio del file, scenario medio.`,
  '',
  '## Libri',
  '',
  '| Libro | Probabilità annua | Premio su capitale | Rendimento atteso | Anno cattivo | Base |',
  '|---|---|---|---|---|---|',
  ...books.map((b) => `| ${b.id} ${b.name} | ${b.p === null ? '—' : pct(b.p)} | ${pct(b.rateOnLine)} | ${b.insurable ? pct(b.expectedReturn) : 'non assicurabile'} | ${pct(b.badYear)} | ${b.basis} |`),
  '',
  '## Strategie',
  '',
  '| Strategia | Composizione | Rendimento atteso | Probabilità di almeno un sinistro nell\'anno | Anno cattivo |',
  '|---|---|---|---|---|',
  ...strategies.map((s) => `| ${s.name} | ${Object.entries(s.weights).map(([k, w]) => `${k} ${Math.round(w * 100)}%`).join(', ')} | ${pct(s.expectedReturn)} | ${pct(s.pAnyHit)} | ${pct(s.badYear)} |`),
  '',
  'Anno cattivo: tutte le tranche parametriche colpite nello stesso anno, le cauzioni al loro anno peggiore su 200. È il caso estremo, non il caso atteso.',
  '',
  '## Nota sulle cauzioni',
  '',
  'Le quote share V01 e V02 perdono denaro nello scenario medio: il premio netto del file (0,4-0,6% annuo sull\'esposizione) non copre la perdita attesa con le ipotesi di default usate. Sono fuori dalle strategie finché il premio o le ipotesi non vengono rivisti.',
  '',
];
writeFileSync(join(dir, 'PREZZI.md'), md.join('\n'));
console.log(JSON.stringify(strategies.map((s) => ({ id: s.id, er: s.expectedReturn, bad: s.badYear, p: s.pAnyHit }))));
