'use client';

import { useEffect, useState } from 'react';
import { useAccount, useSignMessage } from 'wagmi';
import { operatorAuthMessage } from '@/lib/kyb/schema';
import { formatDay } from '@/lib/nb/format';

/**
 * Append-only audit trail for one claim — every on-chain Claim* / Receipt*
 * log surfaced from the off-chain mirror. Same UX shape as EvidencePanel:
 * click to sign, then render. We do NOT auto-fetch in the background to
 * avoid prompting for a signature every render. Backend-unavailable
 * degrades to a polite message rather than inventing rows.
 *
 * The on-chain block + tx hash give the reader a verifiable anchor — they
 * can always open the explorer link to confirm the row matches a real log.
 */

interface AuditRow {
  id: string;
  event_name: string;
  block_number: number;
  log_index: number;
  tx_hash: string;
  contract_addr: string;
  actor: string | null;
  data: Record<string, unknown>;
  ts: string;
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'unavailable' }
  | { kind: 'signing' }
  | { kind: 'loading' }
  | { kind: 'ready'; rows: AuditRow[] }
  | { kind: 'error'; message: string };

function shortAddr(a: string | null): string {
  if (!a) return '—';
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

function blockExplorerTx(hash: string): string {
  return `https://sepolia.basescan.org/tx/${hash}`;
}

export function AuditTrailPanel({ claimId }: { claimId: bigint }) {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();

  const [available, setAvailable] = useState<boolean | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetch('/api/audit/claims/status');
        const j = (await r.json()) as { available: boolean };
        if (!cancelled) setAvailable(!!j.available);
      } catch {
        if (!cancelled) setAvailable(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function loadTrail() {
    if (!isConnected || !address) {
      setPhase({ kind: 'error', message: 'Sign in first.' });
      return;
    }
    if (available === false) {
      setPhase({ kind: 'unavailable' });
      return;
    }
    setPhase({ kind: 'signing' });
    const ts = Math.floor(Date.now() / 1000);
    const action = `audit:list:${claimId}`;
    let signature: `0x${string}`;
    try {
      signature = await signMessageAsync({ message: operatorAuthMessage(action, ts) });
    } catch {
      setPhase({ kind: 'error', message: 'You did not sign. Nothing was shown.' });
      return;
    }
    setPhase({ kind: 'loading' });
    try {
      const qs = new URLSearchParams({ address, timestamp: String(ts), signature });
      const res = await fetch(`/api/audit/claims/${claimId}?${qs}`);
      if (res.status === 503) {
        setPhase({ kind: 'unavailable' });
        return;
      }
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        setPhase({ kind: 'error', message: j.error ?? `HTTP ${res.status}` });
        return;
      }
      const j = (await res.json()) as { trail: AuditRow[] };
      setPhase({ kind: 'ready', rows: j.trail ?? [] });
    } catch (e) {
      setPhase({ kind: 'error', message: e instanceof Error ? e.message.slice(0, 120) : 'fetch failed' });
    }
  }

  if (available === false) {
    return (
      <div className="nb-claim__part nb-claim__part--wide">
        <h4 className="nb-h4">Record of events</h4>
        <p className="nb-hint">The record of events is not kept on this deployment.</p>
      </div>
    );
  }

  return (
    <div className="nb-claim__part nb-claim__part--wide">
      <h4 className="nb-h4">Record of events</h4>
      <p className="nb-hint">Every event of this claim as the chain logged it, kept unchanged.</p>

      {!isConnected ? (
        <p className="nb-hint">Sign in to see the record.</p>
      ) : phase.kind === 'idle' || phase.kind === 'error' ? (
        <button type="button" className="nb-btn nb-btn--secondary nb-btn--sm" onClick={() => void loadTrail()}>
          Show the record
        </button>
      ) : phase.kind === 'signing' ? (
        <p className="nb-hint" role="status">
          Sign in your wallet to see the record.
        </p>
      ) : phase.kind === 'loading' ? (
        <span className="nb-skel" style={{ height: 40 }} aria-hidden="true" />
      ) : phase.kind === 'unavailable' ? (
        <p className="nb-hint">The record of events is not kept on this deployment.</p>
      ) : phase.rows.length === 0 ? (
        <p className="nb-hint">No event recorded yet.</p>
      ) : (
        <dl className="nb-rows">
          {phase.rows.map((r) => (
            <div key={r.id}>
              <dt>
                {eventWords(r.event_name)}
                <span className="nb-hint"> by {shortAddr(r.actor)}</span>
              </dt>
              <dd>
                <a className="nb-link" href={blockExplorerTx(r.tx_hash)} target="_blank" rel="noopener noreferrer">
                  {formatDay(BigInt(Math.floor(new Date(r.ts).getTime() / 1000)))}
                </a>
              </dd>
            </div>
          ))}
        </dl>
      )}

      {phase.kind === 'error' && (
        <p className="nb-error" role="alert">
          {phase.message}
        </p>
      )}
    </div>
  );
}

/** "ClaimSubmitted" as "Claim submitted". */
function eventWords(name: string): string {
  const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
