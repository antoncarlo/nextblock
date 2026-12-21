'use client';

import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { Upload } from 'lucide-react';
import { Reveal } from '@/components/nb/Reveal';
import { Intro } from '@/components/nb/Intro';
import { BackLink } from '@/components/nb/ui';
import { WorkspaceGate } from '@/components/workspace/Gate';
import { ActionNotice, COVER_STEPS, Field } from '@/components/workspace/parts';
import { usePortfolioActions } from '@/hooks/usePortfolioActions';
import { usePortfolioDraft } from '@/hooks/usePortfolioDraft';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { STRUCTURE_LABEL, type StructureType } from '@/lib/portfolio/form';
import { plainTxError } from '@/lib/nb/tx';

const BACK = '/app/my-company/portfolios';
const SHEETS = '.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export default function NewPortfolioPage() {
  return (
    <WorkspaceGate area="reinsurer">
      <NewPortfolio />
    </WorkspaceGate>
  );
}

function NewPortfolio() {
  const access = useProtocolAccess();
  const actions = usePortfolioActions();
  const draft = usePortfolioDraft(actions.submitPortfolio);
  const { form, set, pin } = draft;
  const done = useRef<HTMLDivElement>(null);
  const busy = actions.isPending || actions.isConfirming;

  useEffect(() => {
    if (actions.isSuccess) done.current?.focus();
  }, [actions.isSuccess]);

  return (
    <>
      <Intro image="ship">
        <BackLink href={BACK}>Back to Portfolios</BackLink>
        <h1 className="nb-title">New portfolio</h1>
      </Intro>

      <div className="nb-wrap nb-body nb-cols" data-track-section="reinsurer_new_portfolio">
        <form
          className="nb-stack"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            draft.send();
          }}
        >
          <Reveal as="section" index={0} className="nb-card" aria-labelledby="documents">
            <h2 id="documents" className="nb-h2" style={{ marginBottom: 6 }}>
              Documents
            </h2>
            <p className="nb-hint" style={{ margin: '0 0 16px' }}>
              A bordereau fills the terms below from its own rows. One file is recorded with the portfolio: the last one you upload. It stays confidential.
            </p>
            <div className="nb-uploads">
              <label className="nb-upload">
                <Upload size={20} aria-hidden="true" />
                <strong>Bordereau</strong>
                <span>Upload file, Excel or CSV</span>
                <input type="file" className="nb-sr" accept={SHEETS} disabled={pin.kind === 'pinning'} onChange={(e) => void draft.importBordereau(e.target.files?.[0])} />
              </label>
              <label className="nb-upload">
                <Upload size={20} aria-hidden="true" />
                <strong>Treaty</strong>
                <span>Upload file</span>
                <input type="file" className="nb-sr" disabled={pin.kind === 'pinning'} onChange={(e) => void draft.pinFile(e.target.files?.[0])} />
              </label>
            </div>
            <div aria-live="polite">
              {pin.kind === 'pinning' && (
                <p className="nb-notice" style={{ marginTop: 16 }}>
                  Sign the message in your wallet to store {pin.file}.
                </p>
              )}
              {pin.kind === 'done' && (
                <p className="nb-notice" style={{ marginTop: 16 }}>
                  On record: {pin.file}
                </p>
              )}
              {pin.kind === 'error' && (
                <p className="nb-notice nb-notice--danger" role="alert" style={{ marginTop: 16 }}>
                  {pin.message}
                </p>
              )}
              {draft.bordereauError && (
                <p className="nb-notice nb-notice--danger" role="alert" style={{ marginTop: 16 }}>
                  {draft.bordereauError}
                </p>
              )}
              {draft.bordereau && (
                <div className="nb-notice" style={{ marginTop: 16, display: 'block' }}>
                  {draft.bordereau.policyCount === 1 ? '1 policy row read.' : draft.bordereau.policyCount + ' policy rows read.'} The terms below are filled from them: check them before you submit.
                  {draft.bordereau.warnings.length > 0 && (
                    <ul style={{ margin: '8px 0 0', paddingLeft: 20 }}>
                      {draft.bordereau.warnings.map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </Reveal>

          <Reveal as="section" index={1} className="nb-card" aria-labelledby="terms">
            <h2 id="terms" className="nb-h2" style={{ marginBottom: 20 }}>
              Terms
            </h2>
            <div className="nb-fields">
              <Field label="Portfolio name">
                {(id) => <input id={id} className="nb-input" required value={form.name} onChange={(e) => set('name', e.target.value)} />}
              </Field>
              <Field label="Country">
                {(id) => <input id={id} className="nb-input" required placeholder="Germany" value={form.jurisdiction} onChange={(e) => set('jurisdiction', e.target.value)} />}
              </Field>
              <Field label="Line of business">
                {(id) => <input id={id} className="nb-input" required placeholder="Cyber, property catastrophe" value={form.lineOfBusiness} onChange={(e) => set('lineOfBusiness', e.target.value)} />}
              </Field>
              <Field label="Structure">
                {(id) => (
                  <select id={id} className="nb-input" value={form.structureType} onChange={(e) => set('structureType', Number(e.target.value) as StructureType)}>
                    {Object.entries(STRUCTURE_LABEL).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label.replace(' / ', ' or ')}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label="Cover limit (USDC)">
                {(id) => <input id={id} className="nb-input nb-num" required inputMode="decimal" placeholder="5000000" value={form.coverageLimit} onChange={(e) => set('coverageLimit', e.target.value.replace(/[^0-9.]/g, ''))} />}
              </Field>
              <Field label="Ceded premium (USDC)">
                {(id) => <input id={id} className="nb-input nb-num" required inputMode="decimal" placeholder="150000" value={form.cededPremium} onChange={(e) => set('cededPremium', e.target.value.replace(/[^0-9.]/g, ''))} />}
              </Field>
              <Field label="Cover starts">
                {(id) => <input id={id} className="nb-input" type="date" required value={form.inceptionDate} onChange={(e) => set('inceptionDate', e.target.value)} />}
              </Field>
              <Field label="Cover ends">
                {(id) => <input id={id} className="nb-input" type="date" required value={form.expiryDate} onChange={(e) => set('expiryDate', e.target.value)} />}
              </Field>
            </div>
          </Reveal>

          {draft.errors.length > 0 && (
            <div className="nb-notice nb-notice--danger" role="alert" style={{ display: 'block' }}>
              <strong>Before you submit</strong>
              <ul style={{ margin: '8px 0 0', paddingLeft: 20 }}>
                {draft.errors.map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          <ActionNotice wrongNetwork={actions.isWrongChain} error={actions.error ? plainTxError(actions.error, 'Nothing was submitted.') : null} done={false} />

          {actions.isSuccess ? (
            <div ref={done} tabIndex={-1} className="nb-notice" role="status" style={{ display: 'block' }}>
              <strong>Submitted for review.</strong> A Syndicate reads it next. You will see its status among your portfolios.{' '}
              <Link href={BACK} className="nb-link">
                Back to Portfolios
              </Link>
            </div>
          ) : (
            <div>
              <button type="submit" className="nb-btn nb-btn--primary" disabled={busy || pin.kind === 'pinning' || !access.isCedant}>
                {busy ? 'Confirm in your wallet' : 'Submit for review'}
              </button>
              {!access.isCedant && (
                <p className="nb-hint" style={{ margin: '12px 0 0' }}>
                  Only a Reinsurer submits a portfolio.
                </p>
              )}
            </div>
          )}
        </form>

        <aside className="nb-stack">
          <Reveal as="section" index={2} className="nb-card" aria-labelledby="steps">
            <h2 id="steps" className="nb-h2 nb-h2--side" style={{ marginBottom: 8 }}>
              Steps
            </h2>
            <ol className="nb-steps">
              {COVER_STEPS.map((step, i) => {
                const state = actions.isSuccess ? (i === 0 ? 'done' : i === 1 ? 'current' : 'todo') : i === 0 ? 'current' : 'todo';
                return (
                  <li key={step} data-state={state} aria-current={state === 'current' ? 'step' : undefined}>
                    <span className="nb-steps__mark" aria-hidden="true">
                      {i + 1}
                    </span>
                    <span>{step}</span>
                  </li>
                );
              })}
            </ol>
          </Reveal>
        </aside>
      </div>
    </>
  );
}
