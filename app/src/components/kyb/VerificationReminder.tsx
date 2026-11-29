'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useApplicantApplications } from '@/hooks/useApplicantApplications';
import { verificationReminder, VERIFICATION_ACTION_LABELS } from '@/lib/kyb/applicant-journey';

/**
 * Under the header of every app page while the connected wallet has a verification left
 * to do. Browsing stays free; the apply page shows the step itself, so not there.
 */
export function VerificationReminder() {
  const pathname = usePathname();
  const { pending } = useApplicantApplications();
  const next = pending[0];
  if (!next || pathname?.startsWith('/app/apply')) return null;

  return (
    <div role="status" className="border-b border-amber-300 bg-amber-50 px-4 py-3 sm:px-8">
      <div className="mx-auto flex max-w-[1200px] flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <p className="text-[13px] leading-relaxed text-amber-900">
          <strong className="font-semibold">{verificationReminder(next)}</strong> You can browse the site; actions that
          need an approved application stay locked until NextBlock approves it.
        </p>
        <Link
          href="/app/apply"
          className="shrink-0 self-start rounded-full bg-[#1B3A6B] px-4 py-2 text-[13px] font-semibold text-white hover:opacity-90 sm:self-auto"
        >
          {VERIFICATION_ACTION_LABELS[next.action]} →
        </Link>
      </div>
    </div>
  );
}
