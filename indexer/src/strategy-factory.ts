// StrategyFactory mappings: registers each strategy, spawns the StrategyVault
// template, and records the attested simulation and the publication.

import { Address, BigInt, Bytes, ethereum } from "@graphprotocol/graph-ts";
import { SimulationAttested, StrategyCreated, StrategyPublished } from "../generated/StrategyFactory/StrategyFactory";
import { StrategyVault as StrategyVaultContract } from "../generated/StrategyFactory/StrategyVault";
import { Strategy, StrategyList, StrategyNavDay, StrategyNavPoint } from "../generated/schema";
import { StrategyVault } from "../generated/templates";
import { logEvent, LogParams } from "./helpers";

export function handleStrategyCreated(event: StrategyCreated): void {
  const m = event.params.mandate;
  const s = new Strategy(event.params.strategy.toHexString());
  s.syndicate = event.params.syndicate;
  s.name = event.params.name;
  s.symbol = event.params.symbol;
  s.sheetHash = event.params.sheetHash;
  s.maxWeightBps = m.maxWeightBps;
  s.bufferFloorBps = m.bufferFloorBps;
  s.maxVaults = m.maxVaults;
  s.managementFeeBps = m.managementFeeBps;
  s.performanceFeeBps = m.performanceFeeBps;
  s.fundingPeriod = m.fundingPeriod;
  s.softCap = m.softCap;
  s.hardCap = m.hardCap;
  s.status = "DRAFT";
  s.createdAt = event.block.timestamp;
  s.createdAtBlock = event.block.number;
  s.depositCount = 0;
  s.withdrawCount = 0;
  s.totalDeposited = BigInt.zero();
  s.totalWithdrawn = BigInt.zero();
  s.highWaterMark = BigInt.zero();
  s.lockedProfit = BigInt.zero();
  s.save();

  StrategyVault.create(event.params.strategy);

  let list = StrategyList.load("all");
  if (list == null) {
    list = new StrategyList("all");
    list.strategies = [];
  }
  // An entity's array is a copy: it has to be assigned back to be stored.
  const known = list.strategies;
  known.push(event.params.strategy);
  list.strategies = known;
  list.save();

  const p = new LogParams();
  p.vault = event.params.strategy;
  p.actor = event.params.syndicate;
  logEvent(event, "StrategyFactory", "StrategyCreated", p);
}

export function handleSimulationAttested(event: SimulationAttested): void {
  const s = Strategy.load(event.params.strategy.toHexString());
  if (s != null) {
    s.simulationReportHash = event.params.reportHash;
    s.simulationAttester = event.params.attester;
    s.save();
  }
  const p = new LogParams();
  p.vault = event.params.strategy;
  p.actor = event.params.attester;
  logEvent(event, "StrategyFactory", "SimulationAttested", p);
}

export function handleStrategyPublished(event: StrategyPublished): void {
  const p = new LogParams();
  p.vault = event.params.strategy;
  logEvent(event, "StrategyFactory", "StrategyPublished", p);
}

/**
 * Hourly: the value of every strategy with nbST outstanding. A strategy's value moves with
 * its vaults, which emit nothing on the strategy, so events alone cannot record it. A read
 * that reverts leaves no point: a gap is never filled.
 */
export function handleNavPoll(block: ethereum.Block): void {
  const list = StrategyList.load("all");
  if (list == null) return;
  const day = block.timestamp.toI32() / 86400;
  const all = list.strategies;
  for (let i = 0; i < all.length; i++) {
    const address = Address.fromBytes(all[i] as Bytes);
    const c = StrategyVaultContract.bind(address);
    const supply = c.try_totalSupply();
    if (supply.reverted || supply.value.isZero()) continue;
    const assets = c.try_totalAssets();
    if (assets.reverted) continue;
    const p = new StrategyNavPoint(address.toHexString() + "-" + block.number.toString());
    p.strategy = address.toHexString();
    p.totalAssets = assets.value;
    p.totalSupply = supply.value;
    p.timestamp = block.timestamp;
    p.blockNumber = block.number;
    p.save();

    const dayId = address.toHexString() + "-" + day.toString();
    let d = StrategyNavDay.load(dayId);
    if (d == null) {
      d = new StrategyNavDay(dayId);
      d.strategy = address.toHexString();
      d.day = day;
    }
    d.totalAssets = assets.value;
    d.totalSupply = supply.value;
    d.timestamp = block.timestamp;
    d.save();
  }
}
