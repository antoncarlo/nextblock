// PoolListing mappings: a partner pool from its proposal to its listing.

import { BigInt, Bytes } from "@graphprotocol/graph-ts";
import { PoolAssessed, PoolListed, PoolProposed, PoolRejected } from "../generated/PoolListing/PoolListing";
import { ListedPool } from "../generated/schema";
import { logEvent, LogParams } from "./helpers";

function touch(id: BigInt, status: string, at: BigInt): ListedPool | null {
  const p = ListedPool.load(id.toString());
  if (p == null) return null;
  p.status = status;
  p.updatedAt = at;
  return p;
}

export function handlePoolProposed(event: PoolProposed): void {
  const p = new ListedPool(event.params.id.toString());
  p.pool = event.params.pool;
  p.proposer = event.params.proposer;
  p.documentsHash = event.params.documentsHash;
  p.status = "PROPOSED";
  p.proposedAt = event.block.timestamp;
  p.updatedAt = event.block.timestamp;
  p.save();
  const l = new LogParams();
  l.actor = event.params.proposer;
  logEvent(event, "PoolListing", "PoolProposed", l);
}

export function handlePoolAssessed(event: PoolAssessed): void {
  const p = touch(event.params.id, "ASSESSED", event.block.timestamp);
  if (p != null) {
    p.assessor = event.params.assessor;
    p.assessmentHash = event.params.assessmentHash;
    p.save();
  }
  const l = new LogParams();
  l.actor = event.params.assessor;
  logEvent(event, "PoolListing", "PoolAssessed", l);
}

export function handlePoolListed(event: PoolListed): void {
  const p = touch(event.params.id, "LISTED", event.block.timestamp);
  if (p != null) {
    p.vault = event.params.vault;
    p.save();
  }
  const l = new LogParams();
  l.vault = event.params.vault;
  logEvent(event, "PoolListing", "PoolListed", l);
}

export function handlePoolRejected(event: PoolRejected): void {
  const p = touch(event.params.id, "REJECTED", event.block.timestamp);
  if (p != null) p.save();
  const l = new LogParams();
  l.actor = event.params.by as Bytes;
  logEvent(event, "PoolListing", "PoolRejected", l);
}
