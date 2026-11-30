'use client';

import { useState, useCallback } from 'react';
import { useAccount } from 'wagmi';
import { AmountInput } from './AmountInput';
import { ShareCalculation } from './ShareCalculation';
import { ExitHoldNotice, useExitHold } from './ExitHoldNotice';
import { useUSDCBalance, useMaxWithdraw } from '@/hooks/useVaultData';
import { useDepositFlow, type DepositState } from '@/hooks/useDepositFlow';
import { useWithdrawFlow, type WithdrawState } from '@/hooks/useWithdrawFlow';
import { useLensLPStatus, LensDataStatus } from '@/hooks/useNextBlockLens';
import { DataSourceBadge } from '@/components/shared/DataSourceBadge';
import { USDC_FAUCET_URL } from '@/lib/pilot/status';
import { parseUSDC, formatUSDC } from '@/lib/formatting';
import { SHARE_SYMBOL, SHARE_DISCLAIMER } from '@/lib/disclosure';

type TabMode = 'deposit' | 'withdraw';

interface DepositSidebarProps {
  vaultAddress: `0x${string}`;
  totalAssets: bigint;
  totalSupply: bigint;
  policyCount: number;
  maxWithdrawOverride?: bigint;
}

export function DepositSidebar({
  vaultAddress,
  totalAssets,
  totalSupply,
  policyCount,
  maxWithdrawOverride,
}: DepositSidebarProps) {
  const { address, isConnected } = useAccount();
  const [tab, setTab] = useState<TabMode>('deposit');
  const [inputValue, setInputValue] = useState('');

  const { data: usdcBalance, refetch: refetchBalance } = useUSDCBalance(address);
  const { data: maxWithdraw } = useMaxWithdraw(
    maxWithdrawOverride !== undefined ? undefined : vaultAddress,
    address
  );

  // Canonical LP position + compliance from NextBlockLens (read model).
  // Wallet balance stays on a direct read: wallet data
  // and transactions are outside the lens domain.
  const { data: lpStatus, lensDeployed } = useLensLPStatus(vaultAddress, address);
  const lpVaultAvailable =
    lensDeployed && lpStatus !== undefined && lpStatus.vaultStatus === LensDataStatus.AVAILABLE;
  const lpComplianceAvailable =
    lensDeployed && lpStatus !== undefined && lpStatus.complianceStatus === LensDataStatus.AVAILABLE;
  // Prefer the canonical lens maxWithdraw; fall back to the direct vault read.
  const effectiveMaxWithdraw =
    maxWithdrawOverride ?? (lpVaultAvailable ? lpStatus.maxWithdraw : maxWithdraw) ?? 0n;

  // Pre-gate deposits on compliance: when the lens confirms the wallet is not
  // whitelisted, surface it in the UI instead of letting the on-chain deposit
  // revert. The on-chain ComplianceRegistry check remains the primary barrier.
  const lpNotWhitelisted = lpComplianceAvailable && lpStatus !== undefined && !lpStatus.whitelisted;

  const parsedAmount = parseUSDC(inputValue);

  const depositFlow = useDepositFlow({
    vaultAddress,
    amount: parsedAmount,
    receiver: address ?? '0x0000000000000000000000000000000000000000',
    onSuccess: () => { setInputValue(''); refetchBalance(); },
  });

  const withdrawFlow = useWithdrawFlow({
    vaultAddress,
    amount: parsedAmount,
    receiver: address ?? '0x0000000000000000000000000000000000000000',
    owner: address ?? '0x0000000000000000000000000000000000000000',
    onSuccess: () => { setInputValue(''); refetchBalance(); },
  });

  const handleTabChange = useCallback((newTab: TabMode) => {
    setTab(newTab);
    setInputValue('');
    depositFlow.reset();
    withdrawFlow.reset();
  }, [depositFlow, withdrawFlow]);

  return (
    <div className="glass">
      {/* Tab selector */}
      <div className="flex border-b border-gray-200">
        <button
          type="button"
          onClick={() => handleTabChange('deposit')}
          className={`flex-1 px-4 py-3 text-sm font-medium transition-colors ${
            tab === 'deposit'
              ? 'border-b-2 border-gray-900 text-gray-900'
              : 'text-gray-500 hover:text-gray-700'
          }`}
        >
          Deposit
        </button>
        <button
          type="button"
          onClick={() => handleTabChange('withdraw')}
          className={`flex-1 px-4 py-3 text-sm font-medium transition-colors ${
            tab === 'withdraw'
              ? 'border-b-2 border-gray-900 text-gray-900'
              : 'text-gray-500 hover:text-gray-700'
          }`}
        >
          Withdraw
        </button>
      </div>

      <div className="p-4">
        {!isConnected ? (
          <div className="py-8 text-center">
            <p className="text-sm text-gray-500">
              Connect your wallet to deposit or withdraw.
            </p>
          </div>
        ) : (
          <>
            {/* Wallet USDC balance; testnet USDC comes from Circle's own faucet */}
            <div className="mb-4 flex items-center justify-between px-3 py-2 glass-tile">
              <div>
                <p className="text-xs text-gray-500">Your USDC Balance</p>
                <p className="text-sm font-semibold text-gray-900">
                  {usdcBalance !== undefined
                    ? `${formatUSDC(usdcBalance)} USDC`
                    : 'Loading...'}
                </p>
              </div>
              {(usdcBalance === undefined || usdcBalance === 0n) && (
                <a
                  href={USDC_FAUCET_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs glass-btn glass-btn-primary glass-btn-sm"
                >
                  Get testnet USDC
                </a>
              )}
            </div>

            {/* Canonical LP status from the NextBlockLens read model */}
            <div className="mb-4 rounded-lg border border-gray-100 px-3 py-2">
              <div className="mb-1 flex items-center justify-between">
                <p className="text-xs text-gray-500">Your Position (NextBlockLens)</p>
                <DataSourceBadge source={lpVaultAvailable ? 'onchain' : 'unavailable'} />
              </div>
              {lpVaultAvailable ? (
                <div className="space-y-0.5">
                  <p className="text-sm font-semibold text-gray-900">
                    {formatUSDC(lpStatus.assetValue)} USDC
                    <span className="ml-1 text-xs font-normal text-gray-400">
                      ({formatUSDC(lpStatus.shareBalance)} {SHARE_SYMBOL} vault shares)
                    </span>
                  </p>
                  <p className="text-xs text-gray-500">
                    Compliance:{' '}
                    {!lpComplianceAvailable ? (
                      <span className="text-gray-400">unavailable</span>
                    ) : lpStatus.blocked ? (
                      <span className="font-medium text-red-700">blocked</span>
                    ) : !lpStatus.whitelisted ? (
                      <span className="font-medium text-amber-700">not whitelisted</span>
                    ) : lpStatus.kycExpired ? (
                      <span className="font-medium text-amber-700">KYC expired</span>
                    ) : (
                      <span className="font-medium text-emerald-700">whitelisted</span>
                    )}
                  </p>
                </div>
              ) : (
                <p className="text-xs text-gray-400">
                  Lens position unavailable on this chain.
                </p>
              )}
            </div>

            {tab === 'deposit' ? (
              <DepositTab
                inputValue={inputValue}
                onInputChange={setInputValue}
                parsedAmount={parsedAmount}
                usdcBalance={usdcBalance ?? 0n}
                totalAssets={totalAssets}
                totalSupply={totalSupply}
                policyCount={policyCount}
                flow={depositFlow}
                notWhitelisted={lpNotWhitelisted}
                vaultAddress={vaultAddress}
              />
            ) : (
              <WithdrawTab
                inputValue={inputValue}
                onInputChange={setInputValue}
                parsedAmount={parsedAmount}
                maxWithdraw={effectiveMaxWithdraw}
                totalAssets={totalAssets}
                totalSupply={totalSupply}
                flow={withdrawFlow}
                vaultAddress={vaultAddress}
              />
            )}
          </>
        )}
      </div>
      {/* Canonical risk disclosure: the share is NAV-bearing, not a stablecoin. */}
      <div className="border-t border-gray-100 px-4 py-3">
        <p className="text-[11px] leading-snug text-gray-400">{SHARE_DISCLAIMER}</p>
      </div>
    </div>
  );
}

/* ---- Deposit Tab ---- */

interface DepositTabProps {
  inputValue: string;
  onInputChange: (v: string) => void;
  parsedAmount: bigint;
  usdcBalance: bigint;
  totalAssets: bigint;
  totalSupply: bigint;
  policyCount: number;
  flow: ReturnType<typeof useDepositFlow>;
  notWhitelisted: boolean;
  /** The vault asked for the deposit quote. */
  vaultAddress: `0x${string}`;
}

function DepositTab({
  inputValue,
  onInputChange,
  parsedAmount,
  usdcBalance,
  totalAssets,
  totalSupply,
  policyCount,
  flow,
  notWhitelisted,
  vaultAddress,
}: DepositTabProps) {
  if (flow.state === 'SUCCESS') {
    return (
      <div className="py-6 text-center">
        <div className="mx-auto mb-3 glass-chip">
          <svg className="h-6 w-6 text-emerald-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <p className="text-sm font-medium text-gray-900">Deposit successful</p>
        <p className="mt-1 text-xs text-gray-500">
          Your capital is now backing {policyCount} insurance{' '}
          {policyCount === 1 ? 'policy' : 'policies'}.
        </p>
        <button
          type="button"
          onClick={flow.reset}
          className="mt-4 text-sm font-medium text-blue-600 hover:text-blue-800"
        >
          Make another deposit
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <AmountInput
        value={inputValue}
        onChange={onInputChange}
        maxAmount={usdcBalance}
        maxLabel="USDC Balance"
        disabled={flow.state !== 'IDLE' && flow.state !== 'ERROR'}
      />

      <ShareCalculation
        mode="deposit"
        amount={parsedAmount}
        totalAssets={totalAssets}
        totalSupply={totalSupply}
        vaultAddress={vaultAddress}
      />

      {flow.isWrongChain && (
        <div className="p-3 text-xs font-medium glass-note glass-note-warn">
          Please switch to Base Sepolia (chain 84532) to deposit.
        </div>
      )}

      {notWhitelisted && (
        <div className="p-3 text-xs font-medium glass-note glass-note-warn">
          This wallet is not whitelisted as an Institutional LP yet. Ask the KYC operator to
          whitelist it in the ComplianceRegistry before depositing.
        </div>
      )}

      {flow.error && (
        <div className="p-3 text-xs glass-note glass-note-error">
          {flow.error}
        </div>
      )}

      <button
        type="button"
        onClick={flow.startDeposit}
        disabled={
          notWhitelisted ||
          parsedAmount <= 0n ||
          parsedAmount > usdcBalance ||
          (flow.state !== 'IDLE' && flow.state !== 'ERROR')
        }
        className="w-full text-sm glass-btn glass-btn-primary"
      >
        {getDepositButtonText(flow.state, parsedAmount, usdcBalance)}
      </button>

      {(flow.state === 'APPROVING' || flow.state === 'DEPOSITING') && (
        <p className="text-center text-xs text-gray-400">
          {flow.state === 'APPROVING'
            ? 'Approving USDC... Please confirm in wallet.'
            : 'Depositing... Please confirm in wallet.'}
        </p>
      )}
    </div>
  );
}

function getDepositButtonText(state: DepositState, amount: bigint, balance: bigint): string {
  if (state === 'APPROVING') return 'Approving...';
  if (state === 'APPROVED') return 'Approved, depositing...';
  if (state === 'DEPOSITING') return 'Depositing...';
  if (amount <= 0n) return 'Enter amount';
  if (amount > balance) return 'Insufficient USDC balance';
  return 'Deposit';
}

/* ---- Withdraw Tab ---- */

interface WithdrawTabProps {
  inputValue: string;
  onInputChange: (v: string) => void;
  parsedAmount: bigint;
  maxWithdraw: bigint;
  totalAssets: bigint;
  totalSupply: bigint;
  flow: ReturnType<typeof useWithdrawFlow>;
  /** The vault asked whether its exits are held. */
  vaultAddress: `0x${string}`;
}

function WithdrawTab({
  inputValue,
  onInputChange,
  parsedAmount,
  maxWithdraw,
  totalAssets,
  totalSupply,
  flow,
  vaultAddress,
}: WithdrawTabProps) {
  const hold = useExitHold(vaultAddress);
  if (flow.state === 'SUCCESS') {
    return (
      <div className="py-6 text-center">
        <div className="mx-auto mb-3 glass-chip">
          <svg className="h-6 w-6 text-emerald-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <p className="text-sm font-medium text-gray-900">Withdrawal successful</p>
        <p className="mt-1 text-xs text-gray-500">
          USDC has been transferred to your wallet.
        </p>
        <button
          type="button"
          onClick={flow.reset}
          className="mt-4 text-sm font-medium text-blue-600 hover:text-blue-800"
        >
          Withdraw more
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <ExitHoldNotice hold={hold} />

      <AmountInput
        value={inputValue}
        onChange={onInputChange}
        maxAmount={maxWithdraw}
        maxLabel="Max withdrawable (buffer limited)"
        disabled={flow.state !== 'IDLE' && flow.state !== 'ERROR'}
      />

      <ShareCalculation
        mode="withdraw"
        amount={parsedAmount}
        totalAssets={totalAssets}
        totalSupply={totalSupply}
      />

      {maxWithdraw === 0n && !hold.held && (
        <div className="p-3 text-xs glass-note glass-note-warn">
          {hold.servedFirst
            ? 'Nothing can be withdrawn at once right now. The liquid part of the vault is committed to the portfolios it covers, or kept for the redemptions already in the queue, which are served first.'
            : 'Nothing can be withdrawn at once right now: the capital of the vault is committed to the portfolios it covers.'}
        </div>
      )}

      {flow.isWrongChain && (
        <div className="p-3 text-xs font-medium glass-note glass-note-warn">
          Please switch to Base Sepolia (chain 84532) to withdraw.
        </div>
      )}

      {flow.error && (
        <div className="p-3 text-xs glass-note glass-note-error">
          {flow.error}
        </div>
      )}

      <button
        type="button"
        onClick={flow.startWithdraw}
        disabled={
          parsedAmount <= 0n ||
          parsedAmount > maxWithdraw ||
          (flow.state !== 'IDLE' && flow.state !== 'ERROR')
        }
        className="w-full text-sm glass-btn glass-btn-primary"
      >
        {getWithdrawButtonText(flow.state, parsedAmount, maxWithdraw)}
      </button>

      {flow.state === 'WITHDRAWING' && (
        <p className="text-center text-xs text-gray-400">
          Withdrawing... Please confirm in wallet.
        </p>
      )}
    </div>
  );
}

function getWithdrawButtonText(state: WithdrawState, amount: bigint, maxWithdraw: bigint): string {
  if (state === 'WITHDRAWING') return 'Withdrawing...';
  if (amount <= 0n) return 'Enter amount';
  if (amount > maxWithdraw) return 'Exceeds available buffer';
  return 'Withdraw';
}
