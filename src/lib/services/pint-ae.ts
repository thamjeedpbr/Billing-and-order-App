import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { Tx } from "./stock";
import { emirateOf } from "@/lib/services/reports/vat";
import { pintAeXml, type AeCat, type AeLine } from "@/lib/uae/pint-ae";
import { uaeSettings } from "@/lib/uae/settings";
import { einvScope, peppolIdOf } from "@/lib/uae/scope";

/**
 * A UAE bill as PINT AE XML (docs/modules/tax-and-invoice-templates.md §UAE), for the business's Accredited Service
 * Provider. Only a bill in scope (lib/uae/scope.ts: a business — with or without a TRN — or a business abroad) or its
 * credit note; null for consumers, the walk-in customer and the same VAT tax group.
 */
const UNIT: Record<string, string> = { pcs: "C62", pc: "C62", nos: "C62", kg: "KGM", g: "GRM", gm: "GRM", l: "LTR", ltr: "LTR", ml: "MLT", m: "MTR", hr: "HUR", hour: "HUR", day: "DAY", box: "XBX", pack: "XPK" };

export function aeCategory(unitTax: Decimal.Value, category: string | null): AeCat {
  const n = category ?? "";
  if (/reverse charge/i.test(n)) return "AE";
  if (new Decimal(unitTax).abs().gt(0.00001)) return "S";
  if (/out of scope|not subject/i.test(n)) return "O";
  if (/exempt/i.test(n)) return "E";
  return "Z";
}

export type PintAeBusiness = { id: number; name: string; taxNumber1: string | null; settings: unknown; timeZone: string | null; currencyCode: string | null };

export async function pintAeOf(session: Session, documentId: number): Promise<{ filename: string; xml: string } | null> {
  return pintAeOfTx((await getDb()) as unknown as Tx, session.business! as PintAeBusiness, documentId);
}

/** The same, for a job or a transaction: the business row instead of the session. Also gives the buyer's TRN. */
export async function pintAeOfTx(db: Tx, b: PintAeBusiness, documentId: number): Promise<{ filename: string; xml: string; docNo: string; kind: "invoice" | "credit"; buyerTrn: string; buyerEndpoint: string } | null> {
  const bid = b.id;
  const [d] = await db.select().from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, bid)));
  if (!d || !["sale", "sale_return"].includes(d.type) || d.status !== "final") return null;
  const [c] = d.contactId ? await db.select({ name: s.contacts.displayName, taxNumber: s.contacts.taxNumber, gstType: s.contacts.gstType, isDefault: s.contacts.isDefault,
    entityType: s.contacts.entityType, einvExcluded: s.contacts.einvExcluded }).from(s.contacts).where(eq(s.contacts.id, d.contactId)) : [];
  const sc = einvScope(c);
  if (!c || !sc.send) return null;
  const exportSale = sc.kind === "export";
  const [addr] = await db.select().from(s.contactAddresses).where(eq(s.contactAddresses.contactId, d.contactId!)).orderBy(desc(s.contactAddresses.isDefaultBilling)).limit(1);
  const [loc] = d.locationId ? await db.select().from(s.locations).where(eq(s.locations.id, d.locationId)) : [];
  const rows = await db.execute<{ name: string; quantity: string; unit_price_exc: string; unit_tax: string; tax_rate: string; category: string | null; unit: string | null }>(sql`
    select coalesce(nullif(dl.description, ''), p.name || case when v.name is not null and v.name <> 'DEFAULT' then ' - ' || v.name else '' end) as name,
           dl.quantity::text, dl.unit_price_exc::text, dl.unit_tax::text, coalesce(dl.tax_rate, 0)::text as tax_rate, tc.name as category, u.short_name as unit
      from document_lines dl join products p on p.id = dl.product_id left join variations v on v.id = dl.variation_id
      left join tax_categories tc on tc.id = dl.tax_category_id left join units u on u.id = coalesce(dl.unit_id, p.unit_id)
     where dl.document_id = ${documentId} order by dl.line_no`);
  const sub = new Decimal(d.subtotal);
  const factor = sub.gt(0) ? Decimal.max(Decimal.min(sub.minus(d.discountAmount).div(sub), 1), 0) : new Decimal(1);
  const lines: AeLine[] = rows.map((r) => {
    const cat = aeCategory(r.unit_tax, r.category);
    return { name: r.name, quantity: r.quantity, unitCode: UNIT[(r.unit ?? "").trim().toLowerCase()] ?? "C62", price: new Decimal(r.unit_price_exc).times(factor), cat, rate: cat === "S" ? r.tax_rate : 0 };
  });
  const date = (x: Date | string) => new Intl.DateTimeFormat("en-CA", { timeZone: b.timeZone || "Asia/Dubai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(x));
  let billingRef = null;
  if (d.type === "sale_return" && d.parentId) {
    const [p] = await db.select({ docNo: s.documents.docNo, docDate: s.documents.docDate }).from(s.documents).where(eq(s.documents.id, d.parentId));
    if (p) billingRef = { id: p.docNo ?? String(d.parentId), issueDate: date(p.docDate) };
  }
  const xml = pintAeXml({
    type: d.type === "sale_return" ? "credit" : "invoice",
    id: d.docNo ?? `D${d.id}`, issueDate: date(d.docDate), dueDate: d.dueDate ?? null,
    currency: b.currencyCode || "AED", billingRef,
    flags: { exports: exportSale, freeZone: uaeSettings(b.settings).freeZone, marginScheme: uaeSettings(b.settings).marginScheme },
    seller: { name: b.name, trn: b.taxNumber1, street: [loc?.addressLine1, loc?.addressLine2].filter(Boolean).join(", ") || null, city: loc?.city ?? null, emirate: emirateOf(loc?.state)?.name ?? loc?.state ?? null, postalZone: loc?.zipCode ?? null },
    buyer: { name: c.name, trn: sc.trn, endpoint: sc.endpoint, street: [addr?.line1, addr?.line2].filter(Boolean).join(", ") || null, city: addr?.city ?? null, emirate: emirateOf(addr?.state)?.name ?? addr?.state ?? null, postalZone: addr?.zipCode ?? null, country: exportSale ? (addr?.country || "AE").slice(0, 2).toUpperCase() : "AE" },
    lines,
  });
  return { filename: `${(d.docNo ?? `D${d.id}`).replace(/[^\w.-]+/g, "_")}-pint-ae.xml`, xml, docNo: d.docNo ?? `D${d.id}`, kind: d.type === "sale_return" ? "credit" : "invoice", buyerTrn: sc.trn ?? "", buyerEndpoint: peppolIdOf(sc) };
}
