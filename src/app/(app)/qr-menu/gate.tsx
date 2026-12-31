import type { ReactNode } from "react";
import { can, requireSession, type Session } from "@/lib/auth/session";
import { isDesktop } from "@/lib/runtime";
import { Alert, PageHeader } from "@/components/ui";

/** docs/41 — every QR menu screen: website only (guests open the website, not the shop's PC), module and permission checked with a reason. */
export async function qrGate(title: string): Promise<{ ok: true; session: Session } | { ok: false; block: ReactNode }> {
  const session = await requireSession();
  const say = (text: string) => ({ ok: false as const, block: <div className="flex flex-col gap-3"><PageHeader title={title} /><Alert tone="info">{text}</Alert></div> });
  if (isDesktop()) return say("Set up the QR menu on the website: QR menu in the menu.");
  if (!session.business?.enabledModules?.qr_menu) return say("The QR menu is switched off for this business. The owner can switch it on in Settings › Business › Modules (if your plan includes it).");
  if (!can(session, "qr_menu.view")) return say("Your role can't open the QR menu. An admin can allow it in Settings › Roles (QR menu).");
  return { ok: true, session };
}
