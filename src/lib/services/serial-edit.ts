import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { normaliseSerial, parseSerialList } from "@/lib/serials";
import { attachSerialsToStock, stockTargetsFor, type Tx } from "./stock";
import { createAdjustmentTx } from "./inventory";

/**
 * Hand edits to serials / IMEIs (docs/25 M0 polish; Quikpair ProductSerialController update / bulk add / status):
 * rename a mistyped number, add serials to stock already on hand, set a unit's status by hand. Each writes the serial's
 * history (`product_serial_events`); a rename also writes the audit log. Not a "use server" file: serial-actions.ts
 * wraps these in `action()`.
 */
const reasonField = z.string().trim().min(1, "Say why").max(300);

type SerialLock = { id: number; serial_number: string; serial_2: string | null; status: string; location_id: number | null; variation_id: number; product_id: number; layer_id: number | null };
async function lockSerial(tx: Tx, session: Session, serialId: number): Promise<SerialLock> {
  const [r] = await tx.execute<SerialLock>(sql`select id::int, serial_number, serial_2, status, location_id::int, variation_id::int, product_id::int, layer_id::int from product_serials
    where id = ${serialId} and business_id = ${session.business!.id} for update`);
  const mine = r && (r.location_id == null || can(session, "location.access_all") || session.locationIds.includes(Number(r.location_id)));
  if (!r || !mine) throw new AppError("Serial not found");
  return r;
}

// ───────────────────────────── rename ─────────────────────────────
export const renameSerialSchema = z.object({
  serialId: z.coerce.number().int(),
  /** 1 = IMEI 1 / serial number, 2 = IMEI 2 */
  which: z.coerce.number().int().min(1).max(2).default(1),
  number: z.string().trim().max(60).default(""),
  reason: reasonField,
});
/**
 * Fix a mistyped serial / IMEI. Unique in the business across IMEI 1 and IMEI 2 of every unit. The new number replaces
 * the old one on every bill / purchase line that printed it (so a return or a warranty look-up finds it). IMEI 2 may be
 * cleared (empty). History row + audit log with the old and new number.
 */
export async function renameSerialTx(tx: Tx, session: Session, input: z.infer<typeof renameSerialSchema>) {
  const bid = session.business!.id;
  const r = await lockSerial(tx, session, input.serialId);
  const next = normaliseSerial(input.number);
  const old = input.which === 2 ? r.serial_2 : r.serial_number;
  if (!next && input.which === 1) throw new AppError("Enter the serial number", "number");
  if ((next || null) === (old || null)) throw new AppError("That is the number it already has", "number");
  if (next) {
    if (next.length < 3) throw new AppError("Too short for a serial number", "number");
    const other = input.which === 2 ? r.serial_number : r.serial_2;
    if (next === other) throw new AppError(input.which === 2 ? "IMEI 2 can't be the same as IMEI 1" : "Same as this unit's IMEI 2", "number");
    const [clash] = await tx.execute<{ id: number; status: string }>(sql`select id::int, status from product_serials where business_id = ${bid} and id <> ${r.id} and (serial_number = ${next} or serial_2 = ${next}) limit 1`);
    if (clash) throw new AppError(`${next} is already used by another unit (${clash.status.replace(/_/g, " ")})`, "number");
  }
  if (input.which === 2) await tx.execute(sql`update product_serials set serial_2 = ${next || null}, updated_at = now() where id = ${r.id}`);
  else {
    await tx.execute(sql`update product_serials set serial_number = ${next}, updated_at = now() where id = ${r.id}`);
    // the number printed on this business's bills / purchases / transfers follows the unit
    await tx.execute(sql`update document_lines dl set serial_numbers = array_replace(dl.serial_numbers, ${old}, ${next})
      from documents d where d.id = dl.document_id and d.business_id = ${bid} and ${old} = any(dl.serial_numbers)`);
  }
  const label = input.which === 2 ? "IMEI 2" : "Serial";
  await tx.execute(sql`insert into product_serial_events (business_id, serial_id, event, from_status, to_status, location_id, note, user_id, at)
    values (${bid}, ${r.id}, 'renamed', ${r.status}, ${r.status}, ${r.location_id}, ${`${label} ${old ?? "—"} → ${next || "—"}: ${input.reason}`}, ${session.user.id}, now())`);
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "product_serial", entityId: r.id, action: "renamed", changes: { which: input.which, from: old, to: next || null, reason: input.reason } });
  return { serialId: r.id, number: input.which === 2 ? r.serial_number : next };
}

// ───────────────────────────── add serials to stock on hand ─────────────────────────────
export const addSerialsSchema = z.object({
  variationId: z.coerce.number().int(),
  locationId: z.coerce.number({ message: "Pick a shop" }).int(),
  /** pasted list: one per line or comma-separated */
  serials: z.string().trim().min(1, "Paste or scan the serial numbers").max(40000),
});
/** Units on hand that have no serial yet get these numbers (no quantity change; capped at the untracked qty). */
export async function addSerialsToStockTx(tx: Tx, session: Session, input: z.infer<typeof addSerialsSchema>) {
  const bid = session.business!.id;
  if (!can(session, "location.access_all") && !session.locationIds.includes(input.locationId)) throw new AppError("No access to this shop", "locationId");
  const target = (await stockTargetsFor(tx, bid, [input.variationId])).get(input.variationId);
  if (!target || !target.own || !target.factor.eq(1)) throw new AppError("This item keeps no stock of its own", "variationId");
  const list = parseSerialList(input.serials);
  if (list.length > 1000) throw new AppError("At most 1000 serials at a time", "serials");
  const ids = await attachSerialsToStock(tx, { businessId: bid, locationId: input.locationId, variationId: target.variationId, productId: target.productId, serials: list.map((n) => ({ number: n })), userId: session.user.id, at: new Date() });
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "product", entityId: target.productId, action: "serials_added", changes: { locationId: input.locationId, count: ids.length } });
  return { added: ids.length };
}

/** How many units of an item at a shop have no serial yet (the cap of "Add serials"). */
export async function untrackedOnHand(tx: Tx, businessId: number, variationId: number, locationId: number): Promise<number> {
  const [r] = await tx.execute<{ q: string }>(sql`select least(
      coalesce((select sum(floor(l.qty_remaining)) from stock_layers l where l.business_id = ${businessId} and l.variation_id = ${variationId} and l.location_id = ${locationId} and not l.not_resalable
        and not exists (select 1 from product_serials ps where ps.layer_id = l.id)), 0),
      greatest(coalesce((select floor(qty_on_hand) from stock_levels where variation_id = ${variationId} and location_id = ${locationId}), 0), 0))::text as q`);
  return Number(r?.q ?? 0);
}

// ───────────────────────────── status by hand ─────────────────────────────
export const MANUAL_STATUSES = ["in_stock", "damaged", "lost"] as const;
export const setStatusSchema = z.object({
  serialId: z.coerce.number().int(),
  status: z.enum(MANUAL_STATUSES),
  reason: reasonField,
  /** lost only: also take it out of stock — posted as a stock adjustment (the existing flow), not a direct change */
  writeOff: z.boolean().default(false),
  /** the adjustment reason to post it under (an "out" reason); the first loss / write-off reason when not given */
  adjustmentReasonId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()).default(null),
});
const FROM: Record<(typeof MANUAL_STATUSES)[number], string[]> = { in_stock: ["damaged", "lost"], damaged: ["in_stock", "lost"], lost: ["in_stock", "damaged"] };
/**
 * Mark a unit damaged / lost / back in stock by hand, with a reason, into its history. The quantity does not move: a
 * damaged or lost unit stays counted (it just can't be sold or picked) until it is written off. "Write off" on a lost
 * unit posts a stock adjustment (out) for that serial through the adjustment service, so stock, cost and reports follow
 * the normal path; the unit then stays `lost`.
 */
export async function setSerialStatusTx(tx: Tx, session: Session, input: z.infer<typeof setStatusSchema>) {
  const bid = session.business!.id;
  const r = await lockSerial(tx, session, input.serialId);
  if (!FROM[input.status].includes(r.status)) throw new AppError(`A unit that is ${r.status.replace(/_/g, " ")} can't be marked ${input.status.replace(/_/g, " ")} here`, "status");
  if (r.layer_id == null || r.location_id == null) throw new AppError("This unit is not in stock at a shop", "status");
  const [layer] = await tx.execute<{ q: string }>(sql`select qty_remaining::text as q from stock_layers where id = ${r.layer_id}`);
  if (Number(layer?.q ?? 0) < 1) throw new AppError("This unit has already left stock", "status");
  if (input.writeOff && input.status !== "lost") throw new AppError("Only a lost unit can be written off here", "writeOff");
  await tx.execute(sql`update product_serials set status = ${input.status}, updated_at = now() where id = ${r.id}`);
  await tx.execute(sql`insert into product_serial_events (business_id, serial_id, event, from_status, to_status, location_id, note, user_id, at)
    values (${bid}, ${r.id}, 'status_changed', ${r.status}, ${input.status}, ${r.location_id}, ${input.reason}, ${session.user.id}, now())`);
  let adjustment: { id: number; docNo: string } | null = null;
  if (input.writeOff) {
    if (!can(session, "stock.adjust.create", { locationId: r.location_id })) throw new AppError("You need permission: stock.adjust.create", "writeOff");
    const reasons = await tx.execute<{ id: number; category: string }>(sql`select id::int, category from stock_adjustment_reasons where business_id = ${bid} and direction in ('out', 'both') and is_active
      ${input.adjustmentReasonId ? sql`and id = ${input.adjustmentReasonId}` : sql``} order by (code ilike '%lost%' or name ilike '%lost%') desc, (category = 'normal') desc, sort_order, id limit 1`);
    if (!reasons[0]) throw new AppError("Add a stock adjustment reason for stock going out first (Stock › Adjustments › Reasons)", "adjustmentReasonId");
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: session.business!.timeZone || "Asia/Kolkata" }).format(new Date());
    adjustment = await createAdjustmentTx(tx, session, {
      locationId: r.location_id, reasonId: reasons[0].id, docDate: day, referenceNo: null, notes: `Lost: ${r.serial_number} — ${input.reason}`, amountRecovered: 0,
      lines: [{ variationId: r.variation_id, direction: "out", quantity: 1, layerId: null, unitCost: null, lotNumber: null, expiryDate: null, note: input.reason, serials: [r.serial_number] }],
    });
    // the adjustment marks it written off; the hand-set reason says why — keep it as lost
    await tx.execute(sql`update product_serials set status = 'lost', updated_at = now() where id = ${r.id} and status = 'scrapped'`);
  }
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "product_serial", entityId: r.id, action: "status_changed", changes: { from: r.status, to: input.status, reason: input.reason, adjustment: adjustment?.id ?? null } });
  return { serialId: r.id, status: input.status, adjustment };
}
