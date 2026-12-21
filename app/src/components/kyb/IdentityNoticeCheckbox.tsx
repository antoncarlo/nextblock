'use client';

import { DIDIT_LEGAL_LINKS } from '@/lib/legal/privacy-notice';

/**
 * Who collects what, the notices, and the box that says they were read. Shown wherever a
 * company verification can be started. The signed message names the notice version.
 * The explicit consent to the face check is asked of each person by the provider.
 */
export function IdentityNoticeCheckbox({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <>
      <p className="nb-muted">
        Our verification provider Didit collects company documents and checks the company. The people you list can be
        asked for an identity document and a face check, and each is asked for consent before their face is captured.
      </p>
      <label className="nb-check">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span>
          I have read NextBlock&apos;s{' '}
          <a href="/privacy" target="_blank" rel="noreferrer" className="nb-link">
            privacy notice
          </a>
          , and Didit&apos;s{' '}
          <a href={DIDIT_LEGAL_LINKS.verificationPrivacyNotice} target="_blank" rel="noreferrer" className="nb-link">
            verification privacy notice
          </a>{' '}
          and{' '}
          <a href={DIDIT_LEGAL_LINKS.verificationTerms} target="_blank" rel="noreferrer" className="nb-link">
            verification terms
          </a>
          .
        </span>
      </label>
    </>
  );
}
