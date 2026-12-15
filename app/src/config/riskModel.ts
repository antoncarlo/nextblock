/**
 * Attesters whose simulation reports make a strategy's model figures public. A figure from any
 * other model (the simulation's own pricing, a syndicate's spreadsheet) stays off the public
 * pages (owner, 15 December 2026). Empty until the risk model (Wavenure) is connected: its
 * attester address goes here, in code, so the change is reviewed like any other.
 */
export const RISK_MODEL_ATTESTERS: readonly `0x${string}`[] = [];
