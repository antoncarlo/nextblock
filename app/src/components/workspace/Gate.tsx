'use client';

import { useEffect, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Intro } from '@/components/nb/Intro';
import { useSignIn } from '@/components/nb/SignIn';
import { Empty, LoadError } from '@/components/nb/ui';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { AREA_APPLICANT, AREA_LABELS } from '@/lib/nav/areas';

type Workspace = 'syndicate' | 'reinsurer';

/**
 * A workspace opens only for a wallet that holds its role, read from the chain. A wallet
 * without it is not left at a dead end: it goes to Get access with that role already
 * chosen. With no wallet, the page asks to sign in.
 */
export function WorkspaceGate({ area, children }: { area: Workspace; children: ReactNode }) {
  const access = useProtocolAccess();
  const router = useRouter();
  const { openSignIn } = useSignIn();

  const operator = access.isOwner || access.isSentinel;
  const allowed = access.status === 'onchain' && (operator || (area === 'syndicate' ? access.isCurator || access.isAllocator : access.isCedant));
  const denied = access.status === 'onchain' && !allowed;

  useEffect(() => {
    if (denied) router.replace('/app/apply?role=' + AREA_APPLICANT[area]);
  }, [denied, area, router]);

  if (allowed) return <>{children}</>;

  const name = AREA_LABELS[area] + ' workspace';
  return (
    <>
      <Intro image={area}>
        <h1 className="nb-title">{name}</h1>
      </Intro>
      <div className="nb-wrap nb-body" data-workspace-gate={access.status}>
        <section className="nb-card" style={{ maxWidth: 640 }}>
          {access.status === 'disconnected' ? (
            <Empty title={'Sign in to open the ' + name}>
              <button type="button" className="nb-btn nb-btn--primary" onClick={openSignIn}>
                Sign in
              </button>
            </Empty>
          ) : access.status === 'unavailable' ? (
            <LoadError />
          ) : (
            <p className="nb-hint" role="status" style={{ margin: 0 }}>
              {denied ? 'Taking you to Get access' : 'Checking your access'}
            </p>
          )}
        </section>
      </div>
    </>
  );
}
