'use client';

import { useState, useEffect } from 'react';
import { useAccount, useSignMessage } from 'wagmi';
import { operatorAuthMessage } from '@/lib/kyb/schema';
import { keccak256Hex, hashesMatch } from '@/lib/evidence/hash';
import { Status } from '@/components/nb/ui';

interface EvidenceRow {
  id: string;
  file_name: string;
  content_type: string;
  size_bytes: number;
  content_hash: string;
  uploader_addr: string;
  created_at: string;
}

interface SignedAuth {
  address: string;
  timestamp: number;
  signature: string;
}

/**
 * Claim evidence: upload (claimant) + list/download (reviewers or claimant), with
 * a hash-match badge vs the on-chain `evidenceHash`. All access is server-mediated
 * and on-chain-gated; this panel just signs the action and surfaces results. The
 * private documents are never exposed except via short-lived signed URLs.
 */
export function EvidencePanel({ claimId, evidenceHash }: { claimId: bigint; evidenceHash: `0x${string}` }) {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();

  const [available, setAvailable] = useState<boolean | null>(null);
  const [rows, setRows] = useState<EvidenceRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetch('/api/claims/evidence/status');
        const j = await r.json();
        if (!cancelled) setAvailable(!!j.available);
      } catch {
        if (!cancelled) setAvailable(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function sign(action: string): Promise<SignedAuth | null> {
    if (!address) return null;
    // eslint-disable-next-line
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = await signMessageAsync({ message: operatorAuthMessage(action, timestamp) });
    return { address, timestamp, signature };
  }

  async function loadList() {
    setError(null);
    setBusy(true);
    try {
      const a = await sign(`evidence:list:${claimId}`);
      if (!a) {
        setError('Sign in first.');
        return;
      }
      const qs = new URLSearchParams({ address: a.address, timestamp: String(a.timestamp), signature: a.signature });
      const r = await fetch(`/api/claims/evidence/${claimId}?${qs.toString()}`);
      const j = await r.json();
      if (!r.ok) {
        setError(j.error ?? 'The documents could not be loaded.');
        return;
      }
      setRows(j.evidence ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message.slice(0, 120) : 'error');
    } finally {
      setBusy(false);
    }
  }

  async function download(id: string) {
    setError(null);
    setBusy(true);
    try {
      const a = await sign(`evidence:download:${id}`);
      if (!a) return;
      const r = await fetch('/api/claims/evidence/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ evidenceId: id, ...a }),
      });
      const j = await r.json();
      if (!r.ok) {
        setError(j.error ?? 'The download did not start.');
        return;
      }
      window.open(j.url, '_blank', 'noopener,noreferrer');
    } catch (e) {
      setError(e instanceof Error ? e.message.slice(0, 120) : 'error');
    } finally {
      setBusy(false);
    }
  }

  async function upload() {
    if (!file) return;
    setError(null);
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const hash = keccak256Hex(bytes);
      const a = await sign(`evidence:upload:${claimId}:${hash}`);
      if (!a) {
        setError('Sign in first.');
        return;
      }
      const fd = new FormData();
      fd.append('file', file);
      fd.append('claimId', String(claimId));
      fd.append('address', a.address);
      fd.append('timestamp', String(a.timestamp));
      fd.append('signature', a.signature);
      const r = await fetch('/api/claims/evidence/upload', { method: 'POST', body: fd });
      const j = await r.json();
      if (!r.ok) {
        setError(j.error ?? 'The upload did not go through.');
        return;
      }
      setFile(null);
      await loadList();
    } catch (e) {
      setError(e instanceof Error ? e.message.slice(0, 120) : 'error');
    } finally {
      setBusy(false);
    }
  }

  if (available === false) {
    return (
      <div className="nb-claim__part">
        <h4 className="nb-h4">Documents</h4>
        <p className="nb-hint">Documents cannot be stored on this deployment.</p>
      </div>
    );
  }

  return (
    <div className="nb-claim__part">
      <h4 className="nb-h4">Documents</h4>
      <p className="nb-hint nb-break">Fingerprint recorded on chain: {evidenceHash}</p>

      {!isConnected ? (
        <p className="nb-hint">Sign in to see or add documents.</p>
      ) : (
        <>
          {rows === null && (
            <button type="button" className="nb-btn nb-btn--secondary nb-btn--sm" onClick={loadList} disabled={busy}>
              {busy ? 'Sign in your wallet' : 'Show documents'}
            </button>
          )}
          {rows && rows.length === 0 && <p className="nb-hint">No document has been added yet.</p>}
          {rows && rows.length > 0 && (
            <ul className="nb-docs">
              {rows.map((row) => {
                const match = hashesMatch(row.content_hash, evidenceHash);
                return (
                  <li key={row.id}>
                    <span className="nb-break">{row.file_name}</span>
                    <Status tone={match ? 'positive' : 'danger'}>{match ? 'Matches the record' : 'Differs from the record'}</Status>
                    <button type="button" className="nb-link nb-link--button" onClick={() => download(row.id)} disabled={busy}>
                      Download
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {/* Adding a document: the server takes it only from the wallet that filed the claim. */}
          <div className="nb-attach">
            <label className="nb-label" htmlFor={'evidence-' + claimId.toString()}>
              Add a document
            </label>
            <input id={'evidence-' + claimId.toString()} type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <button type="button" className="nb-btn nb-btn--secondary nb-btn--sm" onClick={upload} disabled={busy || !file}>
              Upload
            </button>
          </div>

          {error && (
            <p className="nb-error" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </div>
  );
}
