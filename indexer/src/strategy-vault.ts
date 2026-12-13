// StrategyVault template mappings: lifecycle, syndicate orders, nbST flows,
// fees and outside USDC locked for release.

import { Address, BigInt, ethereum } from "@graphprotocol/graph-ts";
import {
  Activated,
  Allocated,
  AllocationOverride,
  Deposit,
  FeesAccrued,
  FundingFailed,
  ProfitLocked,
  Published,
  ReductionClaimed,
  ReductionRequested,
  VaultHeld,
  Withdraw,
} from "../generated/templates/StrategyVault/StrategyVault";
import { Strategy, StrategyFlow, StrategyOrder, StrategyPosition } from "../generated/schema";
import { eventId, logEvent, LogParams } from "./helpers";

function positionOf(strategy: Address, vault: Address): StrategyPosition {
  const id = strategy.toHexString() + "-" + vault.toHexString();
  let pos = StrategyPosition.load(id);
  if (pos == null) {
    pos = new StrategyPosition(id);
    pos.strategy = strategy.toHexString();
    pos.vault = vault;
    pos.held = false;
    pos.allocated = BigInt.zero();
    pos.reducedAssets = BigInt.zero();
    pos.requestOpen = false;
  }
  return pos as StrategyPosition;
}

function order(event: ethereum.Event, vault: Address, kind: string): StrategyOrder {
  const o = new StrategyOrder(eventId(event));
  o.strategy = event.address.toHexString();
  o.vault = vault;
  o.kind = kind;
  o.timestamp = event.block.timestamp;
  o.blockNumber = event.block.number;
  o.txHash = event.transaction.hash;
  return o;
}

function log(event: ethereum.Event, name: string, vault: Address | null, amount: BigInt | null): void {
  const p = new LogParams();
  p.vault = event.address;
  p.actor = vault;
  p.amount = amount;
  logEvent(event, "StrategyVault", name, p);
}

export function handlePublished(event: Published): void {
  const s = Strategy.load(event.address.toHexString());
  if (s != null) {
    s.status = "FUNDING";
    s.simulationReportHash = event.params.simulationReportHash;
    s.fundingDeadline = event.params.fundingDeadline;
    s.publishedAt = event.block.timestamp;
    s.save();
  }
  log(event, "Published", null, null);
}

export function handleActivated(event: Activated): void {
  const s = Strategy.load(event.address.toHexString());
  if (s != null) {
    s.status = "LIVE";
    s.activatedAt = event.block.timestamp;
    s.save();
  }
  log(event, "Activated", null, event.params.totalAssets);
}

export function handleFundingFailed(event: FundingFailed): void {
  const s = Strategy.load(event.address.toHexString());
  if (s != null) {
    s.status = "REFUNDING";
    s.save();
  }
  log(event, "FundingFailed", null, event.params.totalAssets);
}

export function handleAllocated(event: Allocated): void {
  const pos = positionOf(event.address, event.params.vault);
  pos.held = true;
  pos.allocated = pos.allocated.plus(event.params.assets);
  pos.save();
  const o = order(event, event.params.vault, "INCREASE");
  o.assets = event.params.assets;
  o.shares = event.params.shares;
  o.save();
  log(event, "Allocated", event.params.vault, event.params.assets);
}

export function handleAllocationOverride(event: AllocationOverride): void {
  const o = order(event, event.params.vault, "OVERRIDE");
  o.assets = event.params.assets;
  o.reason = event.params.reason;
  o.save();
  log(event, "AllocationOverride", event.params.vault, event.params.assets);
}

export function handleReductionRequested(event: ReductionRequested): void {
  const pos = positionOf(event.address, event.params.vault);
  pos.requestOpen = true;
  pos.openEpochId = event.params.epochId;
  pos.openShares = event.params.shares;
  pos.save();
  const o = order(event, event.params.vault, "REDUCE_REQUEST");
  o.shares = event.params.shares;
  o.epochId = event.params.epochId;
  o.queue = event.params.queue;
  o.save();
  log(event, "ReductionRequested", event.params.vault, null);
}

export function handleReductionClaimed(event: ReductionClaimed): void {
  const pos = positionOf(event.address, event.params.vault);
  pos.requestOpen = false;
  pos.openEpochId = null;
  pos.openShares = null;
  pos.reducedAssets = pos.reducedAssets.plus(event.params.assets);
  pos.save();
  const o = order(event, event.params.vault, "REDUCE_CLAIM");
  o.assets = event.params.assets;
  o.shares = event.params.sharesReturned;
  o.epochId = event.params.epochId;
  o.save();
  log(event, "ReductionClaimed", event.params.vault, event.params.assets);
}

export function handleVaultHeld(event: VaultHeld): void {
  const pos = positionOf(event.address, event.params.vault);
  pos.held = event.params.held;
  pos.save();
}

export function handleFeesAccrued(event: FeesAccrued): void {
  const s = Strategy.load(event.address.toHexString());
  if (s != null) {
    s.highWaterMark = event.params.highWaterMark;
    s.save();
  }
}

export function handleProfitLocked(event: ProfitLocked): void {
  const s = Strategy.load(event.address.toHexString());
  if (s != null) {
    s.lockedProfit = event.params.totalLocked;
    s.save();
  }
  log(event, "ProfitLocked", null, event.params.amount);
}

export function handleStrategyDeposit(event: Deposit): void {
  const s = Strategy.load(event.address.toHexString());
  if (s != null) {
    s.depositCount = s.depositCount + 1;
    s.totalDeposited = s.totalDeposited.plus(event.params.assets);
    s.save();
  }
  const f = new StrategyFlow(eventId(event));
  f.strategy = event.address.toHexString();
  f.kind = "DEPOSIT";
  f.owner = event.params.owner;
  f.assets = event.params.assets;
  f.shares = event.params.shares;
  f.timestamp = event.block.timestamp;
  f.blockNumber = event.block.number;
  f.txHash = event.transaction.hash;
  f.save();
}

export function handleStrategyWithdraw(event: Withdraw): void {
  const s = Strategy.load(event.address.toHexString());
  if (s != null) {
    s.withdrawCount = s.withdrawCount + 1;
    s.totalWithdrawn = s.totalWithdrawn.plus(event.params.assets);
    s.save();
  }
  const f = new StrategyFlow(eventId(event));
  f.strategy = event.address.toHexString();
  f.kind = "WITHDRAW";
  f.owner = event.params.owner;
  f.assets = event.params.assets;
  f.shares = event.params.shares;
  f.timestamp = event.block.timestamp;
  f.blockNumber = event.block.number;
  f.txHash = event.transaction.hash;
  f.save();
}
