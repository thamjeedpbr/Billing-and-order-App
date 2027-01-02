import "server-only";
import Decimal from "decimal.js";
import { z, type ZodType } from "zod";
import type { Session } from "@/lib/auth/session";
import { actionMeta, AppError } from "@/lib/actions";
import type { ActionResult } from "@/lib/validation/common";
import { getDb } from "@/lib/db/client";
import { localDay } from "@/lib/dates";
import { contactSchema } from "@/lib/validation/contacts";
import { productSchema, variationInputSchema } from "@/lib/validation/products";
import { createContact, getContact, updateContact } from "@/lib/services/contacts";
import { createProduct, getProduct, updateProduct } from "@/lib/services/products";
import { saveProductPrices } from "@/lib/services/product-prices";
import { addSalePayment, createSaleReturn, saveSale } from "@/lib/services/sales";
import { addPurchasePayment, createPurchase, createPurchaseReturn, receivePurchase } from "@/lib/services/purchases";
import { refundContact, settleContact } from "@/lib/services/ledger";
import { postMoneyVoucher } from "@/lib/services/money";
import { walletTopUp } from "@/lib/services/wallet";
import { createExpense, getExpense, payExpense, updateExpense } from "@/lib/services/expenses";
import { createAdjustment, createTransfer, receiveTransfer, sendTransfer } from "@/lib/services/inventory";
import { confirmOrder, createSalesOrder } from "@/lib/services/sales-orders";
import { getDevice } from "@/lib/services/used-devices";
import * as R from "@/app/(app)/repairs/actions";
import { setRepairIssueAction, setRepairPricesAction } from "@/app/(app)/repairs/prices/actions";
import * as RT from "@/app/(app)/rentals/actions";
import * as U from "@/app/(app)/used-devices/actions";
import * as AT from "@/lib/services/attendance-actions";
import { saveStaffReminder } from "@/lib/services/hrm-actions";
import { askLeave, cancelMyLeave } from "@/lib/services/my-hr-actions";
import { clock, markAttendanceDay } from "@/lib/services/attendance-actions";
import { createOpeningStock } from "@/lib/services/inventory";
import { deliverOrder, markDelivered } from "@/lib/services/sales-orders";
import { debitNoteAction, priceCreditAction } from "@/lib/services/notes";
import { walletWithdraw } from "@/lib/services/wallet";
import { createJournal } from "@/lib/services/accounts";
import { getRecipe, saveProduction, saveRecipe } from "@/lib/services/manufacturing";
import { endTrip, markStop, startTrip } from "@/lib/services/trips";
import { addSerialsToStock } from "@/lib/services/serial-actions";
import { adjustLoyaltyAction } from "@/app/(app)/loyalty/actions";
import { addFollowUp } from "@/app/(app)/feedback/actions";
import { sendAllScalesAction } from "@/app/(app)/scales/actions";
import { currentPrices, RULE_MAX, ruleChanges, updatePrices, priceText, updatePricesSchema, type PriceRule } from "./prices";
import { jsonSchema } from "./schema";
import { readPricesByName } from "@/lib/services/repair-prices";
import type { CatalogEntry } from "./catalog";

/**
 * docs/26 slice 3 — the changes an assistant may make. Every entry is one of the app's own actions, offered with that
 * action's own Zod schema and permission (read from `actionMeta`, never copied), and run as the connected user — so
 * validation, permission, location access, credit limits, stock rules and the document transaction are the screens'
 * own. The tool layer (tools.ts) adds: the connection must be Read & write, the call must carry `confirmed: true`, and
 * the same change isn't made twice by a retry.
 *
 * Two adjustments, both narrowing:
 * - `hide` drops fields the screens set themselves (POS / kitchen / server-only / lock codes) and `fixed` pins some
 *   (a bill made here is always a non-POS invoice). A hidden field sent anyway is dropped, so it takes the default.
 * - updates whose action replaces the whole record (contact, product, expense, used-phone details) take only the
 *   fields to change: the stored record is read through the screen's own getter, the change laid over it, and the
 *   result goes through the action as the edit screen would send it. A field you don't mention keeps its value.
 */

type Fn = (raw: never) => Promise<ActionResult<unknown>>;
type Ref = (data: Record<string, unknown>, input: Record<string, unknown>) => string | null | undefined;

/** The JSON-Schema shape the model sees, before `hide` / patch adjustments. */
export type Shown = { properties?: Record<string, unknown>; required?: string[]; [k: string]: unknown };

/** An action's result → what the model reads: the result itself, or the error with the fields to fix. */
function outcome(r: ActionResult<unknown>, ref: string | null | undefined) {
  if (r.ok) {
    const data = r.data && typeof r.data === "object" && !Array.isArray(r.data) ? (r.data as Record<string, unknown>) : { result: r.data ?? null };
    return { done: true, ...data, ...(ref ? { ref } : {}) };
  }
  const fe = r.error.fieldErrors;
  if (fe && Object.keys(fe).length) return { error: `Not saved — fix these and ask again: ${Object.entries(fe).map(([k, v]) => `${k}: ${v.join(", ")}`).join("; ")}`, field_errors: fe };
  return { error: r.error.code === "INTERNAL" ? "Something went wrong on the server. Nothing was saved. Try again once; if it fails again, tell the user." : r.error.message };
}

const omit = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/** One of the app's actions as a write entry. */
function write(o: {
  name: string; description: string; fn: Fn; module?: string;
  /** When `fn` wraps an action: the action whose schema and permission it carries. */
  metaOf?: unknown;
  /** Extra keys that also let the user call it (the action still checks its own). Default: the action's permission. */
  permission?: string[];
  hide?: string[]; fixed?: Record<string, unknown>; ref?: Ref; current?: CatalogEntry["current"];
}): CatalogEntry {
  const meta = actionMeta(o.metaOf ?? o.fn);
  if (!meta) throw new Error(`[mcp] ${o.name}: not built with action()`);
  const hide = [...(o.hide ?? []), ...Object.keys(o.fixed ?? {})];
  return {
    name: o.name, kind: "write", module: o.module, description: o.description,
    permission: o.permission ?? (meta.permission ? [meta.permission] : []),
    input: meta.schema as ZodType<Record<string, unknown>>,
    raw: true, hide, current: o.current,
    prepare: (raw) => ({ ...omit(raw, hide), ...(o.fixed ?? {}) }),
    run: async (_s, input) => {
      const r = await o.fn(input as never);
      return outcome(r, r.ok ? o.ref?.(r.data as Record<string, unknown>, input) : null);
    },
  };
}

/**
 * An update that only changes what's given. `load` returns the record as the edit screen's form input (or null when
 * this user can't see it); the change is laid over it (objects one level deep, lists replaced) and saved.
 */
function patch(o: {
  name: string; description: string; module?: string; permission: string[];
  /** The action's schema: shown to the model with nothing required except the id. */
  schema: ZodType; idKey: string; hide?: string[];
  load: (s: Session, id: number) => Promise<Record<string, unknown> | null>;
  merge?: (current: Record<string, unknown>, change: Record<string, unknown>) => Record<string, unknown>;
  save: (id: number, full: Record<string, unknown>) => Promise<ActionResult<unknown>>;
  /** null: fetch can't open this kind of record */ ref: (id: number) => string | null;
}): CatalogEntry {
  const hide = o.hide ?? [];
  return {
    name: o.name, kind: "write", module: o.module, description: `${o.description} Give ${o.idKey} and only the fields to change; everything else keeps its stored value.`,
    permission: o.permission,
    input: z.object({ [o.idKey]: z.coerce.number().int().positive() }).catchall(z.unknown()) as unknown as ZodType<Record<string, unknown>>,
    raw: true,
    display: () => {
      const j = jsonSchema(o.schema) as Shown;
      const props = omit((j.properties ?? {}) as Record<string, unknown>, hide);
      return { ...j, properties: { [o.idKey]: { type: "integer", description: "Which record (from search / fetch)" }, ...props }, required: [o.idKey] };
    },
    hide,
    prepare: (raw) => omit(raw, hide),
    current: (s, input) => o.load(s, Number(input[o.idKey])),
    run: async (s, input) => {
      const id = Number(input[o.idKey]);
      const current = await o.load(s, id);
      if (!current) return { error: `No such record (${o.ref(id) ?? id}) that you can see. Find it with search first.` };
      const change = omit(input, [o.idKey]);
      if (!Object.keys(change).length) return { error: "Nothing to change: give the fields to change." };
      const full = (o.merge ?? mergeOneLevel)(current, change);
      return outcome(await o.save(id, full), o.ref(id));
    },
  };
}

function mergeOneLevel(cur: Record<string, unknown>, change: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...cur };
  for (const [k, v] of Object.entries(change)) {
    const c = cur[k];
    out[k] = v && typeof v === "object" && !Array.isArray(v) && c && typeof c === "object" && !Array.isArray(c) ? { ...c, ...v } : v;
  }
  return out;
}

/** The keys of a Zod object schema (refined objects stay objects in Zod 4). */
const keysOf = (schema: ZodType) => Object.keys((schema as unknown as { shape?: Record<string, unknown> }).shape ?? {});
const pick = (row: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((k) => k in row).map((k) => [k, row[k] instanceof Date ? (row[k] as Date).toISOString().slice(0, 10) : row[k]]));

// ---------------------------------------------------------------- stored record → edit form input

const ADDRESS_KEYS = ["line1", "line2", "landmark", "city", "state", "stateCode", "country", "zipCode"];
async function contactInput(s: Session, id: number) {
  const c = await getContact(s, id);
  if (!c || c.deletedAt || c.isDefault) return null;
  type Addr = Record<string, unknown> & { label: string | null; isDefaultBilling: boolean };
  // as the contact form does: addresses the customer saved in the shop front (source "online") are not ours to rewrite
  const addrs = (c.addresses as unknown as Array<Addr & { source?: string | null }>).filter((a) => a.source !== "online");
  const billing = addrs.find((a) => a.isDefaultBilling), shipping = addrs.find((a) => a.label === "Shipping");
  return {
    ...pick(c as unknown as Record<string, unknown>, keysOf(contactSchema).filter((k) => k !== "billing" && k !== "shipping")),
    billing: { label: "Billing", ...pick(billing ?? {}, ADDRESS_KEYS) },
    shipping: { label: "Shipping", ...pick(shipping ?? {}, ADDRESS_KEYS), sameAsBilling: !shipping },
  };
}

const VARIATION_KEYS = keysOf(variationInputSchema);
async function productInput(s: Session, id: number) {
  const p = await getProduct(s, id);
  if (!p || p.deletedAt) return null;
  return {
    ...pick(p as unknown as Record<string, unknown>, keysOf(productSchema).filter((k) => k !== "variations")),
    variations: p.variations.map((v) => pick(v as unknown as Record<string, unknown>, VARIATION_KEYS)),
  };
}
/**
 * Variations are matched by id; one sent without an id is new. Variations not mentioned stay as they are — this
 * never removes one (the form does). A one-variation product takes an id-less change as a change to that variation.
 */
function mergeProduct(cur: Record<string, unknown>, change: Record<string, unknown>) {
  const out = mergeOneLevel(cur, omit(change, ["variations"]));
  if (!Array.isArray(change.variations)) return out;
  const vars = [...(cur.variations as Array<Record<string, unknown>>)];
  const incoming = change.variations as Array<Record<string, unknown>>;
  for (const v of incoming) {
    const i = v.id != null ? vars.findIndex((x) => Number(x.id) === Number(v.id)) : vars.length === 1 && incoming.length === 1 ? 0 : -1;
    if (i >= 0) vars[i] = mergeOneLevel(vars[i]!, v);
    else if (v.id != null) throw new AppError(`This product has no variation with id ${v.id}. fetch the product for its variation ids.`, "variations");
    else vars.push(v);
  }
  return { ...out, variations: vars };
}

async function expenseInput(s: Session, id: number) {
  const e = await getExpense(s, id);
  if (!e || e.status === "cancelled") return null;
  return {
    // the business's own day, as updateExpense compares it: the UTC day differs for anything entered before 05:30 in
    // India, and the patch would then move the expense (and its journal) to the day before
    expenseCategoryId: e.expenseCategoryId, assetLedgerId: e.assetLedgerId, locationId: e.locationId, docDate: localDay(e.docDate, s.business!.timeZone),
    // decimal.js, never float maths on money
    amount: new Decimal(e.grandTotal).minus(e.taxAmount).toNumber(), taxAmount: new Decimal(e.taxAmount).toNumber(),
    contactId: e.contactId, expenseForUserId: e.expenseForUserId,
    referenceNo: e.referenceNo, notes: e.notes,
  };
}

async function deviceInput(s: Session, id: number) {
  const d = await getDevice(await getDb(), s, id);
  if (!d) return null;
  const m = actionMeta(U.updateDetails);
  return { ...pick(d as unknown as Record<string, unknown>, keysOf(m!.schema).filter((k) => k !== "serialId")), askingPrice: d.askingPrice == null ? null : Number(d.askingPrice), minPrice: d.minPrice == null ? null : Number(d.minPrice) };
}

// ---------------------------------------------------------------- the entries

const id = (key: string, type: string): Ref => (d) => (d[key] != null ? `${type}:${d[key]}` : null);
/** Server / POS / kitchen fields of a bill: set by the screens, never by an assistant. */
const SALE_HIDDEN = ["clientKey", "id", "source", "orderType", "stationId", "tableId", "covers", "promisedMins", "staffNote", "deliverNow", "laneId", "tripId", "geoLatitude", "geoLongitude", "advancePaid", "fromOrder", "walletPrefer"];
/** repairs.transfer: the job numbers that moved, for the form's "Saved — …"; which branches they left is for the live lists only. */
const transferJobs: Fn = (async (raw: never) => {
  const r = await R.transferJobsAction(raw);
  return r.ok ? { ok: true as const, data: { ...r.data, jobNos: r.data.moved.map((j) => j.jobNo) } } : r;
}) as Fn;
/** Phone lock codes never pass through an assistant (docs/26: never offered). */
/** used_devices.buy: the seller's identity document stays at the counter (docs/26). */
const SELLER_ID = ["idProofType", "idProofNumber", "idVerified"];
const LOCK = ["lockType", "lockSecret", "keepLock"];

/** createJobs takes devices[]: no lock codes in any of them. */
const createJobsNoLock: Fn = ((raw: Record<string, unknown>) => R.createJobsAction({ ...raw, devices: Array.isArray(raw.devices) ? raw.devices.map((d) => (d && typeof d === "object" ? omit(d as Record<string, unknown>, LOCK) : d)) : raw.devices } as never)) as unknown as Fn;

/** products.set_prices: what each variation sells for now. */
async function priceNow(s: Session, input: Record<string, unknown>) {
  const vars = (Array.isArray(input.variations) ? input.variations : []) as Array<{ id?: unknown }>;
  const r = await currentPrices(s, { changes: vars.map((v) => ({ variationId: v?.id })) });
  return r ? { variations: r.changes.map((c, i) => ({ id: vars[i]?.id, ...c })) } : null;
}

/** repair_prices.set: what each named price is now, in the same order. Names it can't find are the action's to refuse. */
async function repairPricesNow(s: Session, input: Record<string, unknown>) {
  type P = { brand?: string; model?: string; item?: string; issue?: string; group?: string };
  const list = (k: string) => (Array.isArray(input[k]) ? (input[k] as P[]) : []);
  const db = (await getDb()) as never, group = (p: P) => p.group || "Normal", low = (x: unknown) => String(x ?? "").toLowerCase();
  const byName = (o: Record<string, unknown> | undefined, name: string) => Object.entries(o ?? {}).find(([k]) => low(k) === low(name))?.[1] ?? null;
  const seen = new Map<string, Promise<Awaited<ReturnType<typeof readPricesByName>> | null>>();
  const read = (q: { item?: string; brand?: string; issue?: string; search?: string }) => { const k = JSON.stringify(q); if (!seen.has(k)) seen.set(k, readPricesByName(db, s, { ...q, page: 1 }).catch(() => null)); return seen.get(k)!; };
  const defaults = [], models = [];
  for (const d of list("defaults")) defaults.push({ price: byName((await read({}))?.issues.find((i) => low(i.issue) === low(d.issue))?.default_charges as never, group(d)) });
  // each model is its own look-up: past 60 the form shows the new prices only
  for (const m of list("models").slice(0, 60)) {
    const r = await read({ item: m.item, brand: m.brand, issue: m.issue, search: m.model });
    const hit = r?.models.find((x) => low(x.model) === low(m.model) && low(x.brand) === low(m.brand)) as { pays_now?: Record<string, unknown> } | undefined;
    models.push({ price: byName(hit?.pays_now, group(m)) });
  }
  return { defaults, models };
}

/** A batch from a recipe, as a person says it; the form's per-ingredient figures are worked out from the recipe. */
const PRODUCTION = z.object({
  recipeId: z.coerce.number().int().positive(), locationId: z.coerce.number().int().positive(), batches: z.coerce.number().positive().max(100_000).default(1),
  docDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), status: z.enum(["final", "draft"]).default("final"),
  made: z.array(z.object({ variationId: z.coerce.number().int(), quantity: z.coerce.number().min(0), wasted: z.coerce.number().min(0).default(0) })).max(50).optional(),
  notes: z.string().trim().max(1000).optional(),
});

/** A recipe as saveRecipe takes it, from what is stored (recipes.update keeps what isn't mentioned). */
async function recipeInput(s: Session, id: number) {
  const r = await getRecipe(id, s);
  if (!r) return null;
  const n = (v: string) => Number(v);
  return {
    name: r.name, costAllocation: r.costAllocation, productionCostType: r.productionCostType, productionCost: n(r.productionCost), instructions: r.instructions, printInstructions: r.printInstructions, makeWhenSold: r.makeWhenSold, isActive: r.isActive,
    outputs: r.outputs.map((o) => ({ variationId: o.variationId, quantity: n(o.quantity), costSharePercent: n(o.costSharePercent), isPrimary: o.isPrimary, isDefaultForVariation: o.isDefaultForVariation, unitId: o.unitId, unitMultiplier: n(o.unitMultiplier) })),
    ingredientGroups: r.groups.map((g) => ({ id: g.id, name: g.name, description: g.description })),
    ingredients: r.ingredients.map((i) => ({ variationId: i.variationId, quantity: n(i.quantity), wastePercent: n(i.wastePercent), groupId: i.groupId, unitId: i.unitId, unitMultiplier: n(i.unitMultiplier) })),
  };
}
/** Set by the service or only used by the screen's own rows. */
const RECIPE_HIDDEN = ["ingredientGroups", ...["productId", "unitId", "unitMultiplier"].flatMap((k) => [`outputs.${k}`, `ingredients.${k}`]), "ingredients.groupId"];

export const WRITES: CatalogEntry[] = [
  // customers & suppliers
  entryOf(createContact as Fn, "contacts.create", {
    description: "Add a customer or supplier. kind customer / supplier / both; entityType individual (firstName) or business (businessName); mobile as the user gives it (the shop's country sets the dialling code). billing and shipping are needed: send {} for billing and {\"sameAsBilling\": true} for shipping when there is no address. Check with search first that they aren't already there.",
    permission: ["contact.customer.create", "contact.supplier.create"], schema: contactSchema, ref: id("id", "contact"),
  }),
  patch({
    name: "contacts.update", permission: ["contact.customer.update", "contact.supplier.update"], schema: contactSchema, idKey: "contactId",
    description: "Change a customer's or supplier's details (name, mobile, email, GST number, credit limit, terms, address …).",
    load: contactInput, save: (cid, full) => updateContact(cid, full), ref: (cid) => `contact:${cid}`,
  }),

  // products
  entryOf(createProduct as Fn, "products.create", {
    description: "Add a product or service. unitId, taxCategoryId, brandId, categoryId come from options.list. One variation for a simple product: [{\"sellPriceInc\": 120, \"purchasePriceExc\": 80}] (prices in the business currency; sell price includes tax). manageStock true for goods you count, isActive true to sell it now.",
    permission: ["product.create"], schema: productSchema, ref: id("id", "product"),
  }),
  patch({
    name: "products.update", permission: ["product.update"], schema: productSchema, idKey: "productId",
    description: "Change a product (name, unit, tax, category, alert level, active …). For prices prefer products.set_prices. Variations are matched by id; one without an id is added; none is ever removed here.",
    load: productInput, merge: mergeProduct, save: (pid, full) => updateProduct(pid, full), ref: (pid) => `product:${pid}`,
  }),
  write({ name: "products.set_prices", fn: saveProductPrices as Fn, ref: id("id", "product"), current: priceNow,
    description: "Set a product's selling prices: per variation (id from fetch on the product) the sell price including tax, and optionally price-group prices {groupId: price | null to drop it}. Only the groups you list change." }),

  {
    name: "prices.update", kind: "write", permission: ["product.edit_prices"], input: updatePricesSchema as unknown as ZodType<Record<string, unknown>>, raw: true,
    description: `Change many product prices at once (Inventory › Price update). Either changes [{variationId, sellPriceInc, purchasePriceExc, prices: {priceGroupId: price | null}}] with ids from prices.list, or a rule: which products (search, category_id, brand_id) and by how much (percent, or amount; minus lowers), on sell, purchase or a price group, optionally rounded. A rule covers at most ${RULE_MAX} prices and always goes through review_change first, which works out every new price. All of it is saved or none.`,
    prepare: priceText,
    expand: async (s, input) => (input.rule ? { changes: await ruleChanges(s, input.rule as PriceRule) } : input),
    needsReview: (input) => !!input.rule,
    current: (s, input) => currentPrices(s, input),
    run: async (s, input) => { const r = await updatePrices(s, input); return outcome(r, null); },
  },

  // sales
  write({ name: "sales.create", fn: saveSale as Fn, fixed: { subType: "invoice" }, hide: SALE_HIDDEN, ref: id("id", "sale"),
    description: "Make a bill (sales invoice). status final = billed now (number given, stock goes out, payments taken); draft = saved to finish later in the app. contactId null = walk-in (a walk-in final bill must be paid in full). locationId is required (get_current_user). Each line: variationId (from fetch on the product), quantity, unitPrice (the product's sell price unless the user says otherwise; priceMode inclusive = tax included). payments: [{paymentMethodId, amount}] from options.list; leave it empty to bill on credit. Credit limits and stock rules apply as at the counter." }),
  write({ name: "sales.add_payment", fn: addSalePayment as Fn, ref: id("id", "payment"),
    description: "Take a payment against one bill (id = the sale id). paidAt YYYY-MM-DD. For money against several bills of one customer use payments.receive." }),
  write({ name: "sales.return", fn: createSaleReturn as Fn, ref: id("id", "sale_return"),
    description: "Customer brings goods back from a bill: saleId, and lines with lineId (the bill's line ids from fetch) and quantity; resalable true puts it back in stock. refundNow with paymentMethodId pays the money back; otherwise it stays as credit." }),

  write({ name: "sales.price_credit", fn: priceCreditAction as Fn, ref: id("id", "sale_return"),
    description: "Take money off a bill already made, with no goods coming back (a credit note): saleId, docDate, reason, mode lines [{lineId, amount incl. tax}] or whole with wholeAmount; settle owe (off what is owed), refund (money back now, needs paymentMethodId) or credit (kept for later)." }),
  write({ name: "sales.debit_note", fn: debitNoteAction as Fn,
    description: "Charge more on a bill already made (a debit note): saleId, docDate, reason, lines [{lineId, amount incl. tax, description}]; settle owe (added to what they owe) or pay (paid now, needs paymentMethodId)." }),

  // purchases
  write({ name: "purchases.create", fn: createPurchase as Fn, ref: id("id", "purchase"),
    description: "Record a purchase from a supplier (contactId). Lines: variationId, quantity, unitPrice (priceMode exclusive by default = before tax). receiveNow true takes the goods into stock now; otherwise it stays ordered until purchases.receive. payAmount with paymentMethodId pays now. referenceNo = the supplier's bill number." }),
  write({ name: "purchases.receive", fn: receivePurchase as Fn, ref: id("id", "purchase"),
    description: "Take an ordered purchase's goods into stock: id and per line lineId + quantity received (batch / expiry when the product tracks them)." }),
  write({ name: "purchases.add_payment", fn: addPurchasePayment as Fn, ref: id("id", "payment"),
    description: "Pay a supplier against one purchase bill (id = the purchase id). For money against several bills use payments.pay." }),
  write({ name: "purchases.return", fn: createPurchaseReturn as Fn, ref: id("id", "purchase_return"),
    description: "Send goods back to the supplier against a purchase: purchaseId, lines with lineId and quantity. refundNow with paymentMethodId if the supplier pays back now; otherwise it reduces what you owe." }),

  // money
  write({ name: "payments.receive", fn: settleContact as Fn, fixed: { direction: "in" }, ref: id("id", "payment"),
    description: "A customer pays money against what they owe (oldest bills first unless allocations are given). contactId, amount, paymentMethodId, paidAt YYYY-MM-DD. advanceOnly true keeps it as an advance (wallet)." }),
  write({ name: "payments.pay", fn: settleContact as Fn, fixed: { direction: "out" }, ref: id("id", "payment"),
    description: "You pay a supplier against what you owe them (oldest bills first unless allocations are given). contactId, amount, paymentMethodId, paidAt YYYY-MM-DD." }),
  write({ name: "payments.refund", fn: refundContact as Fn, ref: id("id", "payment"),
    description: "Give money back: to a customer (side customer — from their advance / credit) or receive it back from a supplier (side supplier). contactId, amount, paymentMethodId, paidAt." }),
  write({ name: "payments.voucher", fn: postMoneyVoucher as Fn, hide: ["clientKey"], ref: id("id", "voucher"),
    description: "A money voucher with one or more rows posted together: money in or out (direction) on a date at a location, each row a party (contact, expense head, staff, account, ledger) with a mode (dues, advance, opening, refund, expense, salary, staff_advance, staff_other, transfer, ledger), amount and paymentMethodId. Use the simpler payments.* / expenses.* actions when one of them fits." }),
  write({ name: "wallet.top_up", fn: walletTopUp as Fn,
    description: "Put money into a customer's (or supplier's) wallet as an advance, not against any bill: contactId, side, paidAt, lines [{paymentMethodId, accountId, amount}]." }),

  write({ name: "wallet.withdraw", fn: walletWithdraw as Fn,
    description: "Give a customer (or take from a supplier) wallet money back: contactId, side, paidAt, lines [{paymentMethodId, accountId, amount}]. Never more than is in the wallet." }),
  write({ name: "journals.create", fn: createJournal as Fn, ref: id("id", "journal"),
    description: "Post a journal: date, locationId, narration, rows [{drKey, crKey, amount, narration}]. The account keys come from journals.accounts. For everyday money use payments.* and expenses.* instead." }),

  // expenses
  write({ name: "expenses.create", fn: createExpense as Fn, ref: id("id", "expense"),
    description: "Record an expense: expenseCategoryId (options.list), locationId, docDate, amount (before tax), taxAmount. payNow is true by default and then needs paymentMethodId; set payNow false when it is owed (contactId = who to pay). Buying equipment the shop keeps (computer, furniture, vehicle): give assetLedgerId (options.list fixed_assets) instead of expenseCategoryId, and it goes to Fixed Assets, not to costs." }),
  patch({
    name: "expenses.update", permission: ["expense.update"], schema: actionMeta(updateExpense)!.schema, idKey: "id",
    description: "Change an expense's category, date, amount, reference or notes.", hide: ["payNow", "paymentMethodId", "accountId", "paymentRef"],
    load: expenseInput, save: (eid, full) => updateExpense({ ...full, id: eid } as never), ref: (eid) => `expense:${eid}`,
  }),
  write({ name: "expenses.pay", fn: payExpense as Fn, ref: id("id", "payment"),
    description: "Pay an expense that is owed: id (the expense), amount, paymentMethodId, paidAt." }),

  // stock
  write({ name: "stock.adjust", fn: createAdjustment as Fn, ref: id("id", "stock_adjustment"),
    description: "Correct stock: damage, loss, expiry, a count. reasonId from options.list (the reason decides in / out); lines with variationId, direction out|in, quantity." }),
  write({ name: "stock.transfer", fn: createTransfer as Fn, ref: id("id", "stock_transfer"),
    description: "Move stock from one location to another: fromLocationId, toLocationId, lines with variationId and quantity. send true (default) sends it now; the other location then receives it (stock.transfer_receive)." }),
  write({ name: "stock.transfer_send", fn: sendTransfer as Fn, ref: (_d, i) => `stock_transfer:${i.id}`, description: "Send a saved transfer (id)." }),
  write({ name: "stock.transfer_receive", fn: receiveTransfer as Fn, ref: (_d, i) => `stock_transfer:${i.id}`,
    description: "Receive a sent transfer at its destination: id and per line lineId + quantity received (less = short, with a reason)." }),

  write({ name: "stock.opening", fn: createOpeningStock as Fn,
    description: "Enter the stock the shop already had on its first day: docDate (before the first sale), lines [{variationId, locationId, quantity, unitCost}], batch / expiry when the product tracks them. For a wrong count later use stock.adjust." }),
  write({ name: "serials.add", fn: addSerialsToStock as Fn,
    description: "Give IMEI / serial numbers to units already in stock that have none yet. It never changes the quantity." }),
  write({ name: "scales.send", module: "scales", fn: sendAllScalesAction as Fn,
    description: "Send the items and prices to the weighing scales of a shop (locationId, null = every shop): mode changes (only what changed) or all." }),

  // orders
  write({ name: "sales_orders.create", fn: createSalesOrder as Fn, hide: ["clientKey", "stationId", "tableId", "covers"], ref: id("id", "sales_order"),
    description: "Take an order to deliver or make later. status draft (to confirm later) or confirmed (kitchen items go to the kitchen, advance payments are taken). Lines like a bill; variationId 0 = an item not in the product list (name it in description)." }),
  write({ name: "sales_orders.confirm", fn: confirmOrder as Fn, ref: (_d, i) => `sales_order:${i.id}`, description: "Confirm a draft order (id): it gets a token and kitchen items go to the kitchen." }),
  write({ name: "sales_orders.deliver", fn: deliverOrder as Fn, hide: ["forceKitchen"], ref: (_d, i) => `sales_order:${i.orderId}`,
    description: "Mark a paid order (orderId) as handed over. An order that still has money due must be billed in the app first." }),
  write({ name: "kitchen.mark_served", fn: markDelivered as Fn, ref: (_d, i) => `sales_order:${i.id}`, description: "Mark a billed kitchen order (id) as served." }),

  // manufacturing
  write({ name: "recipes.create", fn: saveRecipe as Fn, module: "manufacturing", permission: ["manufacturing.recipe.create"], hide: ["id", ...RECIPE_HIDDEN],
    description: "Write a recipe: name, outputs [{variationId, quantity}] = what one batch makes, ingredients [{variationId, quantity, wastePercent}] = what goes into it, instructions = how to prepare it in short steps (optional), printInstructions = print those on the kitchen slip (true unless said), makeWhenSold = take the ingredients out when it is sold with none in stock (true unless said; works when the shop has that on, see recipes.list). With several outputs give each costSharePercent (together 100) and isPrimary on one, or costAllocation by_sale_value. productionCost = labour, gas, packing for a batch. Variation ids come from products.list / fetch. A product that takes its stock from another one can't be an output." }),
  patch({ name: "recipes.update", module: "manufacturing", permission: ["manufacturing.recipe.update"], idKey: "recipeId", schema: actionMeta(saveRecipe)!.schema, hide: ["id", ...RECIPE_HIDDEN],
    description: "Change a recipe (recipes.list): its preparation instructions, printInstructions (its own kitchen slip switch), makeWhenSold (its own switch for taking ingredients out when sold), isActive, name, costs, or what goes in and comes out. outputs and ingredients replace the whole list, so send every row, not only the changed one.",
    load: recipeInput, save: (rid, full) => saveRecipe({ ...full, id: rid } as never) as Promise<ActionResult<unknown>>, ref: () => null }),
  {
    name: "productions.create", kind: "write", module: "manufacturing", permission: ["manufacturing.production.create"], raw: true, input: PRODUCTION as unknown as ZodType<Record<string, unknown>>,
    description: "Make a batch from a recipe (recipes.list): recipeId, locationId, batches (1 = the recipe once), docDate. status final takes the ingredients out and puts the product in stock now; draft saves it to finish in the app. made [{variationId, quantity, wasted}] gives what really came out when it differs from the recipe.",
    run: async (s, input) => {
      const i = PRODUCTION.parse(input), r = await getRecipe(i.recipeId, s);
      if (!r) return { error: "No such recipe. Find it with recipes.list." };
      const made = new Map((i.made ?? []).map((m) => [m.variationId, m]));
      const stray = [...made.keys()].find((v) => !r.outputs.some((o) => o.variationId === v));
      if (stray) return { error: `This recipe doesn't make item ${stray}. It makes: ${r.outputs.map((o) => `${o.productName} (${o.variationId})`).join(", ")}.` };
      const times = (q: string | number, extra: Decimal | number = 1) => new Decimal(q).mul(i.batches).mul(extra).toDecimalPlaces(4).toNumber();
      // the same figures the production form fills in from a recipe (ProductionForm fromRecipe)
      const res = await saveProduction({
        id: null, status: i.status, locationId: i.locationId, docDate: i.docDate ?? null, recipeId: i.recipeId, batchMultiplier: i.batches, notes: i.notes ?? null,
        ...((r.productionCostType ? { productionCostType: r.productionCostType, productionCost: Number(r.productionCost ?? 0) } : {}) as object),
        outputs: r.outputs.map((o) => ({ productId: o.productId, variationId: o.variationId, expectedQty: times(o.quantity), quantity: made.get(o.variationId)?.quantity ?? times(o.quantity), wastedQty: made.get(o.variationId)?.wasted ?? 0, costSharePercent: Number(o.costSharePercent), isPrimary: o.isPrimary })),
        ingredients: r.ingredients.map((g) => ({ productId: g.productId, variationId: g.variationId, quantity: times(g.quantity, new Decimal(g.wastePercent).div(100).plus(1)), wastePercent: 0, recipeGroupId: g.groupId })),
      } as never);
      return outcome(res as ActionResult<unknown>, null);
    },
  },

  // van sales
  write({ name: "trips.start", module: "lanes", fn: startTrip as Fn, ref: id("id", "trip"), description: "Start a round on a lane (laneId from lanes.list)." }),
  write({ name: "trips.mark_stop", module: "lanes", fn: markStop as Fn, hide: ["latitude", "longitude"], description: "Mark a stop of an open round (tripStopId from trips.read) as visited or skipped (with skipReason)." }),
  write({ name: "trips.end", module: "lanes", fn: endTrip as Fn, ref: (_d, i) => `trip:${i.tripId}`, description: "End a round (tripId), with a hand-over note. It can't be started again." }),

  // customers: points and feedback
  write({ name: "loyalty.adjust", module: "loyalty", fn: adjustLoyaltyAction as Fn, description: "Add or take off loyalty points by hand: contactId, direction add / deduct, points and a note saying why." }),
  write({ name: "feedback.follow_up", module: "feedback", fn: addFollowUp as Fn, description: "Write down a call back on a customer's feedback (id from feedback.list): kind call / note / reopen, note, nextAt for the next call, close true when it is settled. It sends nothing to the customer." }),

  // repairs
  write({ name: "repairs.create", module: "repair", fn: createJobsNoLock, metaOf: R.createJobsAction, hide: LOCK.map((k) => `devices.${k}`), ref: (d) => (Array.isArray(d.ids) && d.ids.length ? `repair:${d.ids[0]}` : null),
    description: "Book in repair jobs for a customer (contactId): one per device, up to 50 devices of the same customer in one call (they become one batch), with brand / model / IMEI, problems and an estimate if known. devices.charges [{chargeTypeId}] puts the shop's own repair charges on the bill at the price of this customer and model: give one for each problem that is an issue in repair_prices.list, and for the issues with every_job true. advance takes money now. Phone lock codes are never entered through an assistant — the shop types them in the app." }),
  write({ name: "repairs.update", module: "repair", fn: R.updateJobAction as Fn, hide: LOCK, ref: (_d, i) => `repair:${i.jobId}`,
    description: "Change a repair job: only the fields given change (estimate, problems, promised date, technician, customer …)." }),
  write({ name: "repairs.set_status", module: "repair", fn: R.changeStatusAction as Fn, ref: (_d, i) => `repair:${i.jobId}`,
    description: "Move a job to another status (to). Only the moves the shop's repair flow allows are accepted; delivering is repairs.deliver." }),
  write({ name: "repairs.assign", module: "repair", fn: R.assignTechnicianAction as Fn, ref: (_d, i) => `repair:${i.jobId}`, description: "Give a job to a technician (technicianId from options.list technicians; null = nobody)." }),
  write({ name: "repairs.transfer", module: "repair", fn: transferJobs, metaOf: R.transferJobsAction, ref: (d) => (d.mine && Array.isArray(d.moved) && d.moved.length ? `repair:${(d.moved[0] as { id: number }).id}` : null),
    description: "Send repair jobs to another branch: jobIds (the row ids from repairs.list, up to 200), toLocationId (from options.list transfer_branches) and an optional note. Each job keeps its number, customer, photos and advance; the technician is cleared if they don't work there. Closed jobs, refurbish jobs, jobs with a final bill or a serial-numbered part stay: the result lists them under skipped with the reason. Tell the user which stayed." }),
  write({ name: "repairs.add_part", module: "repair", fn: R.addLineAction as Fn, ref: (_d, i) => `repair:${i.jobId}`,
    description: "Add a part, labour or outside work to a job's bill (kind part|labour|outside). A part from stock (variationId) leaves stock at once." }),
  write({ name: "repairs.take_advance", module: "repair", fn: R.takeAdvanceAction as Fn, ref: (_d, i) => `repair:${i.jobId}`, description: "Take an advance on a job: payments [{paymentMethodId, amount}]." }),
  write({ name: "repairs.approve_estimate", module: "repair", fn: R.approveEstimateAction as Fn, ref: (_d, i) => `repair:${i.jobId}`, description: "Record that the customer approved a bill above the estimate." }),
  write({ name: "repairs.deliver", module: "repair", fn: R.deliverAction as Fn, ref: (_d, i) => `repair:${i.jobId}`,
    description: "Hand the device back and bill the job: the bill is finalised, the advance applied, payments taken (or left on credit), warranty starts." }),
  write({ name: "repairs.claim_warranty", module: "repair", fn: R.claimWarrantyAction as Fn, ref: (d, i) => `repair:${(d.newJob as { id: number } | null)?.id ?? i.jobId}`,
    description: "Record that a customer came back and claimed the warranty of a delivered repair job. fetch the job first: its claims list says when it was claimed before, and a job can be claimed any number of times. problem = what the customer says is wrong now; claimedOn = the day (today when left out; the warranty must have been running that day). Ask whether it was fixed on the spot (newJob false, workDone = what was done) or stays for repair (newJob true: a linked warranty job is made, workDone is not used). A claim can't be removed here, only in the app." }),

  write({ name: "repairs.change_line", module: "repair", fn: R.setLineAction as Fn, ref: (_d, i) => `repair:${i.jobId}`,
    description: "Change a line on a job's bill (lineId from fetch on the job): quantity, unitPrice, discount, warranty days." }),
  write({ name: "repairs.set_discount", module: "repair", fn: R.setJobDiscountAction as Fn, ref: (_d, i) => `repair:${i.jobId}`, description: "Set the discount on a whole job: discountType fixed or percentage (null removes it), discountValue." }),
  write({ name: "repairs.request_part", module: "repair", fn: R.requestPartAction as Fn, ref: (_d, i) => `repair:${i.jobId}`, description: "Ask for a part a job is waiting for; it shows on Parts to order: name, quantity, supplier, waitForIt (the job waits)." }),
  write({ name: "repairs.set_part_status", module: "repair", fn: R.setPartStatusAction as Fn, ref: (_d, i) => `repair:${i.jobId}`, description: "Move a requested part on (requestId from repairs.parts_to_order): ordered, arrived, not needed." }),
  write({ name: "repairs.start_timer", module: "repair", fn: R.startTimerAction as Fn, ref: (_d, i) => `repair:${i.jobId}`, description: "Start your own work timer on a job (stops the one running on another job)." }),
  write({ name: "repairs.stop_timer", module: "repair", fn: R.stopTimerAction as Fn, ref: (_d, i) => `repair:${i.jobId}`, description: "Stop your work timer on a job." }),
  write({ name: "repairs.batch_status", module: "repair", fn: R.batchStatusAction as Fn, ref: (_d, i) => `repair:${i.jobId}`, description: "Move every open job handed in together with this one (jobId) to a status (to)." }),
  write({ name: "repairs.batch_deliver", module: "repair", fn: R.deliverBatchAction as Fn, ref: (_d, i) => `repair:${i.jobId}`, description: "Deliver every ready job handed in together with this one (jobId) and bill them, with one payment. points (optional) = loyalty points the customer uses, spread over the bills." }),

  write({ name: "repair_prices.set", module: "repair", fn: setRepairPricesAction as Fn, current: repairPricesNow,
    description: "Change what repairs cost, by name: models [{brand, model, issue, group, price}] for one model's own price, defaults [{issue, group, price}] for the default charge every model without its own price uses. group = a price group's name, Normal when left out; prices include tax; price null = back to the default charge. Read repair_prices.list first and show the user a table with the price now and the new price for each. All of it is saved or none." }),
  write({ name: "repair_prices.set_issue", module: "repair", fn: setRepairIssueAction as Fn, permission: ["repair.charge_types.manage"],
    description: "Add a repair issue (Display change, Battery change…) with its default charge per price group, or change one: its name (new_name), the items it is used for (used_for), or whether every new job gets it (every_job). Only what you give changes. Look at repair_prices.list first: a name that is there already is changed, not added." }),

  // rentals
  write({ name: "rentals.create", module: "rental", fn: RT.createRental as Fn, ref: id("id", "rental"),
    description: "Book a rental (quote / draft): contactId, the fleet locationId (options.list rental_fleets), startAt / endAt, lines with productId and qty. Prices are worked out by the shop's rates — check with rentals.quote first." }),
  write({ name: "rentals.confirm", module: "rental", fn: RT.confirmRental as Fn, ref: id("id", "rental"), description: "Confirm a booked rental, naming the unit (serialId) for each tracked line." }),
  write({ name: "rentals.hand_over", module: "rental", fn: RT.handOverRental as Fn, ref: id("id", "rental"), description: "Hand the items to the customer, taking the deposit / advance if any." }),
  write({ name: "rentals.extend", module: "rental", fn: RT.extendRental as Fn, ref: id("id", "rental"), description: "Extend a rental to a new endAt. Check the cost first with rentals.extend_preview." }),
  write({ name: "rentals.take_back", module: "rental", fn: RT.takeBackRental as Fn, ref: id("id", "rental"),
    description: "Take items back: per booking the return time, condition and any damage charge. Late fees are added by the rules. Check first with rentals.take_back_preview." }),
  write({ name: "rentals.settle", module: "rental", fn: RT.settleRental as Fn, ref: id("id", "rental"), description: "Settle a returned rental: use or refund the deposit, take the balance, close it." }),

  write({ name: "rentals.take_money", module: "rental", fn: RT.collectRentalMoney as Fn, ref: (_d, i) => `rental:${i.id}`, description: "Take a deposit or an advance on a rental: id, kind deposit / advance, money {paymentMethodId, amount}." }),
  write({ name: "rentals.add_item", module: "rental", fn: RT.addRentalItem as Fn, ref: (_d, i) => `rental:${i.id}`, description: "Add an item to a rental: id, productId, qty, the unit (serialId) when it is tracked." }),
  write({ name: "rentals.add_addon", module: "rental", fn: RT.addRentalAddon as Fn, ref: (_d, i) => `rental:${i.id}`, description: "Add an add-on or an extra charge to a rental: id, addonId (or name + price), qty." }),
  write({ name: "rentals.bill_so_far", module: "rental", fn: RT.interimRentalBill as Fn, ref: (_d, i) => `rental:${i.id}`, description: "Bill a long rental up to a date (upTo) and let it carry on." }),

  // used phones
  // docs/26: the seller's ID proof (type, number, "verified") is never asked for or passed on by an assistant
  write({ name: "used_devices.buy", module: "used_devices", fn: U.buyDevice as Fn, hide: SELLER_ID, ref: id("serialId", "used_device"),
    description: "Buy a second-hand phone from a customer: locationId, imei, brand / model / storage / condition, the seller (contactId, or name + mobile), price, and pay now if paid. The seller's ID proof is never taken here: if the shop requires it, record the purchase in the app instead." }),
  patch({
    name: "used_devices.update", module: "used_devices", permission: ["used_devices.edit"], schema: actionMeta(U.updateDetails)!.schema, idKey: "serialId", hide: ["sellerId"], // sellerId = the seller's ID proof
    description: "Change a bought phone's details (model, storage, colour, battery, condition, grade, asking / minimum price, remarks).",
    load: deviceInput, save: (sid, full) => U.updateDetails({ ...full, serialId: sid } as never), ref: (sid) => `used_device:${sid}`,
  }),
  write({ name: "used_devices.pay_seller", module: "used_devices", fn: U.paySeller as Fn, ref: id("serialId", "used_device"), description: "Pay the seller (more of) the price of a bought phone." }),

  write({ name: "used_devices.set_listed", module: "used_devices", fn: U.setListed as Fn, ref: (_d, i) => `used_device:${i.serialId}`, description: "Put a bought phone on sale (listed true) or take it off (false)." }),
  write({ name: "used_devices.add_cost", module: "used_devices", fn: U.addRefurbishCost as Fn, ref: (_d, i) => `used_device:${i.serialId}`, description: "Add what fixing up a bought phone cost: serialId, amount, note; paidNow with paymentMethodId when it was paid to an outside repairer." }),

  write({ name: "attendance.clock", module: "hrm", fn: clock as Fn, description: "Clock the signed-in person in or out (dir in / out)." }),
  write({ name: "attendance.mark_day", module: "hrm", fn: markAttendanceDay as Fn, description: "Mark a day for staff: day, userIds (staff.list), status present / absent / half / clear." }),

  // staff & HR (docs/32 H4) — attendance (above), leave and reminders only; payroll, settlements and pay are never written by an assistant
  write({ name: "leave.book", module: "hrm", fn: AT.bookLeave as Fn, description: "Book leave for a staff member (userId, leaveTypeId, fromDay, toDay, halfDay, reason). approve: true books it approved; false leaves it waiting. Days off and holidays are skipped." }),
  write({ name: "leave.decide", module: "hrm", fn: AT.decideLeave as Fn, description: "Approve or reject a waiting leave request (id from leave.requests, decision, optional note)." }),
  write({ name: "leave.ask", module: "hrm", fn: askLeave as Fn, description: "Ask for leave for yourself (the signed-in person): leaveTypeId, fromDay, toDay, halfDay, reason. It waits for a manager." }),
  write({ name: "leave.take_back", module: "hrm", fn: cancelMyLeave as Fn, description: "Take back your own leave request while it is still waiting (id)." }),
  write({ name: "reminders.add", module: "hrm", fn: saveStaffReminder as Fn, hide: ["id"], description: "Add an HR reminder (userId optional — for one person, or the business), title, dueOn, remindDays before, repeatMonths, notes." }),
];

/** Read-only dry runs that belong with the writes: they price a change before it is made. */
export const PREVIEWS: CatalogEntry[] = [
  { ...write({ name: "rentals.quote", module: "rental", fn: RT.quoteRentalAction as Fn, description: "Price a rental before booking it (same input as rentals.create). Changes nothing." }), kind: "read" },
  { ...write({ name: "rentals.extend_preview", module: "rental", fn: RT.previewExtend as Fn, description: "What extending a rental would cost. Changes nothing." }), kind: "read" },
  { ...write({ name: "rentals.take_back_preview", module: "rental", fn: RT.previewTakeBack as Fn, description: "The charges taking items back would make (late fees, damage). Changes nothing." }), kind: "read" },
];

/** A plain-function action (createContact / createProduct parse and check inside) offered with its form schema. */
function entryOf(fn: Fn, name: string, o: { description: string; permission: string[]; schema: ZodType; ref: Ref }): CatalogEntry {
  return {
    name, kind: "write", description: o.description, permission: o.permission, input: o.schema as ZodType<Record<string, unknown>>, raw: true,
    run: async (_s, input) => { const r = await fn(input as never); return outcome(r, r.ok ? o.ref(r.data as Record<string, unknown>, input) : null); },
  };
}
