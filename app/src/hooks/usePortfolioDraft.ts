'use client';

import { useState } from 'react';
import { useAccount, useSignMessage } from 'wagmi';
import { keccak256 } from 'viem';
import { cedantAuthMessage } from '@/lib/portfolio/authMessage';
import { summarizeBordereau, summarizeBordereauRows, type BordereauResult } from '@/lib/portfolio/bordereau';
import { StructureType, validatePortfolioForm, type PortfolioFormInput, type PortfolioSubmissionParams } from '@/lib/portfolio/form';
import { isZipFile, parseXlsx } from '@/lib/portfolio/xlsx';

const EMPTY: PortfolioFormInput = {
  name: '',
  lineOfBusiness: '',
  jurisdiction: '',
  structureType: StructureType.QUOTA_SHARE,
  coverageLimit: '',
  cededPremium: '',
  inceptionDate: '',
  expiryDate: '',
  metadataURI: '',
  evidenceReference: '',
};

export type PinState = { kind: 'idle' | 'pinning' | 'done' | 'error'; message?: string; file?: string };

/**
 * A portfolio being written before it is submitted. The document is hashed in the browser,
 * the Reinsurer signs a message bound to that hash, and the server stores the file privately
 * and pins a public integrity record. A bordereau also fills the terms from its own rows, so
 * the figures and the fingerprint come from the same file.
 */
export function usePortfolioDraft(submit: (params: PortfolioSubmissionParams) => void) {
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [form, setForm] = useState<PortfolioFormInput>(EMPTY);
  const [errors, setErrors] = useState<string[]>([]);
  const [pin, setPin] = useState<PinState>({ kind: 'idle' });
  const [bordereau, setBordereau] = useState<{ policyCount: number; warnings: string[] } | null>(null);
  const [bordereauError, setBordereauError] = useState<string | null>(null);

  const set = <K extends keyof PortfolioFormInput>(key: K, value: PortfolioFormInput[K]) => setForm((f) => ({ ...f, [key]: value }));

  const pinFile = async (file: File | undefined) => {
    if (!file) return;
    if (!address) {
      setPin({ kind: 'error', message: 'Sign in first.' });
      return;
    }
    setPin({ kind: 'pinning', file: file.name });
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const documentHash = keccak256(bytes);
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = await signMessageAsync({
        message: cedantAuthMessage(`portfolio:pin:${documentHash}`, timestamp),
      });
      const fd = new FormData();
      fd.append('file', file);
      fd.append('address', address);
      fd.append('timestamp', String(timestamp));
      fd.append('signature', signature);
      const res = await fetch('/api/portfolio/pin', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPin({ kind: 'error', message: typeof data.error === 'string' ? data.error : 'The file could not be stored.' });
        return;
      }
      setForm((f) => ({ ...f, metadataURI: data.metadataURI, pinnedDocumentHash: data.documentHash }));
      setPin({ kind: 'done', file: file.name });
    } catch {
      setPin({ kind: 'error', message: 'The signature was refused or the upload failed.' });
    }
  };

  const importBordereau = async (file: File | undefined) => {
    if (!file) return;
    setBordereauError(null);
    setBordereau(null);
    let res: BordereauResult;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (isZipFile(bytes)) {
        res = summarizeBordereauRows(await parseXlsx(bytes));
      } else if (/\.xls$/i.test(file.name)) {
        setBordereauError('This older Excel format is not read. Save the workbook as .xlsx or CSV.');
        return;
      } else {
        res = summarizeBordereau(new TextDecoder().decode(bytes));
      }
    } catch (err) {
      setBordereauError(err instanceof Error ? err.message : 'The file could not be read.');
      return;
    }
    if (!res.ok) {
      setBordereauError(res.errors.join(' '));
      return;
    }
    const s = res.summary;
    setForm((f) => ({
      ...f,
      coverageLimit: s.coverageLimit,
      cededPremium: s.cededPremium,
      inceptionDate: s.inceptionDate || f.inceptionDate,
      expiryDate: s.expiryDate || f.expiryDate,
      lineOfBusiness: s.lineOfBusiness || f.lineOfBusiness,
      jurisdiction: s.jurisdiction || f.jurisdiction,
    }));
    setBordereau({ policyCount: s.policyCount, warnings: s.warnings });
    await pinFile(file);
  };

  const send = () => {
    const result = validatePortfolioForm(form);
    if (!result.ok) {
      setErrors(result.errors);
      return false;
    }
    setErrors([]);
    submit(result.params);
    return true;
  };

  return { form, set, errors, pin, pinFile, bordereau, bordereauError, importBordereau, send };
}
