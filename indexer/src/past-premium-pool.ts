// PastPremiumPool mappings: what was set aside for days of cover already gone, and who was paid.

import { PremiumSetAside, PastPremiumPaid } from "../generated/PastPremiumPool/PastPremiumPool";
import { PastPremiumSetAside, PastPremiumPayment } from "../generated/schema";
import { eventId, logEvent, LogParams } from "./helpers";

export function handlePremiumSetAside(event: PremiumSetAside): void {
  const s = new PastPremiumSetAside(event.params.id.toString());
  s.vault = event.params.vault;
  s.portfolioId = event.params.portfolioId;
  s.from = event.params.from;
  s.to = event.params.to;
  s.amount = event.params.amount;
  s.timestamp = event.block.timestamp;
  s.txHash = event.transaction.hash;
  s.save();

  const p = new LogParams();
  p.vault = event.params.vault;
  p.portfolioId = event.params.portfolioId;
  p.amount = event.params.amount;
  logEvent(event, "PastPremiumPool", "PremiumSetAside", p);
}

export function handlePastPremiumPaid(event: PastPremiumPaid): void {
  const pay = new PastPremiumPayment(eventId(event));
  pay.setAside = event.params.id.toString();
  pay.holder = event.params.holder;
  pay.amount = event.params.amount;
  pay.timestamp = event.block.timestamp;
  pay.txHash = event.transaction.hash;
  pay.save();

  const p = new LogParams();
  p.actor = event.params.holder;
  p.amount = event.params.amount;
  logEvent(event, "PastPremiumPool", "PastPremiumPaid", p);
}
