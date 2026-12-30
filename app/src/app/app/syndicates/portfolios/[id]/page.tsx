'use client';

import { use, useEffect, useState } from 'react';
import { useAccount, useChainId } from 'wagmi';
import { Reveal } from '@/components/nb/Reveal';
import { Intro, Figures } from '@/components/nb/Intro';
import { BackLink, Empty } from '@/components/nb/ui';
import { WorkspaceGate } from '@/components/workspace/Gate';
import { ActionNotice, Field, PortfolioStatus, portfolioName } from '@/components/workspace/parts';
import { usePortfolioActions } from '@/hooks/usePortfolioActions';
import { usePortfolioDocument } from '@/hooks/usePortfolioDocument';
import { STRUCTURE_LABEL, usePortfoliosById, type PortfolioView } from '@/hooks/usePortfolioRegistry';
import { usePremiumStanding } from '@/hooks/usePremiumStanding';
import { useReinsurerName } from '@/hooks/useReinsurerName';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { engravingForLine } from '@/lib/nb/engravings';
import { formatDay, formatDollars, shortAddress } from '@/lib/nb/format';
import { explorerAddress, plainTxError } from '@/lib/nb/tx';
import { mayKnowWhatIsOwed } from '@/lib/premium/owed';
import { PORTFOLIO, lossBps } from '@/lib/workspace/figures';

const BACK = '/app/syndicates/portfolios';

export default function PortfolioReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <WorkspaceGate area="syndicate">
      <Review id={id} />
    </WorkspaceGate>
  );
}

function Review({ id }: { id: string }) {
  // One portfolio is read, not the whole registry.
  const { portfolios, isLoading, refetch } = usePortfoliosById(/^\d+$/.test(id) ? [BigInt(id)] : []);
  const portfolio = portfolios.find((p) => p.portfolioId.toString() === id);

  if (!portfolio) {
    return (
      <>
        <Intro image="syndicate">
          <BackLink href={BACK}>Back to Portfolios</BackLink>
          <h1 className="nb-title">{isLoading ? 'Reading' : 'Portfolio not found'}</h1>
        </Intro>
        {!isLoading && (
          <div className="nb-wrap nb-body">
            <Reveal as="section" index={0} className="nb-card" style={{ maxWidth: 640 }}>
              <Empty title="There is no portfolio with this number" />
            </Reveal>
          </div>
        )}
      </>
    );
  }

  return <Found portfolio={portfolio} refetch={() => void refetch()} />;
}

function Found({ portfolio: p, refetch }: { portfolio: PortfolioView; refetch: () => void }) {
  const chainId = useChainId();
  const { address } = useAccount();
  const access = useProtocolAccess();
  const actions = usePortfolioActions();
  const document = usePortfolioDocument(p.documentHash);
  const [loss, setLoss] = useState('');
  const [reason, setReason] = useState('');
  const [rejecting, setRejecting] = useState(false);

  const mayKnow = mayKnowWhatIsOwed({ viewer: address, cedant: p.cedant, isOwner: access.isOwner });
  const standing = usePremiumStanding(mayKnow ? [p.portfolioId] : []).standing.get(p.portfolioId.toString());

  const mayReadName = access.isCurator || access.isOwner;
  const company = useReinsurerName(mayReadName ? address : undefined, p.cedant);

  const lineArt = engravingForLine(p.lineOfBusiness);
  const busy = actions.isPending || actions.isConfirming;
  const canDecide = access.isCurator;
  const bps = lossBps(loss);
  const open = p.status === PORTFOLIO.SUBMITTED || p.status === PORTFOLIO.UNDER_REVIEW;

  useEffect(() => {
    if (actions.isSuccess) refetch();
    // The list is read again once, when the receipt says the transaction went through.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actions.isSuccess]);

  return (
    <>
      <Intro image={lineArt === 'ship' ? 'syndicate' : lineArt}>
        <BackLink href={BACK}>Back to Portfolios</BackLink>
        <h1 className="nb-title">{portfolioName(p)}</h1>
        <Figures
          items={[
            { label: 'Cover limit', value: formatDollars(p.coverageLimit) },
            { label: 'Premium', value: formatDollars(p.cededPremium) },
            { label: 'Line', value: p.lineOfBusiness || 'Not stated' },
            { label: 'Country', value: p.jurisdiction || 'Not stated' },
          ]}
        />
      </Intro>

      <div className="nb-wrap nb-body nb-cols" data-track-section="syndicate_review">
        <div className="nb-stack">
          <Reveal as="section" index={1} className="nb-card" aria-labelledby="terms">
            <h2 id="terms" className="nb-h2" style={{ marginBottom: 8 }}>
              Terms
            </h2>
            <dl className="nb-rows">
              <div>
                <dt>Structure</dt>
                <dd>{STRUCTURE_LABEL[p.structureType] ?? 'Not stated'}</dd>
              </div>
              <div>
                <dt>Cover period</dt>
                <dd>{formatDay(p.inceptionTime) + ' to ' + formatDay(p.expiryTime)}</dd>
              </div>
              <div>
                <dt>Reinsurer</dt>
                <dd className="nb-reinsurer">
                  {company.result.state === 'ready' && <span className="nb-reinsurer__name">{company.result.name}</span>}
                  <a className="nb-link nb-num" href={explorerAddress(chainId, p.cedant) ?? undefined} target="_blank" rel="noopener noreferrer">
                    {shortAddress(p.cedant)}
                  </a>
                  {mayReadName && company.result.state === 'closed' && (
                    <button type="button" className="nb-btn nb-btn--secondary nb-btn--sm" onClick={() => void company.show()} disabled={company.signing}>
                      {company.signing ? 'Check your wallet' : 'Show the Reinsurer name'}
                    </button>
                  )}
                  {company.result.state === 'loading' && <span className="nb-sub">Reading the name</span>}
                  {company.result.state === 'none' && <span className="nb-sub">No Reinsurer name on record for this wallet</span>}
                  {company.result.state === 'closed' && company.result.message && (
                    <span role="alert" className="nb-sub nb-reinsurer__error">
                      {company.result.message}
                    </span>
                  )}
                </dd>
              </div>
              <div>
                <dt>Submitted</dt>
                <dd>{formatDay(p.submittedAt)}</dd>
              </div>
              {p.status >= PORTFOLIO.APPROVED && p.status !== PORTFOLIO.REJECTED && (
                <div>
                  <dt>Expected loss</dt>
                  <dd>{(p.expectedLossBps / 100).toFixed(2)}%</dd>
                </div>
              )}
              {standing && (
                <div>
                  <dt>Premium still to pay</dt>
                  <dd>{formatDollars(standing.owed)}</dd>
                </div>
              )}
            </dl>
          </Reveal>

          <Reveal as="section" index={2} className="nb-card" aria-labelledby="documents">
            <h2 id="documents" className="nb-h2" style={{ marginBottom: 16 }}>
              Documents
            </h2>
            {document.onFile ? (
              <ul className="nb-docs">
                <li>
                  <span>Portfolio document</span>
                  <button type="button" className="nb-link nb-link--button" onClick={() => void document.open()} disabled={document.state === 'fetching' || !document.canSign}>
                    {document.state === 'fetching' ? 'Waiting for your signature' : 'View'}
                  </button>
                </li>
              </ul>
            ) : (
              <Empty title="No document on file" />
            )}
            {document.state === 'error' && (
              <p className="nb-notice nb-notice--danger" role="alert" style={{ marginTop: 16 }}>
                The document could not be opened. Only the Reinsurer who sent it and the Syndicates may read it.
              </p>
            )}
            {document.onFile && (
              <p className="nb-hint" style={{ margin: '16px 0 0' }}>
                The file is confidential. You sign a message to open it; the link lasts one minute.
              </p>
            )}
          </Reveal>
        </div>

        <aside className="nb-stack">
          <Reveal as="section" index={3} className="nb-card" aria-labelledby="decision">
            <div className="nb-card__head nb-card__head--wrap">
              <h2 id="decision" className="nb-h2 nb-h2--side">
                Decision
              </h2>
              <PortfolioStatus status={p.status} />
            </div>

            <div className="nb-form">
              {!canDecide ? (
                <p className="nb-hint" style={{ margin: 0 }}>
                  Only a Syndicate decides on a portfolio.
                </p>
              ) : p.status === PORTFOLIO.SUBMITTED ? (
                <>
                  <p className="nb-hint" style={{ margin: 0 }}>
                    Starting the review tells the Reinsurer the portfolio is being read.
                  </p>
                  <button type="button" className="nb-btn nb-btn--primary nb-btn--block" disabled={busy} onClick={() => actions.startReview(p.portfolioId)}>
                    {busy && !rejecting ? 'Confirm in your wallet' : 'Start review'}
                  </button>
                </>
              ) : p.status === PORTFOLIO.UNDER_REVIEW ? (
                <>
                  <Field label="Expected loss (%)" hint="Your estimate, between 0 and 100. It is recorded with the approval.">
                    {(fid) => <input id={fid} className="nb-input nb-num" inputMode="decimal" placeholder="35" value={loss} onChange={(e) => setLoss(e.target.value.replace(/[^0-9.]/g, ''))} />}
                  </Field>
                  <button type="button" className="nb-btn nb-btn--primary nb-btn--block" disabled={busy || bps === null} onClick={() => bps !== null && actions.approvePortfolio(p.portfolioId, bps)}>
                    {busy && !rejecting ? 'Confirm in your wallet' : 'Approve'}
                  </button>
                </>
              ) : p.status === PORTFOLIO.APPROVED ? (
                <>
                  <p className="nb-hint" style={{ margin: 0 }}>
                    Approved. Once active, a vault can carry it and the Reinsurer can pay the premium.
                  </p>
                  <button type="button" className="nb-btn nb-btn--primary nb-btn--block" disabled={busy} onClick={() => actions.activatePortfolio(p.portfolioId)}>
                    {busy ? 'Confirm in your wallet' : 'Activate'}
                  </button>
                </>
              ) : (
                <p className="nb-hint" style={{ margin: 0 }}>
                  {p.status === PORTFOLIO.REJECTED ? 'This portfolio was rejected. Nothing more to decide.' : 'This portfolio is decided. Nothing more to do here.'}
                </p>
              )}

              {canDecide && open && !rejecting && (
                <button type="button" className="nb-btn nb-btn--secondary nb-btn--block" disabled={busy} onClick={() => setRejecting(true)}>
                  Reject
                </button>
              )}
              {canDecide && open && rejecting && (
                <>
                  <Field label="Reason for rejecting" hint="The Reinsurer reads it. It is recorded on chain.">
                    {(fid) => <textarea id={fid} className="nb-input" rows={3} maxLength={280} value={reason} onChange={(e) => setReason(e.target.value)} />}
                  </Field>
                  <button type="button" className="nb-btn nb-btn--primary nb-btn--block" disabled={busy || reason.trim().length < 3} onClick={() => actions.rejectPortfolio(p.portfolioId, reason.trim())}>
                    {busy ? 'Confirm in your wallet' : 'Reject portfolio'}
                  </button>
                  <button type="button" className="nb-btn nb-btn--secondary nb-btn--block" disabled={busy} onClick={() => setRejecting(false)}>
                    Keep reviewing
                  </button>
                </>
              )}

              <ActionNotice
                wrongNetwork={canDecide && actions.isWrongChain}
                error={actions.error ? plainTxError(actions.error, 'Nothing changed.') : null}
                done={actions.isSuccess}
              />
            </div>
          </Reveal>
        </aside>
      </div>
    </>
  );
}
