import "server-only";
import { and, asc, desc, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import { ulid } from "ulid";
import { publicToken } from "@/lib/db/tenant";
import { getControlDb, getDb, schema as s } from "@/lib/db/client";
import { businessCountry } from "@/lib/countries";
import { normalizePhone } from "@/lib/phone";
import { newToken, sha256Hex } from "@/lib/mcp/tokens";
import { nextContactCode } from "@/lib/services/contact-code";
import { ipOf, readBody, StoreApiError, type StoreCtx } from "./api";
import { sendOtpOnWhatsapp } from "./otp-sender";
import {
  checkAddress, checkEmail, checkName, CUSTOMER_TOKEN_PREFIX, looksLikeCustomerToken, maskPhone, MAX_ONLINE_ADDRESSES, newOtpCode, OTP,
  otpHashInput, phoneHashInput, SESSION, type AddressInput,
} from "./signin";
import { logEvent } from "@/lib/db/log";

/**
 * docs/27 §6 / §6a — customers of the shop front: a code on WhatsApp → signed in as one of the business's customers
 * (an existing one with that mobile, or a new one), then their profile and addresses.
 *
 * Nothing about a customer is shown before the code is checked: `/auth/otp` answers the same for every number.
 * Test keys never send WhatsApp (the code comes back in the answer) and never touch real customers: they sign in to
 * customers marked `ecom_test`, which a live sign-in never matches.
 */

const country = (ctx: StoreCtx) => businessCountry({ countryId: ctx.business.countryId });

function phoneOf(ctx: StoreCtx, v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw new StoreApiError(400, "PHONE_INVALID", "Send the mobile number as phone.", "phone");
  const n = normalizePhone(v, country(ctx), { required: true });
  if (!n.ok || !n.value) throw new StoreApiError(400, "PHONE_INVALID", n.ok ? "Enter a mobile number." : n.message, "phone");
  return n.value;
}

const fail = (p: { field: string; message: string }): never => { throw new StoreApiError(400, "BAD_FIELD", p.message, p.field); };

// ── POST /auth/otp ─────────────────────────────────────────────────────────────────────────────────────────────────

/** docs/27 §7b: a Guest-only store has no sign-in; numbers staff blocked can't sign in either. */
function signInAllowed(ctx: StoreCtx, phone: string) {
  if (ctx.settings.checkout === "guest") throw new StoreApiError(403, "SIGN_IN_OFF", "This store takes orders without signing in (Guest only): send the order with the guest's details instead.");
  if (ctx.settings.blockedPhones.includes(phone)) throw new StoreApiError(403, "CUSTOMER_BLOCKED", "This number can't sign in to the store. The customer should call the shop.");
}

export async function requestOtp(ctx: StoreCtx, req: Request) {
  const body = await readBody(req);
  const phone = phoneOf(ctx, body.phone);
  signInAllowed(ctx, phone);
  const ctl = await getControlDb();
  const ip = ipOf(req);
  const phoneHash = await sha256Hex(phoneHashInput(ctx.businessId, phone));
  const now = Date.now();
  const r = s.ecomOtpRequests;

  const recent = await ctl.select({ createdAt: r.createdAt, status: r.status, failedReason: r.failedReason }).from(r)
    // per mode: a test key (a developer, or anyone who reads it out of a staging site) can't hold up a real customer's codes
    .where(and(eq(r.businessId, ctx.businessId), eq(r.phoneHash, phoneHash), eq(r.mode, ctx.mode), gt(r.createdAt, new Date(now - OTP.notOnWhatsappMs))))
    .orderBy(desc(r.id)).limit(10);
  const last = recent[0];
  if (last && now - last.createdAt.getTime() < OTP.resendMs) {
    const wait = Math.ceil((OTP.resendMs - (now - last.createdAt.getTime())) / 1000);
    throw new StoreApiError(429, "OTP_TOO_SOON", `A code was just sent. Ask for a new one in ${wait} s.`);
  }
  if (ctx.mode === "live" && last?.status === "failed" && last.failedReason === "not_on_whatsapp") {
    throw new StoreApiError(422, "NOT_ON_WHATSAPP", "This number isn't on WhatsApp. The customer can order by phone instead.", "phone");
  }
  if (recent.filter((x) => now - x.createdAt.getTime() < OTP.phoneWindowMs).length >= OTP.perPhone) {
    throw new StoreApiError(429, "OTP_LIMIT", "Too many codes for this number — try again in 15 minutes.");
  }
  const [byIp] = await ctl.select({ n: sql<number>`count(*)::int` }).from(r).where(and(eq(r.ip, ip), gt(r.createdAt, new Date(now - 3_600_000))));
  if ((byIp?.n ?? 0) >= OTP.perIp) throw new StoreApiError(429, "OTP_LIMIT", "Too many codes from this connection — try again in an hour.");
  if (ctx.mode === "live") {
    const limit = dailyLimit(ctx);
    const [today] = await ctl.select({ n: sql<number>`count(*)::int` }).from(r).where(and(eq(r.businessId, ctx.businessId), eq(r.mode, "live"), gt(r.createdAt, new Date(now - 86_400_000))));
    if ((today?.n ?? 0) >= limit) throw new StoreApiError(429, "OTP_LIMIT", "The store can't send more sign-in codes today. Try again later or call the shop.");
  }

  const code = newOtpCode();
  const base = { businessId: ctx.businessId, keyId: ctx.key.id, mode: ctx.mode, phoneHash, codeHash: await sha256Hex(otpHashInput(phone, code)), ip, expiresAt: new Date(now + OTP.ttlMs) };
  const answer = { sentTo: maskPhone(phone, country(ctx).dialCode), channel: "whatsapp", codeLength: OTP.length, expiresIn: OTP.ttlMs / 1000, resendIn: OTP.resendMs / 1000 };

  if (ctx.mode === "test") {
    await ctl.insert(r).values({ ...base, status: "test" });
    return { ...answer, sent: false, testCode: code };
  }
  const [row] = await ctl.insert(r).values({ ...base, status: "sent" }).returning({ id: r.id });
  const sent = await sendOtpOnWhatsapp(phone, code);
  if (sent.ok) {
    if (sent.messageId) await ctl.update(r).set({ waMessageId: sent.messageId }).where(eq(r.id, row!.id));
    return { ...answer, sent: true };
  }
  await ctl.update(r).set({ status: "failed", failedReason: sent.reason }).where(eq(r.id, row!.id));
  if (sent.reason === "not_configured") throw new StoreApiError(503, "OTP_UNAVAILABLE", "Sign-in by WhatsApp isn't set up on this server yet. Use a test key meanwhile.");
  if (sent.reason === "not_on_whatsapp") throw new StoreApiError(422, "NOT_ON_WHATSAPP", "This number isn't on WhatsApp. The customer can order by phone instead.", "phone");
  console.error("[store-api] WhatsApp code not sent", { businessId: ctx.businessId, error: sent.error });
  throw new StoreApiError(502, "OTP_SEND_FAILED", "The code couldn't be sent just now. Try again in a minute.");
}

/** a platform knob, not on the settings screen: the stored value when an admin set one, else the default */
const dailyLimit = (ctx: StoreCtx): number => ctx.settings.otpDailyLimit ?? OTP.dailyDefault;

// ── POST /auth/verify ──────────────────────────────────────────────────────────────────────────────────────────────

export async function verifyOtp(ctx: StoreCtx, req: Request) {
  const body = await readBody(req);
  const phone = phoneOf(ctx, body.phone);
  signInAllowed(ctx, phone);
  const code = typeof body.code === "string" ? body.code.replace(/\s+/g, "") : typeof body.code === "number" ? String(body.code) : "";
  if (!new RegExp(`^\\d{${OTP.length}}$`).test(code)) throw new StoreApiError(400, "OTP_INVALID", `The code is ${OTP.length} digits.`, "code");
  const ctl = await getControlDb();
  const r = s.ecomOtpRequests;
  const phoneHash = await sha256Hex(phoneHashInput(ctx.businessId, phone));

  const [otp] = await ctl.select().from(r)
    .where(and(eq(r.businessId, ctx.businessId), eq(r.phoneHash, phoneHash), eq(r.mode, ctx.mode)))
    .orderBy(desc(r.id)).limit(1);
  if (!otp || otp.status === "used" || otp.expiresAt.getTime() <= Date.now()) throw new StoreApiError(400, "OTP_EXPIRED", "This code has expired. Ask for a new one.", "code");
  if (otp.status === "failed") throw new StoreApiError(422, otp.failedReason === "not_on_whatsapp" ? "NOT_ON_WHATSAPP" : "OTP_EXPIRED", otp.failedReason === "not_on_whatsapp" ? "This number isn't on WhatsApp. The customer can order by phone instead." : "The code couldn't be delivered. Ask for a new one.", "phone");
  if (otp.attempts >= OTP.maxAttempts) throw new StoreApiError(400, "OTP_EXPIRED", "Too many wrong tries. Ask for a new code.", "code");
  if ((await sha256Hex(otpHashInput(phone, code))) !== otp.codeHash) {
    // counted atomically, so tries sent at the same moment can't get past the limit
    const [n] = await ctl.update(r).set({ attempts: sql`${r.attempts} + 1` }).where(eq(r.id, otp.id)).returning({ attempts: r.attempts });
    const left = OTP.maxAttempts - (n?.attempts ?? OTP.maxAttempts);
    throw new StoreApiError(400, "OTP_INVALID", left > 0 ? `That code isn't right. ${left} ${left === 1 ? "try" : "tries"} left.` : "That code isn't right. Ask for a new one.", "code");
  }

  // the right code: find who this is before the code is spent, so "what's your name?" can be asked and answered with it
  const db = await getDb();
  const test = ctx.mode === "test";
  const found = await matchCustomer(db, ctx.businessId, phone, country(ctx).dialCode, test);
  if (found === "blocked") throw new StoreApiError(403, "CUSTOMER_BLOCKED", "This number can't sign in to the store. The customer should call the shop.");
  let name: string | null = null;
  if (!found) {
    const n = checkName(body.name);
    if (!n.ok) throw new StoreApiError(422, "NAME_REQUIRED", "A new customer: send their name with the same code.", "name");
    name = n.value;
  }

  const [spent] = await ctl.update(r).set({ status: "used", usedAt: new Date() })
    .where(and(eq(r.id, otp.id), ne(r.status, "used"), sql`${r.attempts} < ${OTP.maxAttempts}`)).returning({ id: r.id });
  if (!spent) throw new StoreApiError(400, "OTP_EXPIRED", "This code was already used. Ask for a new one.", "code");

  const token = newToken(CUSTOMER_TOKEN_PREFIX);
  const expiresAt = new Date(Date.now() + SESSION.days * 86_400_000);
  const out = await db.transaction(async (tx) => {
    // one sign-in per number at a time: two first sign-ins at once must not make two customers
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ecom-signin:${ctx.businessId}:${phone}`}))`);
    let contactId: number, isNew = false;
    const again = found ? found : await matchCustomer(tx, ctx.businessId, phone, country(ctx).dialCode, test);
    if (again && again !== "blocked") {
      contactId = again.id;
      await tx.update(s.contacts).set({ ecomLinkedAt: sql`coalesce(${s.contacts.ecomLinkedAt}, now())`, ecomLastLoginAt: new Date() }).where(eq(s.contacts.id, contactId));
    } else {
      if (again === "blocked") throw new StoreApiError(403, "CUSTOMER_BLOCKED", "This number can't sign in to the store. The customer should call the shop.");
      const [row] = await tx.insert(s.contacts).values({
        businessId: ctx.businessId, kind: "customer", entityType: "individual", firstName: name, displayName: name!, mobile: phone,
        code: await nextContactCode(tx, ctx.businessId, "customer"), publicToken: publicToken(ctx.businessId, ulid().toLowerCase()),
        ecomLinkedAt: new Date(), ecomLastLoginAt: new Date(), ecomTest: test,
      }).returning({ id: s.contacts.id });
      contactId = row!.id; isNew = true;
      await logEvent(tx, { businessId: ctx.businessId, userId: null, entity: "contact", entityId: contactId, action: "created_online", changes: { channel: ctx.key.channel, test } });
    }
    await tx.insert(s.ecomCustomerSessions).values({
      businessId: ctx.businessId, contactId, tokenHash: await sha256Hex(token), mode: ctx.mode, keyId: ctx.key.id, channel: ctx.key.channel,
      device: req.headers.get("user-agent")?.slice(0, 200) ?? null, ip: ipOf(req), expiresAt,
    });
    // only the newest few devices stay signed in
    await tx.execute(sql`update ecom_customer_sessions set revoked_at = now() where contact_id = ${contactId} and revoked_at is null and id not in (
      select id from ecom_customer_sessions where contact_id = ${contactId} and revoked_at is null order by id desc limit ${SESSION.maxPerCustomer})`);
    return { contactId, isNew };
  });
  return { token, expiresAt: expiresAt.toISOString(), isNew: out.isNew, customer: await meOf(ctx, out.contactId) };
}

type Db = Awaited<ReturnType<typeof getDb>>;
type Q = Pick<Db, "select">;

/**
 * The customer a number signs in as: active customers (or both) with that mobile, never the walk-in. Several (the
 * duplicate case): one already linked to the store first, then the one with the latest bill, then the newest — the
 * group stays on Settings › Conflicts › Possible duplicates for staff to merge. Only inactive ones: "blocked".
 */
export async function matchCustomer(db: Q, businessId: number, phone: string, dialCode: string, test: boolean): Promise<{ id: number } | "blocked" | null> {
  const c = s.contacts;
  const national = phone.startsWith(`+${dialCode}`) ? phone.slice(1 + dialCode.length) : null;
  const rows = await db.select({ id: c.id, active: c.isActive }).from(c)
    .where(and(
      eq(c.businessId, businessId), isNull(c.deletedAt), eq(c.isDefault, false), inArray(c.kind, ["customer", "both"]), eq(c.ecomTest, test),
      // numbers saved before 0037 may still be digits only (a home number)
      national ? sql`(${c.mobile} = ${phone} or ${c.mobile} = ${national})` : eq(c.mobile, phone),
    ))
    .orderBy(desc(c.isActive), sql`${c.ecomLinkedAt} is null`, sql`(select max(d.created_at) from documents d where d.contact_id = ${c.id}) desc nulls last`, desc(c.id))
    .limit(5);
  if (!rows.length) return null;
  return rows[0]!.active ? { id: rows[0]!.id } : "blocked";
}

// ── The signed-in customer ─────────────────────────────────────────────────────────────────────────────────────────

export type Customer = { contactId: number; sessionId: number };

/** `Authorization: Bearer bo_ct_…` → the customer; 401 when it's missing, unknown, signed out or expired. */
export async function requireCustomer(ctx: StoreCtx, req: Request): Promise<Customer> {
  const raw = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? "";
  if (!raw) throw new StoreApiError(401, "SIGN_IN_REQUIRED", "Sign the customer in first (POST /auth/otp, then /auth/verify) and send Authorization: Bearer <token>.");
  if (!looksLikeCustomerToken(raw)) throw new StoreApiError(401, "SESSION_INVALID", "This isn't a customer token. Sign in again.");
  const db = await getDb();
  const t = s.ecomCustomerSessions, c = s.contacts;
  const [row] = await db.select({ id: t.id, contactId: t.contactId, mode: t.mode, lastUsedAt: t.lastUsedAt, expiresAt: t.expiresAt, revokedAt: t.revokedAt, active: c.isActive, deletedAt: c.deletedAt })
    .from(t).innerJoin(c, eq(c.id, t.contactId))
    .where(and(eq(t.tokenHash, await sha256Hex(raw)), eq(t.businessId, ctx.businessId), eq(c.businessId, ctx.businessId))).limit(1);
  if (!row || row.revokedAt || row.expiresAt.getTime() <= Date.now() || row.deletedAt || !row.active) throw new StoreApiError(401, "SESSION_INVALID", "The customer is signed out. Sign in again.");
  if (row.mode !== ctx.mode) throw new StoreApiError(401, "SESSION_INVALID", `This customer signed in with a ${row.mode} key; use a ${row.mode} key or sign in again.`);
  if (Date.now() - row.lastUsedAt.getTime() > SESSION.touchMs) {
    await db.update(t).set({ lastUsedAt: new Date(), expiresAt: new Date(Date.now() + SESSION.days * 86_400_000) }).where(eq(t.id, row.id));
  }
  return { contactId: row.contactId, sessionId: row.id };
}

/** The signed-in customer when the call carries a token, else null (a guest). A bad or old token is still a 401. */
export async function optionalCustomer(ctx: StoreCtx, req: Request): Promise<Customer | null> {
  return req.headers.get("authorization") ? requireCustomer(ctx, req) : null;
}

export async function signOut(ctx: StoreCtx, req: Request) {
  const me = await requireCustomer(ctx, req);
  await (await getDb()).update(s.ecomCustomerSessions).set({ revokedAt: new Date() }).where(eq(s.ecomCustomerSessions.id, me.sessionId));
  return { signedOut: true };
}

/** What the shop front sees of its customer: never dues, credit, wallet or staff notes (docs/27 §6.4). */
async function meOf(ctx: StoreCtx, contactId: number) {
  const db = await getDb();
  const [c] = await db.select({ name: s.contacts.displayName, mobile: s.contacts.mobile, email: s.contacts.email, since: s.contacts.ecomLinkedAt }).from(s.contacts)
    .where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, ctx.businessId)));
  if (!c) throw new StoreApiError(401, "SESSION_INVALID", "The customer is signed out. Sign in again.");
  return { name: c.name, phone: c.mobile, email: c.email, onlineSince: c.since?.toISOString() ?? null };
}

export async function getMe(ctx: StoreCtx, req: Request) {
  return meOf(ctx, (await requireCustomer(ctx, req)).contactId);
}

export async function updateMe(ctx: StoreCtx, req: Request) {
  const me = await requireCustomer(ctx, req);
  const body = await readBody(req);
  const set: Partial<typeof s.contacts.$inferInsert> = {};
  if ("name" in body) {
    const n = checkName(body.name);
    if (!n.ok) fail(n.problem);
    else Object.assign(set, { firstName: n.value, lastName: null, displayName: n.value });
  }
  if ("email" in body) {
    const e = checkEmail(body.email);
    if (!e.ok) fail(e.problem);
    else set.email = e.value;
  }
  const db = await getDb();
  if (Object.keys(set).length) {
    // a business customer keeps the name the shop gave it; the person's own name changes only on a personal record
    const [cur] = await db.select({ entityType: s.contacts.entityType }).from(s.contacts).where(eq(s.contacts.id, me.contactId));
    if (cur?.entityType === "business" && "displayName" in set) throw new StoreApiError(409, "NAME_LOCKED", "This customer is a business; the shop keeps its name. Ask the shop to change it.", "name");
    await db.transaction(async (tx) => {
      await tx.update(s.contacts).set({ ...set, updatedAt: new Date() }).where(and(eq(s.contacts.id, me.contactId), eq(s.contacts.businessId, ctx.businessId)));
      await logEvent(tx, { businessId: ctx.businessId, userId: null, entity: "contact", entityId: me.contactId, action: "updated_online", changes: { fields: Object.keys(set).filter((k) => k !== "lastName" && k !== "firstName") } });
    });
  }
  return meOf(ctx, me.contactId);
}

// ── /me/addresses ──────────────────────────────────────────────────────────────────────────────────────────────────

type AddrRow = typeof s.contactAddresses.$inferSelect;
const addrOut = (defaultId: number | null) => (a: AddrRow) => ({
  id: a.id, label: a.label, line1: a.line1, line2: a.line2, landmark: a.landmark, city: a.city, state: a.state, zipCode: a.zipCode,
  latitude: a.latitude == null ? null : Number(a.latitude), longitude: a.longitude == null ? null : Number(a.longitude),
  isDefault: a.id === defaultId,
  /** saved by the shop: read-only here (the shop's customer form keeps it) */
  fromShop: a.source !== "online",
});

/**
 * docs/27 §7b — the shop's own default address stays the default (chosen first at checkout); only when the shop has
 * none is the customer's own default used. Listed default first, then the shop's others, then the customer's.
 */
function defaultOf(rows: AddrRow[]): number | null {
  const shop = rows.filter((a) => a.source !== "online");
  const own = rows.filter((a) => a.source === "online");
  return (shop.find((a) => a.isDefaultShipping) ?? shop.find((a) => a.isDefaultBilling) ?? own.find((a) => a.isDefaultShipping) ?? null)?.id ?? null;
}

async function addressesOf(contactId: number) {
  const a = s.contactAddresses;
  const rows = await (await getDb()).select().from(a).where(eq(a.contactId, contactId)).orderBy(asc(sql`case when ${a.source} = 'online' then 1 else 0 end`), desc(a.isDefaultShipping), asc(a.id));
  const def = defaultOf(rows);
  return [...rows.filter((r) => r.id === def), ...rows.filter((r) => r.id !== def)].map(addrOut(def));
}

/** One address as the list shows it (whether it is the default depends on the others). */
async function oneAddress(contactId: number, id: number) {
  const row = (await addressesOf(contactId)).find((a) => a.id === id);
  if (!row) throw new StoreApiError(404, "NOT_FOUND", "No such address.");
  return row;
}

export async function listAddresses(ctx: StoreCtx, req: Request) {
  const me = await requireCustomer(ctx, req);
  return { items: await addressesOf(me.contactId) };
}

function addressId(v: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new StoreApiError(404, "NOT_FOUND", "No such address.");
  return n;
}

async function ownAddress(contactId: number, id: number): Promise<AddrRow> {
  const a = s.contactAddresses;
  const [row] = await (await getDb()).select().from(a).where(and(eq(a.id, id), eq(a.contactId, contactId)));
  if (!row) throw new StoreApiError(404, "NOT_FOUND", "No such address.");
  if (row.source !== "online") throw new StoreApiError(409, "ADDRESS_LOCKED", "The shop saved this address; it can't be changed here. Add a new one instead.");
  return row;
}

const toRow = (v: Partial<AddressInput>) => {
  const { isDefault, ...rest } = v;
  return { ...rest, ...(isDefault === undefined ? {} : { isDefaultShipping: isDefault }) };
};

export async function addAddress(ctx: StoreCtx, req: Request) {
  const me = await requireCustomer(ctx, req);
  const v = checkAddress(await readBody(req));
  if (!v.ok) return fail(v.problem);
  const a = s.contactAddresses;
  const row = await (await getDb()).transaction(async (tx) => {
    await tx.execute(sql`select id from contacts where id = ${me.contactId} for update`); // one change to a customer's addresses at a time
    const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(a).where(and(eq(a.contactId, me.contactId), eq(a.source, "online")));
    if ((n?.n ?? 0) >= MAX_ONLINE_ADDRESSES) throw new StoreApiError(409, "ADDRESS_LIMIT", `A customer can save ${MAX_ONLINE_ADDRESSES} addresses. Remove one first.`);
    const first = (n?.n ?? 0) === 0;
    const isDefault = v.value.isDefault || first;
    if (isDefault) await tx.update(a).set({ isDefaultShipping: false }).where(and(eq(a.contactId, me.contactId), eq(a.source, "online")));
    const [r] = await tx.insert(a).values({ ...toRow({ ...v.value, isDefault }), contactId: me.contactId, label: v.value.label ?? "Home", source: "online", isDefaultBilling: false }).returning();
    return r!;
  });
  return oneAddress(me.contactId, row.id);
}

export async function updateAddress(ctx: StoreCtx, req: Request, idParam: string) {
  const me = await requireCustomer(ctx, req);
  const id = addressId(idParam);
  await ownAddress(me.contactId, id);
  const v = checkAddress(await readBody(req), true);
  if (!v.ok) return fail(v.problem);
  const a = s.contactAddresses;
  const row = await (await getDb()).transaction(async (tx) => {
    await tx.execute(sql`select id from contacts where id = ${me.contactId} for update`);
    if (v.value.isDefault === true) await tx.update(a).set({ isDefaultShipping: false }).where(and(eq(a.contactId, me.contactId), eq(a.source, "online"), ne(a.id, id)));
    const patch = toRow(v.value);
    const [r] = Object.keys(patch).length
      ? await tx.update(a).set(patch).where(and(eq(a.id, id), eq(a.contactId, me.contactId))).returning()
      : await tx.select().from(a).where(eq(a.id, id));
    return r!;
  });
  return oneAddress(me.contactId, row.id);
}

export async function deleteAddress(ctx: StoreCtx, req: Request, idParam: string) {
  const me = await requireCustomer(ctx, req);
  const id = addressId(idParam);
  const was = await ownAddress(me.contactId, id);
  const a = s.contactAddresses;
  await (await getDb()).transaction(async (tx) => {
    await tx.execute(sql`select id from contacts where id = ${me.contactId} for update`);
    await tx.delete(a).where(and(eq(a.id, id), eq(a.contactId, me.contactId)));
    // the default went: the newest one left takes over
    if (was.isDefaultShipping) await tx.execute(sql`update contact_addresses set is_default_shipping = true where id = (
      select id from contact_addresses where contact_id = ${me.contactId} and source = 'online' order by id desc limit 1)`);
  });
  return { deleted: true };
}
