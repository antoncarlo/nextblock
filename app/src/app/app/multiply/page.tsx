import { MultiplyPanel } from '@/components/multiply/MultiplyPanel';
import { getMultiplyAddress } from '@/config/multiply';

export default function MultiplyPage() {
  return (
    <div data-track-section="multiply" className="mx-auto max-w-2xl px-4 py-8">
      <h1 className="mb-1 text-2xl font-semibold text-gray-900">Multiply</h1>
      <p className="mb-6 text-sm text-gray-500">
        A leveraged position on one insurance vault, held for you. Your USDC buys shares of the vault, the shares are
        posted in the lending market, USDC is borrowed against them and buys more, up to the target. You earn the
        vault&apos;s return on the whole position, less the interest on the loan, and you bear its losses on the whole
        position too.
      </p>
      <MultiplyPanel address={getMultiplyAddress()} />
    </div>
  );
}
