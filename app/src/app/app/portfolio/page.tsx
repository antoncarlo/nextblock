'use client';

import Link from 'next/link';
import { Suspense } from 'react';
import { useAccount } from 'wagmi';
import { HeroStats } from '@/components/ui/HeroStats';
import { PageTabs, useSelectedTab, type PageTab } from '@/components/ui/PageTabs';
import { PositionsTab } from '@/components/portfolio/PositionsTab';
import { ActivityTab } from '@/components/portfolio/ActivityTab';
import { RedemptionsTab } from '@/components/portfolio/RedemptionsTab';
import { StatementsTab } from '@/components/portfolio/StatementsTab';
import { usePortfolioSummary } from '@/hooks/usePortfolioSummary';
import { useStrategyHoldings } from '@/hooks/useStrategies';
import { useComplianceStatus } from '@/hooks/useComplianceStatus';
import { formatUSDC } from '@/lib/formatting';

const TABS: PageTab[] = [
  { id: 'positions', label: 'Positions' },
  { id: 'activity', label: 'Activity' },
  { id: 'redemptions', label: 'Redemptions' },
  { id: 'statements', label: 'Statements' },
];

/**
 * Portfolio — the Institutional LP's own view (Figma I-6, I-7): what they hold, what it is
 * worth, what came in and out, and the way out. Withdrawals live here because exiting is
 * something done to a position, not a separate destination.
 */
export default function PortfolioPage() {
  return (
    <Suspense fallback={null}>
      <Portfolio />
    </Suspense>
  );
}

function Portfolio() {
  const { isConnected } = useAccount();
  const tab = useSelectedTab(TABS);

  return (
    <div style={{ minHeight: '100vh' }}>
      <div className="mx-auto px-4 py-8 sm:px-8" style={{ maxWidth: 1200 }}>
        <p className="section-label" style={{ marginBottom: 4 }}>LP portfolio</p>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h1 style={{ fontFamily: "'Playfair Display', Georgia, serif", fontSize: 34, fontWeight: 400, color: '#0F1218' }}>
            Your positions
          </h1>
          {isConnected && <ComplianceChips />}
        </div>

        {!isConnected ? (
          <div className="mt-8 p-8 text-center glass">
            <p className="text-sm text-gray-600">Connect your wallet to see your positions.</p>
            <Link href="/app" className="mt-3 inline-block text-sm font-semibold" style={{ color: '#1B3A6B' }}>
              Browse the market
            </Link>
          </div>
        ) : (
          <>
            <EligibilityNotice />
            <div className="mt-6">
              <Summary />
            </div>
            <div className="mt-8">
              <PageTabs tabs={TABS} />
            </div>
            <div className="mt-6">
              {tab === 'positions' && <PositionsTab />}
              {tab === 'activity' && <ActivityTab />}
              {tab === 'redemptions' && <RedemptionsTab />}
              {tab === 'statements' && <StatementsTab />}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Summary() {
  const s = usePortfolioSummary();
  const { address } = useAccount();
  const st = useStrategyHoldings(address);
  const gain = s.gain;
  return (
    <HeroStats
      items={[
        {
          label: 'Total position value',
          value: s.loading ? '…' : formatUSDC(s.totalValue),
          origin: 'ON-CHAIN',
          note: s.totalComplete ? undefined : 'Collateral in the lending market is left out until its price is published',
        },
        {
          label: 'Gain since first deposit',
          value: gain === null ? '—' : `${gain >= 0n ? '+' : ''}${formatUSDC(gain)}`,
          origin: 'COMPUTED',
          note: gain === null ? 'Needs your deposit history from the indexer' : 'Value now plus what came back, less deposits',
        },
        {
          label: 'Annualised return',
          value: s.annualised === null ? '—' : `${(s.annualised * 100).toFixed(2)}%`,
          origin: 'COMPUTED',
          note: s.annualised === null ? 'Shown after 30 days of history' : 'Modified Dietz, net of fees',
        },
        { label: 'Vaults held', value: String(s.vaultsHeld), origin: 'ON-CHAIN' },
        // Strategies apart: the total, gain and return above are those of the vaults held
        // directly, whose deposits the history records; a strategy is valued at its own NAV.
        ...(st.holdings.length > 0
          ? [{ label: `Strategies held (${st.holdings.length})`, value: formatUSDC(st.total), origin: 'ON-CHAIN' as const, note: 'Valued at each strategy NAV; not in the total above' }]
          : []),
        { label: 'In redemption queue', value: formatUSDC(s.inQueueValue), origin: 'ON-CHAIN' },
      ]}
    />
  );
}

function ComplianceChips() {
  const c = useComplianceStatus();
  return (
    <div className="flex flex-wrap gap-2">
      {c.canReceive === true && <span className="glass-pill" style={{ color: '#047857' }}>Whitelisted · ComplianceRegistry</span>}
      {c.canReceive === false && <span className="glass-pill" style={{ color: '#B45309' }}>Not eligible to hold shares</span>}
      {c.kycExpiry > 0 && (
        <span className="glass-pill" style={{ color: c.notice === 'ok' ? '#4B5563' : '#B45309' }}>
          KYC until {new Date(c.kycExpiry * 1000).toLocaleDateString()}
        </span>
      )}
      <span className="glass-pill">Base Sepolia · 84532</span>
    </div>
  );
}

function EligibilityNotice() {
  const c = useComplianceStatus();
  if (c.notice === 'expired' || c.canReceive === false) {
    return (
      <div className="glass-note glass-note-warn mt-6 p-4 text-sm">
        This wallet cannot receive vault shares right now{c.notice === 'expired' ? ': its KYC has expired' : ''}. Deposits and
        transfers to it are refused by the ComplianceRegistry; your existing shares can still be redeemed to this wallet.{' '}
        <Link href="/app/apply" className="font-semibold" style={{ color: '#1B3A6B' }}>
          Apply or renew your verification
        </Link>
      </div>
    );
  }
  if (c.notice === 'soon') {
    return (
      <div className="glass-note glass-note-warn mt-6 p-4 text-sm">
        Your KYC expires on {new Date(c.kycExpiry * 1000).toLocaleDateString()}. After that date this wallet can no longer receive
        vault shares until it is renewed.
      </div>
    );
  }
  return null;
}
