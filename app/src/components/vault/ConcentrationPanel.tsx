'use client';

import { usePassiveBreach } from '@/hooks/usePassiveBreach';
import { useVaultDedication } from '@/hooks/useVaultDedication';
import { formatUSDC } from '@/lib/formatting';

/**
 * Concentration state of a vault's allocated book.
 *
 * Shows a passive breach for what it is rather than as an error. The bucket is
 * over its threshold because the vault's investable base fell when LPs
 * redeemed, not because anyone allocated too much — so the wording avoids
 * language that implies a mistake was made or that action is overdue.
 *
 * Nothing here offers a button. Adding to a breaching bucket is already refused
 * on-chain, and unwinding is deliberately not offered: pulling capital out of a
 * live treaty removes the collateral behind cover already written. The position
 * is corrected by writing no more and letting the tenor run off, which is a
 * decision measured in months and does not belong behind a click.
 */
export function ConcentrationPanel({ vaultAddress }: { vaultAddress?: `0x${string}` }) {
  const { breaches, checked, isLoading, isUnavailable } = usePassiveBreach(vaultAddress);
  const dedication = useVaultDedication(vaultAddress);

  // A vault dedicated to one company has no percentage threshold to sit within:
  // saying "within thresholds" there would read as a protection it does not have.
  if (dedication.kind === 'dedicated') {
    return (
      <div className="nb-card">
        <h3 className="nb-h2">Concentration</h3>
        <p className="nb-card__lead nb-card__lead--last">
          This vault is dedicated to one Reinsurer, so the percentage limits per portfolio and per Reinsurer do not
          apply to it. Its exposure is bounded by the absolute ceilings set by governance, which the allocation
          is checked against every time a line is written.
        </p>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="nb-card">
        <h3 className="nb-h2">Concentration</h3>
        <p className="nb-card__lead nb-card__lead--last">Reading the allocated book…</p>
      </div>
    );
  }

  // Stated rather than hidden. A failed read and a clean book are the same
  // shape to a component that only receives a list, and reporting "no issues"
  // on the strength of a failed call is the more expensive mistake.
  if (isUnavailable) {
    return (
      <div className="nb-card">
        <h3 className="nb-h2">Concentration</h3>
        <p className="nb-card__lead nb-card__lead--last">
          Concentration could not be read. This is a connection problem, not a statement about the book.
        </p>
      </div>
    );
  }

  if (checked.length === 0) {
    return (
      <div className="nb-card">
        <h3 className="nb-h2">Concentration</h3>
        <p className="nb-card__lead nb-card__lead--last">No capital is allocated to a portfolio yet.</p>
      </div>
    );
  }

  if (breaches.length === 0) {
    return (
      <div className="nb-card">
        <h3 className="nb-h2">Concentration</h3>
        <p className="nb-card__lead nb-card__lead--last">
          All {checked.length} allocated {checked.length === 1 ? 'portfolio is' : 'portfolios are'} within their
          concentration thresholds.
        </p>
      </div>
    );
  }

  return (
    <div className="nb-card">
      <h3 className="nb-h2">Concentration</h3>
      <p className="nb-card__lead">
        {breaches.length} {breaches.length === 1 ? 'bucket sits' : 'buckets sit'} above the monitored threshold. The
        threshold is a share of the vault&apos;s investable base, and that base falls when investors redeem, so a
        position can pass this line without anything having been allocated to it.
      </p>
      <p className="nb-card__lead">
        No further capital can be written to these buckets. Existing cover stays in place and runs to expiry; unwinding
        it would withdraw the collateral behind cover already sold.
      </p>

      <div className="nb-table-wrap nb-table-wrap--scroll">
        <table className="nb-table nb-table--keep">
          <thead>
            <tr>
              <th>Portfolio</th>
              <th>Bucket</th>
              <th className="nb-right">Above threshold by</th>
            </tr>
          </thead>
          <tbody>
            {breaches.map((b) => (
              <tr key={b.portfolioId.toString()}>
                <td>#{b.portfolioId.toString()}</td>
                <td>
                  {b.portfolioBreached && b.cedantBreached
                    ? 'Portfolio and Reinsurer'
                    : b.portfolioBreached
                      ? 'Portfolio'
                      : 'Reinsurer'}
                </td>
                <td className="nb-right nb-num">
                  {formatUSDC(b.portfolioExcess > b.cedantExcess ? b.portfolioExcess : b.cedantExcess)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Used with the glass class, which paints the surface. */
