import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import { getDb, schema as s } from "@/lib/db/client";
import { PUBLIC_TOKEN_RE, publicToken } from "@/lib/db/tenant";
import { businessCountry } from "@/lib/countries";
import { normalizePhone } from "@/lib/phone";
import { sha256Hex } from "@/lib/mcp/tokens";
import { notifyLocation } from "@/lib/live";
import { autoAcceptOnline } from "@/lib/services/order-flow";
import type { Session } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { nextContactCode } from "@/lib/services/contact-code";
import { chargesTaxedFor, computeLine, computeTotals, findByClientKey, insertDocument, taxContextFor } from "@/lib/services/documents";
import type { Tx } from "@/lib/services/stock";
import { ipOf, readBody, StoreApiError, type StoreCtx } from "./api";
import { freeStock, stockSource, storeLocationId } from "./availability";
import { visible } from "./catalog";
import { matchCustomer, optionalCustomer, requireCustomer } from "./customers";
import { orderBillOut } from "./account";
import { orderPaymentOut, startOrderPayment, storePayAccount, type PayOptions } from "./pay";
import { refundOrderOnlineTx, runRefund } from "@/lib/services/online-pay";
import { checkAddress, checkEmail, checkName } from "./signin";
import { localNow, offerPrice, type Offer } from "./rules";
import {
  checkoutRefusal, customerMayCancel, customerStatus, CUSTOMER_STATUS_TEXT, deliveryChargeFor, ORDER, parseCart, shortOfMinimum,
  type CartItem, type OrderType,
} from "./order-rules";
import { logEvent } from "@/lib/db/log";

/**
 * docs/27 §7 / §7b — the Store API's cart and orders (E4): the server prices the cart (never the shop front), and an
 * order becomes a draft sales order (`source = 'web'`, "New" on the board) for staff to accept, or accepted by itself (Settings › Accepting orders). Signed in, the
 * order is the customer's. As a guest (no code), the order goes on the customer with that number when there is one —
 * quietly: nothing about them is read back, and nothing the guest typed changes their record or saved addresses.
 */

type Db = Awaited<ReturnType<typeof getDb>>;
const country = (ctx: StoreCtx) => businessCountry({ countryId: ctx.business.countryId });
const money = (v: Decimal.Value, dp: number) => new Decimal(v).toFixed(dp);
const fail = (p: { field: string; message: string }): never => { throw new StoreApiError(400, "BAD_FIELD", p.message, p.field); };

function orderTypeOf(ctx: StoreCtx, v: unknown): OrderType {
  const t = v ?? (ctx.settings.delivery.enabled ? "delivery" : "pickup");
  if (t !== "delivery" && t !== "pickup") throw new StoreApiError(400, "BAD_FIELD", "orderType is delivery or pickup", "orderType");
  if (t === "delivery" && !ctx.settings.delivery.enabled) throw new StoreApiError(422, "ORDER_TYPE_OFF", "This store doesn't deliver — choose pickup.", "orderType");
  if (t === "pickup" && !ctx.settings.pickup.enabled) throw new StoreApiError(422, "ORDER_TYPE_OFF", "This store doesn't take pickup orders — choose delivery.", "orderType");
  return t;
}

// ── Pricing ────────────────────────────────────────────────────────────────────────────────────────────────────────

type PriceRow = {
  variation_id: number; variation_name: string; price: string; product_id: number; name: string; title: string | null; tax_category_id: number | null;
  unit_id: number | null; unit: string | null; sold_by_weight: boolean; requires_processing: boolean; offer_kind: Offer["offerKind"]; offer_value: string | null;
  offer_from: string | null; offer_to: string | null; max_qty: string | null; in_stock: boolean; shown: boolean | null;
};

export type PricedLine = {
  variationId: number; productId: number; title: string; variation: string | null; unit: string | null; quantity: string;
  price: string; unitPrice: string; offer: boolean; taxCategoryId: number | null; unitId: number | null; kitchen: boolean; problem: string | null;
};

/** Each cart line at today's online price (the offer when one is live), with what stops it being ordered. */
async function priceLines(db: Tx, ctx: StoreCtx, loc: number | null, items: CartItem[]): Promise<PricedLine[]> {
  const ids = items.map((i) => i.variationId);
  const rows = await (db as Db).execute<PriceRow>(sql`
    select v.id as variation_id, v.name as variation_name, v.sell_price_inc::text as price, p.id as product_id, p.name, l.title, p.tax_category_id,
           p.unit_id, u.short_name as unit, p.sold_by_weight, p.requires_processing,
           l.offer_kind, l.offer_value::text, l.offer_from::text, l.offer_to::text, l.max_qty::text,
           (l.always_available or not p.manage_stock or ${freeStock(loc, stockSource, sql`p.stock_from_variation_id`)} > 0) as in_stock,
           (${visible(ctx.businessId)}) and v.is_active and v.deleted_at is null as shown
    from variations v join products p on p.id = v.product_id
    left join ecom_product_listings l on l.product_id = p.id and l.business_id = ${ctx.businessId}
    left join units u on u.id = p.unit_id
    where v.business_id = ${ctx.businessId} and v.id in ${sql`(${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`}`);
  const byId = new Map(rows.map((r) => [Number(r.variation_id), r]));
  const today = localNow(ctx.business.timeZone).date;
  const dp = ctx.business.currencyPrecision;
  return items.map((it) => {
    const r = byId.get(it.variationId);
    if (!r || !r.shown) {
      return { variationId: it.variationId, productId: r ? Number(r.product_id) : 0, title: r ? (r.title || r.name) : "", variation: null, unit: null, quantity: it.quantity,
        price: money(0, dp), unitPrice: money(0, dp), offer: false, taxCategoryId: null, unitId: null, kitchen: false, problem: "This item isn't sold online any more" };
    }
    const offer = offerPrice(r.price, { offerKind: r.offer_kind, offerValue: r.offer_value, offerFrom: r.offer_from, offerTo: r.offer_to }, today, dp);
    const q = new Decimal(it.quantity);
    let problem: string | null = null;
    if (!r.in_stock) problem = "Out of stock";
    else if (!r.sold_by_weight && !q.isInteger()) problem = "Whole numbers only for this item";
    else if (r.max_qty && q.gt(r.max_qty)) problem = `At most ${new Decimal(r.max_qty).toString()}${r.unit ? ` ${r.unit}` : ""} in one order`;
    return {
      variationId: it.variationId, productId: Number(r.product_id), title: r.title || r.name, variation: r.variation_name === "DEFAULT" ? null : r.variation_name,
      unit: r.unit, quantity: q.toString(), price: money(r.price, dp), unitPrice: offer ?? money(r.price, dp), offer: offer !== null,
      taxCategoryId: r.tax_category_id == null ? null : Number(r.tax_category_id), unitId: r.unit_id == null ? null : Number(r.unit_id),
      kitchen: !!r.requires_processing, problem,
    };
  });
}

const roundToWhole = (settings: Record<string, unknown> | null | undefined) => ((settings ?? {}) as { pos?: { round_to_whole?: unknown } }).pos?.round_to_whole === true;

/** The cart priced exactly as the order will be: same lines, tax engine, delivery charge and round-off. */
async function priceCart(db: Tx, ctx: StoreCtx, loc: number, items: CartItem[], type: OrderType, contactId: number | null, bizSettings: Record<string, unknown> | null) {
  const lines = await priceLines(db, ctx, loc, items);
  const taxCtx = await taxContextFor(db, ctx.businessId, loc, contactId, localNow(ctx.business.timeZone).date);
  const computed = [];
  let n = 1;
  for (const l of lines) {
    if (l.problem) continue;
    const c = await computeLine(db, taxCtx, { variationId: l.variationId, quantity: l.quantity, unitPrice: l.unitPrice, priceMode: "inclusive", taxCategoryId: l.taxCategoryId, unitId: l.unitId }, n++);
    computed.push({ ...c, isKitchenItem: l.kitchen });
  }
  const subtotal = computed.reduce((a, c) => a.plus(c.lineTotal), new Decimal(0));
  const delivery = deliveryChargeFor(type, ctx.settings.delivery, subtotal);
  const totals = computeTotals(computed, { shippingCharges: delivery.toString(), roundToWhole: roundToWhole(bizSettings), chargesTaxed: chargesTaxedFor({ countryId: ctx.business.countryId, settings: bizSettings }) });
  return { lines, computed, subtotal, delivery, totals, short: shortOfMinimum(type, ctx.settings.delivery, subtotal) };
}

async function storeLocation(ctx: StoreCtx): Promise<number> {
  const loc = await storeLocationId(ctx.businessId, ctx.settings.locationId);
  if (!loc) throw new StoreApiError(503, "STORE_UNAVAILABLE", "This store has no shop to take orders yet.");
  return loc;
}

async function businessSettings(db: Tx, bid: number) {
  const [b] = await (db as Db).select().from(s.businesses).where(eq(s.businesses.id, bid));
  if (!b) throw new StoreApiError(403, "STORE_UNAVAILABLE", "This store is not available.");
  return b;
}

// ── POST /cart/quote ───────────────────────────────────────────────────────────────────────────────────────────────

export async function quoteCart(ctx: StoreCtx, req: Request) {
  const body = await readBody(req);
  const cart = parseCart(body.items);
  if (!cart.ok) return fail(cart.problem);
  const type = orderTypeOf(ctx, body.orderType);
  const db = await getDb();
  const loc = await storeLocation(ctx);
  const b = await businessSettings(db, ctx.businessId);
  const q = await priceCart(db, ctx, loc, cart.items, type, null, b.settings as Record<string, unknown>);
  const dp = ctx.business.currencyPrecision;
  const reasons: string[] = [];
  if (q.lines.some((l) => l.problem)) reasons.push("Some items can't be ordered — change or remove them");
  if (q.short) reasons.push(`Add ${money(q.short, dp)} more for delivery (minimum order ${money(ctx.settings.delivery.minOrder, dp)})`);
  if (!q.computed.length) reasons.push("The cart is empty");
  return {
    orderType: type,
    items: q.lines.map(lineOut(dp)),
    subtotal: money(q.subtotal, dp),
    deliveryCharge: money(q.delivery, dp),
    roundOff: money(q.totals.roundOff, dp),
    total: money(q.totals.grandTotal, dp),
    minOrder: type === "delivery" && ctx.settings.delivery.minOrder ? money(ctx.settings.delivery.minOrder, dp) : null,
    freeDeliveryAbove: type === "delivery" && ctx.settings.delivery.freeAbove ? money(ctx.settings.delivery.freeAbove, dp) : null,
    canOrder: reasons.length === 0,
    reasons,
  };
}

const lineOut = (dp: number) => (l: PricedLine) => ({
  variationId: l.variationId, productId: l.productId, title: l.title, variation: l.variation, unit: l.unit, quantity: l.quantity,
  price: l.price, unitPrice: l.unitPrice, offer: l.offer, lineTotal: l.problem ? money(0, dp) : money(new Decimal(l.unitPrice).mul(l.quantity), dp), problem: l.problem,
});

// ── POST /orders ───────────────────────────────────────────────────────────────────────────────────────────────────

type Address = NonNullable<typeof s.documents.$inferInsert.deliveryAddress>;

function phoneOf(ctx: StoreCtx, v: unknown, field: string): string {
  if (typeof v !== "string" || !v.trim()) throw new StoreApiError(400, "PHONE_INVALID", "Send the customer's mobile number.", field);
  const n = normalizePhone(v, country(ctx), { required: true });
  if (!n.ok || !n.value) throw new StoreApiError(400, "PHONE_INVALID", n.ok ? "Enter a mobile number." : n.message, field);
  return n.value;
}

const REFUSED = () => new StoreApiError(403, "ORDER_REFUSED", "We can't take this order online — please call the shop.");

/** The guest's own details, as typed. Nothing here is looked up. */
function guestOf(ctx: StoreCtx, body: Record<string, unknown>, type: OrderType) {
  const g = (body.guest && typeof body.guest === "object" && !Array.isArray(body.guest) ? body.guest : null) as Record<string, unknown> | null;
  if (!g) throw new StoreApiError(401, "SIGN_IN_REQUIRED", "Send the guest's details as guest { phone, name, address }, or sign the customer in and send Authorization: Bearer <token>.");
  const phone = phoneOf(ctx, g.phone, "guest.phone");
  const name = checkName(g.name);
  if (!name.ok) fail({ field: "guest.name", message: name.problem.message });
  const email = checkEmail(g.email);
  if (!email.ok) fail({ field: "guest.email", message: email.problem.message });
  let address: Address | null = null;
  if (type === "delivery") {
    const a = g.address && typeof g.address === "object" && !Array.isArray(g.address) ? (g.address as Record<string, unknown>) : null;
    if (!a) throw new StoreApiError(400, "BAD_FIELD", "Send the delivery address as guest.address", "guest.address");
    const v = checkAddress(a);
    if (!v.ok) return fail({ field: `guest.address.${v.problem.field}`, message: v.problem.message });
    if (ctx.settings.guestPin && (v.value.latitude == null || v.value.longitude == null)) {
      throw new StoreApiError(400, "PIN_REQUIRED", "Put the pin on the map where we should deliver.", "guest.address.latitude");
    }
    address = snapshot(v.value, phone, name.ok ? name.value : "");
  }
  return { phone, name: name.ok ? name.value : "", email: email.ok ? email.value : null, address };
}

const snapshot = (a: { label?: string | null; line1?: string | null; line2?: string | null; landmark?: string | null; city?: string | null; zipCode?: string | null; latitude?: string | null; longitude?: string | null }, phone: string, contactName: string): Address => ({
  ...(a.line1 ? { line1: a.line1 } : {}), ...(a.line2 ? { line2: a.line2 } : {}), ...(a.landmark ? { landmark: a.landmark } : {}),
  ...(a.city ? { city: a.city } : {}), ...(a.zipCode ? { pincode: a.zipCode } : {}),
  ...(a.latitude != null && a.longitude != null ? { lat: Number(a.latitude), lng: Number(a.longitude) } : {}),
  phone, contactName,
});

function noteOf(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (typeof v !== "string") throw new StoreApiError(400, "BAD_FIELD", "note must be text", "note");
  const t = v.replace(/\r\n?/g, "\n").trim();
  if (t.length > ORDER.maxNote) throw new StoreApiError(400, "BAD_FIELD", `The note is ${ORDER.maxNote} characters at most`, "note");
  return t || null;
}

/** The staff user online orders are recorded under (`created_by` must be someone): the business's first active user. */
export async function onlineActor(tx: Tx, bid: number): Promise<number> {
  const [u] = await (tx as Db).select({ id: s.users.id }).from(s.users).where(and(eq(s.users.businessId, bid), eq(s.users.isActive, true))).orderBy(asc(s.users.id)).limit(1);
  if (!u) throw new StoreApiError(503, "STORE_UNAVAILABLE", "This store can't take orders yet.");
  return u.id;
}

/** Guest limits: per number an hour, per connection a day, the whole store a day — test and live counted apart. */
async function guestLimits(db: Db, ctx: StoreCtx, phone: string, ipHash: string) {
  const test = ctx.mode === "test";
  const [r] = await db.execute<{ phone: number; ip: number; store: number }>(sql`
    select count(*) filter (where meta->'online'->>'phone' = ${phone} and created_at > now() - interval '1 hour')::int as phone,
           count(*) filter (where meta->'online'->>'ip' = ${ipHash})::int as ip,
           count(*)::int as store
    from documents where business_id = ${ctx.businessId} and type = 'sales_order' and source = 'web' and created_at > now() - interval '1 day'
      and meta->'online'->>'guest' = 'true' and coalesce(meta->'online'->>'channel', '') <> 'qr' and coalesce((meta->'online'->>'test')::boolean, false) = ${test}`);
  if ((r?.phone ?? 0) >= ORDER.guestPerPhoneHour) throw new StoreApiError(429, "ORDER_LIMIT", "Several orders were just placed with this number. Try again in an hour, or call the shop.");
  if ((r?.ip ?? 0) >= ORDER.guestPerIpDay) throw new StoreApiError(429, "ORDER_LIMIT", "Too many orders from this connection today. Call the shop to order.");
  if ((r?.store ?? 0) >= ctx.settings.guestDailyLimit) throw new StoreApiError(429, "ORDER_LIMIT", "The store can't take more orders without a sign-in code today. Sign in with the WhatsApp code, or call the shop.");
}

export async function placeOrder(ctx: StoreCtx, req: Request) {
  const body = await readBody(req);
  const me = await optionalCustomer(ctx, req);
  const refusal = checkoutRefusal(ctx.settings.checkout, !!me);
  if (refusal) throw new StoreApiError(403, refusal.code, refusal.message);
  const cart = parseCart(body.items);
  if (!cart.ok) return fail(cart.problem);
  const type = orderTypeOf(ctx, body.orderType);
  const payment = await paymentOf(ctx, type, body.payment);
  const note = noteOf(body.note);
  const idem = req.headers.get("idempotency-key")?.trim() ?? "";
  if (idem && !ORDER.idempotencyKey.test(idem)) throw new StoreApiError(400, "BAD_PARAMETER", "Idempotency-Key is 8–64 letters, digits, - or _.", "Idempotency-Key");
  const clientKey = idem ? `web:${ctx.key.id}:${idem}` : null;
  const db = await getDb();
  const test = ctx.mode === "test";
  const ipHash = (await sha256Hex(`ip:${ctx.businessId}:${ipOf(req)}`)).slice(0, 24);

  // who it is for, and where it goes
  let guest: ReturnType<typeof guestOf> | null = null;
  let address: Address | null = null;
  let phone: string;
  if (me) {
    const [c] = await db.select({ mobile: s.contacts.mobile, name: s.contacts.displayName }).from(s.contacts).where(eq(s.contacts.id, me.contactId));
    phone = c?.mobile ?? "";
    if (type === "delivery") {
      const id = Number(body.addressId);
      if (!Number.isInteger(id) || id < 1) throw new StoreApiError(400, "BAD_FIELD", "Pick the delivery address: send addressId (one of GET /me/addresses).", "addressId");
      const [a] = await db.select().from(s.contactAddresses).where(and(eq(s.contactAddresses.id, id), eq(s.contactAddresses.contactId, me.contactId)));
      if (!a) throw new StoreApiError(404, "NOT_FOUND", "No such address.", "addressId");
      address = snapshot(a, phone, c?.name ?? "");
    }
  } else {
    guest = guestOf(ctx, body, type);
    phone = guest.phone;
    address = guest.address;
  }
  if (phone && ctx.settings.blockedPhones.includes(phone)) throw REFUSED();
  const loc = await storeLocation(ctx);

  const out = await db.transaction(async (tx) => {
    const dup = await findByClientKey(tx, ctx.businessId, "sales_order", clientKey);
    if (dup) return { id: dup.id, publicId: dup.publicId, again: true };
    if (guest) await guestLimits(tx as unknown as Db, ctx, guest.phone, ipHash);

    let contactId: number;
    if (me) contactId = me.contactId;
    else {
      // one guest order per number at a time: two at once must not make two customers
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ecom-signin:${ctx.businessId}:${guest!.phone}`}))`);
      const found = await matchCustomer(tx, ctx.businessId, guest!.phone, country(ctx).dialCode, test);
      if (found === "blocked") throw REFUSED();
      if (found) contactId = found.id;
      else {
        // a new customer from what the guest typed; not "linked" to the store until they verify a code
        const [row] = await tx.insert(s.contacts).values({
          businessId: ctx.businessId, kind: "customer", entityType: "individual", firstName: guest!.name, displayName: guest!.name, mobile: guest!.phone,
          email: guest!.email, code: await nextContactCode(tx, ctx.businessId, "customer"), publicToken: publicToken(ctx.businessId, ulid().toLowerCase()), ecomTest: test,
        }).returning({ id: s.contacts.id });
        contactId = row!.id;
        await logEvent(tx, { businessId: ctx.businessId, userId: null, entity: "contact", entityId: contactId, action: "created_online", changes: { channel: ctx.key.channel, test, guest: true } });
      }
    }

    const b = await businessSettings(tx, ctx.businessId);
    const q = await priceCart(tx, ctx, loc, cart.items, type, contactId, b.settings as Record<string, unknown>);
    const bad = q.lines.findIndex((l) => l.problem);
    if (bad >= 0) throw new StoreApiError(409, "CART_CHANGED", `${q.lines[bad]!.title || "An item"}: ${q.lines[bad]!.problem}. Check the cart (POST /cart/quote) and try again.`, `items.${bad}`);
    if (q.short) throw new StoreApiError(422, "MIN_ORDER", `The minimum order for delivery is ${money(ctx.settings.delivery.minOrder, ctx.business.currencyPrecision)}. Add a little more.`, "items");

    const actor = { user: { id: await onlineActor(tx, ctx.businessId) }, business: b, permissions: new Set(["location.access_all"]), denied: new Set<string>(), locationIds: [] } as unknown as Session;
    const online = {
      guest: !me, phone, ...(guest ? { name: guest.name, email: guest.email } : {}), channel: ctx.key.channel, keyId: ctx.key.id, test, ip: ipHash, payment,
      ...(payment === "online" ? { paymentStatus: "pending" } : {}),
    };
    try {
      const d = await insertDocument(tx, actor, {
        type: "sales_order", status: "draft", docType: "sales_order",
        header: {
          locationId: loc, contactId, orderType: type === "delivery" ? "delivery" : "takeaway", docDate: new Date(), notes: note, source: "web",
          deliveryAddress: address, isKitchenOrder: q.computed.some((l) => l.isKitchenItem),
          meta: { ...(clientKey ? { clientKey } : {}), online },
        },
        lines: q.computed, totals: q.totals,
      });
      await logEvent(tx, { businessId: ctx.businessId, userId: null, entity: "sales_order", entityId: d.id, action: "placed_online", changes: { channel: ctx.key.channel, guest: !me, test } });
      const [row] = await tx.select({ publicId: s.documents.publicId }).from(s.documents).where(eq(s.documents.id, d.id));
      return { id: d.id, publicId: row!.publicId, again: false };
    } catch (e) {
      if (e instanceof AppError) throw new StoreApiError(422, "ORDER_FAILED", e.message);
      throw e;
    }
  });
  if (!out.again) { await autoAcceptOnline(ctx.businessId, out.id); await notifyLocation(loc); }
  // paying online: the Razorpay order for the server's total; when Razorpay can't be reached the order stands and
  // the customer can Try again (POST /orders/{id}/pay) or pay in person
  let pay: PayOptions | null = null, payError: string | null = null;
  if (payment === "online") {
    try { pay = await startOrderPayment(ctx, out.id); } catch (e) { if (e instanceof StoreApiError && e.code !== "ALREADY_PAID") payError = e.message; else if (!(e instanceof StoreApiError)) throw e; }
  }
  return { ...(await orderOut(ctx, out.id, false)), pay, payError };
}

/**
 * How the order is paid: `payment` "online" (the shop's Razorpay, when connected for this key's mode and on at
 * checkout) or "in_person" (cash on delivery / pay at pickup). Not sent: in person when the store takes it, else online.
 */
async function paymentOf(ctx: StoreCtx, type: OrderType, want: unknown): Promise<"cod" | "pay_at_pickup" | "online"> {
  if (want != null && want !== "online" && want !== "in_person") throw new StoreApiError(400, "BAD_FIELD", "payment is online or in_person", "payment");
  const acc = await storePayAccount(ctx);
  const online = !!acc && acc.onCheckout;
  const inPerson = acc?.onlineOnly && online ? null : type === "delivery" ? (ctx.settings.payments.cod ? "cod" as const : null) : (ctx.settings.payments.payAtPickup ? "pay_at_pickup" as const : null);
  if (want === "online") {
    if (!online) throw new StoreApiError(422, "PAYMENT_UNAVAILABLE", "This store doesn't take payment online.", "payment");
    return "online";
  }
  if (inPerson) return inPerson;
  if (want == null && online) return "online";
  throw new StoreApiError(422, "PAYMENT_UNAVAILABLE", online ? "This store takes payment online only." : type === "delivery" ? "This store doesn't take cash on delivery." : "This store doesn't take payment at pickup.", want === "in_person" ? "payment" : "orderType");
}

// ── Reading an order back ──────────────────────────────────────────────────────────────────────────────────────────

type Meta = { online?: { guest?: boolean; test?: boolean; payment?: string; paymentStatus?: string; cancelledBy?: "customer" } };

/** `owner` = the signed-in customer who placed it: only they see the address and the bill it became (docs/27 §7c). */
async function orderOut(ctx: StoreCtx, id: number, owner: boolean) {
  const db = await getDb();
  const [d] = await db.select().from(s.documents).where(and(eq(s.documents.id, id), eq(s.documents.businessId, ctx.businessId)));
  if (!d) throw new StoreApiError(404, "NOT_FOUND", "No such order.");
  const withAddress = owner;
  const [bill] = owner && d.parentId ? await db.execute<{ public_id: string; doc_no: string | null; grand_total: string; paid_total: string }>(sql`
    select public_id, doc_no, grand_total::text, paid_total::text from documents
    where id = ${d.parentId} and business_id = ${ctx.businessId} and type = 'sale' and status = 'final'`) : [];
  const lines = await db.execute<{ title: string; variation: string; unit: string | null; quantity: string; unit_price: string; line_total: string }>(sql`
    select coalesce(l.title, p.name) as title, v.name as variation, u.short_name as unit, dl.quantity::text, dl.unit_price_inc::text as unit_price, dl.line_total::text
    from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id
    left join ecom_product_listings l on l.product_id = p.id and l.business_id = ${ctx.businessId} left join units u on u.id = p.unit_id
    where dl.document_id = ${id} order by dl.line_no`);
  const dp = ctx.business.currencyPrecision;
  const st = customerStatus(d.status, d.deliveryStatus);
  const meta = (d.meta ?? {}) as Meta;
  const items = lines.map((l) => ({ title: l.title, variation: l.variation === "DEFAULT" ? null : l.variation, unit: l.unit, quantity: new Decimal(l.quantity).toString(), unitPrice: money(l.unit_price, dp), lineTotal: money(l.line_total, dp) }));
  const items$ = items.reduce((a, l) => a.plus(l.lineTotal), new Decimal(0));
  const a = d.deliveryAddress;
  return {
    id: d.publicId,
    number: d.docNo,
    status: st,
    // never the staff's own reason: it is written for the shop, not the customer
    statusText: st === "cancelled" ? (meta.online?.cancelledBy === "customer" ? "Cancelled by you" : "Cancelled by the shop") : CUSTOMER_STATUS_TEXT[st],
    placedAt: d.createdAt.toISOString(),
    orderType: d.orderType === "delivery" ? "delivery" : "pickup",
    payment: meta.online?.payment ?? null,
    // docs/27 §7d: paying online — pending / paid / failed / refunded, what was paid, and whether Try again is open
    ...(await orderPaymentOut(ctx, d)),
    items,
    subtotal: money(items$, dp),
    deliveryCharge: money(d.shippingCharges, dp),
    total: money(d.grandTotal, dp),
    note: d.notes,
    canCancel: customerMayCancel(d.status),
    guest: meta.online?.guest === true,
    bill: orderBillOut(ctx, bill),
    address: withAddress && a ? { line1: a.line1 ?? null, line2: a.line2 ?? null, landmark: a.landmark ?? null, city: a.city ?? null, zipCode: a.pincode ?? null, latitude: a.lat ?? null, longitude: a.lng ?? null } : null,
  };
}

/** An online order of this store and mode, by its id (the unguessable link token). */
async function findOrder(ctx: StoreCtx, publicId: string) {
  if (!PUBLIC_TOKEN_RE.test(publicId)) throw new StoreApiError(404, "NOT_FOUND", "No such order.");
  const db = await getDb();
  const [d] = await db.select({ id: s.documents.id, contactId: s.documents.contactId, meta: s.documents.meta }).from(s.documents)
    .where(and(eq(s.documents.publicId, publicId), eq(s.documents.businessId, ctx.businessId), eq(s.documents.type, "sales_order"), eq(s.documents.source, "web")));
  const meta = (d?.meta ?? {}) as Meta;
  if (!d || (meta.online?.test === true) !== (ctx.mode === "test")) throw new StoreApiError(404, "NOT_FOUND", "No such order.");
  return { id: d.id, contactId: d.contactId, guest: meta.online?.guest === true };
}

/**
 * GET /orders/{id} — anyone with the order's id (the link shown after ordering) sees its status, items and total; the
 * address only when the signed-in customer who placed it asks.
 */
export async function getOrder(ctx: StoreCtx, req: Request, publicId: string) {
  const o = await findOrder(ctx, publicId);
  const me = await optionalCustomer(ctx, req);
  return orderOut(ctx, o.id, !!me && me.contactId === o.contactId && !o.guest);
}

/** GET /orders — the signed-in customer's own orders (placed signed in; guest orders on the same number aren't theirs to see). */
export async function listOrders(ctx: StoreCtx, req: Request) {
  const me = await requireCustomer(ctx, req);
  const page = Math.max(1, Math.min(1000, Number(ctx.url.searchParams.get("page")) || 1));
  const size = 20;
  const db = await getDb();
  const rows = await db.execute<{ public_id: string; doc_no: string | null; status: string; delivery_status: string | null; created_at: Date; grand_total: string; order_type: string | null; items: number; b_public_id: string | null; b_doc_no: string | null; b_total: string | null; b_paid: string | null; cancelled_by: string | null }>(sql`
    select d.public_id, d.doc_no, d.status, d.delivery_status, d.created_at, d.grand_total::text, d.order_type,
           (select count(*)::int from document_lines dl where dl.document_id = d.id) as items,
           i.public_id as b_public_id, i.doc_no as b_doc_no, i.grand_total::text as b_total, i.paid_total::text as b_paid,
           d.meta->'online'->>'cancelledBy' as cancelled_by
    from documents d left join documents i on i.id = d.parent_id and i.type = 'sale' and i.status = 'final' where d.business_id = ${ctx.businessId} and d.contact_id = ${me.contactId} and d.type = 'sales_order' and d.source = 'web'
      and coalesce(d.meta->'online'->>'guest', 'false') <> 'true' and coalesce((d.meta->'online'->>'test')::boolean, false) = ${ctx.mode === "test"}
    order by d.id desc limit ${size + 1} offset ${(page - 1) * size}`);
  const dp = ctx.business.currencyPrecision;
  return {
    items: rows.slice(0, size).map((r) => {
      const st = customerStatus(r.status, r.delivery_status);
      const bill = r.b_public_id ? orderBillOut(ctx, { public_id: r.b_public_id, doc_no: r.b_doc_no, grand_total: r.b_total ?? "0", paid_total: r.b_paid ?? "0" }) : null;
      const statusText = st === "cancelled" ? (r.cancelled_by === "customer" ? "Cancelled by you" : "Cancelled by the shop") : CUSTOMER_STATUS_TEXT[st];
      return { id: r.public_id, number: r.doc_no, status: st, statusText, placedAt: new Date(r.created_at).toISOString(), total: money(r.grand_total, dp), orderType: r.order_type === "delivery" ? "delivery" : "pickup", itemCount: Number(r.items), bill };
    }),
    page, hasMore: rows.length > size,
  };
}

/** POST /orders/{id}/cancel — before the shop confirms it, the customer (or whoever holds the link) may cancel. */
export async function cancelOrder(ctx: StoreCtx, req: Request, publicId: string) {
  const o = await findOrder(ctx, publicId);
  const body = req.headers.get("content-type") ? await readBody(req) : {};
  const why = typeof body.reason === "string" ? body.reason.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  const db = await getDb();
  const madeRefunds: Array<{ refundPaymentId: number }> = [];
  const loc = await db.transaction(async (tx) => {
    const [d] = await tx.select().from(s.documents).where(eq(s.documents.id, o.id)).for("update");
    if (!d) throw new StoreApiError(404, "NOT_FOUND", "No such order.");
    if (d.status === "cancelled") return null;
    if (!customerMayCancel(d.status)) throw new StoreApiError(409, "TOO_LATE", "The shop has already confirmed this order. Call the shop to change or cancel it.");
    const reason = why ? `Cancelled by the customer: ${why}` : "Cancelled by the customer";
    // paid online: the money goes back through Razorpay (the refund row now, Razorpay right after)
    const refunds = await refundOrderOnlineTx(tx, ctx.businessId, await onlineActor(tx, ctx.businessId), o.id, reason);
    madeRefunds.push(...refunds);
    const meta = (d.meta ?? {}) as Record<string, unknown> & Meta;
    await tx.update(s.documents).set({ status: "cancelled", cancelledAt: new Date(), cancelledReason: reason, meta: { ...meta, online: { ...meta.online, cancelledBy: "customer" } }, updatedAt: new Date() }).where(eq(s.documents.id, o.id));
    await logEvent(tx, { businessId: ctx.businessId, userId: null, entity: "sales_order", entityId: o.id, action: "cancelled_online", changes: { reason } });
    return d.locationId;
  });
  if (loc) await notifyLocation(loc);
  await askRazorpay(ctx, o.id, madeRefunds);
  return orderOut(ctx, o.id, false);
}

/** Ask Razorpay for refunds just recorded; a blip is left to the razorpay_refund job. */
async function askRazorpay(ctx: StoreCtx, documentId: number, made: Array<{ refundPaymentId: number }>) {
  if (!made.length) return;
  const db = await getDb();
  const ops = await db.select({ id: s.ecomOnlinePayments.id, refunds: s.ecomOnlinePayments.refunds }).from(s.ecomOnlinePayments).where(and(eq(s.ecomOnlinePayments.businessId, ctx.businessId), eq(s.ecomOnlinePayments.documentId, documentId)));
  for (const m of made) {
    const op = ops.find((x) => x.refunds.some((r) => r.paymentId === m.refundPaymentId));
    if (op) { try { await runRefund(ctx.businessId, op.id, m.refundPaymentId); } catch { /* the job retries */ } }
  }
}

/** POST /orders/{id}/pay — Try again: a Razorpay order for what is still unpaid on an online order. */
export async function payOrder(ctx: StoreCtx, req: Request, publicId: string) {
  const o = await findOrder(ctx, publicId);
  return { pay: await startOrderPayment(ctx, o.id) };
}

/**
 * POST /orders/{id}/pay-in-person — the customer gives up paying online and pays on delivery / at pickup instead
 * (when the store takes that). Only while nothing is paid online.
 */
export async function payInPerson(ctx: StoreCtx, req: Request, publicId: string) {
  const o = await findOrder(ctx, publicId);
  const db = await getDb();
  await db.transaction(async (tx) => {
    const [d] = await tx.select().from(s.documents).where(eq(s.documents.id, o.id)).for("update");
    if (!d || !["draft", "confirmed", "ready"].includes(d.status)) throw new StoreApiError(409, "NOT_PAYABLE", "This order can't be changed now.");
    const meta = (d.meta ?? {}) as Record<string, unknown> & Meta;
    if (meta.online?.payment !== "online") return;
    const [paid] = await tx.select({ id: s.ecomOnlinePayments.id }).from(s.ecomOnlinePayments).where(and(eq(s.ecomOnlinePayments.documentId, d.id), eq(s.ecomOnlinePayments.status, "paid"))).limit(1);
    if (paid) throw new StoreApiError(409, "ALREADY_PAID", "This order is already paid online.");
    const acc = await storePayAccount(ctx);
    const type = d.orderType === "delivery" ? "delivery" : "pickup";
    const inPerson = acc?.onlineOnly && acc.onCheckout ? null : type === "delivery" ? (ctx.settings.payments.cod ? "cod" : null) : (ctx.settings.payments.payAtPickup ? "pay_at_pickup" : null);
    if (!inPerson) throw new StoreApiError(422, "PAYMENT_UNAVAILABLE", "This store takes payment online only.");
    const { paymentStatus: _p, ...rest } = meta.online;
    void _p;
    await tx.update(s.documents).set({ meta: { ...meta, online: { ...rest, payment: inPerson } }, updatedAt: new Date() }).where(eq(s.documents.id, d.id));
    await logEvent(tx, { businessId: ctx.businessId, userId: null, entity: "sales_order", entityId: d.id, action: "pay_in_person_online", changes: { payment: inPerson } });
  });
  return orderOut(ctx, o.id, false);
}
