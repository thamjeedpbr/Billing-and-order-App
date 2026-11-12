import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { assertServerSession, can, type Session } from "@/lib/auth/session";
import { normaliseSerial } from "@/lib/serials";
import type { SerialStatus } from "@/lib/db/schema";

/** Where an IMEI / serial is (docs/25 M0): one row, matched on IMEI 1 or IMEI 2. Read-only. */
export type SerialRow = {
  id: number; serialNumber: string; serial2: string | null; status: SerialStatus;
  productId: number; variationId: number; productName: string; variationName: string; sku: string;
  locationId: number | null; locationName: string | null;
  unitCost: string | null; warrantyUntil: string | null; receivedAt: string | null; soldAt: string | null;
  saleDocId: number | null; saleDocNo: string | null; customerName: string | null; customerMobile: string | null;
  sellPriceInc: string;
};

export async function findSerial(session: Session, q: string): Promise<SerialRow | null> {
  assertServerSession(session);
  const n = normaliseSerial(q);
  if (n.length < 4) return null;
  const db = await getDb(); const bid = session.business!.id;
  const rows = await db.execute<SerialRow>(sql`
    select ps.id::int as id, ps.serial_number as "serialNumber", ps.serial_2 as "serial2", ps.status,
           ps.product_id::int as "productId", ps.variation_id::int as "variationId", p.name as "productName", v.name as "variationName", v.sku,
           ps.location_id::int as "locationId", l.name as "locationName",
           ps.unit_cost::text as "unitCost", ps.warranty_until::text as "warrantyUntil", ps.received_at::text as "receivedAt", ps.sold_at::text as "soldAt",
           d.id::int as "saleDocId", d.doc_no as "saleDocNo", c.display_name as "customerName", c.mobile as "customerMobile",
           v.sell_price_inc::text as "sellPriceInc"
      from product_serials ps
      join products p on p.id = ps.product_id
      join variations v on v.id = ps.variation_id
      left join locations l on l.id = ps.location_id
      left join document_lines dl on dl.id = ps.sale_line_id
      left join documents d on d.id = dl.document_id
      left join contacts c on c.id = d.contact_id
     where ps.business_id = ${bid} and (ps.serial_number = ${n} or ps.serial_2 = ${n})
     order by (ps.serial_number = ${n}) desc limit 1`);
  const r = rows[0];
  if (!r) return null;
  return can(session, "product.view_purchase_price") ? r : { ...r, unitCost: null };
}

export type SerialEvent = { id: number; event: string; at: string; fromStatus: string | null; toStatus: string | null; locationName: string | null; documentId: number | null; docNo: string | null; docType: string | null; userName: string | null; note: string | null };

/** The append-only history of one serial, newest first. */
export async function serialHistory(session: Session, serialId: number): Promise<SerialEvent[]> {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  return db.execute<SerialEvent>(sql`
    select e.id::int as id, e.event, e.at::text as at, e.from_status as "fromStatus", e.to_status as "toStatus", l.name as "locationName",
           d.id::int as "documentId", d.doc_no as "docNo", d.type as "docType", trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')) as "userName", e.note
      from product_serial_events e
      left join locations l on l.id = e.location_id
      left join documents d on d.id = e.document_id
      left join users u on u.id = e.user_id
     where e.business_id = ${bid} and e.serial_id = ${serialId}
     order by e.at desc, e.id desc limit 200`) as unknown as Promise<SerialEvent[]>;
}

/** Units of one product (the product page's Serials tab). */
export async function productSerialList(session: Session, productId: number) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  return db.execute<{ id: number; serialNumber: string; serial2: string | null; status: SerialStatus; variationName: string; locationName: string | null; warrantyUntil: string | null }>(sql`
    select ps.id::int as id, ps.serial_number as "serialNumber", ps.serial_2 as "serial2", ps.status, v.name as "variationName", l.name as "locationName", ps.warranty_until::text as "warrantyUntil"
      from product_serials ps join variations v on v.id = ps.variation_id left join locations l on l.id = ps.location_id
     where ps.business_id = ${bid} and ps.product_id = ${productId} and ps.status <> 'void'
     order by (ps.status = 'in_stock') desc, ps.received_at desc nulls last limit 500`);
}
