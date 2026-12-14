import "server-only";
import { eq, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { assertServerSession, type Session } from "@/lib/auth/session";
import { parseScaleBarcode, resolveScan, scaleQuantity } from "@/lib/barcode/scan";
import { scaleBarcodeOf } from "@/lib/barcode/scan-settings";
import { findSerial } from "./serials";
import { usedSaleInfo } from "./used-devices";
import { variationPickQuery, type VariationPick } from "./variation-pick";

/** `price` / `label`: a used phone (modules/used-devices.md §5) — its asking price and "Used · Grade B · iPhone 13 128GB" for the line. */
export type SerialPick = { ok: true; variationId: number; serial: string; warrantyUntil: string | null; price?: number; label?: string } | { ok: false; message: string } | null;

/**
 * A scanned code that is not a barcode — is it a phone's IMEI / serial, in stock at this shop and free to sell?
 * Shared by the POS (serial-actions.ts findSerialForSale) and the sale form scan (resolveLineScan). null = no such serial.
 */
export async function serialForSale(session: Session, q: string, locationId: number): Promise<SerialPick> {
  assertServerSession(session);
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
 * What a scanned code means on a sale / purchase line (modules/products.md §Scanning).
 * - `barcode` / `sku`: add one of the item;
 * - `scale`: a weighing-scale label — add `quantity` (the weight, or the label price ÷ the bill's unit price);
 * - `serial`: (sale only) that IMEI / serial unit, quantity 1;
 * - `refused`: (sale only) a known serial that cannot be sold here — `message` says why.
 */
export type LineScan =
  | { via: "barcode" | "sku"; variation: VariationPick; quantity: "1" }
  | { via: "scale"; variation: VariationPick; quantity: string; value: number; kind: "weight" | "price" }
  | { via: "serial"; variation: VariationPick; quantity: "1"; serial: string; warrantyUntil: string | null; price?: number; label?: string }
  | { via: "refused"; message: string };

/**
 * The one scan resolver for the sale and purchase forms. The order is the POS cart's — exact barcode, exact SKU (any
 * letter case), weighing-scale label — taken from the same pure `resolveScan` (lib/barcode/scan.ts) over the few rows
 * that could match, then (sale, with a shop) an IMEI / serial. null = not a code: the caller runs the name search.
 * `priceGroupId`: the bill's price group, for a price-embedded scale label's quantity.
 */
export async function resolveLineScan(session: Session, raw: string, opts: { kind: "sale" | "purchase"; locationId?: number | null; priceGroupId?: number | null }): Promise<LineScan | null> {
  assertServerSession(session);
  const code = raw.trim();
  if (!code) return null;
  const db = await getDb(); const bid = session.business!.id;
  const scale = scaleBarcodeOf(session.business!.settings as Record<string, unknown> | null);
  const label = parseScaleBarcode(code, scale);
  // leading zeros don't count on a scale label's item code ("00123" is SKU "123"); resolveScan makes the exact pick
  const itemCode = label ? label.itemCode.replace(/^0+(?=.)/, "").toLowerCase() : null;
  const stripped = (col: typeof s.variations.sku | typeof s.variations.barcode | typeof s.variations.scalePlu) => sql`lower(regexp_replace(coalesce(${col}, ''), '^0+(?=.)', ''))`;
  const rows = await variationPickQuery(db, bid, or(
    eq(s.variations.barcode, code),
    sql`lower(${s.variations.sku}) = lower(${code})`,
    ...(itemCode ? [sql`${s.variations.scalePlu} = ${itemCode}`, sql`${stripped(s.variations.sku)} = ${itemCode}`, sql`${stripped(s.variations.barcode)} = ${itemCode}`] : []),
  )).orderBy(s.variations.id).limit(50);
  // purchases: a variant selling from its core item's stock is bought on the core (same rule as the name search)
  const items = opts.kind === "purchase" ? rows.filter((r) => !r.baseVariationId || r.ownStock) : rows;
  const hit = resolveScan(code, items, scale);
  if (hit?.via === "scale") {
    const v = hit.item;
    const each = (opts.priceGroupId && v.groupPrices?.[String(opts.priceGroupId)]) || v.sellPriceInc;
    return { via: "scale", variation: v, quantity: scaleQuantity(hit, each), value: hit.value, kind: hit.kind };
  }
  if (hit) return { via: hit.via, variation: hit.item, quantity: "1" };
  // shaped like an IMEI / serial (letters + digits, 6+): only a sale picks a unit already in stock
  if (opts.kind === "sale" && opts.locationId && /^[A-Za-z0-9][A-Za-z0-9 -]{5,}$/.test(code) && /\d/.test(code)) {
    const r = await serialForSale(session, code, opts.locationId);
    if (r?.ok) {
      const [v] = await variationPickQuery(db, bid, eq(s.variations.id, r.variationId)).limit(1);
      return v ? { via: "serial", variation: v, quantity: "1", serial: r.serial, warrantyUntil: r.warrantyUntil, price: r.price, label: r.label } : { via: "refused", message: "This phone's item is not on sale" };
    }
    if (r && !r.ok) return { via: "refused", message: r.message };
  }
  return null;
}

