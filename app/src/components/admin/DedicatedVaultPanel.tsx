'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useReadContracts } from 'wagmi';
import { PROTOCOL_ROLES_ABI } from '@/config/contracts';
import { useAddresses } from '@/hooks/useAddresses';
import { roleId } from '@/lib/governance/timelock';
import {
  dedicatedVaultConsoleHref,
  dedicatedVaultFormError,
  type DedicatedVaultForm,
} from '@/lib/governance/dedicatedVault';

/**
 * Governance creates a vault and dedicates it to one company.
 *
 * `VaultFactory.createDedicatedVault` is OWNER_ROLE-gated, so this panel does
 * not send a transaction: it prepares the exact operation and hands it to the
 * governance console, where it is scheduled and executed through the Safe and
 * the timelock like every other owner-gated action.
 *
 * The roles of the company are read from ProtocolRoles before the operation is
 * offered, because the factory refuses a company that is not an authorised
 * cedant, and one that is also a curator. The dedication can never be changed
 * afterwards, which is said next to the button.
 */
const EMPTY: DedicatedVaultForm = {
  name: '',
  symbol: '',
  vaultName: '',
  company: '',
  bufferPercent: '20',
  managementFeePercent: '0',
};

const FIELD = 'w-full rounded-lg border border-gray-200 px-3 py-2 text-sm';
const LABEL = 'mb-1 block text-xs font-semibold uppercase tracking-wider text-gray-500';

export function DedicatedVaultPanel() {
  const addresses = useAddresses();
  const [form, setForm] = useState<DedicatedVaultForm>(EMPTY);
  const set = (key: keyof DedicatedVaultForm) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const company = form.company.trim();
  const companyReadable = /^0x[0-9a-fA-F]{40}$/.test(company);
  const rolesContract = {
    address: addresses.protocolRoles as `0x${string}`,
    abi: PROTOCOL_ROLES_ABI,
    functionName: 'hasRole' as const,
  };
  const { data: roleReads } = useReadContracts({
    contracts: [
      { ...rolesContract, args: [roleId('AUTHORIZED_CEDANT_ROLE'), company as `0x${string}`] },
      { ...rolesContract, args: [roleId('UNDERWRITING_CURATOR_ROLE'), company as `0x${string}`] },
    ],
    allowFailure: true,
    query: { enabled: companyReadable },
  });
  const isCedant = companyReadable && typeof roleReads?.[0]?.result === 'boolean' ? roleReads[0].result : undefined;
  const isCurator = companyReadable && typeof roleReads?.[1]?.result === 'boolean' ? roleReads[1].result : undefined;

  const touched = Object.entries(form).some(([k, v]) => v !== EMPTY[k as keyof DedicatedVaultForm]);
  const problem = dedicatedVaultFormError(form, { isCedant, isCurator });
  const href = useMemo(() => {
    if (problem) return null;
    try {
      return dedicatedVaultConsoleHref(addresses.vaultFactory as `0x${string}`, form);
    } catch {
      return null;
    }
  }, [problem, addresses.vaultFactory, form]);

  return (
    <section className="p-5 glass">
      <h3 className="text-sm font-semibold text-gray-900">Create a vault dedicated to one company</h3>
      <p className="mt-0.5 max-w-2xl text-xs leading-5 text-gray-500">
        A dedicated vault takes the portfolios of one company and premium from that company only. It is
        created with no Syndicate. Approving the company&apos;s portfolios and claims stays with the
        curators, the committee and the Sentinel. To create a shared vault, a Syndicate uses the vault
        set-up page instead.
      </p>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className={LABEL}>Share name</span>
          <input className={FIELD} value={form.name} onChange={set('name')} placeholder="NextBlock Company Re" />
        </label>
        <label className="block">
          <span className={LABEL}>Share symbol</span>
          <input className={FIELD} value={form.symbol} onChange={set('symbol')} placeholder="nbCO" />
        </label>
        <label className="block">
          <span className={LABEL}>Vault name</span>
          <input className={FIELD} value={form.vaultName} onChange={set('vaultName')} placeholder="Company Re" />
        </label>
        <label className="block">
          <span className={LABEL}>Company (cedant address)</span>
          <input className={FIELD} value={form.company} onChange={set('company')} placeholder="0x…" />
        </label>
        <label className="block">
          <span className={LABEL}>Liquidity buffer (%)</span>
          <input className={FIELD} value={form.bufferPercent} onChange={set('bufferPercent')} inputMode="decimal" />
        </label>
        <label className="block">
          <span className={LABEL}>Management fee (% a year)</span>
          <input
            className={FIELD}
            value={form.managementFeePercent}
            onChange={set('managementFeePercent')}
            inputMode="decimal"
          />
        </label>
      </div>

      {companyReadable && isCedant === true && isCurator === false && (
        <p className="mt-3 p-2 text-xs glass-note glass-note-ok" role="status">
          This address holds the authorised cedant role and is not a curator.
        </p>
      )}
      {touched && problem && (
        <p className="mt-3 p-2 text-xs glass-note glass-note-info" role="status">
          {problem}
        </p>
      )}

      <p className="mt-3 p-3 text-xs leading-5 glass-note glass-note-warn">
        The company a vault is dedicated to can never be changed, and a dedicated vault never becomes a
        shared one. In a dedicated vault the percentage concentration limits do not apply: only the
        absolute ceilings protect the investors, so set them before capital is committed.
      </p>

      {href ? (
        <Link
          href={href}
          className="mt-4 inline-block rounded-full px-5 py-2 text-xs font-semibold text-white"
          style={{ background: '#1B3A6B' }}
        >
          Open in the governance console
        </Link>
      ) : (
        <button
          type="button"
          disabled
          className="mt-4 rounded-full px-5 py-2 text-xs font-semibold text-white opacity-40"
          style={{ background: '#1B3A6B' }}
        >
          Open in the governance console
        </button>
      )}
    </section>
  );
}
