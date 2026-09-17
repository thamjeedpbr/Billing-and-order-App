"use server";
import { revalidatePath } from "next/cache";
import { and, asc, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, ForbiddenError, requirePermission, requireSession, UnauthenticatedError, type Session, assertServerSession } from "@/lib/auth/session";
import type { Tx } from "./stock";
import { contactSchema, type ContactInput } from "@/lib/validation/contacts";
import type { ActionResult } from "@/lib/validation/common";
import { ulid } from "ulid";

export type ContactRow = typeof s.contacts.$inferSelect;

function displayName(c: Pick<ContactInput, "entityType" | "businessName" | "prefix" | "firstName" | "lastName">) {
  const person = [c.prefix, c.firstName, c.lastName].filter(Boolean).join(" ").trim();
  return (c.entityType === "business" ? c.businessName || person : person || c.businessName || "") || "Unnamed";
}

async function nextCode(businessId: number, kind: string) {
  const db = await getDb();
  const prefix = kind === "supplier" ? "SU" : "CU";
  // Highest numeric suffix + 1 (a row count repeats a code as soon as someone types one by hand or a contact is removed).
  const r = await db.execute<{ n: number }>(sql`select coalesce(max(substring(code from ${"^" + prefix + "([0-9]+)$"})::bigint), 0)::int as n from contacts where business_id = ${businessId} and code ~ ${"^" + prefix + "[0-9]+$"}`);
  return `${prefix}${String((r[0]?.n ?? 0) + 1).padStart(4, "0")}`;
}

async function saveAddresses(db: Tx, contactId: number, input: ContactInput) {
  await db.delete(s.contactAddresses).where(eq(s.contactAddresses.contactId, contactId));
  const b = input.billing;
  const hasB = Object.values(b).some((v) => v && v !== "Billing");
  if (hasB) await db.insert(s.contactAddresses).values({ contactId, ...b, label: "Billing", isDefaultBilling: true, isDefaultShipping: input.shipping.sameAsBilling });
  const { sameAsBilling, ...sh } = input.shipping;
  if (!sameAsBilling && Object.values(sh).some((v) => v && v !== "Shipping")) await db.insert(s.contactAddresses).values({ contactId, ...sh, label: "Shipping", isDefaultShipping: true });
}

function permFor(kind: string, op: "create" | "update") { return kind === "supplier" ? `contact.supplier.${op}` : `contact.customer.${op}`; }

/** The permission follows the kind being created: supplier staff need only the supplier key, "both" needs both. */
const createContactAs = (permission: string) => action({
  schema: contactSchema, permission,
  run: async (input, session) => {
    if (input.kind === "both" && !can(session, "contact.supplier.create")) throw new AppError("You need permission: contact.supplier.create");
    const db = await getDb();
    const bid = session.business!.id;
    await assertGroups(db, bid, input);
    const id = await db.transaction(async (tx) => {
      const [row] = await tx.insert(s.contacts).values({
        ...toRow(input), businessId: bid, code: input.code || (await nextCode(bid, input.kind)), displayName: displayName(input), publicToken: ulid().toLowerCase(), createdBy: session.user.id,
      }).returning({ id: s.contacts.id });
      await saveAddresses(tx, row!.id, input);
      await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "contact", entityId: row!.id, action: "created" });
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
  const input = parsed.data;
  try {
    const session = await requireSession();
    const db = await getDb(); const bid = session.business!.id;
    // The permission follows what the contact IS (stored kind), and what it is being turned into — never just the posted kind.
    const cur = await db.query.contacts.findFirst({ where: and(eq(s.contacts.id, id), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt)) });
    if (!cur) return { ok: false, error: { code: "CONFLICT", message: "Contact not found" } };
    for (const k of new Set([cur.kind, input.kind])) for (const key of k === "both" ? ["contact.customer.update", "contact.supplier.update"] : [permFor(k, "update")]) if (!can(session, key)) return { ok: false, error: { code: "FORBIDDEN", message: `You need permission: ${key}` } };
    await assertGroups(db, bid, input);
    await db.transaction(async (tx) => {
      await tx.update(s.contacts).set({ ...toRow(input), displayName: displayName(input), updatedAt: new Date() }).where(and(eq(s.contacts.id, id), eq(s.contacts.businessId, bid)));
      await saveAddresses(tx, id, input); // only after the business-scoped lookup above: addresses carry no business_id of their own
      await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "contact", entityId: id, action: "updated" });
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
export async function listContacts(session: Session, q: { kind?: "customer" | "supplier"; search?: string; page?: number; pageSize?: number; status?: "active" | "inactive" | "all"; sort?: string }) {
  assertServerSession(session);
  const db = await getDb();
  const page = Math.max(1, q.page ?? 1), pageSize = q.pageSize ?? 25;
  const conds = [eq(s.contacts.businessId, session.business!.id), isNull(s.contacts.deletedAt)];
  if (q.kind) conds.push(or(eq(s.contacts.kind, q.kind), eq(s.contacts.kind, "both"))!);
  if (q.status && q.status !== "all") conds.push(eq(s.contacts.isActive, q.status === "active"));
  if (q.search) conds.push(or(ilike(s.contacts.displayName, `%${q.search}%`), ilike(s.contacts.mobile, `%${q.search}%`), ilike(s.contacts.code, `%${q.search}%`), ilike(s.contacts.taxNumber, `%${q.search}%`))!);
  const where = and(...conds);
  const SORT = { name: s.contacts.displayName, code: s.contacts.code, mobile: s.contacts.mobile, opening: s.contacts.openingBalance, id: s.contacts.id } as const;
  const key = (q.sort ?? "-id").replace(/^-/, "") as keyof typeof SORT; const col = SORT[key] ?? s.contacts.id;
  const rows = await db.select().from(s.contacts).where(where).orderBy(q.sort?.startsWith("-") || !q.sort ? desc(col) : asc(col), desc(s.contacts.id) /* tiebreak: stable pages */).limit(pageSize).offset((page - 1) * pageSize);
  const cnt = await db.select({ n: sql<number>`count(*)` }).from(s.contacts).where(where);
  return { rows, total: Number(cnt[0]?.n ?? 0), page, pageSize };
}

export async function getContact(session: Session, id: number) {
  assertServerSession(session);
  const db = await getDb();
  const [c] = await db.select().from(s.contacts).where(and(eq(s.contacts.id, id), eq(s.contacts.businessId, session.business!.id))).limit(1);
  if (!c) return null;
  const addresses = await db.select().from(s.contactAddresses).where(eq(s.contactAddresses.contactId, id));
  return { ...c, addresses };
}
