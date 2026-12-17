// TrancheFactory mappings: each split of a vault, and the two classes indexed
// from then on through the TrancheVault template.

import { TranchesCreated } from "../generated/TrancheFactory/TrancheFactory";
import { TrancheClass, TranchePair } from "../generated/schema";
import { TrancheVault } from "../generated/templates";
import { logEvent, LogParams } from "./helpers";

export function handleTranchesCreated(event: TranchesCreated): void {
  const pair = new TranchePair(event.params.pool.toHexString());
  pair.underlying = event.params.underlying;
  pair.senior = event.params.senior;
  pair.junior = event.params.junior;
  pair.juniorMinBps = event.params.terms.juniorMinBps;
  pair.seniorRateBps = event.params.terms.seniorRateBps;
  pair.cap = event.params.terms.cap;
  pair.createdAt = event.block.timestamp;
  pair.createdAtBlock = event.block.number;
  pair.save();

  const s = new TrancheClass(event.params.senior.toHexString());
  s.pair = pair.id;
  s.side = "SENIOR";
  s.save();
  const j = new TrancheClass(event.params.junior.toHexString());
  j.pair = pair.id;
  j.side = "JUNIOR";
  j.save();

  TrancheVault.create(event.params.senior);
  TrancheVault.create(event.params.junior);

  const l = new LogParams();
  l.vault = event.params.underlying;
  logEvent(event, "TrancheFactory", "TranchesCreated", l);
}
