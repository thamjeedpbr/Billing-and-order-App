import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import { getDb, schema as s } from "@/lib/db/client";
import { linkBusiness, publicToken } from "@/lib/db/tenant";
import { logEvent } from "@/lib/db/log";
import { businessCountry } from "@/lib/countries";
import { normalizePhone } from "@/lib/phone";
import { allow } from "@/lib/rate-limit";
import { guestStage, type PastOrder } from "@/lib/qr-menu/order";
import { signInSchema, type Me } from "@/lib/qr-menu/me";
import { matchCustomer } from "@/lib/store/customers";
import { storeSettings } from "@/lib/store/rules";
import { nextContactCode } from "./contact-code";
import { open, placeOf } from "./qr-menu-public";
import type { Tx } from "./stock";

/** docs/41 §6a — a guest who signs in on the menu with a name and a phone number, and the orders they placed from this browser. */

/** The customer with this number, or a new one from what the guest typed; null = blocked. An existing one is never changed. */
export async function customerFor(tx: Tx, bid: number, phone: string, name: string, dialCode: string): Promise<number | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ecom-signin:${bid}:${phone}`}))`); // the online store's lock too: one customer per number
  const found = await matchCustomer(tx, bid, phone, dialCode, false);
  if (found === "blocked") return null;
  if (found) return found.id;
  const [c] = await tx.insert(s.contacts).values({
    businessId: bid, kind: "customer", entityType: "individual", firstName: name || "Guest", displayName: name || "Guest", mobile: phone,
    code: await nextContactCode(tx, bid, "customer"), publicToken: publicToken(await linkBusiness(tx, bid), ulid().toLowerCase()),
  }).returning({ id: s.contacts.id });
  await logEvent(tx, { businessId: bid, userId: null, entity: "contact", entityId: c!.id, action: "created_online", changes: { channel: "qr", guest: true } });
  return c!.id;
}

export type SignedIn = { ok: true; me: Me } | { ok: false; message: string; field?: "name" | "phone" };
const no = (message: string, field?: "name" | "phone"): SignedIn => ({ ok: false, message, ...(field ? { field } : {}) });

/** Finds or makes the customer at once, so the shop has them before the first order. */
export async function guestSignIn(token: string, body: unknown): Promise<SignedIn> {
  const input = signInSchema.safeParse(body);
  if (!input.success) { const i = input.error.issues[0], f = i?.path[0]; return f === "name" || f === "phone" ? no(i!.message, f) : no("Check your name and phone number, then try again."); }
  const v = input.data;
  const r = await open(token, async (bid): Promise<SignedIn> => {
    const p = await placeOf(bid, token);
    if (!p || p === "off" || !p.settings.order.on || p.settings.order.phone === "off") return no("The shop doesn't offer signing in now.");
    const db = await getDb();
    const [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, bid));
    const country = businessCountry(b!), ph = normalizePhone(v.phone, country, { required: true, label: "Phone number" });
    if (!ph.ok || !ph.value) return no(ph.ok ? "Enter your phone number." : ph.message, "phone");
    const phone = ph.value, refused = no("This number can't be used here. Please ask the staff.", "phone");
    if (storeSettings(p.all).blockedPhones.includes(phone)) return refused;
    // each new number makes a customer: a script must not fill the shop's list
    if (!allow(`qr-signin:${bid}`, 600, 60 * 60_000)) return no("Too many at once. Wait a few minutes, or order without signing in.");
    const id = await db.transaction((tx) => customerFor(tx, bid, phone, v.name, country.dialCode));
    return id ? { ok: true, me: { ...v, phone } } : refused;
  });
  return !r || r === "off" ? no("The menu isn't available right now. Please ask the staff.") : r;
}

const PAST = 50;
/** What this customer ordered from this browser, newest first. Both must fit: a number alone opens nothing. */
export async function guestHistory(token: string, me: Me | null): Promise<PastOrder[] | null> {
  if (!me) return null;
  const r = await open(token, async (bid): Promise<PastOrder[] | null> => {
    const p = await placeOf(bid, token);
    if (!p || p === "off") return null;
    const db = await getDb(), d = s.documents;
    const [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, bid));
    const customer = await matchCustomer(db, bid, me.phone, businessCountry(b!).dialCode, false);
    if (!customer || customer === "blocked") return [];
    const rows = await db.select({
      id: d.publicId, number: d.docNo, placedAt: d.createdAt, total: d.grandTotal, status: d.status, kitchenStatus: d.kitchenStatus, deliveryStatus: d.deliveryStatus,
      owes: sql<boolean>`coalesce(${d.meta}->'online'->>'payment' = 'online' and ${d.meta}->'online'->>'paymentStatus' is distinct from 'paid', false)`,
      items: sql<Array<{ name: string; variation: string; qty: string }> | null>`(select json_agg(json_build_object('name', coalesce(nullif(m.title, ''), p.name), 'variation', v.name, 'qty', dl.quantity::text) order by dl.line_no)
        from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id left join qr_menu_items m on m.product_id = p.id and m.business_id = ${bid} where dl.document_id = documents.id)`,
    }).from(d).where(and(eq(d.businessId, bid), eq(d.contactId, customer.id), eq(d.type, "sales_order"), eq(d.source, "web"), sql`${d.meta}->'online'->>'channel' = 'qr'`, sql`${d.meta}->'online'->>'deviceId' = ${me.device}`))
      .orderBy(desc(d.id)).limit(PAST);
    return rows.map((o) => ({
      id: o.id, number: o.number, placedAt: o.placedAt.toISOString(), total: o.total, stage: o.status === "draft" && o.owes ? "paying" : guestStage(o),
      items: (o.items ?? []).map((l) => `${new Decimal(l.qty).toString()} × ${l.variation === "DEFAULT" ? l.name : `${l.name} - ${l.variation}`}`).join(", "),
    }));
  });
  return r === "off" ? null : r;
}
