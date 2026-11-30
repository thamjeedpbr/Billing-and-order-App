"use server";
import { can, requireSession } from "@/lib/auth/session";
import { partyOptions, type PartyKind } from "./party-options";
import type { CustomerOption } from "./sale-options";

/** Who may search which list: anyone who can make the bill, purchase or job the picker sits on. */
const MAY: Record<PartyKind, string[]> = {
  customer: ["sale.create", "sale.update", "sale.view_own", "pos.access", "contact.customer.view_all"],
  repair: ["repair.create", "repair.update", "repair.view_own", "contact.customer.view_all"],
  supplier: ["purchase.create", "purchase.update", "used_devices.buy", "contact.supplier.view_all"],
};

/** CustomerPicker's server search (party-options.ts): the first matches by name / mobile / code. */
export async function searchPartiesAction(kind: PartyKind, q: string): Promise<CustomerOption[]> {
  const session = await requireSession();
  if (!(kind in MAY) || !MAY[kind].some((k) => can(session, k))) return [];
  return partyOptions(session, kind, { q: String(q ?? "").slice(0, 80) });
}
