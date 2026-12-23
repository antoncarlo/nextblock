import { Suspense } from 'react';
import { LendScreen } from '@/components/lending/LendScreen';
import { Intro } from '@/components/nb/Intro';
import { TableSkeleton } from '@/components/nb/Table';

export default function LendPage() {
  return (
    <>
      <Intro>
        <h1 className="nb-title">Lend</h1>
        <p className="nb-lead">Supply USDC and earn interest, or borrow USDC against the vault shares you hold.</p>
      </Intro>
      {/* The tab and the market are read from the address, in the browser. */}
      <Suspense
        fallback={
          <div className="nb-wrap nb-body">
            <TableSkeleton rows={2} />
          </div>
        }
      >
        <LendScreen />
      </Suspense>
    </>
  );
}
