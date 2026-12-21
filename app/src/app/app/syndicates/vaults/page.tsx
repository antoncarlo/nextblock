'use client';

import Link from 'next/link';
import { Intro, Figures } from '@/components/nb/Intro';
import { CurationBook } from '@/components/syndicate/CurationBook';
import { WorkspaceGate } from '@/components/workspace/Gate';
import { useSyndicateBook } from '@/hooks/useWorkspace';
import { formatUSDCCompact } from '@/lib/formatting';

export default function SyndicateVaultsPage() {
  return (
    <WorkspaceGate area="syndicate">
      <Vaults />
    </WorkspaceGate>
  );
}

function Vaults() {
  const book = useSyndicateBook();
  return (
    <>
      <Intro image="syndicate">
        <h1 className="nb-title">Vaults</h1>
        <Figures
          items={[
            { label: 'Vaults managed', value: book.loading ? 'Reading' : String(book.mine.length) },
            { label: 'Capital managed', value: book.loading ? 'Reading' : book.capital === null ? (book.mine.length === 0 ? '$0' : 'Not read') : formatUSDCCompact(book.capital) },
          ]}
        />
      </Intro>
      <div className="nb-wrap nb-body nb-stack" data-track-section="syndicate_vaults">
        <section className="nb-card nb-card--row">
          <div>
            <h2 className="nb-h2">A new vault</h2>
            <p className="nb-hint" style={{ margin: '6px 0 0' }}>
              Its own contract, with the name, the floor of free cash and the fee you set.
            </p>
          </div>
          <Link href="/app/create-vault" className="nb-btn nb-btn--primary">
            Create vault
          </Link>
        </section>
        <CurationBook />
      </div>
    </>
  );
}
