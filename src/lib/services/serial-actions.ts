"use server";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/auth/session";
import { action } from "@/lib/actions";
import { addSerialsSchema, addSerialsToStockTx, renameSerialSchema, renameSerialTx, setSerialStatusTx, setStatusSchema, untrackedOnHand } from "./serial-edit";
import { getDb } from "@/lib/db/client";
import { cleanSerialFilter, findSerial, serialList, unitsForSale, type SerialListFilter, type UnitChoice } from "./serials";
import { can, ForbiddenError, requireSession } from "@/lib/auth/session";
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

/**
 * "Which unit?" picker: the item's in-stock serials at this shop, searchable. The POS (`pos.access`) and the sale form
 * (`sale.create` / `sale.update`) both call it.
 */
export async function unitsForSaleAction(variationId: number, locationId: number, q = ""): Promise<UnitChoice[]> {
  const session = await requireSession();
  if (!can(session, "pos.access", { locationId }) && !can(session, "sale.create", { locationId }) && !can(session, "sale.update", { locationId })) throw new ForbiddenError("sale.create");
  return unitsForSale(session, { variationId: Math.floor(Number(variationId)), locationId: Math.floor(Number(locationId)), q: String(q ?? "").slice(0, 40) });
}

/** Adjustment (out) / transfer screens: the item's units at this shop that may leave on that movement. */
export async function stockUnitsAction(variationId: number, locationId: number, purpose: "adjust" | "transfer", q = ""): Promise<UnitChoice[]> {
  const session = await requireSession();
  const key = purpose === "adjust" ? "stock.adjust.create" : "stock.transfer.create";
  if (!can(session, key, { locationId })) throw new ForbiddenError(key);
  return unitsForSale(session, { variationId: Math.floor(Number(variationId)), locationId: Math.floor(Number(locationId)), q: String(q ?? "").slice(0, 40), purpose: purpose === "adjust" ? "adjust" : "transfer" });
}

// ───────────────────────── hand edits (services/serial-edit.ts) ─────────────────────────
const touchSerials = () => { revalidatePath("/inventory/serials"); revalidatePath("/products", "layout"); revalidatePath("/inventory/stock"); };

/** Fix a mistyped IMEI / serial (unique, audit-logged). */
export const renameSerial = action({
  schema: renameSerialSchema, permission: "serial.edit",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((tx) => renameSerialTx(tx, session, input)); touchSerials(); return r; },
});

/** Paste IMEIs for units already on hand (no quantity change; capped at the untracked qty). */
export const addSerialsToStock = action({
  schema: addSerialsSchema, permission: "product.serials.manage",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((tx) => addSerialsToStockTx(tx, session, input)); touchSerials(); return r; },
});

/** Damaged / lost / back in stock by hand, with a reason (a lost unit can be written off through a stock adjustment). */
export const setSerialStatus = action({
  schema: setStatusSchema, permission: "product.serials.manage",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((tx) => setSerialStatusTx(tx, session, input)); touchSerials(); if (r.adjustment) revalidatePath("/inventory/adjustments"); return r; },
});

/** "Add serials" dialog: how many units of the item at that shop still have no serial. */
export async function untrackedOnHandAction(variationId: number, locationId: number): Promise<number> {
  const session = await requirePermission("product.serials.manage", { locationId: Math.floor(Number(locationId)) });
  return untrackedOnHand(await getDb(), session.business!.id, Math.floor(Number(variationId)), Math.floor(Number(locationId)));
}

/** IMEI / serials list: InfiniteTable's next page. */
export async function serialsPage(f: SerialListFilter, page: number) {
  const session = await requirePermission("product.serials.view");
  const r = await serialList(session, cleanSerialFilter(f), Math.max(1, Math.floor(Number(page) || 1)));
  return { rows: r.rows, total: r.total };
}
