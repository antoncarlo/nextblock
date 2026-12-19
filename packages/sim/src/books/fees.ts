/**
 * NextBlock's fee schedule, as set by the 6-year business plan (Assumptions, section 3,
 * "Fee schedule"). The simulation charges what the plan charges, so the platform's
 * revenue in the nightly report can be read against the plan.
 *
 * - management fee: 1% a year on the capital of every vault, paid to the protocol treasury;
 * - origination fee: 1% of every premium, the protocol's part of the premium split.
 *
 * The performance fee (15% above a 6% hurdle) and the claims fee (0.3% of claims paid)
 * are not in the contracts yet.
 *
 * Author: Anton Carlo Santoro
 */

/** Yearly management fee of every vault the simulation creates, in basis points. */
export const VAULT_MANAGEMENT_FEE_BPS = 100n;

/** The protocol's part of every premium (origination fee), in basis points. */
export const PROTOCOL_FEE_BPS = 100n;
