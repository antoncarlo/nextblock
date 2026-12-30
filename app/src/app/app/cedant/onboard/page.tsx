'use client';

import { useEffect, useState } from 'react';
import { useAccount } from 'wagmi';
import { CedantIntakeForm } from '@/components/cedant/CedantIntakeForm';
import { CedantStatusPanel } from '@/components/cedant/CedantStatusPanel';
import { CedantPathSteps } from '@/components/shared/CedantPathSteps';
import { Intro } from '@/components/nb/Intro';
import { BackLink } from '@/components/nb/ui';

/**
 * Cedant onboarding orchestrator. Single-page wizard with 4 implicit steps:
 *   1. Form (KYB + cedant profile)            → POST /api/cedant/intake
 *   2. Pending review (KYB + sanctions)       → poll /api/cedant/[id]?wallet=…
 *   3. Vault provisioning                     → Curator signs VaultFactory.createVault;
 *                                               address recorded via /api/cedant/[id]/provision-vault
 *   4. First portfolio commit                 → cedant goes to /app/vault/[address]/manage
 *
 * Step is derived from server state (status + profile.primary_vault_address)
 * so reloads, browser switches, and resuming after a few days all work.
 *
 * applicationId is persisted in localStorage keyed by the connected wallet so
 * a cedant who just submitted can refresh and pick up where they left off.
 */

const LS_KEY = 'nb:cedant-app-id';

export default function CedantOnboardPage() {
  const { address, isConnected } = useAccount();
  const [applicationId, setApplicationId] = useState<string | null>(null);

  useEffect(() => {
    if (!isConnected || !address) return;
    try {
      const k = `${LS_KEY}:${address.toLowerCase()}`;
      const stored = localStorage.getItem(k);
      // eslint-disable-next-line
      if (stored) setApplicationId(stored);
    } catch {
      // localStorage disabled — fine, just no resume.
    }
  }, [address, isConnected]);

  const onSubmitted = (id: string) => {
    setApplicationId(id);
    if (!address) return;
    try {
      localStorage.setItem(`${LS_KEY}:${address.toLowerCase()}`, id);
    } catch {
      // no-op
    }
  };

  return (
    <>
      <Intro image="reinsurer">
        <BackLink href="/app/apply">Back to Get access</BackLink>
        <h1 className="nb-title">Reinsurer profile</h1>
        <p className="nb-lead">
          Tell us about the company and the business it cedes. NextBlock verifies the company and screens it against
          sanctions lists, then a Syndicate opens a vault for your portfolios.
        </p>
      </Intro>
      <div className="nb-wrap nb-body">
        <div className="nb-narrow">

      {/* Reinsurer path — where this form sits in the onboarding sequence. */}
      <div className="mt-4">
        <CedantPathSteps active={2} />
      </div>

      {!isConnected ? (
        <div className="mt-6 p-4 text-sm glass-note glass-note-warn">
          Sign in to start. The profile is tied to the wallet you send it from: the same wallet will later sign
          for the company on its vault.
        </div>
      ) : !applicationId ? (
        <CedantIntakeForm walletAddress={address!} onSubmitted={onSubmitted} />
      ) : (
        <CedantStatusPanel applicationId={applicationId} walletAddress={address!} />
      )}
        </div>
      </div>
    </>
  );
}
