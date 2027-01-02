import "server-only";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { can, type Session } from "@/lib/auth/session";
import { getDb, schema as s } from "@/lib/db/client";
import type { DocKind, PrintDoc } from "../doc";
import { buildSalePrintDoc, toPrintDoc, type PrintAs, type Printable } from "./sale";

/**
 * The print route's documents (docs/33 P3): `/print/doc/<slug>/<id>`. Each slug says which documents table rows it
 * prints, who may see them, and the kind / party it prints as. Every one goes through the same builder as the sales
 * invoice (build/sale.ts toPrintDoc), so tax, words, India GST split and the totals are the same everywhere.
 */
type Loaded = Printable & { parentDocNo: string | null };
type Slug = { types: string[]; view: { all: string; own?: string }; as: (d: Loaded) => PrintAs | null };

const ref = (label: string, labelAr: string, value: string | null | undefined) => (value ? [{ label, labelAr, value }] : []);
const open = (d: Loaded): PrintDoc["status"] => (d.status === "cancelled" ? "cancelled" : "final");

export const PRINT_SLUGS: Record<string, Slug> = {
  sale: { types: ["sale"], view: { all: "sale.view_all", own: "sale.view_own" }, as: () => null /* build/sale.ts */ },
  delivery: {
    types: ["sale"], view: { all: "sale.view_all", own: "sale.view_own" },
    as: (d) => d.status === "final" ? { kind: "delivery_note", partyRole: "Deliver to", noPrices: true, noPayments: true, refs: ref("Invoice", "الفاتورة", d.docNo) } : null,
  },
  sale_return: {
    types: ["sale_return"], view: { all: "sale.return.view" },
    as: (d) => ({ kind: "credit_note", status: open(d), refs: [...ref("Original invoice", "الفاتورة الأصلية", d.parentDocNo), ...ref("Reason", "السبب", d.notes)] }),
  },
  // ZATCA advance tax invoice (386) and the credit note made when the advance is given back (services/advance-post.ts)
  advance: {
    types: ["advance"], view: { all: "sale.view_all", own: "sale.view_own" },
    as: (d) => d.subType === "refund"
      ? { kind: "credit_note", status: open(d), refs: [...ref("Advance invoice", "فاتورة الدفعة المقدمة", d.parentDocNo), ...ref("Reason", "السبب", d.notes)] }
      : { kind: "advance_invoice", status: open(d) },
  },
  quotation: {
    types: ["quotation"], view: { all: "sale.quotation.view_all", own: "sale.quotation.view_own" },
    as: (d) => ({ kind: "quotation", status: open(d), noPayments: true, refs: ref("Valid till", "صالح حتى", d.dueDate) }),
  },
  sales_order: {
    types: ["sales_order"], view: { all: "sales_order.view_all", own: "sales_order.view_own" },
    as: (d) => ({ kind: "sales_order", status: open(d), noPayments: true, refs: ref("Delivery by", "التسليم", d.expectedAt) }),
  },
  purchase: {
    types: ["purchase", "purchase_order"], view: { all: "purchase.view_all", own: "purchase.view_own" },
    as: (d) => {
      const ordered = d.type === "purchase_order" || d.status === "ordered" || d.status === "pending";
      return { kind: ordered ? "purchase_order" : "goods_received", status: open(d), partyRole: "Supplier", noPayments: ordered, refs: [...ref("Supplier bill", "فاتورة المورد", d.referenceNo), ...ref("Expected", "متوقع", d.expectedAt)] };
    },
  },
  purchase_return: {
    types: ["purchase_return"], view: { all: "purchase.return.view" },
    as: (d) => ({ kind: "purchase_return", status: open(d), partyRole: "Supplier", refs: ref("Purchase", "المشتريات", d.parentDocNo) }),
  },
};

export const isPrintSlug = (k: string): k is keyof typeof PRINT_SLUGS => k in PRINT_SLUGS;
/** Sales documents need sale.print too (the counter's reprint right); the rest only their type's view right (checked on load). */
export const needsSalePrint = (slug: string) => slug === "sale" || slug === "delivery" || slug === "sale_return" || slug === "advance";

/** Build the PrintDoc for `/print/doc/<slug>/<id>`; null = not found, not the user's, or not printable as that. */
export async function buildPrintDoc(session: Session, slug: string, id: number): Promise<PrintDoc | null> {
  if (!isPrintSlug(slug)) return null;
  if (slug === "sale") return buildSalePrintDoc(session, id);
  const def = PRINT_SLUGS[slug]!;
  const d = await loadPrintable(session, id, def.types, def.view);
  if (!d) return null;
  const as = def.as(d);
  return as ? toPrintDoc(session, d, as) : null;
}

/** getSale's shape for any document type, with the type's own view rule (view_all, else own) and the user's branches. */
async function loadPrintable(session: Session, id: number, types: string[], view: Slug["view"]): Promise<Loaded | null> {
  const db = await getDb(); const bid = session.business!.id;
  const d = await db.query.documents.findFirst({ where: and(eq(s.documents.id, id), eq(s.documents.businessId, bid), inArray(s.documents.type, types)) });
  if (!d) return null;
  if (d.locationId != null && !can(session, "location.access_all") && !session.locationIds.includes(d.locationId)) return null;
  if (!can(session, view.all) && !(view.own && can(session, view.own) && d.createdBy === session.user.id)) return null;
  const [lines, customer, location, pays, by, parent] = await Promise.all([
    db.select({
      l: s.documentLines,
      productName: sql<string>`coalesce(nullif(${s.documentLines.description}, ''), ${s.products.name})`,
      // the Arabic name prints only while the line still carries the product's own name (the counter saves it as the line text), not a typed-over one
      productNameAr: sql<string | null>`case when starts_with(lower(coalesce(nullif(btrim(${s.documentLines.description}), ''), ${s.products.name})), lower(${s.products.name})) then ${s.products.nameAr} end`,
      variationName: sql<string>`case when ${s.documentLines.description} is not null and ${s.documentLines.description} <> '' then 'DEFAULT' else ${s.variations.name} end`,
      sku: s.variations.sku, unit: s.units.shortName, hsn: s.products.hsnCode, category: sql<string | null>`(select c.name from ${s.categories} c where c.id = ${s.products.categoryId})`, serialised: s.products.enableSerialNumbers,
    }).from(s.documentLines).innerJoin(s.products, eq(s.products.id, s.documentLines.productId)).innerJoin(s.variations, eq(s.variations.id, s.documentLines.variationId)).leftJoin(s.units, eq(s.units.id, s.products.unitId))
      .where(eq(s.documentLines.documentId, id)).orderBy(s.documentLines.lineNo),
    d.contactId ? db.query.contacts.findFirst({ where: and(eq(s.contacts.id, d.contactId), eq(s.contacts.businessId, bid)) }) : Promise.resolve(null),
    d.locationId ? db.query.locations.findFirst({ where: and(eq(s.locations.id, d.locationId), eq(s.locations.businessId, bid)) }) : Promise.resolve(null),
    db.select({ p: s.payments, method: s.paymentMethods.name, account: s.paymentAccounts.name, amount: s.paymentAllocations.amount }).from(s.paymentAllocations).innerJoin(s.payments, eq(s.payments.id, s.paymentAllocations.paymentId))
      .leftJoin(s.paymentMethods, eq(s.paymentMethods.id, s.payments.paymentMethodId)).leftJoin(s.paymentAccounts, eq(s.paymentAccounts.id, s.payments.accountId))
      .where(and(eq(s.paymentAllocations.documentId, id), isNull(s.payments.deletedAt))).orderBy(s.payments.paidAt),
    db.query.users.findFirst({ where: eq(s.users.id, d.createdBy) }),
    d.parentId ? db.select({ docNo: s.documents.docNo }).from(s.documents).where(and(eq(s.documents.id, d.parentId), eq(s.documents.businessId, bid))).orderBy(desc(s.documents.id)).limit(1) : Promise.resolve([]),
  ]);
  return {
    ...d, lines, customer: customer ?? null, location: location ?? null, payments: pays,
    createdByName: by ? `${by.firstName} ${by.lastName ?? ""}`.trim() : "", agentName: null, returns: [],
    parentDocNo: parent[0]?.docNo ?? (d.parentId ? `#${d.parentId}` : null),
  };
}

/** The kinds a slug can print as (Settings › Print templates' preview links). */
export const SLUG_FOR_KIND: Partial<Record<DocKind, string>> = {
  sale_invoice: "sale", pos_bill: "sale", delivery_note: "delivery", credit_note: "sale_return", advance_invoice: "advance", quotation: "quotation",
  sales_order: "sales_order", purchase_order: "purchase", goods_received: "purchase", purchase_return: "purchase_return",
};
