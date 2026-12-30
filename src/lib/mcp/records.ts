import "server-only";
import type { Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getSale } from "@/lib/services/sales";
import { getPurchase } from "@/lib/services/purchases";
import { getContact } from "@/lib/services/contacts";
import { getProduct } from "@/lib/services/products";
import { getExpense } from "@/lib/services/expenses";
import { getSalesOrder } from "@/lib/services/sales-orders";
import { getJob } from "@/lib/services/repair";
import { getRental } from "@/lib/services/rental-queries";
import { getDevice } from "@/lib/services/used-devices";
import { catalogEntry, gate, type Access } from "./catalog";
import { dropSecrets, redactFor } from "./redact";

/**
 * docs/26 — `search` and `fetch`: the main record types an assistant looks up, as ids like `sale:12`. Each type is
 * gated like its screen (module + any of its view permissions) and reads through the screen's own service, which
 * keeps its own scoping (own vs all, locations). Search reuses the catalog's list entries, so it finds exactly what the
 * user's lists would.
 */
type Hit = { id: string; title: string; text: string; url: string | null };
type Row = Record<string, unknown>;
type RecordType = {
  label: string;
  module?: string;
  permission: string[];
  /** catalog list entries (with their extra arguments) that search runs for this type */
  search?: Array<{ entry: string; args?: Record<string, unknown> }>;
  title: (r: Row) => string;
  text: (r: Row) => string;
  path?: (n: number) => string;
  get: (session: Session, n: number) => Promise<unknown>;
};

/** One level of nesting flattened (`{ c: contact, balance }` → contact fields + balance), so pickers find fields. */
const flat = (r: Row): Row => {
  const out: Row = {};
  for (const [k, v] of Object.entries(r)) if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) Object.assign(out, v); else out[k] = v;
  return { ...out, ...Object.fromEntries(Object.entries(r).filter(([, v]) => v === null || typeof v !== "object")) };
};
const pick = (r: Row, ...keys: string[]) => { for (const k of keys) { const v = r[k]; if (v !== null && v !== undefined && v !== "") return String(v); } return ""; };
const join = (...parts: string[]) => parts.filter(Boolean).join(" · ");
const day = (v: string) => v.slice(0, 10);

export const RECORD_TYPES: Record<string, RecordType> = {
  customer: {
    label: "Customer", permission: ["contact.customer.view_all"], search: [{ entry: "contacts.list", args: { kind: "customer" } }],
    title: (r) => pick(r, "displayName", "display_name", "name"), text: (r) => join(pick(r, "mobile"), pick(r, "code"), r.balance != null ? `balance ${r.balance}` : ""),
    path: (n) => `/contacts/${n}`,
    get: async (s, n) => { const c = await getContact(s, n); return c && c.kind !== "supplier" ? c : null; },
  },
  supplier: {
    label: "Supplier", permission: ["contact.supplier.view_all"], search: [{ entry: "contacts.list", args: { kind: "supplier" } }],
    title: (r) => pick(r, "displayName", "display_name", "name"), text: (r) => join(pick(r, "mobile"), pick(r, "code"), r.balance != null ? `balance ${r.balance}` : ""),
    path: (n) => `/contacts/${n}?side=supplier`,
    get: async (s, n) => { const c = await getContact(s, n); return c && c.kind !== "customer" ? c : null; },
  },
  product: {
    label: "Product", permission: ["product.view"], search: [{ entry: "products.list" }],
    title: (r) => pick(r, "name"), text: (r) => join(pick(r, "sku"), pick(r, "category", "categoryName"), pick(r, "sellPriceInc", "sell_price_inc", "price") && `price ${pick(r, "sellPriceInc", "sell_price_inc", "price")}`),
    path: (n) => `/products/${n}`,
    get: async (s, n) => redactFor(s, "product", await getProduct(s, n)),
  },
  sale: {
    label: "Sale", permission: ["sale.view_own"], search: [{ entry: "sales.list", args: { status: "all" } }],
    title: (r) => join(pick(r, "docNo", "doc_no") || "Draft", pick(r, "customer")), text: (r) => join(day(pick(r, "docDate", "doc_date")), pick(r, "status"), `total ${pick(r, "grandTotal", "grand_total")}`, `paid ${pick(r, "paidTotal", "paid_total")}`),
    path: (n) => `/sales/${n}`,
    get: async (s, n) => redactFor(s, "sale", await getSale(s, n)),
  },
  purchase: {
    label: "Purchase", permission: ["purchase.view_all"], search: [{ entry: "purchases.list" }],
    title: (r) => join(pick(r, "docNo", "doc_no", "refNo"), pick(r, "supplier", "contact", "customer")), text: (r) => join(day(pick(r, "docDate", "doc_date")), pick(r, "status"), `total ${pick(r, "grandTotal", "grand_total")}`),
    path: (n) => `/purchases/${n}`,
    get: async (s, n) => {
      const p = await getPurchase(s, n);
      // a used phone bought from a walk-in: the seller's name, mobile, address and ID proof only with used_devices.view_seller
      const usedBuy = !!p && !!(p as { meta?: Record<string, unknown> | null }).meta?.usedDevice;
      return usedBuy ? redactFor(s, "used_buy_purchase", p) : p;
    },
  },
  expense: {
    label: "Expense", permission: ["expense.view_own"], search: [{ entry: "expenses.list" }],
    title: (r) => join(pick(r, "docNo", "doc_no"), pick(r, "category")), text: (r) => join(day(pick(r, "docDate", "doc_date")), pick(r, "contact"), `total ${pick(r, "grandTotal", "grand_total")}`),
    path: (n) => `/expenses/${n}`,
    get: (s, n) => getExpense(s, n),
  },
  sales_order: {
    label: "Order", permission: ["sales_order.view_all"], search: [{ entry: "sales_orders.list" }],
    title: (r) => join(pick(r, "docNo", "doc_no", "token"), pick(r, "customer")), text: (r) => join(pick(r, "status"), pick(r, "orderType", "order_type"), pick(r, "grandTotal", "grand_total")),
    get: (s, n) => getSalesOrder(s, n),
  },
  repair: {
    label: "Repair job", module: "repair", permission: ["repair.view_all", "repair.view_own", "repair.view_assigned_only"],
    search: [{ entry: "repairs.list", args: { tab: "open" } }, { entry: "repairs.list", args: { tab: "delivered" } }, { entry: "repairs.list", args: { tab: "cancelled" } }],
    title: (r) => join(pick(r, "jobNo", "job_no"), pick(r, "customer", "name")), text: (r) => join(pick(r, "brand"), pick(r, "model", "device"), pick(r, "status"), pick(r, "imei")),
    path: (n) => `/repairs/${n}`,
    get: async (s, n) => dropSecrets(await getJob(s, n)),
  },
  rental: {
    label: "Rental", module: "rental", permission: ["rental.view_all", "rental.view_own"], search: [{ entry: "rentals.list", args: { tab: "all" } }],
    title: (r) => join(pick(r, "rentNo", "rent_no"), pick(r, "customer")), text: (r) => join(pick(r, "status"), day(pick(r, "startAt")), day(pick(r, "endAt")), `total ${pick(r, "total")}`),
    path: (n) => `/rentals/${n}`,
    get: (s, n) => getRental(s, n),
  },
  used_device: {
    label: "Used device", module: "used_devices", permission: ["used_devices.view"],
    search: [{ entry: "used_devices.list", args: { tab: "in_stock" } }, { entry: "used_devices.list", args: { tab: "sold" } }, { entry: "used_devices.list", args: { tab: "in_repair" } }],
    title: (r) => join(pick(r, "brand"), pick(r, "model", "productName", "name")), text: (r) => join(pick(r, "serial", "serialNumber", "imei"), pick(r, "grade"), pick(r, "status")),
    path: (n) => `/used-devices/${n}`,
    get: async (s, n) => redactFor(s, "used_device", await getDevice(await getDb(), s, n)),
  },
};

/** What a fetched record is called on screen: "INV-26-0142 · Fatima". */
export function recordName(type: string, record: Record<string, unknown>): string {
  const t = RECORD_TYPES[type];
  if (!t) return "";
  const r = flat(record), extra = type === "customer" || type === "supplier" ? pick(r, "mobile") : type === "repair" ? join(pick(r, "brand"), pick(r, "model")) : "";
  return join(t.title(r), extra);
}

/** The id a search hit carries for each type: serial id for used phones, the row id everywhere else. */
const rowId = (type: string, r: Row) => Number(type === "used_device" ? (r.serialId ?? r.serial_id ?? r.id) : r.id);

export const visibleTypes = (session: Session) => Object.entries(RECORD_TYPES).filter(([, t]) => !gate(session, "read", { kind: "read", ...t })).map(([k]) => k);

export async function searchRecords(session: Session, access: Access, query: string, types: string[] | undefined, baseUrl: string, perType = 5): Promise<{ results: Hit[]; skipped: string[] }> {
  const wanted = (types?.length ? types : Object.keys(RECORD_TYPES)).filter((t) => RECORD_TYPES[t]);
  const skipped: string[] = [];
  const results: Hit[] = [];
  await Promise.all(wanted.map(async (type) => {
    const t = RECORD_TYPES[type]!;
    if (gate(session, access, { kind: "read", ...t }) || !t.search) { skipped.push(type); return; }
    const seen = new Set<number>();
    for (const sp of t.search) {
      const e = catalogEntry(sp.entry);
      if (!e || gate(session, access, e)) continue;
      const parsed = e.input.safeParse({ ...sp.args, search: query, page: 1 });
      if (!parsed.success) continue;
      const res = (await e.run(session, parsed.data)) as { rows?: Row[] };
      for (const raw of res.rows ?? []) {
        const r = flat(raw), n = rowId(type, r);
        if (!Number.isFinite(n) || seen.has(n) || seen.size >= perType) continue;
        seen.add(n);
        results.push({ id: `${type}:${n}`, title: t.title(r) || `${t.label} ${n}`, text: t.text(r), url: t.path ? baseUrl + t.path(n) : null });
      }
    }
  }));
  return { results, skipped };
}

export async function fetchRecord(session: Session, access: Access, id: string, baseUrl: string): Promise<{ record: unknown; url: string | null; title: string } | { error: string }> {
  const m = /^([a-z_]+):(\d{1,15})$/.exec(id.trim());
  if (!m) return { error: `An id looks like "sale:12" — type, colon, number — as search returns it. Known types: ${Object.keys(RECORD_TYPES).join(", ")}.` };
  const [, type, num] = m as unknown as [string, string, string];
  const t = RECORD_TYPES[type];
  if (!t) return { error: `Unknown type "${type}". Known types: ${Object.keys(RECORD_TYPES).join(", ")}.` };
  const why = gate(session, access, { kind: "read", ...t });
  if (why) return { error: why };
  const n = Number(num);
  const record = await t.get(session, n);
  if (!record) return { error: `No ${t.label.toLowerCase()} ${n} that you can see. Use search to find the right id.` };
  return { record: dropSecrets(record), url: t.path ? baseUrl + t.path(n) : null, title: `${t.label} ${n}` };
}
