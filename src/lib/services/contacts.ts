"use server";
import { revalidatePath } from "next/cache";
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { balanceSql, overdueDays, type Side } from "./contact-insights";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, ForbiddenError, requirePermission, requireSession, UnauthenticatedError, type Session, assertServerSession } from "@/lib/auth/session";
import type { Tx } from "./stock";
import { contactSchema, type ContactInput } from "@/lib/validation/contacts";
import { saveAddresses } from "./contact-addresses";
import type { ActionResult } from "@/lib/validation/common";
import { ulid } from "ulid";
import { linkBusiness, publicToken } from "@/lib/db/tenant";
import { businessCountry } from "@/lib/countries";
import { normalizePhone } from "@/lib/phone";
import { nextContactCode } from "./contact-code";
import { logEvent } from "@/lib/db/log";
import { assertOpeningOpen, signedOpening } from "./period-lock";
import { taxWords } from "@/lib/tax-system";
import { uaeGstType, uaeTaxProblem } from "@/lib/uae/scope";

export type ContactRow = typeof s.contacts.$inferSelect;

function displayName(c: Pick<ContactInput, "entityType" | "businessName" | "prefix" | "firstName" | "lastName">) {
  const person = [c.prefix, c.firstName, c.lastName].filter(Boolean).join(" ").trim();
  return (c.entityType === "business" ? c.businessName || person : person || c.businessName || "") || "Unnamed";
}

/** Runs on the caller's transaction: a query on another connection would wait for ever on a one-session database (docs/24 §3.3b). */
const nextCode = (db: Tx, businessId: number, kind: string) => nextContactCode(db, businessId, kind);

/**
 * Mobile + alternate number checked against the business's country and stored the one way (docs/06 §Phone numbers):
 * always with its country code (+E.164). Throws a field error the form shows.
 */
function withPhones(input: ContactInput, business: Session["business"]): ContactInput {
  const home = businessCountry(business);
  const m = normalizePhone(input.mobile, home, { required: true });
  if (!m.ok) throw new AppError(m.message, "mobile");
  const a = normalizePhone(input.alternateNumber, home, { label: "Alternate number" });
  if (!a.ok) throw new AppError(a.message, "alternateNumber");
  return withUaeTax({ ...input, mobile: m.value!, alternateNumber: a.value }, business);
}

/** UAE (docs/37 §1.4): a TRN is 15 digits starting 100; a VAT-registered business must give it. A TRN makes it registered. */
function withUaeTax(input: ContactInput, business: Session["business"]): ContactInput {
  if (!taxWords(business).uae) return input;
  const p = uaeTaxProblem(input);
  if (p) throw new AppError(p.message, p.field);
  return { ...input, taxNumber: input.taxNumber ? input.taxNumber.replace(/\s|-/g, "") : input.taxNumber, gstType: uaeGstType(input) as ContactInput["gstType"] };
}

/** The digits a duplicate is matched on: the normalised number (old free-text values still match by their ending). */
function mobileKey(raw: string, business: Session["business"]): string {
  const n = normalizePhone(raw, businessCountry(business));
  return (n.ok && n.value ? n.value : String(raw ?? "")).replace(/\D/g, "");
}

const openingOf = (c: { openingBalance: string | number; openingBalanceType: string }) => signedOpening(c.openingBalance, c.openingBalanceType === "payable");

function permFor(kind: string, op: "create" | "update") { return kind === "supplier" ? `contact.supplier.${op}` : `contact.customer.${op}`; }

/** The permission follows the kind being created: supplier staff need only the supplier key, "both" needs both. */
const createContactAs = (permission: string) => action({
  schema: contactSchema, permission,
  run: async (raw, session) => {
    if (raw.kind === "both" && !can(session, "contact.supplier.create")) throw new AppError("You need permission: contact.supplier.create");
    const input = withPriceGroup(session, withPhones(raw, session.business), null);
    const db = await getDb();
    const bid = session.business!.id;
    await assertGroups(db, bid, input);
    const id = await db.transaction(async (tx) => {
      await assertOpeningOpen(tx, bid, signedOpening(0), openingOf(input));
      const [row] = await tx.insert(s.contacts).values({
        ...toRow(input), businessId: bid, code: input.code || (await nextCode(tx, bid, input.kind)), displayName: displayName(input), publicToken: publicToken(await linkBusiness(tx, bid), ulid().toLowerCase()), createdBy: session.user.id,
      }).returning({ id: s.contacts.id });
      await saveAddresses(tx, row!.id, input);
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "contact", entityId: row!.id, action: "created" });
      return row!.id;
    });
    revalidatePath("/contacts");
    return { id };
  },
});
export async function createContact(raw: unknown): Promise<ActionResult<{ id: number }>> {
  const kind = (raw as { kind?: unknown } | null)?.kind;
  return createContactAs(kind === "supplier" ? "contact.supplier.create" : "contact.customer.create")(raw);
}
/**
 * The price group decides what the customer pays, so it has its own permission. Without it the saved one stays (a form
 * that doesn't show the field sends none) and another one is refused.
 */
const SET_PRICE_GROUP = "contact.customer.set_price_group";
function withPriceGroup<T extends ContactInput>(session: Session, input: T, saved: number | null): T {
  if (can(session, SET_PRICE_GROUP) || input.priceGroupId === saved) return input;
  if (input.priceGroupId != null) throw new AppError(`You need permission: ${SET_PRICE_GROUP}`, "priceGroupId");
  return { ...input, priceGroupId: saved };
}
/** Group ids come from the client: they must be this business's. */
async function assertGroups(db: Tx, bid: number, input: ContactInput) {
  if (input.customerGroupId && !(await db.select({ id: s.customerGroups.id }).from(s.customerGroups).where(and(eq(s.customerGroups.id, input.customerGroupId), eq(s.customerGroups.businessId, bid))))[0]) throw new AppError("Unknown customer group", "customerGroupId");
  if (input.priceGroupId && !(await db.select({ id: s.priceGroups.id }).from(s.priceGroups).where(and(eq(s.priceGroups.id, input.priceGroupId), eq(s.priceGroups.businessId, bid))))[0]) throw new AppError("Unknown price group", "priceGroupId");
}


export async function updateContact(id: number, raw: unknown): Promise<ActionResult<{ id: number }>> {
  const parsed = contactSchema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const i of parsed.error.issues) (fieldErrors[i.path.join(".")] ??= []).push(i.message);
    return { ok: false, error: { code: "VALIDATION", message: "Please check the highlighted fields.", fieldErrors } };
  }
  try {
    const session = await requireSession();
    const typed = withPhones(parsed.data, session.business);
    const db = await getDb(); const bid = session.business!.id;
    // The permission follows what the contact IS (stored kind), and what it is being turned into — never just the posted kind.
    const cur = await db.query.contacts.findFirst({ where: and(eq(s.contacts.id, id), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt)) });
    if (!cur) return { ok: false, error: { code: "CONFLICT", message: "Contact not found" } };
    for (const k of new Set([cur.kind, typed.kind])) for (const key of k === "both" ? ["contact.customer.update", "contact.supplier.update"] : [permFor(k, "update")]) if (!can(session, key)) return { ok: false, error: { code: "FORBIDDEN", message: `You need permission: ${key}` } };
    const input = withPriceGroup(session, typed, cur.priceGroupId);
    await assertGroups(db, bid, input);
    await db.transaction(async (tx) => {
      const [was] = await tx.select({ openingBalance: s.contacts.openingBalance, openingBalanceType: s.contacts.openingBalanceType }).from(s.contacts).where(and(eq(s.contacts.id, id), eq(s.contacts.businessId, bid))).for("update");
      await assertOpeningOpen(tx, bid, openingOf(was!), openingOf(input));
      await tx.update(s.contacts).set({ ...toRow(input), displayName: displayName(input), updatedAt: new Date() }).where(and(eq(s.contacts.id, id), eq(s.contacts.businessId, bid)));
      await saveAddresses(tx, id, input); // only after the business-scoped lookup above: addresses carry no business_id of their own
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "contact", entityId: id, action: "updated" });
    });
    revalidatePath("/contacts"); revalidatePath(`/contacts/${id}`);
    return { ok: true, data: { id } };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, error: e.field ? { code: "VALIDATION", message: e.message, fieldErrors: { [e.field]: [e.message] } } : { code: "CONFLICT", message: e.message } };
    if (e instanceof UnauthenticatedError) return { ok: false, error: { code: "UNAUTHENTICATED", message: "Please sign in." } };
    console.error(e);
    return { ok: false, error: { code: "INTERNAL", message: "Something went wrong. Try again." } };
  }
}

function toRow(i: ContactInput) {
  return {
    kind: i.kind, entityType: i.entityType, businessName: i.businessName, prefix: i.prefix, firstName: i.firstName, lastName: i.lastName,
    email: i.email, mobile: i.mobile, alternateNumber: i.alternateNumber, landline: i.landline, taxNumber: i.taxNumber?.toUpperCase() ?? null, gstType: i.gstType,
    dob: i.dob, customerGroupId: i.customerGroupId, priceGroupId: i.priceGroupId, payTermNumber: i.payTermNumber, payTermUnit: i.payTermUnit,
    creditLimit: i.creditLimit == null ? null : String(i.creditLimit), openingBalance: String(i.openingBalance), openingBalanceType: i.openingBalanceType, openingDate: i.openingDate,
    whatsappOptOut: i.whatsappOptOut, notes: i.notes,
    // only when the form sent them (Saudi businesses): others keep what is saved
    ...(i.buyerIdScheme !== undefined ? { buyerIdScheme: i.buyerIdScheme, buyerId: i.buyerIdScheme ? i.buyerId ?? null : null } : {}),
    ...(i.buyerIdAuthority !== undefined ? { buyerIdAuthority: i.buyerIdScheme ? i.buyerIdAuthority : null } : {}),
    ...(i.einvExcluded !== undefined ? { einvExcluded: i.einvExcluded } : {}),
  };
}

export async function setContactActive(id: number, active: boolean) {
  const session = await requireSession();
  const db = await getDb();
  const cur = await db.query.contacts.findFirst({ where: and(eq(s.contacts.id, id), eq(s.contacts.businessId, session.business!.id)) });
  if (!cur) return;
  // suppliers have no separate "deactivate" key — updating them is the right
  if (!can(session, cur.kind === "supplier" ? "contact.supplier.update" : "contact.customer.deactivate")) throw new ForbiddenError(cur.kind === "supplier" ? "contact.supplier.update" : "contact.customer.deactivate");
  await db.update(s.contacts).set({ isActive: active, updatedAt: new Date() }).where(and(eq(s.contacts.id, id), eq(s.contacts.businessId, session.business!.id)));
  revalidatePath("/contacts");
}

export async function contactFormAction(id: number | null, _prev: ActionResult<{ id: number }> | null, fd: FormData) {
  const o: Record<string, unknown> = {}; const billing: Record<string, unknown> = {}; const shipping: Record<string, unknown> = {};
  for (const [k, v] of fd.entries()) {
    if (k.startsWith("billing.")) billing[k.slice(8)] = v; else if (k.startsWith("shipping.")) shipping[k.slice(9)] = v; else o[k] = v;
  }
  o.billing = billing; o.shipping = shipping;
  return id ? updateContact(id, o) : createContact(o);
}

// ---------- queries (not actions) ----------
export type ContactListQuery = { kind?: "customer" | "supplier"; search?: string; page?: number; pageSize?: number; status?: "active" | "inactive" | "all"; sort?: string; groupId?: number | null; due?: "any" | "due" | "overdue" | "credit" | "none" };
export async function listContacts(session: Session, q: ContactListQuery & { noCount?: boolean }) {
  assertServerSession(session);
  const db = await getDb();
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 25;
  const side: Side = q.kind === "supplier" ? "supplier" : "customer";
  const b = balanceSql(side);
  const conds = [eq(s.contacts.businessId, session.business!.id), isNull(s.contacts.deletedAt)];
  if (q.kind) conds.push(or(eq(s.contacts.kind, q.kind), eq(s.contacts.kind, "both"))!);
  if (q.status && q.status !== "all") conds.push(eq(s.contacts.isActive, q.status === "active"));
  if (q.groupId) conds.push(eq(s.contacts.customerGroupId, q.groupId));
  if (q.search) conds.push(or(ilike(s.contacts.displayName, `%${q.search}%`), ilike(s.contacts.mobile, `%${q.search}%`), ilike(s.contacts.code, `%${q.search}%`), ilike(s.contacts.taxNumber, `%${q.search}%`))!);
  // balance filters (modules/contacts.md "has-due"): computed the same way as the statement
  if (q.due === "due") conds.push(sql`${b.balance} > 0.005`);
  if (q.due === "credit") conds.push(sql`${b.balance} < -0.005`);
  if (q.due === "none") conds.push(sql`abs(${b.balance}) <= 0.005`);
  if (q.due === "overdue") conds.push(sql`${b.balance} > 0.005 and ${b.oldestOpen} is not null and ${b.oldestOpen}::date < current_date - make_interval(days => case when ${s.contacts.payTermNumber} is null then 30 when ${s.contacts.payTermUnit} = 'months' then ${s.contacts.payTermNumber} * 30 else ${s.contacts.payTermNumber} end)`);
  const where = and(...conds);
  const SORT = { name: s.contacts.displayName, code: s.contacts.code, mobile: s.contacts.mobile, opening: s.contacts.openingBalance, id: s.contacts.id, due: b.balance, activity: b.lastActivity, created: s.contacts.createdAt } as const;
  const key = (q.sort ?? "-id").replace(/^-/, "") as keyof typeof SORT; const col = SORT[key] ?? s.contacts.id;
  const rows = await db.select({ c: s.contacts, balance: b.balance, oldestOpen: b.oldestOpen, lastActivity: b.lastActivity, group: s.customerGroups.name })
    .from(s.contacts).leftJoin(s.customerGroups, eq(s.customerGroups.id, s.contacts.customerGroupId))
    .where(where).orderBy(q.sort?.startsWith("-") || !q.sort ? desc(col) : asc(col), desc(s.contacts.id) /* tiebreak: stable pages */).limit(pageSize).offset((page - 1) * pageSize);
  const cnt = q.noCount ? [{ n: -1 }] : await db.select({ n: sql<number>`count(*)` }).from(s.contacts).where(where);
  const today = Date.now();
  return {
    rows: rows.map((r) => ({ ...r.c, balance: r.balance, group: r.group, lastActivity: r.lastActivity,
      overdue: Number(r.balance) > 0.005 && !!r.oldestOpen && (today - new Date(r.oldestOpen).getTime()) / 86400000 > overdueDays(r.c.payTermNumber, r.c.payTermUnit) })),
    total: Number(cnt[0]?.n ?? 0), page, pageSize,
  };
}

/** Same rows as the list, every page, as CSV — the "Export" button. */
export async function exportContactsCsv(q: Omit<ContactListQuery, "page" | "pageSize">) {
  const session = await requirePermission(q.kind === "supplier" ? "contact.supplier.view_all" : "contact.customer.view_all");
  if (!can(session, "contact.export")) throw new ForbiddenError("contact.export");
  const out: string[] = [["Code", "Name", "Type", "Business", "Mobile", "Email", taxWords(session.business).number, "Group", "Pay term", "Credit limit", "Opening", "Balance", "Overdue", "Last activity", "Status", "Added on"].join(",")];
  const esc = (v: unknown) => { const t = v == null ? "" : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  for (let page = 1; ; page++) {
    const r = await listContacts(session, { ...q, page, pageSize: 500 });
    for (const c of r.rows) out.push([c.code, c.displayName, c.kind, c.businessName, c.mobile, c.email, c.taxNumber, c.group, c.payTermNumber ? `${c.payTermNumber} ${c.payTermUnit}` : "", c.creditLimit, `${c.openingBalanceType === "payable" ? "-" : ""}${Number(c.openingBalance)}`, Number(c.balance).toFixed(2), c.overdue ? "yes" : "", c.lastActivity?.slice(0, 10), c.isActive ? "active" : "inactive", c.createdAt?.toISOString().slice(0, 10)].map(esc).join(","));
    if (r.rows.length < 500) break;
  }
  return out.join("\n");
}

/** Duplicate-mobile warning on the form (not blocking, modules/contacts.md Rules). */
export async function findByMobileAction(mobile: string, excludeId: number | null) {
  const session = await requireSession();
  const digits = mobileKey(mobile, session.business);
  if (digits.length < 6) return null;
  const db = await getDb();
  const [c] = await db.select({ id: s.contacts.id, displayName: s.contacts.displayName, code: s.contacts.code, kind: s.contacts.kind })
    .from(s.contacts).where(and(eq(s.contacts.businessId, session.business!.id), isNull(s.contacts.deletedAt), sql`regexp_replace(${s.contacts.mobile}, '\\D', '', 'g') like ${"%" + digits}`, excludeId ? sql`${s.contacts.id} <> ${excludeId}` : undefined)).limit(1);
  return c ?? null;
}

/** Activate / deactivate several contacts at once (list bulk action). */
export async function bulkSetContactActive(ids: number[], active: boolean) {
  const session = await requireSession();
  const bid = session.business!.id;
  const clean = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 500);
  if (!clean.length) return { ok: true as const, changed: 0 };
  const db = await getDb();
  const rows = await db.select({ id: s.contacts.id, kind: s.contacts.kind, isDefault: s.contacts.isDefault }).from(s.contacts).where(and(eq(s.contacts.businessId, bid), inArray(s.contacts.id, clean)));
  const allowed = rows.filter((r) => !r.isDefault && can(session, r.kind === "supplier" ? "contact.supplier.update" : "contact.customer.deactivate")).map((r) => r.id);
  if (allowed.length) {
    await db.update(s.contacts).set({ isActive: active, updatedAt: new Date() }).where(and(eq(s.contacts.businessId, bid), inArray(s.contacts.id, allowed)));
    await logEvent(db, allowed.map((id) => ({ businessId: bid, userId: session.user.id, entity: "contact", entityId: id, action: active ? "activated" : "deactivated" })));
  }
  revalidatePath("/contacts");
  return { ok: true as const, changed: allowed.length };
}

export async function getContact(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb();
  const [c] = await db.select().from(s.contacts).where(and(eq(s.contacts.id, id), eq(s.contacts.businessId, session.business!.id))).limit(1);
  if (!c) return null;
  const addresses = await db.select().from(s.contactAddresses).where(eq(s.contactAddresses.contactId, id));
  return { ...c, addresses };
}

// ---------- import (modules/contacts.md /contacts/import) ----------
export type ImportRow = { name?: string; businessName?: string; mobile?: string; email?: string; taxNumber?: string; code?: string; group?: string; creditLimit?: string; payTermDays?: string; openingBalance?: string; openingBalanceType?: string; line1?: string; city?: string; state?: string; stateCode?: string; zipCode?: string; notes?: string };
export type ImportResult = { row: number; ok: boolean; id?: number; name?: string; error?: string; skipped?: boolean };

/**
 * Bulk create from a mapped spreadsheet. Each row goes through the same schema as the form; a row whose mobile already
 * exists is skipped (reported, never merged or blocked); everything else is reported per row so the caller can download
 * the failures, fix them and re-import just those.
 */
export async function importContacts(kind: "customer" | "supplier", rows: ImportRow[]) {
  const session = await requirePermission("contact.import");
  await requirePermission(kind === "supplier" ? "contact.supplier.create" : "contact.customer.create");
  const db = await getDb(); const bid = session.business!.id;
  const groups = kind === "customer" ? await db.select({ id: s.customerGroups.id, name: s.customerGroups.name }).from(s.customerGroups).where(and(eq(s.customerGroups.businessId, bid), isNull(s.customerGroups.deletedAt))) : [];
  const results: ImportResult[] = [];
  const seen = new Set<string>();
  for (const [i, r] of rows.slice(0, 2000).entries()) {
    const rowNo = i + 1;
    const name = String(r.name ?? "").trim(), biz = String(r.businessName ?? "").trim();
    if (!name && !biz) { results.push({ row: rowNo, ok: false, error: "Name or business name is required" }); continue; }
    const phone = normalizePhone(r.mobile, businessCountry(session.business), { required: true });
    if (!phone.ok) { results.push({ row: rowNo, ok: false, name: name || biz, error: `Mobile: ${phone.message}` }); continue; }
    const digits = phone.value!.replace(/\D/g, "");
    if (seen.has(digits)) { results.push({ row: rowNo, ok: false, skipped: true, name: name || biz, error: "Duplicate mobile within the file" }); continue; }
    seen.add(digits);
    const existing = await db.select({ id: s.contacts.id, displayName: s.contacts.displayName }).from(s.contacts)
      .where(and(eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt), sql`regexp_replace(${s.contacts.mobile}, '\\D', '', 'g') like ${"%" + digits}`)).limit(1);
    if (existing[0]) { results.push({ row: rowNo, ok: false, skipped: true, name: name || biz, error: `Mobile already belongs to ${existing[0].displayName} (#${existing[0].id})` }); continue; }
    const group = r.group ? groups.find((g) => g.name.toLowerCase() === String(r.group).trim().toLowerCase()) : null;
    if (r.group && !group) { results.push({ row: rowNo, ok: false, name: name || biz, error: `Unknown customer group "${r.group}"` }); continue; }
    const [first, ...rest] = name.split(/\s+/);
    const parsed = contactSchema.safeParse({
      kind, entityType: biz ? "business" : "individual", code: r.code || null, businessName: biz || null,
      firstName: first || (biz ? "Contact" : null), lastName: rest.join(" ") || null,
      email: r.email || null, mobile: phone.value!, taxNumber: r.taxNumber || null,
      gstType: r.taxNumber ? "regular" : "unregistered",
      customerGroupId: group?.id ?? null, priceGroupId: null,
      payTermNumber: r.payTermDays ? Number(r.payTermDays) : null, payTermUnit: r.payTermDays ? "days" : null,
      creditLimit: r.creditLimit ? Number(r.creditLimit) : null,
      openingBalance: r.openingBalance ? Math.abs(Number(r.openingBalance)) : 0,
      openingBalanceType: r.openingBalanceType?.toLowerCase().startsWith("pay") || (r.openingBalance && Number(r.openingBalance) < 0) ? "payable" : "receivable",
      whatsappOptOut: false, notes: r.notes || null,
      billing: { label: "Billing", line1: r.line1 || null, city: r.city || null, state: r.state || null, stateCode: r.stateCode || null, zipCode: r.zipCode || null },
      shipping: { label: "Shipping", sameAsBilling: true },
    });
    if (!parsed.success) { results.push({ row: rowNo, ok: false, name: name || biz, error: parsed.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ") }); continue; }
    try {
      const input = parsed.data;
      const id = await db.transaction(async (tx) => {
        await assertOpeningOpen(tx, bid, signedOpening(0), openingOf(input));
        const [row] = await tx.insert(s.contacts).values({ ...toRow(input), businessId: bid, code: input.code || (await nextCode(tx, bid, input.kind)), displayName: displayName(input), publicToken: publicToken(await linkBusiness(tx, bid), ulid().toLowerCase()), createdBy: session.user.id }).returning({ id: s.contacts.id });
        await saveAddresses(tx, row!.id, input);
        await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "contact", entityId: row!.id, action: "imported" });
        return row!.id;
      });
      results.push({ row: rowNo, ok: true, id, name: displayName(input) });
    } catch (e) {
      if (e instanceof AppError) { results.push({ row: rowNo, ok: false, name: name || biz, error: e.message }); continue; }
      const msg = e instanceof Error ? `${e.message} ${e.cause instanceof Error ? e.cause.message : ""}` : "";
      results.push({ row: rowNo, ok: false, name: name || biz, error: /contacts_code|unique/i.test(msg) ? "Code already in use" : "Could not save this row" });
    }
  }
  revalidatePath("/contacts");
  return results;
}
