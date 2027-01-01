import type { ReactNode } from "react";
import { can, requireSession, type Session } from "@/lib/auth/session";
import { isDesktop } from "@/lib/runtime";
import { Alert, PageHeader } from "@/components/ui";

/**
 * docs/27 — every Online store screen: website only (a PC shows where to go), and the module + permission checked
 * (`a|b` = either will do) with a reason instead of a bare "not allowed" (the module is off, or the role lacks the key).
 */
export async function storeGate(title: string, perm: string): Promise<{ ok: true; session: Session } | { ok: false; block: ReactNode }> {
  const session = await requireSession();
  const say = (text: string) => ({ ok: false as const, block: <div className="flex flex-col gap-3"><PageHeader title={title} /><Alert tone="info">{text}</Alert></div> });
  if (isDesktop()) return say("Set up the online store on the website: Online store in the menu.");
  const on = session.business?.enabledModules;
  if (!on?.ecommerce && !(perm.includes("ecommerce.payments") && on?.qr_menu)) // the QR menu takes payments through the same account return say("The online store is switched off for this business. The owner can switch it on in Settings › Business › Modules (if your plan includes it).");
  if (!perm.split("|").some((k) => can(session, k))) return say(perm === "ecommerce.keys"
    ? "Only an owner or admin can see the Store API keys (Settings › Roles › Online store › API keys)."
    : "Your role can't open the online store. An admin can allow it in Settings › Roles (Online store).");
  return { ok: true, session };
}
