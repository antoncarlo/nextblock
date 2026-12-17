// TrancheVault template mappings: money into and out of a senior or junior class.

import { ethereum, Address, BigInt } from "@graphprotocol/graph-ts";
import { Deposit, Withdraw } from "../generated/templates/TrancheVault/TrancheVault";
import { TrancheClass, TrancheFlow } from "../generated/schema";
import { eventId, logEvent, LogParams } from "./helpers";

function flow(event: ethereum.Event, kind: string, owner: Address, assets: BigInt, shares: BigInt): void {
  const c = TrancheClass.load(event.address.toHexString());
  if (c == null) return;
  const f = new TrancheFlow(eventId(event));
  f.pair = c.pair;
  f.tranche = event.address;
  f.side = c.side;
  f.kind = kind;
  f.owner = owner;
  f.assets = assets;
  f.shares = shares;
  f.timestamp = event.block.timestamp;
  f.blockNumber = event.block.number;
  f.txHash = event.transaction.hash;
  f.save();
  const l = new LogParams();
  l.vault = event.address;
  l.actor = owner;
  l.amount = assets;
  logEvent(event, "TrancheVault", kind == "DEPOSIT" ? "Deposit" : "Withdraw", l);
}

export function handleTrancheDeposit(event: Deposit): void {
  flow(event, "DEPOSIT", event.params.owner, event.params.assets, event.params.shares);
}

export function handleTrancheWithdraw(event: Withdraw): void {
  flow(event, "WITHDRAW", event.params.owner, event.params.assets, event.params.shares);
}
