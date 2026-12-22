'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useAccount } from 'wagmi';
import { Check } from 'lucide-react';
import { Intro } from '@/components/nb/Intro';
import { BackLink, LoadError, Status } from '@/components/nb/ui';
import { useSignIn } from '@/components/nb/SignIn';
import { IdentityVerificationAction } from '@/components/kyb/IdentityVerificationAction';
import { VerificationBeforeSubmit } from '@/components/kyb/VerificationBeforeSubmit';
import { TestDollarFaucet } from '@/components/deposit/TestDollarFaucet';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { useApplicantApplications } from '@/hooks/useApplicantApplications';
import { useStartVerification } from '@/hooks/useStartVerification';
import { usePortfolioSummary } from '@/hooks/usePortfolioSummary';
import { kybApplicationPayloadSchema, KYB_CHAIN_ID, type KybApplicationPayload, type KybApplicantType } from '@/lib/kyb/schema';
import { sameWallet, submitBlocker } from '@/lib/kyb/applicant-journey';
import {
  ACCESS_ROLES,
  accessProgress,
  accessRole,
  accessStepLabels,
  roleOfType,
  verificationWord,
  type AccessProgress,
  type AccessRole,
} from '@/lib/access/steps';
import { shortAddress } from '@/lib/nb/format';

// Who may do what is decided on chain. This page sends the application to the
// application service, where it is reviewed; the approval on chain is a separate act.

const BUSINESS_TYPES = ['Property and casualty', 'Life and health', 'Marine and aviation', 'Catastrophe', 'Cyber and technology', 'Parametric', 'Reinsurer', 'Other'];
const INVESTOR_TYPES = ['Pension fund', 'Insurance or reinsurance company', 'Sovereign wealth or endowment', 'Hedge fund', 'Family office', 'Asset manager', 'Bank or treasury', 'Other'];
const JURISDICTIONS = ['Bahamas', 'Saint Kitts and Nevis', 'Cayman Islands', 'Bermuda', 'Luxembourg', 'Switzerland', 'United Kingdom', 'United States', 'Singapore', 'Other'];

const OPENING_LABEL = 'Confirm in your wallet: Didit opens next…';

const EMPTY = {
  name: '',
  kind: '',
  jurisdiction: '',
  contactName: '',
  contactEmail: '',
  wallet: '',
  // More details
  entityType: '',
  licence: '',
  size: '',
  website: '',
  strategy: '',
  notes: '',
  agreed: false,
};
type Form = typeof EMPTY;

/** What each role is asked, in its own words. The fields sent are the same. */
const COPY: Record<AccessRole, { name: string; namePlaceholder: string; kind: string; kinds: string[] | null; size: string; licence: string; notes: string }> = {
  investor: { name: 'Institution name', namePlaceholder: 'Legal name of the institution', kind: 'Investor type', kinds: INVESTOR_TYPES, size: 'Assets under management, USD', licence: 'Regulator and licence', notes: 'Mandate' },
  reinsurer: { name: 'Company name', namePlaceholder: 'Legal name of the company', kind: 'Line of business', kinds: BUSINESS_TYPES, size: 'Portfolio to cede, USD', licence: 'Licence number', notes: 'About the portfolio' },
  syndicate: { name: 'Entity name', namePlaceholder: 'Legal name of the entity', kind: 'Entity type', kinds: null, size: 'Assets under management, USD', licence: 'Licence number', notes: 'About the entity' },
};

function payloadOf(role: AccessRole, type: KybApplicantType, form: Form, wallet: string): KybApplicationPayload {
  const tagged = (tag: string, text: string) => (tag ? (tag + ' ' + text).trim() : text);
  const description =
    role === 'investor'
      ? [form.kind ? '[Investor type: ' + form.kind + ']' : '', form.agreed ? '[Qualified/Professional investor: confirmed]' : '', form.notes].filter(Boolean).join(' ').trim()
      : role === 'reinsurer'
        ? tagged(form.kind ? '[Insurance type: ' + form.kind + ']' : '', form.notes)
        : tagged(form.strategy ? '[Strategy: ' + form.strategy + ']' : '', form.notes);
  return {
    applicantType: type,
    walletAddress: wallet,
    companyName: form.name,
    legalEntityType: role === 'reinsurer' ? form.entityType || form.kind : form.kind,
    jurisdiction: form.jurisdiction,
    licenseNumber: form.licence,
    declaredPortfolio: form.size,
    contactName: form.contactName,
    contactEmail: form.contactEmail,
    website: form.website,
    description,
    chainId: KYB_CHAIN_ID,
  };
}

export default function GetAccessPage() {
  // The role can be named in the address, which needs a Suspense boundary.
  return (
    <Suspense fallback={<Frame><span className="nb-skel" style={{ height: 420 }} aria-hidden="true" /></Frame>}>
      <GetAccess />
    </Suspense>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Intro>
        <BackLink href="/app">Back to Market</BackLink>
        <h1 className="nb-title">Get access</h1>
      </Intro>
      <div className="nb-wrap nb-body">
        {children}
        <p className="nb-muted" style={{ margin: '32px 0 0', fontSize: 15 }}>
          For institutions only. The review is manual.{' '}
          <Link href="/learn/legal/kycaml" className="nb-link" style={{ marginLeft: 8, fontWeight: 500 }}>
            What we check
          </Link>
        </p>
      </div>
    </>
  );
}

function GetAccess() {
  const { address, isConnected } = useAccount();
  const connectedWallet = isConnected ? address : undefined;
  const { openSignIn } = useSignIn();
  const asked = accessRole(useSearchParams().get('role'));

  const access = useProtocolAccess();
  const applicant = useApplicantApplications();
  const verification = useStartVerification();
  const portfolio = usePortfolioSummary();

  // The role: the one named in the address, else the one already applied for, else Investor.
  const [chosen, setChosen] = useState<AccessRole | null>(asked);
  const role: AccessRole = chosen ?? (applicant.applications[0] ? roleOfType(applicant.applications[0].applicantType) : 'investor');
  const type = ACCESS_ROLES.find((r) => r.id === role)!.type;
  const copy = COPY[role];

  const [form, setForm] = useState<Form>(EMPTY);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  const formWallet = form.wallet || address || '';

  // 'opening': the application is saved and the verification is on its way.
  // 'unavailable': the application service did not answer. It is said, never passed off as sent.
  type SubmitState = 'idle' | 'submitting' | 'opening' | 'error' | 'unavailable';
  const [submitState, setSubmitState] = useState<SubmitState>('idle');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [step, setStep] = useState<'form' | 'submitted'>('form');
  const [noticesRead, setNoticesRead] = useState(false);
  const [sent, setSent] = useState<{ applicantType: KybApplicantType; walletAddress: string; name: string } | null>(null);
  const sending = submitState === 'submitting' || submitState === 'opening';
  const verificationOffered = applicant.identity?.available === true;

  const blocker = submitBlocker({
    identity: applicant.identity,
    loading: applicant.state === 'loading',
    connectedWallet,
    formWallet,
    acknowledged: noticesRead,
  });

  // Coming back from the provider with the Back button can restore the form as it was
  // left: show where the application stands instead.
  const leftForProvider = useRef(false);
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (!event.persisted || !leftForProvider.current) return;
      leftForProvider.current = false;
      setSubmitState('idle');
      setStep('submitted');
    };
    window.addEventListener('pageshow', restored);
    return () => window.removeEventListener('pageshow', restored);
  }, []);

  const submitApplication = async (payload: KybApplicationPayload) => {
    const parsed = kybApplicationPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      setSubmitState('error');
      setSubmitError('Check the form: ' + parsed.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join('; '));
      return;
    }
    setSubmitState('submitting');
    setSubmitError(null);
    try {
      const res = await fetch('/api/kyb/applications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed.data),
      });
      if (res.status === 503) {
        setSubmitState('unavailable');
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSubmitState('error');
        setSubmitError(
          typeof data.error === 'string' ? (data.issues ? data.error + ': ' + (data.issues as string[]).join('; ') : data.error) : 'The application was not sent. Try again.',
        );
        return;
      }
      const { applicantType, walletAddress, companyName } = parsed.data;
      setSent({ applicantType, walletAddress, name: companyName });
      // The direct path: from the form to the provider's page, with only the wallet's
      // confirmation in between.
      if (verificationOffered && noticesRead && sameWallet(walletAddress, connectedWallet)) {
        setSubmitState('opening');
        leftForProvider.current = true;
        const result = await verification.start(applicantType, walletAddress);
        if (result?.kind === 'redirect') return;
        leftForProvider.current = false;
      }
      // Reached only when the verification did not open (signature refused, a failure,
      // nothing to open, or not offered): the next screen says so and keeps the button.
      setSubmitState('idle');
      setStep('submitted');
      void applicant.refetch();
    } catch {
      setSubmitState('error');
      setSubmitError('The application was not sent: the network did not answer. Try again.');
    }
  };

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitApplication(payloadOf(role, type, form, formWallet));
  };

  // Where this wallet stands for the chosen role.
  const onChain = access.status === 'onchain';
  const approved = onChain && (role === 'investor' ? access.isCompliantLP : role === 'reinsurer' ? access.isCedant : access.isCurator);
  const recorded = applicant.applications.find((a) => a.applicantType === type) ?? null;
  const justSent = step === 'submitted' && sent?.applicantType === type ? { status: 'submitted' as const, verification: null } : null;
  const application = recorded ?? justSent;
  const started = role === 'investor' && !portfolio.loading && portfolio.totalValue > 0n;
  const progress = accessProgress({ application, approved, started });
  const checking = isConnected && step === 'form' && (applicant.state === 'loading' || access.status === 'loading');
  const labels = accessStepLabels(role);
  const roleTitle = ACCESS_ROLES.find((r) => r.id === role)!.title;
  const applicationWallet = sent?.walletAddress ?? address ?? '';

  const status = <YourStatus progress={progress} labels={labels} />;

  if (checking) {
    return (
      <Frame>
        <div className="nb-cols" aria-hidden="true">
          <span className="nb-skel" style={{ height: 300 }} />
          <span className="nb-skel" style={{ height: 300 }} />
        </div>
      </Frame>
    );
  }

  if (progress.stage === 'apply') {
    return (
      <Frame>
        <div className="nb-cols nb-cols--form">
          <div className="nb-stack">
            {status}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="nb-pageimg" src="/nb/pages/get-access.webp" alt="" aria-hidden="true" width={420} height={197} />
          </div>

          <form className="nb-card nb-form" onSubmit={onSubmit}>
            <h2 className="nb-h2">Who are you applying as?</h2>
            <div className="nb-choices" role="group" aria-label="Applying as" data-track-section="apply_role_cards">
              {ACCESS_ROLES.map((r) => (
                <button key={r.id} type="button" className="nb-option" aria-pressed={role === r.id} disabled={sending} onClick={() => setChosen(r.id)}>
                  <strong>{r.title}</strong>
                  <span>{r.line}</span>
                </button>
              ))}
            </div>

            {isConnected && applicant.state === 'unavailable' && <LoadError onRetry={() => void applicant.refetch()} />}

            <div className="nb-fields">
              <Field label={copy.name}>
                {(id) => <input id={id} className="nb-input" required minLength={2} placeholder={copy.namePlaceholder} value={form.name} onChange={(e) => set('name', e.target.value)} />}
              </Field>
              <Field label={copy.kind}>
                {(id) =>
                  copy.kinds ? (
                    <select id={id} className="nb-input" required value={form.kind} onChange={(e) => set('kind', e.target.value)}>
                      <option value="">Select</option>
                      {copy.kinds.map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input id={id} className="nb-input" required placeholder="Asset manager, managing agent" value={form.kind} onChange={(e) => set('kind', e.target.value)} />
                  )
                }
              </Field>
              <Field label="Jurisdiction">
                {(id) => (
                  <select id={id} className="nb-input" required value={form.jurisdiction} onChange={(e) => set('jurisdiction', e.target.value)}>
                    <option value="">Select</option>
                    {JURISDICTIONS.map((j) => (
                      <option key={j} value={j}>
                        {j}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label="Contact name">
                {(id) => <input id={id} className="nb-input" required minLength={2} autoComplete="name" placeholder="Name and surname" value={form.contactName} onChange={(e) => set('contactName', e.target.value)} />}
              </Field>
              <Field label="Contact email">
                {(id) => <input id={id} className="nb-input" required type="email" autoComplete="email" placeholder="name@institution.com" value={form.contactEmail} onChange={(e) => set('contactEmail', e.target.value)} />}
              </Field>
              <Field label="Wallet to approve" wide={false}>
                {(id) => <input id={id} className="nb-input nb-num" required placeholder="0x" spellCheck={false} value={formWallet} onChange={(e) => set('wallet', e.target.value.trim())} />}
              </Field>
            </div>

            <details className="nb-more">
              <summary>More details</summary>
              <div className="nb-fields">
                {role === 'reinsurer' && (
                  <Field label="Legal entity type">
                    {(id) => <input id={id} className="nb-input" placeholder="Limited company, mutual" value={form.entityType} onChange={(e) => set('entityType', e.target.value)} />}
                  </Field>
                )}
                <Field label={copy.licence}>
                  {(id) => <input id={id} className="nb-input" value={form.licence} onChange={(e) => set('licence', e.target.value)} />}
                </Field>
                <Field label={copy.size}>
                  {(id) => <input id={id} className="nb-input" inputMode="decimal" placeholder="250,000,000" value={form.size} onChange={(e) => set('size', e.target.value)} />}
                </Field>
                <Field label="Website">
                  {(id) => <input id={id} className="nb-input" type="url" placeholder="https://" value={form.website} onChange={(e) => set('website', e.target.value)} />}
                </Field>
                {role === 'syndicate' && (
                  <Field label="Strategy">
                    {(id) => <input id={id} className="nb-input" placeholder="Lines, regions, target loss ratio" value={form.strategy} onChange={(e) => set('strategy', e.target.value)} />}
                  </Field>
                )}
                <Field label={copy.notes} wide>
                  {(id) => <textarea id={id} className="nb-input" rows={4} maxLength={3500} value={form.notes} onChange={(e) => set('notes', e.target.value)} />}
                </Field>
              </div>
            </details>

            <label className="nb-check">
              <input type="checkbox" required checked={form.agreed} onChange={(e) => set('agreed', e.target.checked)} />
              <span>
                {role === 'investor'
                  ? 'I confirm the applicant is a qualified institutional investor, not a retail participant, and I accept the '
                  : 'I confirm the information is accurate and I accept the '}
                <Link href="/terms" target="_blank" className="nb-link">
                  Terms
                </Link>{' '}
                and the{' '}
                <Link href="/privacy" target="_blank" className="nb-link">
                  Privacy Policy
                </Link>
                .
              </span>
            </label>

            <VerificationBeforeSubmit identity={applicant.identity} blocker={blocker} connectedWallet={connectedWallet} acknowledged={noticesRead} onAcknowledge={setNoticesRead} />

            {submitState === 'error' && submitError && (
              <p className="nb-notice nb-notice--danger" role="alert">
                {submitError}
              </p>
            )}
            {submitState === 'unavailable' && (
              <p className="nb-notice nb-notice--danger" role="alert">
                Applications cannot be received right now. Nothing was sent. Try again in a moment.
              </p>
            )}

            <div>
              <button type="submit" className="nb-btn nb-btn--primary" disabled={sending || !form.agreed || blocker !== null} data-busy={sending}>
                {submitState === 'opening' ? OPENING_LABEL : sending ? 'Submitting' : verificationOffered ? 'Submit and verify company' : 'Submit application'}
              </button>
            </div>
          </form>
        </div>
      </Frame>
    );
  }

  const word = verificationWord(application?.verification ?? null);
  const others = ACCESS_ROLES.filter((r) => r.id !== role);

  return (
    <Frame>
      <div className="nb-cols">
        <div className="nb-stack">
          <section className="nb-card">
            <div className="nb-card__head">
              <h2 className="nb-h2">{progress.stage === 'verify' ? labels[1] : progress.stage === 'review' ? labels[2] : progress.stage === 'declined' ? labels[0] : labels[3]}</h2>
              {progress.stage === 'verify' ? (
                <Status tone={word.tone}>{word.label}</Status>
              ) : progress.stage === 'review' ? (
                <Status tone="neutral">In review</Status>
              ) : progress.stage === 'declined' ? (
                <Status tone="danger">Not approved</Status>
              ) : (
                <Status>Approved</Status>
              )}
            </div>

            <dl className="nb-rows">
              <div>
                <dt>Applying as</dt>
                <dd>{roleTitle}</dd>
              </div>
              {sent?.applicantType === type && (
                <div>
                  <dt>Institution</dt>
                  <dd>{sent.name}</dd>
                </div>
              )}
              {applicationWallet && (
                <div>
                  <dt>Wallet</dt>
                  <dd title={applicationWallet}>{shortAddress(applicationWallet)}</dd>
                </div>
              )}
            </dl>

            {progress.stage === 'verify' &&
              (!verificationOffered ? (
                <p className="nb-muted nb-lead">We review your application and write to your contact email.</p>
              ) : sameWallet(applicationWallet, connectedWallet) ? (
                <div className="nb-lead">
                  <IdentityVerificationAction
                    walletAddress={applicationWallet}
                    applicantType={type}
                    verification={application?.verification ?? null}
                    testMode={applicant.identity?.testMode ?? false}
                    runner={verification}
                    initiallyAcknowledged={noticesRead}
                  />
                </div>
              ) : (
                <p className="nb-muted nb-lead">To verify your company, sign in with the wallet of this application.</p>
              ))}
            {progress.stage === 'review' && <p className="nb-muted nb-lead">Your company is verified. We approve your wallet next and write to your contact email.</p>}
            {progress.stage === 'declined' && <p className="nb-muted nb-lead">This application was not approved. Write to us if something has changed.</p>}
            {progress.stage === 'approved' && (
              <p className="nb-muted nb-lead">
                {role === 'investor' ? 'Your wallet is approved. Choose a vault and make your first deposit.' : role === 'reinsurer' ? 'Your wallet is approved. Set up your company, then cede your first portfolio.' : 'Your wallet is approved. Create your first vault.'}
              </p>
            )}
            {progress.stage === 'complete' && <p className="nb-muted nb-lead">You are all set. Your positions are in your Portfolio.</p>}

            <div className="nb-actions">
              {progress.stage === 'verify' && verificationOffered && !isConnected && (
                <button type="button" className="nb-btn nb-btn--primary" onClick={openSignIn}>
                  Sign in
                </button>
              )}
              {(progress.stage === 'verify' || progress.stage === 'review') && (
                <Link href="/app" className="nb-btn nb-btn--secondary">
                  Browse the market
                </Link>
              )}
              {progress.stage === 'declined' && (
                <Link href="/app/contact" className="nb-btn nb-btn--primary">
                  Contact us
                </Link>
              )}
              {progress.stage === 'approved' && role === 'investor' && (
                <Link href="/app" className="nb-btn nb-btn--primary">
                  Go to Market
                </Link>
              )}
              {progress.stage === 'approved' && role === 'reinsurer' && (
                <Link href="/app/cedant/onboard" className="nb-btn nb-btn--primary">
                  Set up your company
                </Link>
              )}
              {progress.stage === 'approved' && role === 'syndicate' && (
                <Link href="/app/create-vault" className="nb-btn nb-btn--primary">
                  Create your vault
                </Link>
              )}
              {progress.stage === 'complete' && (
                <>
                  <Link href="/app/portfolio" className="nb-btn nb-btn--primary">
                    Go to Portfolio
                  </Link>
                  <Link href="/app" className="nb-btn nb-btn--secondary">
                    Go to Market
                  </Link>
                </>
              )}
            </div>

            {progress.stage === 'approved' && role === 'investor' && KYB_CHAIN_ID === 84532 && (
              <div className="nb-dpanel__faucet" style={{ marginTop: 20 }}>
                <span className="nb-hint">On the testnet you deposit test USDC.</span>
                <TestDollarFaucet />
              </div>
            )}
          </section>

          <p className="nb-muted" style={{ margin: 0, fontSize: 14 }}>
            Applying for another role?{' '}
            {others.map((r, i) => (
              <span key={r.id}>
                {i > 0 && ' or '}
                <button type="button" className="nb-link nb-link--button" onClick={() => setChosen(r.id)}>
                  {r.title}
                </button>
              </span>
            ))}
          </p>
        </div>

        <aside className="nb-side">{status}</aside>
      </div>
    </Frame>
  );
}

function YourStatus({ progress, labels }: { progress: AccessProgress; labels: readonly string[] }) {
  const allDone = progress.stage === 'complete';
  return (
    <section className="nb-card" aria-label="Your status">
      <h2 className="nb-h2 nb-h2--side">Your status</h2>
      <p className="nb-muted" style={{ margin: '2px 0 16px', fontSize: 14 }}>
        {allDone ? 'All four steps done' : 'Step ' + progress.step + ' of 4'}
      </p>
      <ol className="nb-steps">
        {labels.map((label, i) => {
          const state = progress.states[i];
          return (
            <li key={label} data-state={state} aria-current={state === 'current' ? 'step' : undefined}>
              <span className="nb-steps__mark" aria-hidden="true">
                {state === 'done' ? <Check size={14} /> : i + 1}
              </span>
              <span>{label}</span>
              <span className="nb-sr">{state === 'done' ? ', done' : state === 'current' ? ', current step' : ', to do'}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Field({ label, wide = false, children }: { label: string; wide?: boolean; children: (id: string) => React.ReactNode }) {
  const id = 'ga-' + label.toLowerCase().replace(/[^a-z]+/g, '-');
  return (
    <div className={wide ? 'nb-field nb-field--wide' : 'nb-field'}>
      <label className="nb-label" htmlFor={id}>
        {label}
      </label>
      {children(id)}
    </div>
  );
}
