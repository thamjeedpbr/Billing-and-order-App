import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, ForbiddenError, type Session } from "@/lib/auth/session";
import { signedUrl, uploadFile } from "@/lib/files/storage";
import { cancelReturnTx } from "./return-post";
import { syncSerials, type Tx } from "./stock";
import { lockDevice, payState, type PayState } from "./used-devices";
import { logEvent } from "@/lib/db/log";

/**
 * Used devices, the money side of one phone (modules/used-devices.md §3): every payment to the seller and from the
 * buyer, the returns (buyer returns and returns to the seller) with "Reverse", and the seller's "ID verified" tick.
 * Read functions blank what the user may not see; writes run inside the caller's transaction.
 */
const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
const USER = sql`nullif(trim(coalesce(pu.first_name, '') || ' ' || coalesce(pu.last_name, '')), '')`;

// ───────────────────────────── payments card ─────────────────────────────
export type MoneyRow = { id: number; at: string; amount: string; method: string | null; by: string | null; referenceNo: string | null; note: string | null; refund: boolean };
export type MoneySide = { docId: number; docNo: string | null; total: string; paid: string; due: string; state: PayState; rows: MoneyRow[];
  /** part of `paid` that is not money: a return's credit set against the document */
  credit: string };
export type DevicePayments = { seller: MoneySide | null; buyer: MoneySide | null };

async function sideOf(db: Tx, businessId: number, docId: number): Promise<MoneySide | null> {
  const [doc] = await db.execute<{ doc_no: string | null; grand_total: string; paid_total: string; status: string }>(sql`select doc_no, grand_total::text, paid_total::text, status from documents where id = ${docId} and business_id = ${businessId}`);
  if (!doc) return null;
  const rows = await db.execute<{ id: number; at: string; amount: string; method: string | null; by: string | null; reference_no: string | null; note: string | null; is_refund: boolean }>(sql`
    select p.id::int as id, p.paid_at::text as at, pa.amount::text as amount, pm.name as method, ${USER} as by, p.reference_no, p.note, p.is_refund
      from payment_allocations pa join payments p on p.id = pa.payment_id left join payment_methods pm on pm.id = p.payment_method_id left join users pu on pu.id = p.created_by
     where pa.document_id = ${docId} and p.business_id = ${businessId} and p.deleted_at is null
     order by p.paid_at, p.id`);
  const money = rows.reduce((a, r) => a.plus(D(r.amount)), new Decimal(0));
  const cancelled = doc.status === "cancelled";
  const paid = cancelled ? new Decimal(0) : D(doc.paid_total);
  const total = D(doc.grand_total);
  return {
    docId, docNo: doc.doc_no, total: total.toFixed(2), paid: paid.toFixed(2), due: cancelled ? "0.00" : Decimal.max(total.minus(paid), 0).toFixed(2), state: payState(total, paid),
    credit: Decimal.max(paid.minus(money), 0).toFixed(2),
    rows: rows.map((r) => ({ id: Number(r.id), at: r.at, amount: D(r.amount).toFixed(2), method: r.method, by: r.by, referenceNo: r.reference_no, note: r.note, refund: !!r.is_refund })),
  };
}

/**
 * The Payments card: what was paid to the seller on the buy (with `used_devices.view_buy_price`, or `used_devices.buy`
 * for the cashier who pays them) and what the buyer paid on the bill (once sold). `saleDocId` null = not sold.
 */
export async function devicePayments(db: Tx, session: Session, o: { purchaseId: number; saleDocId: number | null }): Promise<DevicePayments> {
  const bid = session.business!.id;
  const seeBuy = can(session, "used_devices.view_buy_price") || can(session, "used_devices.buy");
  const [seller, buyer] = await Promise.all([seeBuy ? sideOf(db, bid, o.purchaseId) : null, o.saleDocId ? sideOf(db, bid, o.saleDocId) : null]);
  return { seller, buyer };
}

// ───────────────────────────── returns panel ─────────────────────────────
export type DeviceReturn = {
  id: number; kind: "buyer" | "seller"; docNo: string | null; at: string; parentId: number | null; parentNo: string | null;
  /** the note's value, the money handed back on it, the fee kept (buyer: by the shop · seller: by the seller) — seller figures only with `used_devices.view_buy_price` */
  total: string | null; refunded: string | null; fee: string | null; writtenOff: string | null; toWallet: string | null;
  condition: string | null; note: string | null; by: string | null; reversed: boolean; reversedAt: string | null;
  /** the newest live return of the phone's present state: this user may reverse it */
  canReverse: boolean;
};

/** Every return this phone (its IMEI) went through — buyer returns (credit notes) and returns to the seller (debit notes), newest first. */
export async function deviceReturns(db: Tx, session: Session, o: { serialId: number; imei: string; status: string }): Promise<DeviceReturn[]> {
  const bid = session.business!.id;
  const rows = await db.execute<{ id: number; type: string; doc_no: string | null; doc_date: string; status: string; grand_total: string; parent_id: number | null; parent_no: string | null; meta: Record<string, unknown> | null; notes: string | null; by: string | null; refunded: string; cancelled_at: string | null }>(sql`
    select r.id::int as id, r.type, r.doc_no, r.doc_date::text as doc_date, r.status, r.grand_total::text as grand_total, r.parent_id::int as parent_id, pd.doc_no as parent_no, r.meta, r.notes, ${USER} as by, r.cancelled_at::text as cancelled_at,
           (select coalesce(sum(pa.amount), 0)::text from payment_allocations pa join payments p on p.id = pa.payment_id where pa.document_id = r.id and p.deleted_at is null and p.is_refund) as refunded
      from documents r left join documents pd on pd.id = r.parent_id left join users pu on pu.id = r.created_by
     where r.business_id = ${bid} and r.type in ('sale_return', 'purchase_return') and r.status in ('final', 'cancelled')
       and exists (select 1 from document_lines dl where dl.document_id = r.id and dl.serial_numbers @> array[${o.imei}]::text[])
     order by r.id desc`);
  const seeBuy = can(session, "used_devices.view_buy_price");
  const newestLive = rows.find((r) => r.status === "final");
  return rows.map((r): DeviceReturn => {
    const buyer = r.type === "sale_return";
    const meta = (r.meta ?? {}) as Record<string, unknown>;
    const used = (meta.usedReturn ?? {}) as Record<string, unknown>;
    const show = buyer || seeBuy;
    const live = r.status === "final";
    return {
      id: Number(r.id), kind: buyer ? "buyer" : "seller", docNo: r.doc_no, at: r.doc_date, parentId: r.parent_id == null ? null : Number(r.parent_id), parentNo: r.parent_no,
      total: show ? D(r.grand_total).toFixed(2) : null, refunded: show ? D(r.refunded).toFixed(2) : null,
      fee: show && meta.restockingFee != null ? D(meta.restockingFee as string).toFixed(2) : null, writtenOff: show && meta.writtenOff != null ? D(meta.writtenOff as string).toFixed(2) : null,
      toWallet: buyer && used.toWallet != null && D(used.toWallet as string).gt(0) ? D(used.toWallet as string).toFixed(2) : null,
      condition: typeof used.condition === "string" ? used.condition : null, note: r.notes, by: r.by, reversed: !live, reversedAt: r.cancelled_at,
      canReverse: live && newestLive?.id === r.id && (buyer ? o.status === "in_stock" && can(session, "sale.return.delete") : o.status === "returned" && can(session, "purchase.return.delete")),
    };
  });
}

export const reverseReturnSchema = z.object({ serialId: z.coerce.number().int(), returnId: z.coerce.number().int(), reason: z.preprocess((v) => (typeof v === "string" ? v.trim() || null : v ?? null), z.string().max(300).nullable()).default(null) });

/**
 * Reverse a return from the phone's page — the ordinary cancel of the credit / debit note (return-post.ts
 * cancelReturnTx, keys `sale.return.delete` / `purchase.return.delete`), plus what is the used phone's own:
 * - buyer return: the phone is the buyer's again (sold) and off sale; money that went to their wallet is taken back —
 *   refused when they already spent it;
 * - return to the seller: the phone is back in stock, not listed (list it again when it is on the shelf).
 */
export async function reverseUsedReturnTx(tx: Tx, session: Session, input: z.infer<typeof reverseReturnSchema>) {
  const bid = session.business!.id;
  const d = await lockDevice(tx, session, input.serialId);
  const [r] = await tx.execute<{ id: number; type: "sale_return" | "purchase_return"; status: string; doc_no: string | null; meta: Record<string, unknown> | null }>(sql`
    select r.id::int as id, r.type, r.status, r.doc_no, r.meta from documents r
     where r.id = ${input.returnId} and r.business_id = ${bid} and r.type in ('sale_return', 'purchase_return')
       and exists (select 1 from document_lines dl where dl.document_id = r.id and dl.serial_numbers @> array[${d.serial_number}]::text[])
     for update of r`);
  if (!r) throw new AppError("Return not found");
  const buyer = r.type === "sale_return";
  const key = buyer ? "sale.return.delete" : "purchase.return.delete";
  if (!can(session, key)) throw new ForbiddenError(key);
  if (r.status !== "final") throw new AppError("This return is already reversed");
  if (buyer && d.status !== "in_stock") throw new AppError(d.status === "sold" ? "The phone was sold again — this return can't be reversed" : "The phone is not in stock — this return can't be reversed");
  if (!buyer && d.status !== "returned") throw new AppError("The phone is no longer with the seller — this return can't be reversed");

  // wallet money from a buyer return: take the top-up back (it must still be unspent)
  let walletBack = new Decimal(0);
  if (buyer) {
    const used = ((r.meta ?? {}).usedReturn ?? {}) as Record<string, unknown>;
    if (D(used.toWallet as string | undefined).gt(0.004)) {
      const [top] = used.walletPaymentId
        ? await tx.execute<{ id: number; amount: string; used: string }>(sql`select p.id::int as id, p.amount::text as amount, (p.opening_amount + coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0))::text as used
            from payments p where p.id = ${Number(used.walletPaymentId)} and p.business_id = ${bid} and p.deleted_at is null for update of p`)
        : await tx.execute<{ id: number; amount: string; used: string }>(sql`select p.id::int as id, p.amount::text as amount, (p.opening_amount + coalesce((select sum(amount) from payment_allocations where payment_id = p.id), 0))::text as used
            from payments p where p.business_id = ${bid} and p.deleted_at is null and p.direction = 'in' and not p.is_refund and p.note like ${`%returned phone ${d.serial_number} (${r.doc_no ?? ""})`} order by p.id desc limit 1 for update of p`);
      if (top) {
        if (D(top.used).gt(0.004)) throw new AppError("The money from this return went to the buyer's wallet and has been spent on another bill — it can't be reversed");
        await tx.execute(sql`update payments set deleted_at = now() where id = ${top.id}`);
        walletBack = D(top.amount);
      }
    }
  }
  // the bill the phone was sold on (a credit note's parent) — the phone goes back onto its line
  const [sale] = buyer ? await tx.execute<{ line_id: number; sale_id: number }>(sql`
    select sl.id::int as line_id, sl.document_id::int as sale_id from documents cn join document_lines cl on cl.document_id = cn.id join document_lines sl on sl.id = cl.source_line_id
     where cn.id = ${r.id} and cl.serial_numbers @> array[${d.serial_number}]::text[] limit 1`) : [];
  await cancelReturnTx(tx, session, r.id, r.type, input.reason ?? "Reversed from the used device");
  // cancelling the credit note takes the unit out of its batch again; the serial follows its batch (sold, on the bill's line)
  if (buyer && d.layer_id) await syncSerials(tx, { businessId: bid, layerIds: [d.layer_id], outStatus: "sold", event: "sold", documentId: sale?.sale_id ?? null, lineId: sale?.line_id ?? null, userId: session.user.id, at: new Date() });
  const [now] = await tx.execute<{ status: string; location_id: number | null }>(sql`select status, location_id::int as location_id from product_serials where id = ${d.serial_id}`);
  await tx.execute(sql`update used_device_details set listed = false, updated_at = now() where serial_id = ${d.serial_id}`);
  await tx.insert(s.productSerialEvents).values({ businessId: bid, serialId: d.serial_id, event: "return_reversed", documentId: r.id, fromStatus: d.status, toStatus: now?.status ?? d.status, locationId: now?.location_id ?? d.location_id, userId: session.user.id,
    note: [buyer ? "Buyer return reversed" : "Return to seller reversed", input.reason].filter(Boolean).join(" · ") });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "used_device", entityId: d.serial_id, action: "return_reversed", changes: { returnId: r.id, kind: buyer ? "buyer" : "seller", walletBack: walletBack.toFixed(2), reason: input.reason } });
  return { serialId: d.serial_id, returnId: r.id, docNo: r.doc_no, kind: buyer ? ("buyer" as const) : ("seller" as const), status: now?.status ?? d.status, walletBack: walletBack.toFixed(2) };
}

// ───────────────────────────── seller ID ─────────────────────────────
/**
 * "ID verified": staff tick it when they have checked the seller's ID proof. Kept on the contact
 * (`contacts.id_verified_at / id_verified_by`, shared with rentals), so it holds for the seller's next phone too.
 */
export async function setSellerIdVerifiedTx(tx: Tx, session: Session, serialId: number, verified: boolean) {
  const bid = session.business!.id;
  const d = await lockDevice(tx, session, serialId);
  const [c] = await tx.execute<{ id: number; id_number: string | null; id_verified_at: string | null }>(sql`select id::int as id, id_number, id_verified_at::text as id_verified_at from contacts where id = ${d.seller_contact_id} and business_id = ${bid} for update`);
  if (!c) throw new AppError("Seller not found");
  if (verified) {
    const [u] = await tx.execute<{ id_proof_type: string | null; id_proof_number: string | null }>(sql`select id_proof_type, id_proof_number from used_device_details where serial_id = ${d.serial_id}`);
    if (!c.id_number && !u?.id_proof_number) throw new AppError("Enter the seller's ID proof number first");
  }
  await tx.execute(sql`update contacts set id_verified_at = ${verified ? sql`now()` : sql`null`}, id_verified_by = ${verified ? session.user.id : null}, updated_at = now() where id = ${c.id}`);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "contact", entityId: c.id, action: verified ? "id_verified" : "id_unverified", changes: { from: "used_device", serialId: d.serial_id } });
  return { serialId: d.serial_id, contactId: c.id, verified };
}

export type StoredIdProof = { id: number; fileName: string; url: string | null; at: string };
/**
 * The ID-proof images we already hold for a seller: on their contact and on the phones bought from them before
 * (newest first). The images themselves only with `used_devices.view_seller`; everyone who buys sees how many there are.
 */
export async function sellerIdProofs(db: Tx, session: Session, contactId: number, exceptSerialId: number | null = null): Promise<StoredIdProof[]> {
  const rows = await storedProofRows(db, session.business!.id, contactId, exceptSerialId);
  const see = can(session, "used_devices.view_seller");
  return Promise.all(rows.slice(0, 4).map(async (r) => ({ id: Number(r.id), fileName: r.file_name, at: r.created_at, url: see && r.content_type.startsWith("image/") ? await signedUrl("attachments", r.storage_key).catch(() => null) : null })));
}
type ProofRow = { id: number; storage_key: string; file_name: string; content_type: string; size: number; created_at: string };
const storedProofRows = (db: Tx, businessId: number, contactId: number, exceptSerialId: number | null) => db.execute<ProofRow>(sql`
  select a.id::int as id, a.storage_key, a.file_name, a.content_type, a.size::int as size, a.created_at::text as created_at
    from attachments a
   where a.business_id = ${businessId} and a.kind = 'id_proof' and a.deleted_at is null
     and ((a.entity = 'contact' and a.entity_id = ${contactId})
       or (a.entity = 'used_device' and a.entity_id in (select u.serial_id from used_device_details u where u.business_id = ${businessId} and u.seller_contact_id = ${contactId})))
     ${exceptSerialId ? sql`and not (a.entity = 'used_device' and a.entity_id = ${exceptSerialId})` : sql``}
   order by a.id desc limit 8`);

/**
 * "Use the stored ID proof" on the buy screen: the seller's newest stored ID image is copied onto the new phone (its
 * own file, so removing one never breaks the other), which is what the "ID proof required" rule looks for. File I/O
 * happens outside a transaction; returns how many were copied (0 when nothing is stored or storage refused).
 */
export async function copySellerIdProof(db: Tx, session: Session, serialId: number): Promise<number> {
  const bid = session.business!.id;
  const [u] = await db.execute<{ seller_contact_id: number }>(sql`select seller_contact_id::int as seller_contact_id from used_device_details where serial_id = ${serialId} and business_id = ${bid}`);
  if (!u) throw new AppError("Phone not found");
  const [src] = await storedProofRows(db, bid, Number(u.seller_contact_id), serialId);
  if (!src) return 0;
  try {
    const res = await fetch(await signedUrl("attachments", src.storage_key, 300));
    if (!res.ok) return 0;
    const body = new Uint8Array(await res.arrayBuffer());
    const key = `${bid}/used_device/${serialId}/${crypto.randomUUID()}-${src.file_name.replace(/[^A-Za-z0-9._-]+/g, "_").slice(-60)}`;
    await uploadFile("attachments", key, body, src.content_type);
    await db.insert(s.attachments).values({ businessId: bid, entity: "used_device", entityId: serialId, kind: "id_proof", storageKey: key, fileName: src.file_name, contentType: src.content_type, size: body.byteLength, createdBy: session.user.id });
    return 1;
  } catch { return 0; }
}
