"use server";
import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { findSerial } from "./serials";
import { usedSaleInfo } from "./used-devices";

/** `price` / `label`: a used phone (modules/used-devices.md §5) — its asking price and "Used · Grade B · iPhone 13 128GB" for the cart line. */
export type SerialPick = { ok: true; variationId: number; serial: string; warrantyUntil: string | null; price?: number; label?: string } | { ok: false; message: string } | null;

/**
 * POS: a scanned code that is not a barcode — is it a phone's IMEI? (docs/mockups/serials-and-shop-types.html §2)
 * null = no such serial (the search box carries on as a name search).
 */
export async function findSerialForSale(q: string, locationId: number): Promise<SerialPick> {
  const session = await requirePermission("pos.access", { locationId });
  const r = await findSerial(session, q);
  if (!r) return null;
  const doc = r.saleDocNo ? ` (${r.saleDocNo})` : "";
  if (r.status === "in_stock" && r.locationId === locationId) {
    const used = session.business!.enabledModules?.used_devices ? await usedSaleInfo(await getDb(), session.business!.id, r.id) : null;
    if (used && !used.listed) return { ok: false, message: `IMEI ${r.serialNumber} is not listed for sale` };
    if (used) return { ok: true, variationId: r.variationId, serial: r.serialNumber, warrantyUntil: r.warrantyUntil, price: used.asking_price != null ? Number(used.asking_price) : undefined, label: [`Used${used.grade ? ` · Grade ${used.grade}` : ""}`, [used.model, used.storage].filter(Boolean).join(" "), used.margin_scheme ? "margin scheme" : ""].filter(Boolean).join(" · ") };
    return { ok: true, variationId: r.variationId, serial: r.serialNumber, warrantyUntil: r.warrantyUntil };
  }
  if (r.status === "in_stock") return { ok: false, message: `IMEI ${r.serialNumber} is at ${r.locationName ?? "another shop"}` };
  const said: Record<string, string> = { sold: `is sold${doc}`, in_transit: "is on its way to another shop", in_repair: "is in repair", rented: "is out on rent", held: "is kept for a customer", returned: "was returned to the supplier", scrapped: "was written off", damaged: "is marked damaged", lost: "is marked lost", void: "was cancelled", under_maintenance: "is under maintenance" };
  return { ok: false, message: `IMEI ${r.serialNumber} ${said[r.status] ?? `is ${r.status}`}` };
}
