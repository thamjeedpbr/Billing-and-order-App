import { and, asc, desc, eq, getTableColumns, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { z, type ZodObject, type ZodRawShape } from "zod";
import { getDb } from "@/lib/db/client";
import { requirePermission, type Session, ReadOnlyError, READ_ONLY_MESSAGE } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";
import { ForbiddenError, UnauthenticatedError } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";

/**
 * Config-driven CRUD for "simple" tenant tables (name-ish rows: units, brands, categories, tax components, …).
 * A table qualifies when it has `id`, `business_id`, optional `deleted_at`. Anything with lines, stock or money
 * effects gets its own service instead.
 */
import type { ReactNode } from "react";
import { logEvent } from "@/lib/db/log";

export type FieldType = "text" | "textarea" | "number" | "checkbox" | "select" | "date";
export type FieldDef = {
  name: string; label: string; type: FieldType; required?: boolean; hint?: string;
  options?: Array<{ value: string; label: string }> | ((session: Session) => Promise<Array<{ value: string; label: string }>>);
  placeholder?: string; step?: string;
  /** Words that depend on the business (its country): overrides label / placeholder / hint for this session. */
  wordsFor?: (session: Session) => Partial<Pick<FieldDef, "label" | "placeholder" | "hint">>;
  /** Show this field only when true for the session; the save hook must ignore it then. */
  when?: (session: Session) => boolean;
  /** Starts a titled part of the form above this field. */
  section?: { title: string; hint?: string };
};
export type BadgeTone = "neutral" | "green" | "amber" | "red" | "blue";
export type ColumnDef = {
  key: string; label: string; render?: (row: Record<string, unknown>) => ReactNode; align?: "left" | "right";
  /** Other fields shown as a small second line under this cell, joined with " · " (empty ones skipped). */
  sub?: string[];
  /** Yes/no field as a badge: `yes` when true, `no` when false (omit `no` to show nothing). */
  badge?: { yes: string; no?: string; yesTone?: BadgeTone; noTone?: BadgeTone };
  /** Show this column only when true for the session (e.g. India-only GST columns). */
  when?: (session: Session) => boolean;
};

export type SimpleCrudConfig = {
  key: string;                 // route segment / audit entity
  title: string; singular: string;
  table: PgTable & { id: PgColumn; businessId: PgColumn; deletedAt?: PgColumn };
  permissions: { view: string; create: string; update: string; delete: string };
  schema: ZodObject<ZodRawShape>;
  fields: FieldDef[];
  columns: ColumnDef[];
  searchColumns: PgColumn[];
  orderBy?: { column: PgColumn; dir?: "asc" | "desc" };
  /** checked before a new record is created (plan limits, docs/19); throw `limitReached(message)` to refuse */
  beforeCreate?: (session: Session) => Promise<void>;
  /** Checked again inside the insert's transaction (a plan limit: two creates at once must not both pass). */
  guardInsert?: (tx: SimpleTx, session: Session, values: Record<string, unknown>) => Promise<void>;
  /** Shown on the list: how many of these the company has and may have; `full` = why no more can be added (hides New). */
  createLimit?: (session: Session) => Promise<{ used: number; max: number; full: string | null }>;
  /** Checked inside the update's transaction, before the row changes (e.g. an opening balance in locked books). */
  guardUpdate?: (tx: SimpleTx, session: Session, id: number, values: Record<string, unknown>) => Promise<void>;
  /** checked before a record is deleted (still in use somewhere); throw `limitReached(message)` to refuse */
  beforeDelete?: (id: number, session: Session) => Promise<void>;
  /** rows this user may see and change at all (e.g. accounts of their own shops); undefined = every row of the business */
  scope?: (session: Session) => SQL | undefined;
  /** hook to transform validated input before insert/update (e.g. derive display names) */
  beforeSave?: (input: Record<string, unknown>, session: Session, id?: number) => Record<string, unknown>;
  /** The form's starting values, when some of its fields are not columns of their own (a shop's monthly targets). */
  toForm?: (row: Record<string, unknown>, session: Session) => Record<string, unknown>;
  rowActions?: (row: Record<string, unknown>, session: Session) => ReactNode;
  /** Computed values for the grid only (e.g. an account's current balance), selected next to the table's own columns. */
  extraColumns?: Record<string, SQL>;
  pageSize?: number;
};

export type ListResult = { rows: Record<string, unknown>[]; total: number; page: number; pageSize: number };

export async function listSimple(cfg: SimpleCrudConfig, session: Session, q: { search?: string; page?: number }): Promise<ListResult> {
  const db = await getDb();
  const page = Math.max(1, q.page ?? 1); const pageSize = cfg.pageSize ?? 25;
  const conds: SQL[] = [eq(cfg.table.businessId, session.business!.id)];
  const sc = cfg.scope?.(session); if (sc) conds.push(sc);
  if (cfg.table.deletedAt) conds.push(isNull(cfg.table.deletedAt));
  if (q.search && cfg.searchColumns.length) conds.push(or(...cfg.searchColumns.map((c) => ilike(c, `%${q.search}%`)))!);
  const where = and(...conds);
  // Newest first, unless the config has a deliberate order (a user-set sort order); newest first breaks ties either way.
  const order = cfg.orderBy ? [cfg.orderBy.dir === "desc" ? desc(cfg.orderBy.column) : asc(cfg.orderBy.column), desc(cfg.table.id)] : [desc(cfg.table.id)];
  const cols = cfg.extraColumns ? { ...getTableColumns(cfg.table), ...cfg.extraColumns } : getTableColumns(cfg.table);
  const rows = await db.select(cols).from(cfg.table).where(where).orderBy(...order).limit(pageSize).offset((page - 1) * pageSize);
  const cnt = await db.select({ n: sql<number>`count(*)` }).from(cfg.table).where(where);
  return { rows: rows as Record<string, unknown>[], total: Number(cnt[0]?.n ?? 0), page, pageSize };
}

export async function getSimple(cfg: SimpleCrudConfig, session: Session, id: number) {
  const db = await getDb();
  const [row] = await db.select().from(cfg.table).where(and(eq(cfg.table.id, id), eq(cfg.table.businessId, session.business!.id), cfg.scope?.(session))).limit(1);
  return (row as Record<string, unknown> | undefined) ?? null;
}

function wrap<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  return fn().then((data) => ({ ok: true as const, data })).catch((e) => {
    if (e instanceof UnauthenticatedError) return { ok: false as const, error: { code: "UNAUTHENTICATED" as const, message: "Please sign in." } };
    if (e instanceof ReadOnlyError) return { ok: false as const, error: { code: "FORBIDDEN" as const, message: READ_ONLY_MESSAGE } };
    if (e instanceof ForbiddenError) return { ok: false as const, error: { code: "FORBIDDEN" as const, message: `You need permission: ${e.permission}` } };
    if (e instanceof RefError) return { ok: false as const, error: { code: "VALIDATION" as const, message: e.message, fieldErrors: { [e.field]: [e.message] } } };
    if (e instanceof GuardError) return { ok: false as const, error: { code: "CONFLICT" as const, message: e.message } };
    // a field check in beforeSave (e.g. the mobile number, docs/06 §17)
    if (e instanceof AppError && e.field) return { ok: false as const, error: { code: "VALIDATION" as const, message: e.message, fieldErrors: { [e.field]: [e.message] } } };
    const msg = e instanceof Error ? e.message : String(e);
    if (/duplicate key|unique/i.test(msg)) return { ok: false as const, error: { code: "CONFLICT" as const, message: "A record with the same name/code already exists." } };
    console.error(e);
    return { ok: false as const, error: { code: "INTERNAL" as const, message: "Something went wrong. Try again." } };
  });
}

function parse(cfg: SimpleCrudConfig, raw: unknown): ActionResult<Record<string, unknown>> {
  const r = cfg.schema.safeParse(raw);
  if (r.success) return { ok: true, data: r.data as Record<string, unknown> };
  const fieldErrors: Record<string, string[]> = {};
  for (const i of r.error.issues) (fieldErrors[i.path.join(".")] ??= []).push(i.message);
  return { ok: false, error: { code: "VALIDATION", message: "Please check the highlighted fields.", fieldErrors } };
}

/**
 * A select whose options come from the server is a reference to another row of this business: the submitted id must be
 * one of those options (ids from another tenant are rejected, not stored).
 */
async function assertRefs(cfg: SimpleCrudConfig, session: Session, data: Record<string, unknown>) {
  for (const f of cfg.fields) {
    const v = data[f.name];
    if (f.type !== "select" || typeof f.options !== "function" || v == null || v === "") continue;
    if (!(await f.options(session)).some((o) => o.value === String(v))) throw new RefError(f.name, f.label);
  }
}
export type SimpleTx = Parameters<Parameters<Awaited<ReturnType<typeof getDb>>["transaction"]>[0]>[0];
class GuardError extends Error {}
/** A refusal shown to the user as is (a plan limit …). */
export const limitReached = (message: string) => new GuardError(message);
class RefError extends Error { constructor(public field: string, label: string) { super(`Pick a valid ${label.toLowerCase()}`); } }
/** Secrets never go into the audit trail. */
const redact = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, /pin|password|secret|apikey/i.test(k) && v ? "•••" : v]));

export async function createSimple(cfg: SimpleCrudConfig, raw: unknown): Promise<ActionResult<{ id: number }>> {
  const parsed = parse(cfg, raw); if (!parsed.ok) return parsed;
  return wrap(async () => {
    const session = await requirePermission(cfg.permissions.create);
    if (cfg.beforeCreate) await cfg.beforeCreate(session);
    await assertRefs(cfg, session, parsed.data);
    const db = await getDb();
    const values = { ...(cfg.beforeSave ? cfg.beforeSave(parsed.data, session) : parsed.data), businessId: session.business!.id };
    return db.transaction(async (tx) => {
      if (cfg.guardInsert) await cfg.guardInsert(tx, session, values);
      const [row] = await tx.insert(cfg.table).values(values as never).returning({ id: cfg.table.id });
      const id = Number((row as { id: unknown }).id);
      await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: cfg.key, entityId: id, action: "created", changes: redact(values) });
      return { id };
    });
  });
}

export async function updateSimple(cfg: SimpleCrudConfig, id: number, raw: unknown): Promise<ActionResult<{ id: number }>> {
  const parsed = parse(cfg, raw); if (!parsed.ok) return parsed;
  return wrap(async () => {
    const session = await requirePermission(cfg.permissions.update);
    await assertRefs(cfg, session, parsed.data);
    if (parsed.data.parentId != null && Number(parsed.data.parentId) === id) throw new RefError("parentId", "parent");
    const db = await getDb();
    const values = { ...(cfg.beforeSave ? cfg.beforeSave(parsed.data, session, id) : parsed.data), updatedAt: new Date() };
    const where = and(eq(cfg.table.id, id), eq(cfg.table.businessId, session.business!.id), cfg.scope?.(session));
    if (cfg.scope && !(await db.select({ id: cfg.table.id }).from(cfg.table).where(where).limit(1))[0]) throw new GuardError("Not found");
    return db.transaction(async (tx) => {
      if (cfg.guardUpdate) await cfg.guardUpdate(tx, session, id, values);
      await tx.update(cfg.table).set(values as never).where(where);
      await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: cfg.key, entityId: id, action: "updated", changes: redact(values) });
      return { id };
    });
  });
}

export async function deleteSimple(cfg: SimpleCrudConfig, id: number): Promise<ActionResult<{ id: number }>> {
  return wrap(async () => {
    const session = await requirePermission(cfg.permissions.delete);
    const db = await getDb();
    const where = and(eq(cfg.table.id, id), eq(cfg.table.businessId, session.business!.id), cfg.scope?.(session));
    // System / default rows (walk-in group, default method, main location…) stay — the button is hidden, this is the real guard.
    const [row] = await db.select().from(cfg.table).where(where).limit(1);
    const r = row as Record<string, unknown> | undefined;
    if (!r) throw new GuardError("Not found");
    if (r.isSystem === true || r.isDefault === true) throw new GuardError(`This ${cfg.singular.toLowerCase()} is built in and can't be deleted`);
    if (cfg.beforeDelete) await cfg.beforeDelete(id, session);
    if (cfg.table.deletedAt) await db.update(cfg.table).set({ deletedAt: new Date() } as never).where(where);
    else await db.delete(cfg.table).where(where);
    await logEvent(db, { businessId: session.business!.id, userId: session.user.id, entity: cfg.key, entityId: id, action: "deleted" });
    return { id };
  });
}

/** Build a Zod schema from field defs when a custom one isn't needed. */
export function schemaFromFields(fields: FieldDef[]) {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const f of fields) {
    let s: z.ZodTypeAny;
    switch (f.type) {
      case "number": s = z.coerce.number(); break;
      case "checkbox": s = z.preprocess((v) => v === "on" || v === true || v === "true", z.boolean()); break;
      case "date": s = z.string().min(1); break;
      default: s = z.string().trim();
    }
    if (f.required && f.type !== "checkbox") s = f.type === "number" ? (s as z.ZodNumber) : (s as z.ZodString).min(1, "Required");
    else if (f.type !== "checkbox") s = z.preprocess((v) => (v === "" ? null : v), s.nullable());
    shape[f.name] = s;
  }
  return z.object(shape) as unknown as ZodObject<ZodRawShape>;
}
