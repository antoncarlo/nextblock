// StrategyFactory mappings: registers each strategy, spawns the StrategyVault
// template, and records the attested simulation and the publication.

import { BigInt } from "@graphprotocol/graph-ts";
import { SimulationAttested, StrategyCreated, StrategyPublished } from "../generated/StrategyFactory/StrategyFactory";
import { Strategy } from "../generated/schema";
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
