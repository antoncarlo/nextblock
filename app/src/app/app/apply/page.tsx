'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useAccount } from 'wagmi';
import { useConnectModal } from '@rainbow-me/rainbowkit';
import { useProtocolAccess } from '@/hooks/useProtocolAccess';
import { DataSourceBadge, UnavailableNotice } from '@/components/shared/DataSourceBadge';
import {
  kybApplicationPayloadSchema,
  KYB_CHAIN_ID,
  isKybPending,
  type KybApplicationPayload,
  type KybApplicantType,
} from '@/lib/kyb/schema';
import { IdentityVerificationAction } from '@/components/kyb/IdentityVerificationAction';
import { VerificationBeforeSubmit } from '@/components/kyb/VerificationBeforeSubmit';
import { useApplicantApplications } from '@/hooks/useApplicantApplications';
import { useStartVerification } from '@/hooks/useStartVerification';
import { sameWallet, submitBlocker, type SubmitBlocker } from '@/lib/kyb/applicant-journey';

// Phase 9: the hardcoded frontend whitelists were removed. Authorization is
// resolved ON-CHAIN via ProtocolRoles (AUTHORIZED_CEDANT_ROLE /
// UNDERWRITING_CURATOR_ROLE) and ComplianceRegistry. This page submits the
// onboarding request to the KYB backend (instructional record, reviewed by
// the KYC Operator); on-chain role grants remain a separate authorized act
// after due diligence.

type Role = 'insurance' | 'syndicate manager' | 'lp' | null;
type Step = 'choose' | 'form' | 'submitted';

const INSURANCE_TYPES = [
  'Property & Casualty (P&C)',
  'Life & Health',
  'Marine & Aviation',
  'Catastrophe / Nat-Cat',
  'Cyber & Technology',
  'Parametric',
  'Reinsurer',
  'Other',
];

const INVESTOR_TYPES = [
  'Pension Fund',
  'Insurance / Reinsurance Company',
  'Sovereign Wealth / Endowment',
  'Hedge Fund',
  'Family Office',
  'Asset Manager',
  'Bank / Treasury',
  'Other',
];

const JURISDICTIONS = [
  'Saint Kitts & Nevis',
  'Cayman Islands',
  'Bermuda',
  'Luxembourg',
  'Switzerland',
  'United Kingdom',
  'United States',
  'Singapore',
  'Other',
];

const OPENING_LABEL = 'Confirm in your wallet: Didit opens next…';

export default function ApplyPage() {
  const { address, isConnected } = useAccount();
  const [role, setRole] = useState<Role>(null);
  const [step, setStep] = useState<Step>('choose');

  // Insurance Company form state
  const [insForm, setInsForm] = useState({
    companyName: '',
    legalEntity: '',
    jurisdiction: '',
    licenseNumber: '',
    insuranceType: '',
    portfolioSize: '',
    contactName: '',
    contactEmail: '',
    website: '',
    walletAddress: address ?? '',
    description: '',
    agreedTerms: false,
  });

  // Syndicate form state
  const [curForm, setCurForm] = useState({
    entityName: '',
    entityType: '',
    jurisdiction: '',
    licenseNumber: '',
    strategy: '',
    aum: '',
    contactName: '',
    contactEmail: '',
    website: '',
    walletAddress: address ?? '',
    description: '',
    agreedTerms: false,
  });

  // Institutional Liquidity Provider (LP) form state
  const [lpForm, setLpForm] = useState({
    entityName: '',
    investorType: '',
    jurisdiction: '',
    aum: '',
    regulator: '',
    contactName: '',
    contactEmail: '',
    website: '',
    walletAddress: address ?? '',
    mandate: '',
    qualifiedInvestor: false,
    agreedTerms: false,
  });

  // ON-CHAIN authorization status (ProtocolRoles); no frontend whitelist.
  const access = useProtocolAccess();
  const isInsuranceApproved = access.status === 'onchain' && access.isCedant;
  const isCuratorApproved = access.status === 'onchain' && access.isCurator;
  // LP "approved" = ComplianceRegistry whitelist eligibility (canReceive), not a
  // ProtocolRoles role.
  const isLpApproved = access.status === 'onchain' && access.isCompliantLP;
  const rolesUnavailable = access.status === 'unavailable';

  // Real submit pipeline state. 'unavailable' = backend not configured/down:
  // shown explicitly, never silently faked as success.
  // 'opening': the application is saved and the verification is on its way.
  type SubmitState = 'idle' | 'submitting' | 'opening' | 'error' | 'unavailable';
  const [submitState, setSubmitState] = useState<SubmitState>('idle');
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Applications of the connected wallet (status only, no PII), shared with the
  // app-wide reminder and the notification bell.
  const applicant = useApplicantApplications();
  const { openConnectModal } = useConnectModal();

  // Sending a form goes straight on to the company verification.
  const verification = useStartVerification();
  const [noticesRead, setNoticesRead] = useState(false);
  const [sent, setSent] = useState<{ applicantType: KybApplicantType; walletAddress: string } | null>(null);
  const connectedWallet = isConnected ? address : undefined;
  const blockerFor = (formWallet: string): SubmitBlocker | null =>
    submitBlocker({
      identity: applicant.identity,
      loading: applicant.state === 'loading',
      connectedWallet,
      formWallet: formWallet || address || '',
      acknowledged: noticesRead,
    });
  const insBlocker = blockerFor(insForm.walletAddress);
  const curBlocker = blockerFor(curForm.walletAddress);
  const lpBlocker = blockerFor(lpForm.walletAddress);
  const verificationOffered = applicant.identity?.available === true;

  const sending = submitState === 'submitting' || submitState === 'opening';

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
      setSubmitError(parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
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
          typeof data.error === 'string'
            ? data.issues
              ? `${data.error}: ${(data.issues as string[]).join('; ')}`
              : data.error
            : `HTTP ${res.status}`,
        );
        return;
      }
      const { applicantType, walletAddress } = parsed.data;
      setSent({ applicantType, walletAddress });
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
      // nothing to open, or not offered): this screen says so and keeps the button.
      setSubmitState('idle');
      setStep('submitted');
      void applicant.refetch();
    } catch {
      setSubmitState('error');
      setSubmitError('Network error while reaching the KYB backend.');
    }
  };

  const handleInsSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitApplication({
      applicantType: 'cedant',
      walletAddress: (insForm.walletAddress || address || '') as string,
      companyName: insForm.companyName,
      legalEntityType: insForm.legalEntity || insForm.insuranceType,
      jurisdiction: insForm.jurisdiction,
      licenseNumber: insForm.licenseNumber,
      declaredPortfolio: insForm.portfolioSize,
      contactName: insForm.contactName,
      contactEmail: insForm.contactEmail,
      website: insForm.website,
      description: insForm.insuranceType
        ? `[Insurance type: ${insForm.insuranceType}] ${insForm.description}`.trim()
        : insForm.description,
      chainId: KYB_CHAIN_ID,
    });
  };

  const handleCurSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitApplication({
      applicantType: 'curator',
      walletAddress: (curForm.walletAddress || address || '') as string,
      companyName: curForm.entityName,
      legalEntityType: curForm.entityType,
      jurisdiction: curForm.jurisdiction,
      licenseNumber: curForm.licenseNumber,
      declaredPortfolio: curForm.aum,
      contactName: curForm.contactName,
      contactEmail: curForm.contactEmail,
      website: curForm.website,
      description: curForm.strategy
        ? `[Strategy: ${curForm.strategy}] ${curForm.description}`.trim()
        : curForm.description,
      chainId: KYB_CHAIN_ID,
    });
  };

  const handleLpSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitApplication({
      applicantType: 'lp',
      walletAddress: (lpForm.walletAddress || address || '') as string,
      companyName: lpForm.entityName,
      legalEntityType: lpForm.investorType,
      jurisdiction: lpForm.jurisdiction,
      licenseNumber: lpForm.regulator,
      declaredPortfolio: lpForm.aum,
      contactName: lpForm.contactName,
      contactEmail: lpForm.contactEmail,
      website: lpForm.website,
      description: [
        lpForm.investorType ? `[Investor type: ${lpForm.investorType}]` : '',
        lpForm.qualifiedInvestor ? '[Qualified/Professional investor: confirmed]' : '',
        lpForm.mandate,
      ].filter(Boolean).join(' ').trim(),
      chainId: KYB_CHAIN_ID,
    });
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '10px 14px',
    border: '1px solid rgba(27,58,107,0.2)',
    borderRadius: '8px',
    fontFamily: "'Inter', sans-serif",
    fontSize: '14px',
    color: '#0F1218',
    background: '#FFFFFF',
    outline: 'none',
    boxSizing: 'border-box',
  };

  const labelStyle: React.CSSProperties = {
    fontFamily: "'Inter', sans-serif",
    fontSize: '12px',
    fontWeight: 600,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
    color: '#1B3A6B',
    marginBottom: '6px',
    display: 'block',
  };

  return (
    <div style={{ minHeight: '100vh', backgroundColor: '#FAFAF8' }}>
      {rolesUnavailable && isConnected && (
        <div style={{ padding: '16px 32px 0' }}>
          <UnavailableNotice what="On-chain role verification (ProtocolRoles / ComplianceRegistry)" />
        </div>
      )}
      {/* An already-approved LP has nothing to apply for: show the outcome, not
          a form and an application tracker (owner-reported redundancy). */}
      {isLpApproved && (
        <div style={{ padding: '16px 32px 0' }}>
          <div style={{ background: '#F0FDF4', border: '1px solid #BBF7D0', borderRadius: '10px', padding: '14px 18px' }}>
            <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', fontWeight: 600, color: '#166534', margin: 0 }}>
              You are already an approved Institutional LP
            </p>
            <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '12px', color: '#166534', margin: '4px 0 0', lineHeight: 1.6 }}>
              Your wallet is whitelisted on the ComplianceRegistry — no further application is needed.{' '}
              <a href="/app" style={{ fontWeight: 600, textDecoration: 'underline', color: '#166534' }}>Go to the market</a>{' '}
              or{' '}
              <a href="/app/portfolio" style={{ fontWeight: 600, textDecoration: 'underline', color: '#166534' }}>open your portfolio</a>.
            </p>
          </div>
        </div>
      )}

      {/* Existing applications for the connected wallet (real backend state) */}
      {isConnected && step !== 'submitted' && submitState !== 'opening' && (!isLpApproved || applicant.pending.length > 0) && (
        <div id="verification" style={{ padding: '16px 32px 0' }}>
          <div style={{ background: '#FFFFFF', border: '1px solid rgba(27,58,107,0.15)', borderRadius: '10px', padding: '12px 16px', display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <span style={{ fontFamily: "'Inter', sans-serif", fontSize: '12px', fontWeight: 600, color: '#1B3A6B' }}>
              Your applications:
            </span>
            {applicant.state === 'loading' && (
              <span style={{ fontSize: '12px', color: '#9CA3AF' }}>checking...</span>
            )}
            {applicant.state === 'unavailable' && (
              <>
                <span style={{ fontSize: '12px', color: '#9CA3AF' }}>status unavailable (KYB backend not reachable)</span>
                <DataSourceBadge source="unavailable" />
              </>
            )}
            {applicant.state === 'ready' && applicant.applications.length === 0 && (
              <>
                <span style={{ fontSize: '12px', color: '#6B7280' }}>none on record for this wallet</span>
                <DataSourceBadge source="backend" />
              </>
            )}
            {applicant.state === 'ready' && applicant.applications.map((a, i) => (
              // A row with a step to take uses the full width.
              <span key={i} style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', ...(isKybPending(a.status) && verificationOffered ? { flexBasis: '100%' } : {}) }}>
                <span style={{ fontSize: '12px', color: '#374151', background: '#F3F4F6', borderRadius: '9999px', padding: '3px 10px' }}>
                  {a.applicantType === 'lp' ? 'Institutional LP' : a.applicantType === 'cedant' ? 'Reinsurer (Cedant)' : 'Syndicate'}: <strong>{a.status.replace('_', ' ')}</strong>
                </span>
                {applicant.identity?.available && address && isKybPending(a.status) && (
                  <span
                    className={
                      applicant.pending.some((p) => p.applicantType === a.applicantType)
                        ? 'flex basis-full flex-col gap-2 rounded-xl border border-amber-300 bg-amber-50 p-4'
                        : 'flex basis-full flex-col gap-2'
                    }
                  >
                    {applicant.pending.some((p) => p.applicantType === a.applicantType) && (
                      <strong className="text-sm text-amber-900">One step left: verify your company</strong>
                    )}
                    <IdentityVerificationAction
                      walletAddress={address}
                      applicantType={a.applicantType}
                      verification={a.verification}
                      testMode={applicant.identity.testMode}
                    />
                  </span>
                )}
                {/* Approved → hand the applicant straight to the next step of their path. */}
                {a.status === 'approved' && a.applicantType === 'cedant' && (
                  <a href="/app/cedant/onboard" style={{ fontSize: '12px', fontWeight: 600, color: '#1B3A6B', textDecoration: 'underline' }}>
                    Next: company onboarding →
                  </a>
                )}
                {a.status === 'approved' && a.applicantType === 'lp' && (
                  <a href="/app" style={{ fontSize: '12px', fontWeight: 600, color: '#166534', textDecoration: 'underline' }}>
                    Next: deposit USDC →
                  </a>
                )}
                {a.status === 'approved' && a.applicantType === 'curator' && (
                  <a href="/app/create-vault" style={{ fontSize: '12px', fontWeight: 600, color: '#1B3A6B', textDecoration: 'underline' }}>
                    Next: create your vault →
                  </a>
                )}
              </span>
            ))}
            {applicant.state === 'ready' && applicant.applications.length > 0 && <DataSourceBadge source="backend" />}
          </div>
        </div>
      )}
      {/* Hero */}
      <div data-track-section="apply_hero"
        style={{
          background: 'linear-gradient(135deg, #0F1218 0%, #1B3A6B 100%)',
          padding: '48px 32px 56px',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            position: 'absolute', inset: 0,
            backgroundImage: "url('/ships-illustration.jpg')",
            backgroundSize: 'cover', backgroundPosition: 'center', opacity: 0.07,
          }}
        />
        <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(to right, rgba(15,18,24,0.95) 0%, rgba(27,58,107,0.6) 100%)' }} />
        <div className="relative z-10 mx-auto" style={{ maxWidth: '860px' }}>
          <Link href="/app" style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', color: 'rgba(255,255,255,0.5)', textDecoration: 'none' }}>
            ← Back to Vaults
          </Link>
          <h1 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 'clamp(28px, 4vw, 42px)', fontWeight: 400, color: '#FFFFFF', marginTop: '20px', marginBottom: '12px', lineHeight: 1.15 }}>
            Join NextBlock
          </h1>
          <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '15px', color: 'rgba(255,255,255,0.6)', maxWidth: '560px', lineHeight: 1.6 }}>
            NextBlock is an institutional protocol for tokenized reinsurance portfolios, open to qualified institutional participants only. Apply for on-chain authorization as a Reinsurer (Cedant — cede &amp; tokenize a portfolio), a Syndicate (Underwriting — deploy &amp; manage vaults), or an Institutional Liquidity Provider (LP — provide USDC capital, earn reinsurance yield).
          </p>
        </div>
      </div>

      <div className="mx-auto" style={{ maxWidth: step === 'choose' ? '1140px' : '860px', padding: '40px 32px 80px' }}>

        {/* Already approved banners */}
        {isInsuranceApproved && (
          <div style={{ background: 'rgba(22,101,52,0.08)', border: '1px solid rgba(22,101,52,0.25)', borderRadius: '12px', padding: '16px 20px', marginBottom: '24px', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#166534" strokeWidth="2"><path d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            <div>
              <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '14px', fontWeight: 600, color: '#166534', margin: 0 }}>Your wallet holds AUTHORIZED_CEDANT_ROLE on-chain (Cedant / Reinsurer)</p>
              <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '12px', color: '#166534', opacity: 0.8, margin: '2px 0 0' }}>
                You have full access to vault creation and management. <Link href="/app/create-vault" style={{ color: '#166534', fontWeight: 600 }}>Create a vault →</Link>
              </p>
            </div>
          </div>
        )}
        {isCuratorApproved && !isInsuranceApproved && (
          <div style={{ background: 'rgba(27,58,107,0.06)', border: '1px solid rgba(27,58,107,0.2)', borderRadius: '12px', padding: '16px 20px', marginBottom: '24px', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#1B3A6B" strokeWidth="2"><path d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            <div>
              <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '14px', fontWeight: 600, color: '#1B3A6B', margin: 0 }}>Your wallet holds UNDERWRITING_CURATOR_ROLE on-chain (Syndicate)</p>
              <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '12px', color: '#1B3A6B', opacity: 0.8, margin: '2px 0 0' }}>
                You can deploy insurance vaults. <Link href="/app/create-vault" style={{ color: '#1B3A6B', fontWeight: 600 }}>Create a vault →</Link>
              </p>
            </div>
          </div>
        )}
        {isLpApproved && !isInsuranceApproved && !isCuratorApproved && (
          <div style={{ background: 'rgba(22,101,52,0.08)', border: '1px solid rgba(22,101,52,0.25)', borderRadius: '12px', padding: '16px 20px', marginBottom: '24px', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#166534" strokeWidth="2"><path d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            <div>
              <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '14px', fontWeight: 600, color: '#166534', margin: 0 }}>Your wallet is whitelisted as an Institutional LP (eligible to hold nbUSDC)</p>
              <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '12px', color: '#166534', opacity: 0.8, margin: '2px 0 0' }}>
                You can deposit USDC and receive nbUSDC vault shares. <Link href="/app" style={{ color: '#166534', fontWeight: 600 }}>Browse vaults →</Link>
              </p>
            </div>
          </div>
        )}

        {/* ── STEP: Choose role ── */}
        {step === 'choose' && (
          <>
            <h2 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: '22px', fontWeight: 400, color: '#0F1218', marginBottom: '8px' }}>
              Select your role
            </h2>
            <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '14px', color: '#6B7280', marginBottom: '28px' }}>
              Choose the type of access you are applying for. Each role has different requirements and capabilities.
            </p>

            <div
              data-track-section="apply_role_cards"
              className="grid grid-cols-1 gap-5 md:grid-cols-3"
              style={{ marginBottom: '32px' }}
            >
              {/* Insurance Company Card */}
              <button
                onClick={() => { setRole('insurance'); setStep('form'); }}
                style={{
                  background: role === 'insurance' ? 'rgba(27,58,107,0.06)' : '#FFFFFF',
                  border: `2px solid ${role === 'insurance' ? '#1B3A6B' : 'rgba(27,58,107,0.15)'}`,
                  borderRadius: '16px',
                  padding: '28px',
                  textAlign: 'left',
                  cursor: 'pointer',
                  transition: 'all 0.2s',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
                  <div style={{ width: '44px', height: '44px', borderRadius: '10px', background: 'rgba(27,58,107,0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#1B3A6B" strokeWidth="1.5">
                      <path d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0H5m14 0h2M5 21H3M9 7h1m-1 4h1m4-4h1m-1 4h1M9 21v-3.5a.5.5 0 01.5-.5h5a.5.5 0 01.5.5V21" />
                    </svg>
                  </div>
                  <div>
                    <p style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: '17px', fontWeight: 400, color: '#0F1218', margin: 0 }}>Reinsurer</p>
                    <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '12px', color: '#6B7280', margin: '2px 0 0' }}>Cedant — cedes &amp; tokenizes risk</p>
                  </div>
                </div>
                <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', color: '#374151', lineHeight: 1.6, marginBottom: '16px' }}>
                  Tokenize your existing insurance portfolio. Upload policies, set coverage parameters, and access institutional liquidity through NextBlock vaults.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {[
                    'Create and manage insurance vaults',
                    'Register and tokenize policy portfolios',
                    'Deposit premiums and manage claims',
                    'Access co-insurance liquidity',
                  ].map((f) => (
                    <div key={f} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#1B3A6B" strokeWidth="2.5"><path d="M5 13l4 4L19 7" /></svg>
                      <span style={{ fontFamily: "'Inter', sans-serif", fontSize: '12px', color: '#374151' }}>{f}</span>
                    </div>
                  ))}
                </div>
                <div style={{ marginTop: '20px', padding: '8px 14px', background: 'rgba(27,58,107,0.08)', borderRadius: '8px', display: 'inline-block' }}>
                  <span style={{ fontFamily: "'Inter', sans-serif", fontSize: '11px', fontWeight: 600, color: '#1B3A6B', letterSpacing: '0.06em', textTransform: 'uppercase' }}>Requires KYB + License Verification</span>
                </div>
              </button>

              {/* Syndicate Card */}
              <button
                onClick={() => { setRole('syndicate manager'); setStep('form'); }}
                style={{
                  background: role === 'syndicate manager' ? 'rgba(201,168,76,0.06)' : '#FFFFFF',
                  border: `2px solid ${role === 'syndicate manager' ? '#C9A84C' : 'rgba(201,168,76,0.3)'}`,
                  borderRadius: '16px',
                  padding: '28px',
                  textAlign: 'left',
                  cursor: 'pointer',
                  transition: 'all 0.2s',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
                  <div style={{ width: '44px', height: '44px', borderRadius: '10px', background: 'rgba(201,168,76,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#C9A84C" strokeWidth="1.5">
                      <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
                    </svg>
                  </div>
                  <div>
                    <p style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: '17px', fontWeight: 400, color: '#0F1218', margin: 0 }}>Syndicate</p>
                    <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '12px', color: '#6B7280', margin: '2px 0 0' }}>Underwriting — managing agent</p>
                  </div>
                </div>
                <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', color: '#374151', lineHeight: 1.6, marginBottom: '16px' }}>
                  Design and deploy insurance risk strategies. Syndicates set vault parameters, select policies, and manage capital allocation for institutional investors.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {[
                    'Deploy custom insurance vault strategies',
                    'Set risk parameters and allocation',
                    'Earn management fees on AUM',
                    'Build track record on-chain',
                  ].map((f) => (
                    <div key={f} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#C9A84C" strokeWidth="2.5"><path d="M5 13l4 4L19 7" /></svg>
                      <span style={{ fontFamily: "'Inter', sans-serif", fontSize: '12px', color: '#374151' }}>{f}</span>
                    </div>
                  ))}
                </div>
                <div style={{ marginTop: '20px', padding: '8px 14px', background: 'rgba(201,168,76,0.1)', borderRadius: '8px', display: 'inline-block' }}>
                  <span style={{ fontFamily: "'Inter', sans-serif", fontSize: '11px', fontWeight: 600, color: '#92400E', letterSpacing: '0.06em', textTransform: 'uppercase' }}>Requires KYC + Strategy Review</span>
                </div>
              </button>

              {/* Institutional Liquidity Provider Card */}
              <button
                onClick={() => { setRole('lp'); setStep('form'); }}
                style={{
                  background: role === 'lp' ? 'rgba(22,101,52,0.06)' : '#FFFFFF',
                  border: `2px solid ${role === 'lp' ? '#166534' : 'rgba(22,101,52,0.25)'}`,
                  borderRadius: '16px',
                  padding: '28px',
                  textAlign: 'left',
                  cursor: 'pointer',
                  transition: 'all 0.2s',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
                  <div style={{ width: '44px', height: '44px', borderRadius: '10px', background: 'rgba(22,101,52,0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#166534" strokeWidth="1.5">
                      <path d="M3 21h18M5 21V7l8-4 8 4v14M9 9h.01M9 13h.01M9 17h.01M15 9h.01M15 13h.01M15 17h.01" />
                    </svg>
                  </div>
                  <div>
                    <p style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: '17px', fontWeight: 400, color: '#0F1218', margin: 0 }}>Institutional Liquidity Provider</p>
                    <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '12px', color: '#6B7280', margin: '2px 0 0' }}>LP — qualified institutional investor</p>
                  </div>
                </div>
                <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', color: '#374151', lineHeight: 1.6, marginBottom: '16px' }}>
                  Provide capital to tokenized reinsurance vaults. Deposit USDC, receive restricted nbUSDC shares, and earn reinsurance-backed yield with continuous NAV.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {[
                    'Deposit USDC into institutional vaults',
                    'Hold restricted nbUSDC shares (ERC-3643)',
                    'Earn reinsurance premium yield (UPR-based NAV)',
                    'Redeem within buffer / via redemption queue',
                  ].map((f) => (
                    <div key={f} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#166534" strokeWidth="2.5"><path d="M5 13l4 4L19 7" /></svg>
                      <span style={{ fontFamily: "'Inter', sans-serif", fontSize: '12px', color: '#374151' }}>{f}</span>
                    </div>
                  ))}
                </div>
                <div style={{ marginTop: '20px', padding: '8px 14px', background: 'rgba(22,101,52,0.08)', borderRadius: '8px', display: 'inline-block' }}>
                  <span style={{ fontFamily: "'Inter', sans-serif", fontSize: '11px', fontWeight: 600, color: '#166534', letterSpacing: '0.06em', textTransform: 'uppercase' }}>Requires KYC/KYB + Whitelist (ComplianceRegistry)</span>
                </div>
              </button>
            </div>
          </>
        )}

        {/* ── STEP: Insurance Company Form ── */}
        {step === 'form' && role === 'insurance' && (
          <form data-track-section="apply_form_reinsurer" onSubmit={handleInsSubmit}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '28px' }}>
              <button type="button" onClick={() => setStep('choose')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#6B7280', fontFamily: "'Inter', sans-serif", fontSize: '13px' }}>
                ← Back
              </button>
              <h2 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: '22px', fontWeight: 400, color: '#0F1218', margin: 0 }}>
                Cedant / Reinsurer — Portfolio Submission Application
              </h2>
            </div>

            <div style={{ background: '#FFFFFF', border: '1px solid rgba(27,58,107,0.12)', borderRadius: '16px', padding: '32px', marginBottom: '20px' }}>
              <h3 style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#1B3A6B', marginBottom: '20px', paddingBottom: '12px', borderBottom: '1px solid rgba(27,58,107,0.1)' }}>
                Entity Information
              </h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px' }}>
                <div>
                  <label style={labelStyle}>Company Name *</label>
                  <input required style={inputStyle} placeholder="Legal name of the company" value={insForm.companyName} onChange={e => setInsForm(f => ({ ...f, companyName: e.target.value }))} />
                </div>
                <div>
                  <label style={labelStyle}>Legal Entity Type *</label>
                  <input required style={inputStyle} placeholder="IBC / LLC / S.A. / Ltd." value={insForm.legalEntity} onChange={e => setInsForm(f => ({ ...f, legalEntity: e.target.value }))} />
                </div>
                <div>
                  <label style={labelStyle}>Jurisdiction *</label>
                  <select required style={inputStyle} value={insForm.jurisdiction} onChange={e => setInsForm(f => ({ ...f, jurisdiction: e.target.value }))}>
                    <option value="">Select jurisdiction</option>
                    {JURISDICTIONS.map(j => <option key={j} value={j}>{j}</option>)}
                  </select>
                </div>
                <div>
                  <label style={labelStyle}>License / Registration Number *</label>
                  <input required style={inputStyle} placeholder="Insurance licence number" value={insForm.licenseNumber} onChange={e => setInsForm(f => ({ ...f, licenseNumber: e.target.value }))} />
                </div>
                <div>
                  <label style={labelStyle}>Insurance Type *</label>
                  <select required style={inputStyle} value={insForm.insuranceType} onChange={e => setInsForm(f => ({ ...f, insuranceType: e.target.value }))}>
                    <option value="">Select type</option>
                    {INSURANCE_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div>
                  <label style={labelStyle}>Portfolio Size (USD) *</label>
                  <input required style={inputStyle} placeholder="e.g. $5,000,000" value={insForm.portfolioSize} onChange={e => setInsForm(f => ({ ...f, portfolioSize: e.target.value }))} />
                </div>
              </div>
            </div>

            <div style={{ background: '#FFFFFF', border: '1px solid rgba(27,58,107,0.12)', borderRadius: '16px', padding: '32px', marginBottom: '20px' }}>
              <h3 style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#1B3A6B', marginBottom: '20px', paddingBottom: '12px', borderBottom: '1px solid rgba(27,58,107,0.1)' }}>
                Contact & Wallet
              </h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px' }}>
                <div>
                  <label style={labelStyle}>Contact Name *</label>
                  <input required style={inputStyle} placeholder="John Smith" value={insForm.contactName} onChange={e => setInsForm(f => ({ ...f, contactName: e.target.value }))} />
                </div>
                <div>
                  <label style={labelStyle}>Contact Email *</label>
                  <input required type="email" style={inputStyle} placeholder="john@company.com" value={insForm.contactEmail} onChange={e => setInsForm(f => ({ ...f, contactEmail: e.target.value }))} />
                </div>
                <div>
                  <label style={labelStyle}>Website</label>
                  <input style={inputStyle} placeholder="https://company.com" value={insForm.website} onChange={e => setInsForm(f => ({ ...f, website: e.target.value }))} />
                </div>
                <div>
                  <label style={labelStyle}>Wallet Address (Admin) *</label>
                  <input
                    required
                    style={{ ...inputStyle, background: address ? '#F9FAFB' : '#FFFFFF', fontFamily: 'monospace', fontSize: '12px' }}
                    placeholder="0x..."
                    value={insForm.walletAddress || address || ''}
                    onChange={e => setInsForm(f => ({ ...f, walletAddress: e.target.value }))}
                  />
                  {address && <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '11px', color: '#6B7280', marginTop: '4px' }}>Auto-filled from connected wallet</p>}
                </div>
              </div>
              <div style={{ marginTop: '16px' }}>
                <label style={labelStyle}>Portfolio Description *</label>
                <textarea
                  required
                  rows={4}
                  style={{ ...inputStyle, resize: 'vertical', lineHeight: 1.6 }}
                  placeholder="Describe your insurance portfolio, risk categories, geographic exposure, and how you plan to use NextBlock for tokenization..."
                  value={insForm.description}
                  onChange={e => setInsForm(f => ({ ...f, description: e.target.value }))}
                />
              </div>
            </div>

            {/* Process timeline */}
            <div style={{ background: 'rgba(27,58,107,0.04)', border: '1px solid rgba(27,58,107,0.1)', borderRadius: '12px', padding: '20px 24px', marginBottom: '20px' }}>
              <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '12px', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#1B3A6B', marginBottom: '14px' }}>Review Process</p>
              <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
                {[
                  { title: 'Application Submitted', time: 'Immediate' },
                  ...(verificationOffered ? [{ title: 'Company verification', time: 'Right after sending' }] : []),
                  { title: 'KYB & License Review', time: '2–5 business days' },
                  { title: 'Compliance Check', time: '1–3 business days' },
                  { title: 'On-chain role granted', time: 'Upon approval' },
                ].map((s, index) => ({ ...s, step: String(index + 1).padStart(2, '0') })).map((s) => (
                  <div key={s.step} style={{ flex: '1', minWidth: '140px' }}>
                    <p style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: '22px', fontWeight: 400, color: 'rgba(27,58,107,0.3)', margin: '0 0 4px' }}>{s.step}</p>
                    <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '12px', fontWeight: 600, color: '#1B3A6B', margin: '0 0 2px' }}>{s.title}</p>
                    <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '11px', color: '#9A9A9A', margin: 0 }}>{s.time}</p>
                  </div>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', marginBottom: '24px' }}>
              <input
                type="checkbox"
                id="terms-ins"
                required
                checked={insForm.agreedTerms}
                onChange={e => setInsForm(f => ({ ...f, agreedTerms: e.target.checked }))}
                style={{ marginTop: '2px', accentColor: '#1B3A6B' }}
              />
              <label htmlFor="terms-ins" style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', color: '#374151', lineHeight: 1.5, cursor: 'pointer' }}>
                I confirm that the information provided is accurate and that my entity holds a valid insurance or reinsurance license. I agree to NextBlock&apos;s{' '}
                <Link href="/terms" target="_blank" style={{ color: '#1B3A6B', textDecoration: 'underline' }}>Terms of Service</Link> and I have read the{' '}
                <Link href="/privacy" target="_blank" style={{ color: '#1B3A6B', textDecoration: 'underline' }}>Privacy Policy</Link>.
              </label>
            </div>

            <VerificationBeforeSubmit
              identity={applicant.identity}
              blocker={insBlocker}
              connectedWallet={connectedWallet}
              acknowledged={noticesRead}
              onAcknowledge={setNoticesRead}
            />

            {submitState === 'error' && submitError && (
              <div style={{ marginBottom: '16px', padding: '12px 16px', borderRadius: '8px', background: 'rgba(127,29,29,0.06)', border: '1px solid rgba(127,29,29,0.2)', color: '#7F1D1D', fontSize: '13px', fontFamily: "'Inter', sans-serif" }}>
                Submission failed: {submitError}
              </div>
            )}
            {submitState === 'unavailable' && (
              <div style={{ marginBottom: '16px' }}>
                <UnavailableNotice what="The KYB backend" />
              </div>
            )}
            <button
              type="submit"
              disabled={sending || !insForm.agreedTerms || insBlocker !== null}
              style={{
                background: 'linear-gradient(135deg, #1B3A6B 0%, #2D5A9E 100%)',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '10px',
                padding: '14px 32px',
                fontFamily: "'Inter', sans-serif",
                fontSize: '14px',
                fontWeight: 600,
                cursor: sending ? 'wait' : 'pointer',
                letterSpacing: '0.02em',
                opacity: sending || !insForm.agreedTerms || insBlocker !== null ? 0.6 : 1,
              }}
            >
              {submitState === 'opening' ? OPENING_LABEL : sending ? 'Submitting...' : verificationOffered ? 'Submit and verify company' : 'Submit Cedant Application'}
            </button>
          </form>
        )}

        {/* ── STEP: Syndicate Form ── */}
        {step === 'form' && role === 'syndicate manager' && (
          <form data-track-section="apply_form_curator" onSubmit={handleCurSubmit}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '28px' }}>
              <button type="button" onClick={() => setStep('choose')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#6B7280', fontFamily: "'Inter', sans-serif", fontSize: '13px' }}>
                ← Back
              </button>
              <h2 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: '22px', fontWeight: 400, color: '#0F1218', margin: 0 }}>
                Syndicate Application
              </h2>
            </div>

            <div style={{ background: '#FFFFFF', border: '1px solid rgba(201,168,76,0.25)', borderRadius: '16px', padding: '32px', marginBottom: '20px' }}>
              <h3 style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#92400E', marginBottom: '20px', paddingBottom: '12px', borderBottom: '1px solid rgba(201,168,76,0.15)' }}>
                Entity Information
              </h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px' }}>
                <div>
                  <label style={{ ...labelStyle, color: '#92400E' }}>Entity / Fund Name *</label>
                  <input required style={inputStyle} placeholder="Legal name of the entity" value={curForm.entityName} onChange={e => setCurForm(f => ({ ...f, entityName: e.target.value }))} />
                </div>
                <div>
                  <label style={{ ...labelStyle, color: '#92400E' }}>Entity Type *</label>
                  <select required style={inputStyle} value={curForm.entityType} onChange={e => setCurForm(f => ({ ...f, entityType: e.target.value }))}>
                    <option value="">Select type</option>
                    <option>Asset Manager</option>
                    <option>Reinsurer</option>
                    <option>Risk Strategist</option>
                    <option>Family Office</option>
                    <option>Hedge Fund</option>
                    <option>Individual / Independent</option>
                    <option>Other</option>
                  </select>
                </div>
                <div>
                  <label style={{ ...labelStyle, color: '#92400E' }}>Jurisdiction *</label>
                  <select required style={inputStyle} value={curForm.jurisdiction} onChange={e => setCurForm(f => ({ ...f, jurisdiction: e.target.value }))}>
                    <option value="">Select jurisdiction</option>
                    {JURISDICTIONS.map(j => <option key={j} value={j}>{j}</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ ...labelStyle, color: '#92400E' }}>License / Registration (if applicable)</label>
                  <input style={inputStyle} placeholder="Optional" value={curForm.licenseNumber} onChange={e => setCurForm(f => ({ ...f, licenseNumber: e.target.value }))} />
                </div>
                <div>
                  <label style={{ ...labelStyle, color: '#92400E' }}>Proposed Vault Strategy *</label>
                  <input required style={inputStyle} placeholder="e.g. Parametric nat-cat, diversified reinsurance..." value={curForm.strategy} onChange={e => setCurForm(f => ({ ...f, strategy: e.target.value }))} />
                </div>
                <div>
                  <label style={{ ...labelStyle, color: '#92400E' }}>Assets Under Management (USD)</label>
                  <input style={inputStyle} placeholder="e.g. $10,000,000" value={curForm.aum} onChange={e => setCurForm(f => ({ ...f, aum: e.target.value }))} />
                </div>
              </div>
            </div>

            <div style={{ background: '#FFFFFF', border: '1px solid rgba(201,168,76,0.25)', borderRadius: '16px', padding: '32px', marginBottom: '20px' }}>
              <h3 style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#92400E', marginBottom: '20px', paddingBottom: '12px', borderBottom: '1px solid rgba(201,168,76,0.15)' }}>
                Contact & Wallet
              </h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px' }}>
                <div>
                  <label style={{ ...labelStyle, color: '#92400E' }}>Contact Name *</label>
                  <input required style={inputStyle} placeholder="Jane Doe" value={curForm.contactName} onChange={e => setCurForm(f => ({ ...f, contactName: e.target.value }))} />
                </div>
                <div>
                  <label style={{ ...labelStyle, color: '#92400E' }}>Contact Email *</label>
                  <input required type="email" style={inputStyle} placeholder="jane@fund.com" value={curForm.contactEmail} onChange={e => setCurForm(f => ({ ...f, contactEmail: e.target.value }))} />
                </div>
                <div>
                  <label style={{ ...labelStyle, color: '#92400E' }}>Website</label>
                  <input style={inputStyle} placeholder="https://fund.com" value={curForm.website} onChange={e => setCurForm(f => ({ ...f, website: e.target.value }))} />
                </div>
                <div>
                  <label style={{ ...labelStyle, color: '#92400E' }}>Wallet Address *</label>
                  <input
                    required
                    style={{ ...inputStyle, background: address ? '#F9FAFB' : '#FFFFFF', fontFamily: 'monospace', fontSize: '12px' }}
                    placeholder="0x..."
                    value={curForm.walletAddress || address || ''}
                    onChange={e => setCurForm(f => ({ ...f, walletAddress: e.target.value }))}
                  />
                  {address && <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '11px', color: '#6B7280', marginTop: '4px' }}>Auto-filled from connected wallet</p>}
                </div>
              </div>
              <div style={{ marginTop: '16px' }}>
                <label style={{ ...labelStyle, color: '#92400E' }}>Strategy Description *</label>
                <textarea
                  required
                  rows={4}
                  style={{ ...inputStyle, resize: 'vertical', lineHeight: 1.6 }}
                  placeholder="Describe your vault strategy, risk management approach, target policies, and expected yield profile..."
                  value={curForm.description}
                  onChange={e => setCurForm(f => ({ ...f, description: e.target.value }))}
                />
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', marginBottom: '24px' }}>
              <input
                type="checkbox"
                id="terms-cur"
                required
                checked={curForm.agreedTerms}
                onChange={e => setCurForm(f => ({ ...f, agreedTerms: e.target.checked }))}
                style={{ marginTop: '2px', accentColor: '#C9A84C' }}
              />
              <label htmlFor="terms-cur" style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', color: '#374151', lineHeight: 1.5, cursor: 'pointer' }}>
                I confirm that the information provided is accurate and complete. I agree to NextBlock&apos;s{' '}
                <Link href="/terms" target="_blank" style={{ color: '#C9A84C', textDecoration: 'underline' }}>Terms of Service</Link> and I have read the{' '}
                <Link href="/privacy" target="_blank" style={{ color: '#C9A84C', textDecoration: 'underline' }}>Privacy Policy</Link>.
              </label>
            </div>

            <VerificationBeforeSubmit
              identity={applicant.identity}
              blocker={curBlocker}
              connectedWallet={connectedWallet}
              acknowledged={noticesRead}
              onAcknowledge={setNoticesRead}
            />

            <button
              type="submit"
              disabled={sending || !curForm.agreedTerms || curBlocker !== null}
              style={{
                background: 'linear-gradient(135deg, #92400E 0%, #C9A84C 100%)',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '10px',
                padding: '14px 32px',
                fontFamily: "'Inter', sans-serif",
                fontSize: '14px',
                fontWeight: 600,
                cursor: sending ? 'wait' : 'pointer',
                letterSpacing: '0.02em',
                opacity: sending || !curForm.agreedTerms || curBlocker !== null ? 0.6 : 1,
              }}
            >
              {submitState === 'opening' ? OPENING_LABEL : sending ? 'Submitting...' : verificationOffered ? 'Submit and verify company' : 'Submit Curator Application'}
            </button>
            {submitState === 'error' && submitError && (
              <div style={{ marginTop: '16px', padding: '12px 16px', borderRadius: '8px', background: 'rgba(127,29,29,0.06)', border: '1px solid rgba(127,29,29,0.2)', color: '#7F1D1D', fontSize: '13px', fontFamily: "'Inter', sans-serif" }}>
                Submission failed: {submitError}
              </div>
            )}
            {submitState === 'unavailable' && (
              <div style={{ marginTop: '16px' }}>
                <UnavailableNotice what="The KYB backend" />
              </div>
            )}
          </form>
        )}

        {/* ── STEP: Institutional LP Form ── */}
        {step === 'form' && role === 'lp' && (
          <form data-track-section="apply_form_lp" onSubmit={handleLpSubmit}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '28px' }}>
              <button type="button" onClick={() => setStep('choose')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#6B7280', fontFamily: "'Inter', sans-serif", fontSize: '13px' }}>
                ← Back
              </button>
              <h2 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: '22px', fontWeight: 400, color: '#0F1218', margin: 0 }}>
                Institutional Liquidity Provider — Investor Onboarding
              </h2>
            </div>

            <div style={{ background: '#FFFFFF', border: '1px solid rgba(22,101,52,0.18)', borderRadius: '16px', padding: '32px', marginBottom: '20px' }}>
              <h3 style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#166534', marginBottom: '20px', paddingBottom: '12px', borderBottom: '1px solid rgba(22,101,52,0.12)' }}>
                Entity Information
              </h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px' }}>
                <div>
                  <label style={labelStyle}>Institutional Entity / Fund Name *</label>
                  <input required style={inputStyle} placeholder="Legal name of the institution" value={lpForm.entityName} onChange={e => setLpForm(f => ({ ...f, entityName: e.target.value }))} />
                </div>
                <div>
                  <label style={labelStyle}>Investor Type *</label>
                  <select required style={inputStyle} value={lpForm.investorType} onChange={e => setLpForm(f => ({ ...f, investorType: e.target.value }))}>
                    <option value="">Select type</option>
                    {INVESTOR_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </div>
                <div>
                  <label style={labelStyle}>Jurisdiction *</label>
                  <select required style={inputStyle} value={lpForm.jurisdiction} onChange={e => setLpForm(f => ({ ...f, jurisdiction: e.target.value }))}>
                    <option value="">Select jurisdiction</option>
                    {JURISDICTIONS.map(j => <option key={j} value={j}>{j}</option>)}
                  </select>
                </div>
                <div>
                  <label style={labelStyle}>Assets Under Management (USD)</label>
                  <input style={inputStyle} placeholder="e.g. $250,000,000" value={lpForm.aum} onChange={e => setLpForm(f => ({ ...f, aum: e.target.value }))} />
                </div>
                <div>
                  <label style={labelStyle}>Regulator / License (optional)</label>
                  <input style={inputStyle} placeholder="e.g. FINMA, FCA, SEC RIA — reg. no." value={lpForm.regulator} onChange={e => setLpForm(f => ({ ...f, regulator: e.target.value }))} />
                </div>
              </div>
            </div>

            <div style={{ background: '#FFFFFF', border: '1px solid rgba(22,101,52,0.18)', borderRadius: '16px', padding: '32px', marginBottom: '20px' }}>
              <h3 style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#166534', marginBottom: '20px', paddingBottom: '12px', borderBottom: '1px solid rgba(22,101,52,0.12)' }}>
                Contact &amp; Wallet
              </h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px' }}>
                <div>
                  <label style={labelStyle}>Contact Name *</label>
                  <input required style={inputStyle} placeholder="John Smith" value={lpForm.contactName} onChange={e => setLpForm(f => ({ ...f, contactName: e.target.value }))} />
                </div>
                <div>
                  <label style={labelStyle}>Contact Email *</label>
                  <input required type="email" style={inputStyle} placeholder="john@institution.com" value={lpForm.contactEmail} onChange={e => setLpForm(f => ({ ...f, contactEmail: e.target.value }))} />
                </div>
                <div>
                  <label style={labelStyle}>Website</label>
                  <input style={inputStyle} placeholder="https://institution.com" value={lpForm.website} onChange={e => setLpForm(f => ({ ...f, website: e.target.value }))} />
                </div>
                <div>
                  <label style={labelStyle}>Wallet Address *</label>
                  <input
                    required
                    style={{ ...inputStyle, background: address ? '#F9FAFB' : '#FFFFFF', fontFamily: 'monospace', fontSize: '12px' }}
                    placeholder="0x..."
                    value={lpForm.walletAddress || address || ''}
                    onChange={e => setLpForm(f => ({ ...f, walletAddress: e.target.value }))}
                  />
                  {address && <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '11px', color: '#6B7280', marginTop: '4px' }}>Auto-filled from connected wallet — this is the address that will be whitelisted</p>}
                </div>
              </div>
              <div style={{ marginTop: '16px' }}>
                <label style={labelStyle}>Investment Mandate / Notes</label>
                <textarea
                  rows={4}
                  style={{ ...inputStyle, resize: 'vertical', lineHeight: 1.6 }}
                  placeholder="Describe your mandate, ticket size, allocation horizon and any compliance constraints relevant to onboarding..."
                  value={lpForm.mandate}
                  onChange={e => setLpForm(f => ({ ...f, mandate: e.target.value }))}
                />
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', marginBottom: '14px' }}>
              <input type="checkbox" id="qualified-lp" required checked={lpForm.qualifiedInvestor} onChange={e => setLpForm(f => ({ ...f, qualifiedInvestor: e.target.checked }))} style={{ marginTop: '2px', accentColor: '#166534' }} />
              <label htmlFor="qualified-lp" style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', color: '#374151', lineHeight: 1.5, cursor: 'pointer' }}>
                I confirm that the applicant is a <strong>qualified / professional institutional investor</strong> and not a retail participant, and meets the eligibility requirements of its jurisdiction.
              </label>
            </div>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', marginBottom: '24px' }}>
              <input type="checkbox" id="terms-lp" required checked={lpForm.agreedTerms} onChange={e => setLpForm(f => ({ ...f, agreedTerms: e.target.checked }))} style={{ marginTop: '2px', accentColor: '#166534' }} />
              <label htmlFor="terms-lp" style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', color: '#374151', lineHeight: 1.5, cursor: 'pointer' }}>
                I confirm that the information provided is accurate. I agree to NextBlock&apos;s{' '}
                <Link href="/terms" target="_blank" style={{ color: '#166534', textDecoration: 'underline' }}>Terms of Service</Link> and I have read the{' '}
                <Link href="/privacy" target="_blank" style={{ color: '#166534', textDecoration: 'underline' }}>Privacy Policy</Link>.
              </label>
            </div>

            <VerificationBeforeSubmit
              identity={applicant.identity}
              blocker={lpBlocker}
              connectedWallet={connectedWallet}
              acknowledged={noticesRead}
              onAcknowledge={setNoticesRead}
            />

            {submitState === 'error' && submitError && (
              <div style={{ marginBottom: '16px', padding: '12px 16px', borderRadius: '8px', background: 'rgba(127,29,29,0.06)', border: '1px solid rgba(127,29,29,0.2)', color: '#7F1D1D', fontSize: '13px', fontFamily: "'Inter', sans-serif" }}>
                Submission failed: {submitError}
              </div>
            )}
            {submitState === 'unavailable' && (
              <div style={{ marginBottom: '16px' }}>
                <UnavailableNotice what="The KYB backend" />
              </div>
            )}
            <button
              type="submit"
              disabled={sending || !lpForm.agreedTerms || !lpForm.qualifiedInvestor || lpBlocker !== null}
              style={{
                background: 'linear-gradient(135deg, #166534 0%, #15803D 100%)',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '10px',
                padding: '14px 32px',
                fontFamily: "'Inter', sans-serif",
                fontSize: '14px',
                fontWeight: 600,
                cursor: sending ? 'wait' : 'pointer',
                letterSpacing: '0.02em',
                opacity: sending || !lpForm.agreedTerms || !lpForm.qualifiedInvestor || lpBlocker !== null ? 0.6 : 1,
              }}
            >
              {submitState === 'opening' ? OPENING_LABEL : sending ? 'Submitting...' : verificationOffered ? 'Submit and verify company' : 'Submit LP Application'}
            </button>
          </form>
        )}

        {/* ── STEP: Submitted ── */}
        {step === 'submitted' && (
          <div style={{ textAlign: 'center', padding: '60px 20px' }}>
            <div style={{ width: '64px', height: '64px', borderRadius: '50%', background: 'rgba(22,101,52,0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 20px' }}>
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#166534" strokeWidth="2"><path d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            </div>
            <h2 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: '26px', fontWeight: 400, color: '#0F1218', marginBottom: '12px' }}>
              {verificationOffered ? 'Application sent: now verify your company' : 'Application Submitted'}
            </h2>
            <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '14px', color: '#6B7280', maxWidth: '480px', margin: '0 auto 8px', lineHeight: 1.6 }}>
              Thank you for applying to NextBlock. Our team will review your{' '}
              {role === 'lp' ? 'Institutional LP' : role === 'insurance' ? 'Reinsurer' : 'Syndicate'} application and contact you at the provided email address.
              {verificationOffered && !applicant.identity?.testMode && ' It can be approved only once your company is verified.'}
            </p>
            {!verificationOffered && (
              <p style={{ fontFamily: "'Inter', sans-serif", fontSize: '13px', color: '#9A9A9A', marginBottom: '32px' }}>
                Review typically takes <strong>3–7 business days</strong>.
              </p>
            )}
            {verificationOffered && sent && (
              <div className="mx-auto my-6 flex max-w-[520px] flex-col items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-5 text-left">
                {sameWallet(sent.walletAddress, connectedWallet) ? (
                  <IdentityVerificationAction
                    walletAddress={sent.walletAddress}
                    applicantType={sent.applicantType}
                    verification={applicant.applications.find((a) => a.applicantType === sent.applicantType && isKybPending(a.status))?.verification ?? null}
                    testMode={applicant.identity?.testMode ?? false}
                    runner={verification}
                    initiallyAcknowledged={noticesRead}
                  />
                ) : (
                  <>
                    <p className="break-all text-[13px] leading-relaxed text-amber-900">
                      To verify your company, connect the wallet of this application: <strong>{sent.walletAddress}</strong>
                    </p>
                    {!isConnected && (
                      <button type="button" onClick={openConnectModal} className="rounded-lg bg-[#1B3A6B] px-5 py-2.5 text-sm font-semibold text-white hover:opacity-90">
                        Connect Wallet
                      </button>
                    )}
                  </>
                )}
                <p className="text-[13px] leading-relaxed text-gray-600">
                  You can also do it later: you can browse the site meanwhile, and a reminder stays at the top of the
                  pages and in the notifications until it is done.
                </p>
              </div>
            )}
            <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', flexWrap: 'wrap' }}>
              <Link
                href="/app"
                style={{
                  background: '#1B3A6B',
                  color: '#FFFFFF',
                  padding: '12px 24px',
                  borderRadius: '8px',
                  fontFamily: "'Inter', sans-serif",
                  fontSize: '13px',
                  fontWeight: 600,
                  textDecoration: 'none',
                }}
              >
                Browse Vaults
              </Link>
              <Link
                href="/app/syndicates"
                style={{
                  background: 'transparent',
                  color: '#1B3A6B',
                  padding: '12px 24px',
                  borderRadius: '8px',
                  border: '1px solid rgba(27,58,107,0.3)',
                  fontFamily: "'Inter', sans-serif",
                  fontSize: '13px',
                  fontWeight: 600,
                  textDecoration: 'none',
                }}
              >
                View Syndicates
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
