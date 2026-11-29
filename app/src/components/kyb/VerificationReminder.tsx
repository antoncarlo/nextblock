'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AppIcon } from '@/components/shared/AppIcon';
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
    <div role="status" className="px-3 pt-3 sm:px-8">
      <div className="glass mx-auto flex max-w-[1200px] flex-col gap-3 p-4 sm:flex-row sm:items-center sm:gap-5">
        <div className="flex flex-1 items-start gap-3 sm:items-center">
          <span className="glass-chip">
            <AppIcon name="compliance" size={24} />
          </span>
          <p className="text-[13px] leading-relaxed text-[color:var(--ink-soft)]">
            <strong className="block text-sm font-semibold text-[color:var(--ink)]">{verificationReminder(next)}</strong>
            You can browse the site; actions that need an approved application stay locked until NextBlock approves it.
          </p>
        </div>
        <Link href="/app/apply" className="glass-btn glass-btn-primary shrink-0">
          {VERIFICATION_ACTION_LABELS[next.action]}
        </Link>
      </div>
    </div>
  );
}
