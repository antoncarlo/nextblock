'use client';

import { DIDIT_LEGAL_LINKS } from '@/lib/legal/privacy-notice';

/**
 * Who collects what, the notices, and the box that says they were read. Shown wherever a
 * company verification can be started. The signed message names the notice version.
 * The explicit consent to the face check is asked of each person by the provider.
 */

const linkClass = 'font-semibold text-[#1B3A6B] underline';

export function IdentityNoticeCheckbox({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <span className="flex flex-col items-start gap-2">
      <span className="text-gray-600">
        Our verification provider Didit collects company documents and checks the company. The people you list can be
        asked for an identity document and a face check, and each is asked for consent before their face is captured.
      </span>
      <label className="flex cursor-pointer items-start gap-2 text-gray-700">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="mt-0.5 accent-[#1B3A6B]"
        />
        <span>
          I have read NextBlock&apos;s{' '}
          <a href="/privacy" target="_blank" rel="noreferrer" className={linkClass}>
            privacy notice
          </a>
          , and Didit&apos;s{' '}
          <a href={DIDIT_LEGAL_LINKS.verificationPrivacyNotice} target="_blank" rel="noreferrer" className={linkClass}>
            verification privacy notice
          </a>{' '}
          and{' '}
          <a href={DIDIT_LEGAL_LINKS.verificationTerms} target="_blank" rel="noreferrer" className={linkClass}>
            verification terms
          </a>
          .
        </span>
      </label>
    </span>
  );
}
