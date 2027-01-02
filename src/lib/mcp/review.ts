import "server-only";
import Decimal from "decimal.js";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { can, type Session } from "@/lib/auth/session";
import { sign, verify } from "@/lib/auth/signing";
import { getDb, schema as s } from "@/lib/db/client";
import { localDay } from "@/lib/dates";
import { AppError } from "@/lib/errors";
import { previewTransfer, transferBranches } from "@/lib/services/repair-transfer";
import { repairSettings } from "@/lib/services/repair-settings";
import { localIso } from "./protocol";
import { toolName, toolTitle, type Access, type CatalogEntry } from "./catalog";
import { OPTIONS_ENTRY, visibleLists } from "./options";
import { fetchRecord, recordName } from "./records";

/**
 * docs/26 slice 6 — a change as a filled-in form, before it is made. `review_change` turns the input of any write entry
 * into labelled fields: ids become names, pick lists become choices, updates and prices show the value now beside the
 * new one, and what the action would refuse is marked on its field. The form (review-widget.ts) lets the person fix it
 * and press Save, which calls the action's own tool — the same gate, claim and audit as any change. Apps that can't
 * show the form get the same thing as text. Reading only: building a form never writes.
 */
export type Option = { v: string | number; l: string };
export type Field = {
  t: "text" | "long" | "number" | "money" | "date" | "datetime" | "bool" | "select" | "chips" | "contact" | "fixed";
  p: string; label: string; v: unknown;
  /** what a value reads as when it is an id */
  text?: string; was?: string; hint?: string; o?: Option[]; req?: true; more?: true; err?: string;
  /** contact: which records to search */
  find?: string[];
};
export type List = { t: "list"; p: string; label: string; layout: "table" | "cards"; rows: Node[][]; /** an empty row the person may add */ blank?: Field[]; sum?: "amount" | "lines"; req?: true; err?: string };
export type Node = Field | List;
export type Form = {
  v: 1; review_id: string; issued: number; tool: string; title: string; button: string;
  currency: string; decimals: number; nodes: Node[]; problems: string[]; input: Record<string, unknown>;
};

/** A form can be saved once, for this long. */
export const REVIEW_MINUTES = 60;
const MAX_ROWS = 500;

// ---------------------------------------------------------------- the review id: made here only, for one action on one connection
const purpose = (connectionId: number, action: string) => `mcp-review:${connectionId}:${action}`;
export async function newReviewId(connectionId: number, action: string, now = Date.now()) {
  const body = `${now.toString(36)}-${crypto.randomUUID().slice(0, 13).replace(/-/g, "")}`;
  return `${body}-${(await sign(purpose(connectionId, action), body)).slice(0, 24)}`;
}
/** null = good, else why not. */
export async function checkReviewId(connectionId: number, action: string, id: string, now = Date.now()): Promise<string | null> {
  const m = /^([0-9a-z]{6,10})-([0-9a-f]{12})-([0-9a-f]{24})$/.exec(id), body = m ? `${m[1]}-${m[2]}` : "";
  if (!m || !(await verify(purpose(connectionId, action), body, m[3]! + (await sign(purpose(connectionId, action), body)).slice(24)))) return "This form doesn't belong to this change. Call review_change again.";
  if (now - parseInt(m[1]!, 36) > REVIEW_MINUTES * 60_000) return "This form is too old to save. Ask for it again, so names and prices are up to date.";
  return null;
}

// ---------------------------------------------------------------- words
const TITLES: Record<string, [title: string, button?: string]> = {
  "contacts.create": ["New customer or supplier", "Add"], "contacts.update": ["Change contact details"],
  "products.create": ["New product", "Save product"], "products.update": ["Change a product"], "products.set_prices": ["Change prices", "Save prices"], "prices.update": ["Price update", "Update prices"],
  "sales.create": ["New bill", "Save bill"], "sales.add_payment": ["Payment on a bill", "Record payment"], "sales.return": ["Sales return", "Post return"], "sales.price_credit": ["Money off a bill"], "sales.debit_note": ["Charge more on a bill"],
  "purchases.create": ["Buy stock", "Save purchase"], "purchases.receive": ["Receive goods", "Confirm receipt"], "purchases.add_payment": ["Pay a purchase", "Record payment"], "purchases.return": ["Return to supplier", "Post return"],
  "payments.receive": ["Receive payment", "Record payment"], "payments.pay": ["Make payment", "Record payment"], "payments.refund": ["Refund", "Record refund"], "payments.voucher": ["Money voucher", "Post"], "wallet.top_up": ["Add to wallet"], "wallet.withdraw": ["Give wallet money back"], "journals.create": ["Journal entry", "Post journal"],
  "expenses.create": ["New expense", "Save expense"], "expenses.update": ["Change an expense"], "expenses.pay": ["Pay an expense", "Record payment"],
  "stock.adjust": ["Stock adjustment", "Post adjustment"], "stock.transfer": ["Stock transfer"], "stock.transfer_send": ["Send a transfer", "Send"], "stock.transfer_receive": ["Receive a transfer", "Receive"], "stock.opening": ["Opening stock", "Post opening stock"], "serials.add": ["Add IMEI / serial numbers"],
  "sales_orders.create": ["New order", "Save order"], "sales_orders.confirm": ["Confirm an order", "Confirm"], "sales_orders.deliver": ["Hand over an order", "Mark delivered"], "productions.create": ["New production", "Make batch"], "recipes.create": ["New recipe", "Save recipe"], "recipes.update": ["Change a recipe"],
  "repairs.create": ["New repair job", "Create job"], "repairs.update": ["Change a repair job"], "repairs.set_status": ["Move a repair job on"], "repairs.assign": ["Assign a technician"], "repairs.transfer": ["Transfer to another branch", "Transfer"], "repairs.add_part": ["Add to a repair job", "Add"], "repairs.take_advance": ["Advance on a repair job", "Take advance"], "repairs.deliver": ["Deliver and bill", "Deliver & bill"], "repairs.claim_warranty": ["Claim warranty", "Save claim"], "repairs.batch_deliver": ["Deliver all ready", "Deliver & bill all"], "repair_prices.set": ["Repair prices", "Save prices"], "repair_prices.set_issue": ["Repair issue"],
  "rentals.create": ["New rental", "Save rental"], "rentals.confirm": ["Confirm a rental", "Confirm"], "rentals.hand_over": ["Hand over a rental", "Hand over"], "rentals.extend": ["Extend a rental", "Extend"], "rentals.take_back": ["Take back a rental", "Take back"], "rentals.settle": ["Bill and settle a rental", "Bill & settle"],
  "used_devices.buy": ["Buy a used device", "Save buy"], "used_devices.update": ["Change a used device"], "used_devices.pay_seller": ["Pay the seller", "Pay"], "leave.book": ["Book leave"], "leave.ask": ["Ask for leave", "Send request"], "leave.decide": ["Leave request"], "reminders.add": ["New HR reminder"],
};
export const formTitle = (name: string) => TITLES[name]?.[0] ?? toolTitle(name).replace(": ", " · ");

const LABELS: Record<string, string> = {
  contactId: "Customer", locationId: "Shop", fromLocationId: "From shop", toLocationId: "To shop", docDate: "Date", paidAt: "Paid on", date: "Date", variationId: "Item", productId: "Item", unitPrice: "Price", quantity: "Qty", qty: "Qty",
  sellPriceInc: "Selling price", purchasePriceExc: "Purchase price", paymentMethodId: "Paid by", accountId: "Account", payAccountId: "Account", payAmount: "Paid now", referenceNo: "Reference", imei: "IMEI / serial", imei2: "Second number", refNo: "Company job card ref.",
  accessoriesIn: "Handed in with", promisedAt: "Promised", chargeTypeId: "Charge", to: "New status", kind: "Kind", entityType: "Person or business", taxNumber: "Tax number", hsnCode: "HSN code", taxCategoryId: "Tax", technicianId: "Technician", expenseCategoryId: "What for", assetLedgerId: "Fixed asset", reasonId: "Reason",
  receiveNow: "Stock is here now", payNow: "Paid now", refundNow: "Refund money now", resalable: "Can be sold again", payments: "Payments", lines: "Items", devices: "Items", variations: "Prices", changes: "Prices", defaults: "Default charges", models: "Prices by model", rows: "Rows", advance: "Advance", charges: "Charges", items: "Items",
  drKey: "Debit", crKey: "Credit", priceMode: "Price is", waUpdates: "WhatsApp updates", manageStock: "Track stock", isActive: "Active", alertQuantity: "Warn me below", creditLimit: "Credit limit", discountValue: "Discount", shippingCharges: "Delivery charge", every_job: "On every new job", new_name: "New name", used_for: "Used for",
  otherCharges: "Other charges", claimedOn: "Claimed on", workDone: "What was done", newJob: "Keep it for repair (makes a new warranty job)", deviceType: "Kind of item", taxAmount: "Tax", serialId: "Unit", lineId: "Line", bookingId: "Item", recipeId: "Recipe", instructions: "How to prepare", printInstructions: "Print on the kitchen slip", makeWhenSold: "Take ingredients out when sold", outputs: "What comes out", ingredients: "What goes in", wastePercent: "Waste %", costSharePercent: "Share of cost %", isPrimary: "Main product", isDefaultForVariation: "Use this recipe first", costAllocation: "Split the cost", productionCostType: "Production cost is", batches: "Batches", made: "What came out", dir: "Clock", userIds: "Staff", userId: "Staff member", startAt: "From", endAt: "Until", restockingFee: "Restocking fee", brandId: "Brand", categoryId: "Category", unitId: "Unit",
};
const SUPPLIER = /^(purchases|payments\.pay)/;
const words = (k: string) => { const x = k.replace(/Id$/, "").replace(/_/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase(); return x.charAt(0).toUpperCase() + x.slice(1); };
const enumWord = (v: string) => (/^[A-Z0-9]+$/.test(v) ? v : words(v));
const labelOf = (e: string, k: string) => (e === "repairs.transfer" && k === "toLocationId" ? "To branch" : k === "contactId" && SUPPLIER.test(e) ? "Supplier" : k === "jobIds" ? "Jobs" : e === "repairs.claim_warranty" && k === "problem" ? "What is wrong now" : LABELS[k] ?? words(k));

/** The fields our own screen asks for, in its order: shown even when the assistant left them empty ("a.b" = b in a or in each a). */
export const SHOW: Record<string, string[]> = {
  "repairs.create": ["contactId", "devices.deviceType", "devices.brand", "devices.model", "devices.colour", "devices.imei", "devices.problems", "devices.description", "devices.accessoriesIn", "devices.estimate", "devices.technicianId", "devices.promisedAt", "devices.priority", "devices.charges", "devices", "advance", "locationId"],
  "contacts.create": ["kind", "entityType", "businessName", "firstName", "lastName", "mobile", "email", "taxNumber", "creditLimit", "billing.line1", "billing.city", "notes"],
  "products.create": ["name", "categoryId", "brandId", "unitId", "taxCategoryId", "variations.sellPriceInc", "variations.purchasePriceExc", "variations.barcode", "variations", "manageStock", "alertQuantity", "isActive"],
  "sales.create": ["contactId", "locationId", "docDate", "status", "lines.variationId", "lines.quantity", "lines.unitPrice", "lines", "discountType", "discountValue", "payments", "notes"],
  "purchases.create": ["contactId", "referenceNo", "docDate", "locationId", "lines.variationId", "lines.quantity", "lines.unitPrice", "lines", "receiveNow", "payAmount", "paymentMethodId", "notes"],
  "expenses.create": ["expenseCategoryId", "amount", "taxAmount", "docDate", "locationId", "payNow", "paymentMethodId", "notes"],
  "payments.receive": ["contactId", "amount", "paymentMethodId", "paidAt", "note"], "payments.pay": ["contactId", "amount", "paymentMethodId", "paidAt", "note"],
  "repairs.transfer": ["jobIds", "toLocationId", "note"],
  "repairs.deliver": ["jobId", "payments", "warrantyDays"], "repairs.claim_warranty": ["jobId", "claimedOn", "problem", "newJob", "workDone"], "repairs.add_part": ["jobId", "kind", "variationId", "description", "quantity", "unitPrice"], "repairs.set_status": ["jobId", "to", "note"],
  "stock.adjust": ["locationId", "reasonId", "docDate", "lines", "notes"], "stock.transfer": ["fromLocationId", "toLocationId", "docDate", "lines", "notes"],
  "sales_orders.create": ["contactId", "locationId", "orderType", "promisedAt", "lines.variationId", "lines.quantity", "lines.unitPrice", "lines", "payments", "notes"],
  "rentals.create": ["contactId", "locationId", "startAt", "endAt", "lines", "notes"], "used_devices.buy": ["locationId", "imei", "brand", "model", "storage", "colour", "grade", "price", "seller.name", "seller.mobile", "askingPrice", "pay.amount", "pay.paymentMethodId"],
  "recipes.create": ["name", "outputs.variationId", "outputs.quantity", "outputs", "ingredients.variationId", "ingredients.quantity", "ingredients.wastePercent", "ingredients", "productionCost", "instructions", "printInstructions", "makeWhenSold"],
  "productions.create": ["recipeId", "locationId", "batches", "docDate", "status", "notes"],
};
/** Optional in the schema only because it falls back to 0: a bill must not go out free by accident. */
export const MUST = new Set(["sales.create:lines.unitPrice", "purchases.create:lines.unitPrice", "sales_orders.create:lines.unitPrice", "repairs.create:devices.brand", "repairs.create:devices.problems", "expenses.create:expenseCategoryId"]);

const LIST_FOR: Record<string, string> = {
  paymentMethodId: "payment_methods", accountId: "payment_accounts", payAccountId: "payment_accounts", unitId: "units", brandId: "brands", categoryId: "categories", subCategoryId: "categories", taxCategoryId: "tax_categories",
  priceGroupId: "price_groups", customerGroupId: "customer_groups", expenseCategoryId: "expense_categories", assetLedgerId: "fixed_assets", reasonId: "stock_adjustment_reasons", technicianId: "technicians",
};
const RECORD_FOR: Record<string, string> = { jobId: "repair", cameBackFromJobId: "repair", saleId: "sale", purchaseId: "purchase", orderId: "sales_order" };
const AREA_RECORD: Record<string, string> = { sales: "sale", purchases: "purchase", expenses: "expense", sales_orders: "sales_order", kitchen: "sales_order", rentals: "rental", repairs: "repair" };
const USER_KEYS = new Set(["userId", "userIds", "forUserId", "expenseForUserId", "commissionAgentId", "assignTo", "riderId"]);
const DATETIME = new Set(["promisedAt", "startAt", "endAt", "returnedAt", "deliveredAt", "receivedAt", "pickupAt", "upTo"]);
const DATE = /(date|day)$|^(paidAt|claimedOn|dueOn|expectedAt|date|nextAt|intakeWarrantyUntil|warrantyUntil|dob|purchases\.receivedAt)$/i;
const MONEY = /price|amount|cost|charge|estimate|deposit|creditLimit|openingBalance|fee$/i;
const LONG = /^(notes|note|description|remarks|narration|reason|staffNote|workDone|instructions)$/;

type J = { type?: string | string[]; enum?: string[]; anyOf?: J[]; properties?: Record<string, J>; required?: string[]; items?: J; additionalProperties?: J | boolean; default?: unknown; const?: unknown };
/** The non-null side of a nullable schema. */
const core = (j: J | undefined): J => { const x = j?.anyOf?.find((a) => a.type !== "null") ?? j ?? {}; return j?.default !== undefined && x.default === undefined ? { ...x, default: j.default } : x; };
const isType = (j: J, t: string) => (Array.isArray(j.type) ? j.type.includes(t) : j.type === t);
const empty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length) || (typeof v === "object" && v !== null && !Array.isArray(v) && !Object.keys(v).length);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const numeric = (v: unknown) => /^-?\d+(\.\d+)?$/.test(String(v));
export const plain = (v: unknown) => (numeric(v) ? new Decimal(String(v)).toString() : String(v ?? ""));
const same = (a: unknown, b: unknown) => (numeric(a) && numeric(b) ? new Decimal(String(a)).eq(String(b)) : String(a ?? "") === String(b ?? ""));

/** The names behind the ids in one form, each looked up once and only through what this user may open. */
class Names {
  problems = new Set<string>();
  private cache = new Map<string, Promise<unknown>>();
  constructor(readonly session: Session, private access: Access) {}
  private once<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (!this.cache.has(key)) this.cache.set(key, load());
    return this.cache.get(key) as Promise<T>;
  }
  /** Where repair jobs can go: also branches this person doesn't work at. */
  transferBranches() { return this.once("transfer-branches", async (): Promise<Option[]> => (await transferBranches(this.session)).map((b) => ({ v: b.id, l: b.name }))); }
  options(key: string): Promise<Option[] | null> {
    const list = LIST_FOR[key];
    return this.once(`list:${list ?? key}`, async () => {
      if (/^(from|to)?locationId$/i.test(key)) return this.locations();
      if (key === "leaveTypeId") return (await (await getDb()).select({ v: s.hrLeaveTypes.id, l: s.hrLeaveTypes.name }).from(s.hrLeaveTypes).where(and(eq(s.hrLeaveTypes.businessId, this.bid), isNull(s.hrLeaveTypes.deletedAt))));
      if (key === "chargeTypeId") return (await (await getDb()).select({ v: s.repairChargeTypes.id, l: s.repairChargeTypes.name }).from(s.repairChargeTypes).where(and(eq(s.repairChargeTypes.businessId, this.bid), isNull(s.repairChargeTypes.deletedAt))).orderBy(s.repairChargeTypes.sortOrder));
      if (!list || !visibleLists(this.session).includes(list)) return null;
      const r = (await OPTIONS_ENTRY.run(this.session, { list })) as { items?: Array<Record<string, unknown>> };
      return (r.items ?? []).filter((x) => !(list === "payment_methods" && x.kind === "credit")).map((x) => ({ v: Number(x.id), l: String(x.name ?? x.label ?? x.id) }));
    });
  }
  private get bid() { return this.session.business!.id; }
  private async locations(): Promise<Option[]> {
    const all = this.session.permissions.has("location.access_all") && !this.session.denied.has("location.access_all");
    return (await getDb()).select({ v: s.locations.id, l: s.locations.name }).from(s.locations)
      .where(and(eq(s.locations.businessId, this.bid), isNull(s.locations.deletedAt), ...(all ? [] : [inArray(s.locations.id, this.session.locationIds.length ? this.session.locationIds : [-1])])));
  }
  private record(type: string, id: number) { return this.once(`rec:${type}:${id}`, () => fetchRecord(this.session, this.access, `${type}:${id}`, "")); }
  /** "FATIMA · +91…" through the same door as `fetch`; a record this user can't open stays a number. */
  async named(type: string, id: number): Promise<string> {
    const r = await this.record(type, id);
    if ("error" in r) { if (/^No /.test(r.error)) this.problems.add(r.error.replace(/ Use search.*/, "")); return `#${id}`; }
    return recordName(type, r.record as Record<string, unknown>) || r.title;
  }
  async contact(id: number, supplierFirst: boolean) {
    const kinds = supplierFirst ? ["supplier", "customer"] : ["customer", "supplier"];
    for (const k of kinds) { const r = await this.record(k, id); if (!("error" in r)) return recordName(k, r.record as Record<string, unknown>) || r.title; }
    if ((can(this.session, "contact.customer.view_all") && can(this.session, "contact.supplier.view_all"))) this.problems.add(`There is no customer or supplier ${id}`);
    return `#${id}`;
  }
  /** Item names, all of a form's at once. */
  items(ids: number[]) {
    return this.once(`items:${ids.join()}`, async () => {
      if (!ids.length || !can(this.session, "product.view")) return new Map<number, string>();
      const rows = await (await getDb()).execute<{ id: number; name: string; v: string; type: string; sku: string }>(sql`select v.id, p.name, v.name as v, p.type, v.sku from variations v join products p on p.id = v.product_id
        where p.business_id = ${this.bid} and p.deleted_at is null and v.deleted_at is null and v.id in ${ids}`);
      const m = new Map(rows.map((r) => [Number(r.id), `${r.name}${r.v && r.v !== "DEFAULT" && r.type !== "single" ? ` — ${r.v}` : ""}`]));
      for (const x of ids) if (!m.has(x)) this.problems.add(`There is no item with variation id ${x}`);
      return m;
    });
  }
  user(id: number) {
    return this.once(`user:${id}`, async () => {
      const [u] = await (await getDb()).select({ f: s.users.firstName, l: s.users.lastName }).from(s.users).where(and(eq(s.users.id, id), eq(s.users.businessId, this.bid)));
      if (!u) { this.problems.add(`There is no staff member ${id}`); return `#${id}`; }
      return `${u.f} ${u.l ?? ""}`.trim();
    });
  }
  recipe(id: number) {
    return this.once(`recipe:${id}`, async () => {
      const [r] = await (await getDb()).select({ n: s.recipes.name }).from(s.recipes).where(and(eq(s.recipes.id, id), eq(s.recipes.businessId, this.bid), isNull(s.recipes.deletedAt)));
      if (!r) { this.problems.add(`There is no recipe ${id}`); return `#${id}`; }
      return r.n;
    });
  }
  product(id: number) { return this.named("product", id); }
  priceGroup(id: string) { return this.once(`pg:${id}`, async () => { const o = await this.options("priceGroupId"); return o?.find((x) => String(x.v) === id)?.l ?? `Price group ${id}`; }); }
  /** A line of the bill / purchase / job this change is about ("lineId" → what is on it). */
  async line(head: { type: string; id: number } | null, id: number): Promise<string> {
    if (!head) return `#${id}`;
    const r = await this.record(head.type, head.id);
    if ("error" in r) return `#${id}`;
    const hit = findRow((r as { record: unknown }).record, id);
    if (!hit) { this.problems.add(`Line ${id} isn't on it. fetch it again for its line ids`); return `#${id}`; }
    for (const k of ["description", "productName", "product", "name", "label", "item"]) if (typeof hit[k] === "string" && hit[k]) return String(hit[k]);
    return `#${id}`;
  }
}
/** The row with this id inside the record's lists of lines. */
function findRow(rec: unknown, id: number): Record<string, unknown> | null {
  for (const [k, v] of Object.entries(obj(rec))) if (/lines|items|bookings/i.test(k) && Array.isArray(v)) { const hit = v.find((x) => Number(obj(x).id ?? obj(x).lineId) === id); if (hit) return obj(hit); }
  return null;
}

type Ctx = { e: CatalogEntry; names: Names; head: { type: string; id: number } | null; items: Map<number, string>; tz: string; errs: Map<string, string>; hidden: Set<string> };

/** Fields of one object. `path` = where it is in the input (for errors), `spec` = the same without list positions (for SHOW). */
async function build(c: Ctx, schema: J, value: Record<string, unknown>, now: Record<string, unknown> | null, path: string, spec: string, prefix = "", label = ""): Promise<Node[]> {
  const show = SHOW[c.e.name] ?? [], props = schema.properties ?? {}, at = (k: string) => (spec ? `${spec}.${k}` : k);
  const rank = (k: string) => { const i = show.findIndex((x) => x === at(k) || x.startsWith(`${at(k)}.`)); return i < 0 ? 999 : i; };
  // fields the schema doesn't know but the input has (a patch's own id …) are shown too: nothing is saved unseen
  const keys = [...new Set([...Object.keys(props), ...Object.keys(value).filter((k) => !empty(value[k]))])].filter((k) => !c.hidden.has(at(k))).sort((a, b) => rank(a) - rank(b));
  const main: Node[] = [], more: Node[] = [];
  for (const k of keys) {
    const j = core(props[k]), v = value[k], was = now?.[k], full = path ? `${path}.${k}` : k, here = `${prefix}${k}`;
    const given = !empty(v), required = schema.required?.includes(k) || MUST.has(`${c.e.name}:${at(k)}`), wanted = required || rank(k) < 999;
    const name = label ? `${label}: ${labelOf(c.e.name, k).toLowerCase()}` : labelOf(c.e.name, k);
    if (c.e.name === "repairs.transfer" && k === "jobIds") { main.push(await transferRows(c, v, value.toLocationId, here, name)); continue; }
    if (isType(j, "array") && (j.items as J)?.properties || (Array.isArray(v) && v.some((x) => x && typeof x === "object"))) {
      if (!given && !wanted) continue;
      main.push(await list(c, k, core(j.items), Array.isArray(v) ? v : [], was, full, at(k), here, name, !!required));
      continue;
    }
    if (j.properties || (j.additionalProperties && typeof j.additionalProperties === "object") || (v && typeof v === "object" && !Array.isArray(v))) {
      if (!given && !wanted) continue;
      if (j.properties) { main.push(...(await build(c, { ...j, required: given ? j.required : [] }, obj(v), was ? obj(was) : null, full, at(k), `${here}.`, name)).filter((n) => given || !("more" in n && n.more))); continue; }
      // a map: price group → price, or a checklist
      for (const [mk, mv] of Object.entries(obj(v))) {
        const prices = /prices$/i.test(k), old = obj(was)[mk];
        main.push({ t: prices ? "money" : typeof mv === "boolean" ? "bool" : "text", p: `${here}.${mk}`, label: prices ? await c.names.priceGroup(mk) : words(mk), v: mv ?? "", ...(prices && now ? { was: old == null ? "—" : plain(old) } : {}) });
      }
      continue;
    }
    const f = await field(c, k, j, v, was, now, full, at(k), here, name, !!required);
    if (!f) continue;
    if (given || wanted || f.err) main.push(f); else if (f.t !== "fixed" && f.t !== "contact") more.push({ ...f, more: true });
  }
  return [...main, ...more];
}

/** repairs.transfer: each job by name with what will happen to it. A row stands for one id of the list, so leaving a row out leaves the job. */
async function transferRows(c: Ctx, v: unknown, to: unknown, p: string, label: string): Promise<List> {
  const ids = (Array.isArray(v) ? v : []).map(Number), asked = ids.filter((x) => Number.isSafeInteger(x) && x > 0);
  const seen = new Map((await previewTransfer(c.names.session, asked, Number(to) || null)).map((x) => [x.id, x]));
  const cell = (k: string, l: string, text: string): Field => ({ t: "fixed", p: k, label: l, v: text, text });
  return { t: "list", p, label, layout: "table", req: true, ...(c.errs.has("jobIds") ? { err: c.errs.get("jobIds") } : {}), rows: ids.map((x) => {
    const j = seen.get(x);
    if (!j) { c.names.problems.add(`There is no repair job ${x} that you can see`); return [cell("job", "Job", `#${x}`)]; }
    return [cell("job", "Job", j.jobNo), cell("item", "Item", j.item || "—"), cell("branch", "Now at", j.branch), cell("then", "Then", j.stays ? `Stays: ${j.stays}` : "Moves")];
  }) };
}

async function list(c: Ctx, k: string, items: J, v: unknown[], was: unknown, path: string, spec: string, p: string, label: string, required: boolean): Promise<List> {
  const old = Array.isArray(was) ? was : null;
  const rows: Node[][] = [];
  for (const [i, raw] of v.slice(0, MAX_ROWS).entries()) {
    const row = obj(raw);
    const prev = old ? (row.id != null ? old.find((x) => String(obj(x).id) === String(row.id)) : old[i]) : null;
    rows.push((await build(c, items, row, prev ? obj(prev) : null, `${path}.${i}`, spec)).filter((n) => spec === "devices" || !("more" in n && n.more)));
  }
  // a row the person can fill in by hand: only when nothing in it has to be looked up first
  const blankNodes = await build(c, items, {}, null, `${path}.-1`, spec);
  const blank = blankNodes.filter((n): n is Field => n.t !== "list" && !n.more);
  const typed = blank.length > 0 && blank.every((f) => f.t !== "fixed" && f.t !== "contact") && !["devices", "variations", "changes"].includes(k);
  const keys = Object.keys(items.properties ?? {});
  return { t: "list", p, label, rows, layout: k === "devices" || rows.some((r) => r.length > 7 || r.some((n) => n.t === "list")) ? "cards" : "table",
    ...(typed ? { blank } : {}), ...(keys.includes("unitPrice") && (keys.includes("quantity") || keys.includes("qty")) ? { sum: "lines" as const } : /^(payments|advance|split|rows)$/.test(k) && keys.includes("amount") ? { sum: "amount" as const } : {}),
    ...(required ? { req: true as const } : {}), ...(c.errs.has(path) ? { err: c.errs.get(path) } : {}) };
}

async function field(c: Ctx, k: string, j: J, v: unknown, was: unknown, now: Record<string, unknown> | null, path: string, spec: string, p: string, label: string, required: boolean): Promise<Field | null> {
  const base = { p, label, v: v ?? (now && was !== undefined ? was : j.default) ?? "", ...(required ? { req: true as const } : {}), ...(c.errs.has(path) ? { err: c.errs.get(path) } : {}) };
  const changed = now && v !== undefined && was !== undefined && !same(v, was);
  const n = Number(v), isId = Number.isSafeInteger(n) && n > 0;
  if (k === "contactId" || k === "payeeContactId") return { ...base, t: "contact", v: isId ? n : null, text: isId ? await c.names.contact(n, SUPPLIER.test(c.e.name)) : c.e.name === "sales.create" ? "Walk-in customer" : "", find: SUPPLIER.test(c.e.name) ? ["supplier"] : /^(payments|expenses|wallet)/.test(c.e.name) ? ["customer", "supplier"] : ["customer"], ...(changed ? { was: await c.names.contact(Number(was), false) } : {}) };
  if (k in LIST_FOR || /^(from|to)?locationId$/i.test(k) || k === "leaveTypeId" || k === "chargeTypeId") {
    const o = c.e.name === "repairs.transfer" && k === "toLocationId" ? await c.names.transferBranches() : await c.names.options(k);
    const word = (x: unknown) => o?.find((y) => String(y.v) === String(x))?.l ?? (empty(x) ? "" : `#${x}`);
    if (!o) return empty(v) ? null : { ...base, t: "fixed", text: word(v) };
    if (isId && !o.some((y) => y.v === n)) return { ...base, t: "select", v: "", o, err: `${label}: #${n} isn't one you can pick` };
    return { ...base, t: "select", o, ...(changed ? { was: word(was) } : {}) };
  }
  if (Array.isArray(v) && USER_KEYS.has(k)) return { ...base, t: "fixed", text: (await Promise.all(v.slice(0, 100).map((x) => c.names.user(Number(x))))).join(", ") };
  if (USER_KEYS.has(k)) return isId ? { ...base, t: "fixed", text: await c.names.user(n) } : null;
  const rec = RECORD_FOR[k] ?? (path === "id" ? c.head?.type : k === "productId" ? "product" : k === "serialId" && c.e.name.startsWith("used_devices") ? "used_device" : undefined);
  if (rec) return isId ? { ...base, t: "fixed", text: await c.names.named(rec, n) } : null;
  if (k === "variationId") return isId ? { ...base, t: "fixed", text: c.items.get(n) ?? `#${n}` } : n === 0 && v != null ? { ...base, t: "fixed", text: "Not in the product list" } : required ? { ...base, t: "fixed", text: "" } : null;
  if (k === "id" && spec.startsWith("variations")) return isId ? { ...base, t: "fixed", label: "Item", text: c.items.get(n) ?? `#${n}` } : null;
  if (k === "recipeId") return isId ? { ...base, t: "fixed", text: await c.names.recipe(n) } : null;
  if (k === "lineId" || k === "bookingId") return isId ? { ...base, t: "fixed", text: await c.names.line(c.head, n) } : null;
  // any other id: shown when it is given, never offered as a box to type a number in
  if (/Ids?$|Key$|^id$/.test(k)) return empty(v) ? null : { ...base, t: "fixed", text: Array.isArray(v) ? v.join(", ") : String(v) };
  // the shop's own list of what it repairs
  if (k === "deviceType" && c.e.name.startsWith("repairs.")) return { ...base, t: "select", o: repairSettings(c.names.session.business!.settings).itemTypes.map((x) => ({ v: x.key, l: x.label })) };
  if (j.enum) return { ...base, t: "select", o: j.enum.map((x) => ({ v: x, l: enumWord(String(x)) })), ...(changed ? { was: enumWord(String(was)) } : {}) };
  if (typeof v === "boolean" || isType(j, "boolean")) return { ...base, t: "bool", v: v ?? was ?? j.default ?? false, ...(changed ? { was: was ? "Yes" : "No" } : {}) };
  if (Array.isArray(v) || isType(j, "array")) return { ...base, t: "chips", v: Array.isArray(v) ? v.map(String) : [], ...(changed ? { was: Array.isArray(was) ? was.join(", ") : "" } : {}) };
  const old = changed || (now && MONEY.test(k) && was != null) ? { was: empty(was) ? "—" : plain(was) } : {};
  if (DATE.test(k) || DATE.test(`${c.e.name.split(".")[0]}.${k}`)) return { ...base, t: "date", ...old, ...(k === "docDate" && !required && !now ? { hint: "Today if left empty" } : {}) };
  if (DATETIME.has(k)) return { ...base, t: "datetime", v: wallClock(base.v, c.tz), ...old };
  if (MONEY.test(k) && !/Type$|Mode$|Percent$/.test(k)) return { ...base, t: "money", v: plain(base.v), ...old };
  if (isType(j, "number") || isType(j, "integer")) return { ...base, t: "number", v: plain(base.v), ...old };
  return { ...base, t: LONG.test(k) ? "long" : "text", v: String(base.v ?? ""), ...old };
}

/** Any moment as the business's own wall clock, for a date-and-time box. */
function wallClock(v: unknown, tz: string): string {
  const t = String(v ?? "");
  if (!t) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return `${t}T00:00`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(t)) return t.slice(0, 16);
  return localIso(new Date(t), tz).slice(0, 16);
}

/** Every variation id anywhere in the input. */
function variationIds(v: unknown, inVariations = false, out = new Set<number>()): Set<number> {
  if (Array.isArray(v)) for (const x of v) variationIds(x, inVariations, out);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
    if ((k === "variationId" || (inVariations && k === "id")) && Number.isSafeInteger(Number(x)) && Number(x) > 0) out.add(Number(x));
    else variationIds(x, k === "variations", out);
  }
  return out;
}

/** A list longer than a form shows would be cut on Save: its length, else 0. */
function tooLong(v: unknown): number {
  if (Array.isArray(v) && v.length > MAX_ROWS) return v.length;
  return v && typeof v === "object" ? Object.values(v).reduce<number>((n, x) => n || tooLong(x), 0) : 0;
}

export async function buildForm(o: { session: Session; access: Access; entry: CatalogEntry; schema: Record<string, unknown>; input: Record<string, unknown>; connectionId: number }): Promise<Form> {
  const { session, entry: e } = o, b = session.business!, tz = b.timeZone || "Asia/Kolkata";
  const long = tooLong(o.input);
  if (long) throw new AppError(`That is ${long} rows. One form takes ${MAX_ROWS}: split it into smaller parts.`);
  // the date the record is made on starts as today, as on the app's screens
  const input = { ...o.input };
  for (const k of (o.schema as J).required ?? []) if (/^(docDate|date|paidAt|paidOn)$/.test(k) && empty(input[k])) input[k] = localDay(new Date(), tz);
  if (e.name === "repairs.claim_warranty" && empty(input.claimedOn)) input.claimedOn = localDay(new Date(), tz);
  const names = new Names(session, o.access);
  const errs = new Map<string, string>();
  const parsed = e.input.safeParse(input);
  if (!parsed.success) for (const i of parsed.error.issues) { const p = i.path.join("."); if (!errs.has(p)) errs.set(p, i.message); }
  const now = e.current ? await e.current(session, input) : null;
  const headKey = Object.keys(RECORD_FOR).find((k) => k !== "cameBackFromJobId" && input[k] != null), area = AREA_RECORD[e.name.split(".")[0]!];
  const head = headKey ? { type: RECORD_FOR[headKey]!, id: Number(input[headKey]) } : area && input.id != null ? { type: area, id: Number(input.id) } : null;
  const items = await names.items([...variationIds(input)].sort((x, y) => x - y));
  const c: Ctx = { e, names, head: head && Number.isSafeInteger(head.id) ? head : null, items, tz, errs, hidden: new Set(e.hide ?? []) };
  const nodes = await build(c, o.schema as J, input, now, "", "");
  const placed = new Set<string>();
  const walk = (ns: Node[], at: string) => { for (const n of ns) { if (n.err) placed.add(n.err); if (n.t === "list") n.rows.forEach((r, i) => walk(r, `${at}${n.p}.${i}.`)); } };
  walk(nodes, "");
  return {
    v: 1, review_id: await newReviewId(o.connectionId, e.name), issued: Date.now(), tool: toolName(e.name), title: formTitle(e.name), button: TITLES[e.name]?.[1] ?? "Save",
    currency: b.currencySymbol ?? "", decimals: b.currencyPrecision ?? 2, nodes, input,
    problems: [...names.problems, ...[...errs].filter(([, m]) => !placed.has(m)).map(([p, m]) => (p ? `${words(p.split(".").pop()!)}: ${m}` : m))],
  };
}

/** The same form as text, for an app that can't show it (and for the model to know what the person sees). */
export function formText(f: Form): string {
  const val = (n: Field): string => {
    const v = n.text ?? (n.t === "select" ? n.o?.find((x) => String(x.v) === String(n.v))?.l ?? "" : n.t === "bool" ? (n.v ? "Yes" : "No") : Array.isArray(n.v) ? n.v.join(", ") : n.t === "money" && n.v !== "" ? `${f.currency}${n.v}` : String(n.v ?? ""));
    return n.was != null && n.was !== "" ? `${n.t === "money" && n.was !== "—" ? f.currency : ""}${n.was} → ${v}` : v;
  };
  const shown = (n: Node) => n.t === "list" ? n.rows.length > 0 : !n.more && val(n) !== "";
  const out: string[] = [];
  const write = (ns: Node[], pad: string) => { for (const n of ns.filter(shown)) {
    if (n.t !== "list") { out.push(`${pad}- ${n.label}: ${val(n)}`); continue; }
    out.push(`${pad}- ${n.label}:`);
    n.rows.slice(0, 40).forEach((r, i) => out.push(`${pad}  ${i + 1}. ${r.filter(shown).map((x) => (x.t === "list" ? `${x.label}: ${x.rows.map((y) => y.filter(shown).map((z) => (z.t === "list" ? "" : val(z))).join(" ")).join(", ")}` : `${x.label} ${val(x)}`)).join(" · ")}`));
    if (n.rows.length > 40) out.push(`${pad}  … and ${n.rows.length - 40} more`);
  } };
  write(f.nodes, "");
  return `${f.title}\n${out.join("\n")}`;
}

