'use client';

import { useAccount, useWriteContract } from 'wagmi';
import { parseAbi } from 'viem';
import { NEXTBLOCK_ADDRESSES, NEXTBLOCK_DEPLOYMENT } from '@/config/generated/addressBook';
import { useTxOutcome } from '@/hooks/useTxOutcome';

const MINT_ABI = parseAbi(['function mint(address to, uint256 amount)']);
/** What one click mints: enough to try every flow, far under the token's per-call cap. */
const TEST_DOLLARS = 100_000n * 1_000_000n;
const CIRCLE_FAUCET_URL = 'https://faucet.circle.com/';

/** True when the generation the app reads settles in a test dollar anyone may mint. */
export const MINTABLE_TEST_DOLLAR = NEXTBLOCK_DEPLOYMENT !== '84532-staging';

/**
 * Where a wallet gets the settlement asset. On the generation settled in Circle USDC,
 * Circle's faucet; on the simulation generation, its test dollar, minted to the
 * connected wallet in one transaction.
 */
export function TestDollarFaucet({ onMinted }: { onMinted?: () => void }) {
  const { address } = useAccount();
  const { writeContract, data: hash, isPending, error } = useWriteContract();
  const { pending, confirmed, reverted } = useTxOutcome(hash);

  if (!MINTABLE_TEST_DOLLAR) {
    return (
      <a href={CIRCLE_FAUCET_URL} target="_blank" rel="noopener noreferrer" className="text-xs glass-btn glass-btn-primary glass-btn-sm">
        Get testnet USDC
      </a>
    );
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        className="text-xs glass-btn glass-btn-primary glass-btn-sm"
        disabled={!address || isPending || pending}
        onClick={() =>
          writeContract(
            { address: NEXTBLOCK_ADDRESSES.usdc as `0x${string}`, abi: MINT_ABI, functionName: 'mint', args: [address!, TEST_DOLLARS] },
            { onSuccess: () => onMinted?.() },
          )
        }
      >
        {pending ? 'Minting…' : 'Get 100,000 test dollars'}
      </button>
      {confirmed && <span className="text-[11px] text-emerald-700">Minted to your wallet.</span>}
      {(reverted || error) && <span className="text-[11px] text-red-700">The mint did not go through.</span>}
    </div>
  );
}
