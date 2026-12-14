#!/usr/bin/env node
/**
 * Writes src/abi/errors.json: every custom error of the protocol contracts and of the
 * OpenZeppelin bases they inherit, from the Foundry build. The chain adapter decodes a
 * revert with it, so a finding names the error ("Strategy__WrongStatus") instead of a
 * four-byte selector, and an expectation can be checked against the name.
 *
 *   (cd contracts && forge build) && node packages/sim/scripts/gen-errors.mjs
 */
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', '..', '..', 'contracts', 'out');
const TARGET = join(HERE, '..', 'src', 'abi', 'errors.json');
if (!existsSync(OUT)) {
  console.error('contracts/out not found: run forge build in contracts/ first');
  process.exit(1);
}
const seen = new Map();
for (const dir of readdirSync(OUT)) {
  if (!dir.endsWith('.sol') || /\.t\.sol$|\.s\.sol$/.test(dir)) continue;
  for (const f of readdirSync(join(OUT, dir))) {
    if (!f.endsWith('.json')) continue;
    const abi = JSON.parse(readFileSync(join(OUT, dir, f), 'utf8')).abi ?? [];
    for (const e of abi) {
      if (e.type !== 'error') continue;
      const key = e.name + '(' + e.inputs.map((i) => i.type).join(',') + ')';
      if (!seen.has(key)) seen.set(key, e);
    }
  }
}
const errors = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(TARGET, JSON.stringify(errors, null, 1) + '\n');
console.log(`errors: ${errors.length} written to src/abi/errors.json`);
