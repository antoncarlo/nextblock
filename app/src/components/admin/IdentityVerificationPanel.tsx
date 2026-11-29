'use client';

import { sameCompanyName } from '@/lib/identity/names';
import { IDENTITY_STATUS_LABELS, type QueueIdentity } from '@/lib/identity/types';

/**
 * What the reviewer needs from the company verification: where it stands, whether the
 * approval depends on it, and the registry's company next to the declared one. A verified
 * company that is not the applicant would otherwise read as a verified applicant.
 */
export function IdentityVerificationPanel({
  identity,
  applicationId,
  declaredName,
  declaredJurisdiction,
}: {
  identity: QueueIdentity | undefined;
  applicationId: string;
  declaredName: string;
  declaredJurisdiction: string;
}) {
  if (!identity || identity.state === 'off') return null;
  const record = identity.byApplication[applicationId];
  const company = record?.company;

  return (
    <div className="mb-3 rounded-lg border border-gray-200 p-3">
      <p className="mb-1 font-semibold text-gray-700">Company verification (Didit)</p>
      {identity.state === 'misconfigured' && (
        <p className="text-red-700">Misconfigured: approvals are blocked until the Didit settings are complete.</p>
      )}
      {identity.state === 'ready' && (
        <p className="mb-1 text-gray-500">
          {identity.environment === 'sandbox' && (
            <span className="font-semibold text-amber-700">Test mode: results are simulated and are not evidence. </span>
          )}
          {identity.enforced
            ? 'Approval requires an approved verification, re-read from Didit when you approve.'
            : 'Approval does not depend on this result.'}
        </p>
      )}
      {!identity.available && <p className="text-red-700">Verification records are unavailable.</p>}
      {identity.state === 'ready' && identity.available && !record && <p>The applicant has not started it.</p>}
      {record && (
        <>
          <p>
            Status: <strong>{IDENTITY_STATUS_LABELS[record.status]}</strong> ({record.environment},{' '}
            {new Date(record.updatedAt).toLocaleString()})
          </p>
          {company?.name && (
            <div className="mt-1 grid grid-cols-2 gap-x-6">
              <span>
                Declared: {declaredName} ({declaredJurisdiction})
              </span>
              <span>
                Registry: {company.name} ({company.countryCode ?? 'country n/a'}
                {company.registrationNumber ? `, no. ${company.registrationNumber}` : ''}
                {company.registryStatus ? `, ${company.registryStatus}` : ''})
              </span>
            </div>
          )}
          {company?.name && !sameCompanyName(declaredName, company.name) && (
            <p className="mt-1 font-semibold text-amber-700">
              The names differ: confirm this is the company that applied.
            </p>
          )}
          {company?.name && company.fromRegistry === false && (
            <p className="mt-1 font-semibold text-amber-700">
              This company data was typed in by the applicant, not read from a register.
            </p>
          )}
        </>
      )}
    </div>
  );
}
