// ProtocolRoles mappings: the treasury the fees are sent to.
//
// The address is governance's to name and to change. Each change is one row of the
// activity feed, with the new treasury as the actor: the zero address means fees are
// kept where they arise until a treasury is named again.

import { TreasurySet } from "../generated/ProtocolRoles/ProtocolRoles";
import { logEvent, LogParams } from "./helpers";

export function handleTreasurySet(event: TreasurySet): void {
  const p = new LogParams();
  p.actor = event.params.treasury;
  logEvent(event, "ProtocolRoles", "TreasurySet", p);
}
