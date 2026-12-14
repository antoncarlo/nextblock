import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ActionLog } from '../runner.ts';
import { toJUnit, toNdjson, type Finding } from './finding.ts';

/**
 * Writes a run to disk: packages/sim/reports/<started>-<seed>/
 *   summary.json      what ran, where, and the counts
 *   actions.ndjson    every attempted action, with its transaction hash
 *   findings.ndjson   every finding, with its replay coordinates
 *   junit.xml         the findings for a CI viewer
 *   RIEPILOGO.md      the same in a page a person reads
 * The folder is gitignored: a report is evidence of one run, not source.
 */
export function writeRunReport(opts: {
  root: string;
  seed: string;
  network: string;
  deployment: string;
  started: Date;
  actions: ActionLog[];
  findings: Finding[];
  explorer: string;
}): string {
  const dir = join(opts.root, `${opts.started.toISOString().replace(/[:.]/g, '-')}-${opts.seed}`);
  mkdirSync(dir, { recursive: true });
  const ok = opts.actions.filter((a) => a.outcome === 'success').length;
  const refusedAsExpected = opts.actions.filter((a) => a.outcome === 'reverted' && a.expected.startsWith('revert')).length;
  const protocol = opts.findings.filter((f) => !(f.observed ?? '').startsWith('HARNESS'));
  const summary = {
    seed: opts.seed,
    network: opts.network,
    deployment: opts.deployment,
    started: opts.started.toISOString(),
    finished: new Date().toISOString(),
    actions: opts.actions.length,
    succeeded: ok,
    refusedAsExpected,
    findings: protocol.length,
    bySeverity: Object.fromEntries(['P0', 'P1', 'P2', 'P3'].map((s) => [s, protocol.filter((f) => f.severity === s).length])),
  };
  writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2));
  writeFileSync(join(dir, 'actions.ndjson'), opts.actions.map((a) => JSON.stringify(a)).join('\n') + '\n');
  writeFileSync(join(dir, 'findings.ndjson'), opts.findings.map(toNdjson).join('\n') + (opts.findings.length ? '\n' : ''));
  writeFileSync(join(dir, 'junit.xml'), toJUnit(protocol, opts.network));

  const byAgent = new Map<string, number>();
  for (const a of opts.actions) byAgent.set(a.agent, (byAgent.get(a.agent) ?? 0) + 1);
  const lines = [
    `# Campagna agenti · ${opts.network}`,
    '',
    `Seed \`${opts.seed}\`, deployment \`${opts.deployment}\`, dal ${summary.started} al ${summary.finished}.`,
    '',
    `Azioni tentate: **${summary.actions}**. Andate a buon fine: **${ok}**. Rifiutate come dovevano: **${refusedAsExpected}**. Segnalazioni: **${protocol.length}** (P0 ${summary.bySeverity.P0}, P1 ${summary.bySeverity.P1}, P2 ${summary.bySeverity.P2}, P3 ${summary.bySeverity.P3}).`,
    '',
    '## Segnalazioni',
    '',
    ...(protocol.length === 0
      ? ['Nessuna.']
      : protocol.map((f) => `- **${f.severity} ${f.kind}** · ${f.summary} · agente ${f.agent} · atteso \`${f.expected}\`, osservato \`${(f.observed ?? '').slice(0, 160)}\`${f.txHash ? ` · [tx](${opts.explorer}/tx/${f.txHash})` : ''}`)),
    '',
    '## Azioni per agente',
    '',
    ...[...byAgent.entries()].sort().map(([a, n]) => `- ${a}: ${n}`),
    '',
    '## Ultime 30 azioni',
    '',
    ...opts.actions.slice(-30).map((a) => `- ${a.at} · ${a.agent} · ${a.intent} · ${a.outcome}${a.txHash ? ` · [tx](${opts.explorer}/tx/${a.txHash})` : ''}`),
    '',
  ];
  writeFileSync(join(dir, 'RIEPILOGO.md'), lines.join('\n'));
  return dir;
}
