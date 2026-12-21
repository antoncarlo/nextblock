import { MultiplyPanel } from '@/components/multiply/MultiplyPanel';
import { Intro } from '@/components/nb/Intro';
import { BackLink } from '@/components/nb/ui';
import { getMultiplyAddress } from '@/config/multiply';

export default function MultiplyPage() {
  return (
    <>
      <Intro>
        <BackLink href="/app/strategies">Back to Strategies</BackLink>
        <h1 className="nb-title">Multiply</h1>
        <p className="nb-lead">
          A leveraged position on one vault, held for you. Your USDC buys shares of the vault, the shares are posted
          as collateral, USDC is borrowed against them and buys more, up to the target. You earn the vault&apos;s return
          on the whole position, less the interest on the loan, and you bear its losses on the whole position too.
        </p>
      </Intro>
      <div className="nb-wrap nb-body" data-track-section="multiply">
        <MultiplyPanel address={getMultiplyAddress()} />
      </div>
    </>
  );
}
