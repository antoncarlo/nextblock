'use client';

import Link from 'next/link';
import { Reveal } from '@/components/nb/Reveal';
import { Intro, Figures } from '@/components/nb/Intro';
import { TableSkeleton } from '@/components/nb/Table';
import { Empty } from '@/components/nb/ui';
import { CLAIM_STATUS_LABEL } from '@/hooks/useClaimLifecycle';
import { WorkspaceGate } from '@/components/workspace/Gate';
import { COVER_STEPS, PortfolioTable } from '@/components/workspace/parts';
import { useReinsurerBook } from '@/hooks/useWorkspace';
import { formatDollars } from '@/lib/nb/format';
import { formatUSDCCompact } from '@/lib/formatting';

const SHOWN = 5;

export default function ReinsurerOverviewPage() {
  return (
    <WorkspaceGate area="reinsurer">
      <Overview />
    </WorkspaceGate>
  );
}

function Overview() {
  const book = useReinsurerBook();
  const reading = book.loading && book.portfolios.length === 0;

  return (
    <>
      <Intro image="reinsurer">
        <h1 className="nb-title">Reinsurer workspace</h1>
        <Figures
          items={[
            { label: 'Portfolios on cover', value: reading ? 'Reading' : String(book.onCover.length) },
            { label: 'Cover in force', value: reading ? 'Reading' : formatUSDCCompact(book.coverInForce) },
            { label: 'Premium paid', value: reading ? 'Reading' : book.premiumPaid === null ? (book.portfolios.length === 0 ? '$0' : 'Not read') : formatDollars(book.premiumPaid) },
            { label: 'Open claims', value: book.claimsLoading ? 'Reading' : String(book.openClaims.length) },
          ]}
        />
      </Intro>

      <div className="nb-wrap nb-body nb-cols" data-track-section="reinsurer_overview">
        <div className="nb-stack">
          <Reveal as="section" index={0} className="nb-card" aria-labelledby="your-portfolios">
            <div className="nb-card__head">
              <h2 id="your-portfolios" className="nb-h2">
                Your portfolios
              </h2>
            </div>
            {reading ? (
              <TableSkeleton rows={3} />
            ) : book.portfolios.length === 0 ? (
              <Empty title="No portfolio yet">
                <Link href="/app/my-company/portfolios/new" className="nb-btn nb-btn--primary">
                  New portfolio
                </Link>
              </Empty>
            ) : (
              <>
                <PortfolioTable portfolios={book.portfolios.slice(0, SHOWN)} caption="Your portfolios, newest first" />
                {book.portfolios.length > SHOWN && (
                  <Link href="/app/my-company/portfolios" className="nb-link nb-card__more">
                    {'Show all ' + book.portfolios.length + ' portfolios'}
                  </Link>
                )}
              </>
            )}
          </Reveal>

          <Reveal as="section" index={1} className="nb-card" aria-labelledby="how-cover">
            <div className="nb-card__head">
              <h2 id="how-cover" className="nb-h2">
                How a portfolio gets on cover
              </h2>
            </div>
            <ol className="nb-howto">
              {COVER_STEPS.map((step, i) => (
                <li key={step}>
                  <span aria-hidden="true">{i + 1}</span>
                  {step}
                </li>
              ))}
            </ol>
          </Reveal>
        </div>

        <aside className="nb-stack">
          <Reveal as="section" index={2} className="nb-card" aria-labelledby="submit">
            <h2 id="submit" className="nb-h2 nb-h2--side" style={{ marginBottom: 16 }}>
              Submit a portfolio
            </h2>
            <Link href="/app/my-company/portfolios/new" className="nb-btn nb-btn--primary nb-btn--block">
              New portfolio
            </Link>
          </Reveal>

          <Reveal as="section" index={3} className="nb-card" aria-labelledby="claims">
            <h2 id="claims" className="nb-h2 nb-h2--side" style={{ marginBottom: 8 }}>
              Claims
            </h2>
            {book.openClaims.length > 0 ? (
              <dl className="nb-rows">
                {book.openClaims.slice(0, 3).map((c) => (
                  <div key={c.claimId.toString()}>
                    <dt className="nb-num">Claim #{c.claimId.toString()}</dt>
                    <dd>{(CLAIM_STATUS_LABEL[c.status] ?? 'Not read') + ' ' + String.fromCharCode(183) + ' ' + formatDollars(c.requestedAmount)}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="nb-hint" style={{ margin: '0 0 4px' }}>
                {book.claimsLoading ? 'Reading' : 'No open claim.'}
              </p>
            )}
            <Link href="/app/my-company/claims" className="nb-btn nb-btn--secondary nb-btn--block" style={{ marginTop: 16 }}>
              File a claim
            </Link>
          </Reveal>

          <Reveal as="section" index={4} className="nb-card" aria-labelledby="record">
            <h2 id="record" className="nb-h2 nb-h2--side" style={{ marginBottom: 8 }}>
              Reinsurer record
            </h2>
            <p className="nb-hint" style={{ margin: '0 0 16px' }}>
              Your application, its status and the bordereaux you sent.
            </p>
            <Link href="/app/cedant/dashboard" className="nb-link">
              Open the Reinsurer record
            </Link>
          </Reveal>
        </aside>
      </div>
    </>
  );
}
