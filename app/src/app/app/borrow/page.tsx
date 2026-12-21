import { LendingMarketPanel } from '@/components/lending/LendingMarketPanel';
import { Intro } from '@/components/nb/Intro';
import { getLendingMarketAddress } from '@/config/lending';

export default function BorrowPage() {
  const market = getLendingMarketAddress();
  return (
    <>
      <Intro>
        <h1 className="nb-title">Borrow</h1>
        <p className="nb-lead">
          Post the shares of a vault as collateral and borrow USDC against them, in a market open only to verified
          wallets. The shares follow the value of the vault: they are not a stablecoin.
        </p>
      </Intro>
      <div className="nb-wrap nb-body" data-track-section="borrow_market">
        <div className="nb-narrow">
          <LendingMarketPanel marketAddress={market} />
        </div>
      </div>
    </>
  );
}
