import "server-only";
import { and, asc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { assertServerSession, can, ForbiddenError, type Session } from "@/lib/auth/session";
import { logEvent } from "@/lib/db/log";
import { FILE_HEAD, groupLabel, mapFileHeader, NORMAL, priceColumns, readPrice, samePrice, shownPrice, splitKey, tidyName, type PriceKey } from "@/lib/repair-price-shape";
import { normaliseSerial } from "@/lib/serials";
import type { Tx } from "./stock";
import { priceGroupsOf } from "./price-update";
import { repairSettings } from "./repair-settings";
import { itemTypeOf } from "./repair-items";

/**
 * Repairs › Repair prices (modules/repair.md §Repair prices): the shop's brands and models for repairs, and what each
 * charge (Labour, Diagnosis…) costs per model and price group. Not a "use server" file: `app/(app)/repairs/prices/actions.ts`
 * wraps it. Everything the screen saves and everything an Excel file changes goes through `writeModels`.
 *
 * Repair jobs keep brand, model and amounts as their own text / lines, so nothing here changes an old job. An empty
 * price of a group means the Normal price; prices include tax. A model's category is an item type's key (Settings › Repair).
 */

export const RP = {
  open: "repair.prices.open", see: "repair.prices.see", groups: "repair.prices.see_groups", change: "repair.prices.change", download: "repair.prices.download", upload: "repair.prices.upload",
  add: "repair.models.add", rename: "repair.models.rename", remove: "repair.models.remove", readyList: "repair.models.ready_list", charges: "repair.charge_types.manage",
} as const;
const need = (session: Session, key: string) => { if (!can(session, key)) throw new ForbiddenError(key); };
export const repairPriceRights = (session: Session) => {
  const see = can(session, RP.see);
  return { see, groups: see && can(session, RP.groups), change: see && can(session, RP.change), add: can(session, RP.add), rename: can(session, RP.rename), remove: can(session, RP.remove),
    readyList: can(session, RP.readyList), charges: can(session, RP.charges), download: can(session, RP.download), upload: can(session, RP.upload) };
};
export type RepairPriceRights = ReturnType<typeof repairPriceRights>;

export type RepairPriceRow = { id: number; ref: string; brandId: number; brand: string; category: string; name: string; prices: Partial<Record<PriceKey, string>> };
export type RepairPriceQuery = { category: string; brandId?: number | null; search?: string; bare?: boolean; page?: number; pageSize?: number };
export const repairPriceQuerySchema = z.object({ category: z.string().max(40), brandId: z.coerce.number().int().nullable().optional(), search: z.string().max(200).optional(), bare: z.boolean().optional() });

const slices = <T>(a: T[], n: number): T[][] => { const out: T[][] = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };
/** Two people (or a double tap) saving at once queue, so the same name is never made twice. */
const oneAtATime = (tx: Tx, bid: number) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('repair_models'), ${bid}::int)`);

export async function chargeTypesOf(db: Tx, bid: number) {
  return db.select({ id: s.repairChargeTypes.id, name: s.repairChargeTypes.name, onNewJobs: s.repairChargeTypes.onNewJobs }).from(s.repairChargeTypes)
    .where(and(eq(s.repairChargeTypes.businessId, bid), isNull(s.repairChargeTypes.deletedAt))).orderBy(asc(s.repairChargeTypes.sortOrder), asc(s.repairChargeTypes.id));
}
/** Normal (id 0) first, then the active price groups the user may see. */
async function visibleGroups(db: Tx, session: Session) {
  return [{ id: 0, name: NORMAL }, ...(repairPriceRights(session).groups ? await priceGroupsOf(db, session.business!.id) : [])];
}

/** What the page's filters, columns and price-group switch need. */
export async function repairPriceOptions(db: Tx, session: Session) {
  assertServerSession(session); need(session, RP.open);
  const bid = session.business!.id, types = repairSettings(session.business!.settings).itemTypes;
  const [brands, used, charges, groups] = await Promise.all([
    db.execute<{ id: number; name: string; cats: string[] | null }>(sql`
      select b.id, b.name, (select array_agg(distinct m.category) from repair_models m where m.brand_id = b.id and m.deleted_at is null) as cats
        from repair_brands b where b.business_id = ${bid} and b.deleted_at is null order by lower(b.name)`),
    db.execute<{ category: string }>(sql`select distinct category from repair_models where business_id = ${bid} and deleted_at is null`),
    chargeTypesOf(db, bid), visibleGroups(db, session),
  ]);
  const withModels = new Set(used.map((r) => r.category));
  const categories = types.filter((t) => t.on || withModels.has(t.key)).map((t) => ({ key: t.key, name: t.label }));
  for (const k of withModels) if (!categories.some((c) => c.key === k)) categories.push({ key: k, name: itemTypeOf(types, k).label });
  return { categories, brands: brands.map((b) => ({ id: Number(b.id), name: b.name, categories: b.cats ?? [] })), charges, groups };
}
export type RepairPriceOptions = Awaited<ReturnType<typeof repairPriceOptions>>;

function listWhere(session: Session, q: RepairPriceQuery): SQL {
  const c: SQL[] = [sql`m.business_id = ${session.business!.id}`, sql`m.deleted_at is null`, sql`b.deleted_at is null`, sql`m.category = ${q.category}`];
  if (q.brandId) c.push(sql`m.brand_id = ${q.brandId}`);
  for (const w of (q.search ?? "").trim().split(/\s+/).filter(Boolean).slice(0, 8)) c.push(sql`(b.name || ' ' || m.name) ilike ${`%${w.replace(/[\\%_]/g, "\\$&")}%`}`);
  const r = repairPriceRights(session);
  if (q.bare && r.see) c.push(sql`not exists (select 1 from repair_model_charges x join repair_charge_types t on t.id = x.charge_type_id and t.deleted_at is null where x.model_id = m.id and x.amount is not null ${r.groups ? sql`` : sql`and x.price_group_id is null`})`);
  return sql.join(c, sql` and `);
}
/** "iPhone 5" before "iPhone 13": numbers are padded so they sort as numbers. */
const NATURAL = sql`regexp_replace(regexp_replace(lower(m.name), '(\\d+)', '00000\\1', 'g'), '0*(\\d{6})', '\\1', 'g')`;

type Raw = { id: number; ref: string; brand_id: number; brand: string; category: string; name: string; prices: Record<string, string> | null };
async function selectModels(db: Tx, session: Session, where: SQL, limit: number, offset: number): Promise<RepairPriceRow[]> {
  const r = repairPriceRights(session);
  const prices = r.see
    ? sql`(select json_object_agg(x.charge_type_id || ':' || coalesce(x.price_group_id, 0), x.amount::text) from repair_model_charges x where x.model_id = m.id and x.amount is not null ${r.groups ? sql`` : sql`and x.price_group_id is null`})`
    : sql`null::json`;
  const rows = await db.execute<Raw>(sql`
    select m.id, m.uid::text as ref, m.brand_id, b.name as brand, m.category, m.name, ${prices} as prices
      from repair_models m join repair_brands b on b.id = m.brand_id where ${where}
     order by lower(b.name), ${NATURAL}, m.id limit ${limit} offset ${offset}`);
  return rows.map((x) => ({ id: Number(x.id), ref: x.ref, brandId: Number(x.brand_id), brand: x.brand, category: x.category, name: x.name, prices: (x.prices ?? {}) as RepairPriceRow["prices"] }));
}

/** One page of the grid. */
export async function listRepairPrices(db: Tx, session: Session, q: RepairPriceQuery) {
  assertServerSession(session); need(session, RP.open);
  const page = Math.max(1, q.page ?? 1), pageSize = Math.min(200, q.pageSize ?? 30), where = listWhere(session, q);
  const [rows, n] = await Promise.all([
    selectModels(db, session, where, pageSize, (page - 1) * pageSize),
    db.execute<{ n: number }>(sql`select count(*)::int as n from repair_models m join repair_brands b on b.id = m.brand_id where ${where}`),
  ]);
  return { rows, total: Number(n[0]?.n ?? 0), page, pageSize };
}

export const listedPricesSchema = z.object({ query: repairPriceQuerySchema, key: z.string().regex(/^\d+:\d+$/) });
/** "Fill all listed": every model matching the filters, loaded on the screen or not, with what this price is now. */
export async function listedPrices(db: Tx, session: Session, q: RepairPriceQuery, key: string) {
  assertServerSession(session); need(session, RP.open); need(session, RP.see); need(session, RP.change);
  const { typeId, groupId } = splitKey(key);
  if (groupId) need(session, RP.groups);
  const rows = await db.execute<{ id: number; amount: string | null }>(sql`
    select m.id, (select x.amount::text from repair_model_charges x where x.model_id = m.id and x.charge_type_id = ${typeId} and coalesce(x.price_group_id, 0) = ${groupId ?? 0}) as amount
      from repair_models m join repair_brands b on b.id = m.brand_id where ${listWhere(session, q)} limit ${SAVE_MAX + 1}`);
  if (rows.length > SAVE_MAX) throw new AppError(`More than ${SAVE_MAX.toLocaleString("en-IN")} models are listed. Pick a brand first.`);
  return rows.map((r) => ({ id: Number(r.id), value: shownPrice(r.amount) }));
}

// ---------- saving ----------

const SAVE_MAX = 10_000;
const name = (max: number, what: string) => z.string().transform(tidyName).pipe(z.string().min(1, `Type the ${what}`).max(max));
const brandName = name(80, "brand"), modelName = name(120, "model");
const priceIn = z.union([z.string().max(40), z.null()]).refine((v) => readPrice(v).ok, "Price must be a number (0 or more)").transform((v) => (readPrice(v) as { value: string }).value || null);
/** `"<charge id>:<group id>"` → amount; null = no price */
const pricesIn = z.record(z.string().regex(/^\d+:\d+$/), priceIn);
export const addModelSchema = z.object({ category: z.string().min(1).max(40), brand: brandName, name: modelName, prices: pricesIn.default({}) });
const changeModelSchema = z.object({ id: z.coerce.number().int().positive(), name: modelName.optional(), brand: brandName.optional(), category: z.string().min(1).max(40).optional(), remove: z.boolean().optional(), prices: pricesIn.optional() });
export const saveRepairPricesSchema = z.object({ add: z.array(addModelSchema).max(500).default([]), change: z.array(changeModelSchema).max(SAVE_MAX, "Save fewer models at a time").default([]) })
  .refine((v) => v.add.length + v.change.length > 0, "Nothing to save");
type Add = z.output<typeof addModelSchema>;
type Change = z.output<typeof changeModelSchema>;

async function findBrand(tx: Tx, bid: number, brand: string) {
  const [b] = await tx.select({ id: s.repairBrands.id, name: s.repairBrands.name }).from(s.repairBrands)
    .where(and(eq(s.repairBrands.businessId, bid), isNull(s.repairBrands.deletedAt), sql`lower(${s.repairBrands.name}) = lower(${brand})`)).limit(1);
  return b;
}
async function brandFor(tx: Tx, session: Session, brand: string) {
  const bid = session.business!.id, have = await findBrand(tx, bid, brand);
  if (have) return have;
  need(session, RP.add);
  const [b] = await tx.insert(s.repairBrands).values({ businessId: bid, name: brand }).returning({ id: s.repairBrands.id, name: s.repairBrands.name });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "repair_brand", entityId: b!.id, action: "created", changes: { name: brand } });
  return b!;
}
async function sameModel(tx: Tx, brandId: number, category: string, model: string) {
  const [m] = await tx.select({ id: s.repairModels.id, name: s.repairModels.name }).from(s.repairModels)
    .where(and(eq(s.repairModels.brandId, brandId), eq(s.repairModels.category, category), isNull(s.repairModels.deletedAt), sql`lower(${s.repairModels.name}) = lower(${model})`)).limit(1);
  return m;
}
const knownCategory = (session: Session, key: string) => repairSettings(session.business!.settings).itemTypes.some((t) => t.key === key);

/** Adds, renames, removes and prices models in the caller's transaction. Each kind of change needs its own permission. */
async function writeModels(tx: Tx, session: Session, input: { add: Add[]; change: Change[] }, source: "grid" | "file" | "job") {
  assertServerSession(session);
  const bid = session.business!.id, rights = repairPriceRights(session), now = new Date();
  const { add, change } = input;
  if (add.length) need(session, RP.add);
  if (change.some((c) => c.name !== undefined || c.brand !== undefined || c.category !== undefined)) need(session, RP.rename);
  if (change.some((c) => c.remove)) need(session, RP.remove);
  const keys = new Set([...add, ...change].flatMap((c) => Object.keys(c.prices ?? {})));
  if (keys.size) {
    if (!rights.see) need(session, RP.see);
    if (!rights.change) need(session, RP.change);
    if ([...keys].some((k) => splitKey(k).groupId) && !rights.groups) need(session, RP.groups);
    const types = new Set((await chargeTypesOf(tx, bid)).map((t) => t.id)), groups = new Set((await priceGroupsOf(tx, bid)).map((g) => g.id));
    for (const k of keys) {
      const { typeId, groupId } = splitKey(k);
      if (!types.has(typeId)) throw new AppError("A charge was removed meanwhile. Reload the page and try again.");
      if (groupId && !groups.has(groupId)) throw new AppError("A price group was removed meanwhile. Reload the page and try again.");
    }
  }
  if (new Set(change.map((c) => c.id)).size !== change.length) throw new AppError("The same model is in the changes twice");
  await oneAtATime(tx, bid);

  const cur = new Map<number, { id: number; brandId: number; brand: string; category: string; name: string }>();
  for (const part of slices(change.map((c) => c.id), 3000)) for (const r of await tx.execute<Raw>(sql`
    select m.id, m.brand_id, b.name as brand, m.category, m.name from repair_models m join repair_brands b on b.id = m.brand_id
     where m.business_id = ${bid} and m.deleted_at is null and m.id in ${part} for update of m`)) cur.set(Number(r.id), { id: Number(r.id), brandId: Number(r.brand_id), brand: r.brand, category: r.category, name: r.name });
  if (cur.size !== change.length) throw new AppError("Some of these models were removed meanwhile. Reload the page and try again.");

  const log: Array<Parameters<typeof logEvent>[1] & object> = [];
  const note = (entityId: number, action: string, changes: Record<string, unknown>) => (log as unknown[]).push({ businessId: bid, userId: session.user.id, entity: "repair_model", entityId, action, changes: { source, ...changes } });

  // removals first, so a removed name can be used again in the same save
  const gone = change.filter((c) => c.remove);
  for (const part of slices(gone.map((c) => c.id), 3000)) await tx.execute(sql`update repair_models set deleted_at = ${now.toISOString()}::timestamptz, updated_at = ${now.toISOString()}::timestamptz where business_id = ${bid} and id in ${part}`);
  for (const c of gone) { const m = cur.get(c.id)!; note(c.id, "deleted", { brand: m.brand, name: m.name }); }

  for (const c of change) {
    if (c.remove || (c.name === undefined && c.brand === undefined && c.category === undefined)) continue;
    const m = cur.get(c.id)!;
    const brand = c.brand !== undefined && c.brand.toLowerCase() !== m.brand.toLowerCase() ? await brandFor(tx, session, c.brand) : { id: m.brandId, name: m.brand };
    const to = { brandId: brand.id, category: c.category ?? m.category, name: c.name ?? m.name };
    if (to.brandId === m.brandId && to.category === m.category && to.name === m.name) continue;
    if (to.category !== m.category && !knownCategory(session, to.category)) throw new AppError("Pick the category from the list", "category");
    const twin = await sameModel(tx, to.brandId, to.category, to.name);
    if (twin && twin.id !== m.id) throw new AppError(`${brand.name} ${twin.name} is already in the list`, "name", "CONFLICT");
    await tx.update(s.repairModels).set({ ...to, updatedAt: now }).where(eq(s.repairModels.id, m.id));
    note(m.id, "updated", { from: `${m.brand} ${m.name}`, to: `${brand.name} ${to.name}`, ...(to.category !== m.category ? { category: to.category } : {}) });
  }

  const added: Array<{ id: number; prices: Add["prices"] }> = [];
  for (const a of add) {
    if (!knownCategory(session, a.category)) throw new AppError("Pick the category from the list", "category");
    const brand = await brandFor(tx, session, a.brand);
    if (await sameModel(tx, brand.id, a.category, a.name)) throw new AppError(`${brand.name} ${a.name} is already in the list`, "name", "CONFLICT");
    const [m] = await tx.insert(s.repairModels).values({ businessId: bid, brandId: brand.id, category: a.category, name: a.name }).returning({ id: s.repairModels.id });
    added.push({ id: m!.id, prices: a.prices });
    note(m!.id, "created", { brand: brand.name, name: a.name, ...(Object.keys(a.prices).length ? { prices: a.prices } : {}) });
  }

  // prices: a cleared one keeps its row with no amount, so clearing reaches the other PCs too
  const set: SQL[] = [], clear: SQL[] = [];
  for (const c of [...change.filter((x) => !x.remove), ...added]) for (const [k, amount] of Object.entries(c.prices ?? {})) {
    const { typeId, groupId } = splitKey(k);
    if (amount == null) clear.push(sql`(${c.id}::bigint, ${typeId}::bigint, ${groupId ?? 0}::bigint)`);
    else set.push(sql`(${bid}::bigint, ${c.id}::bigint, ${typeId}::bigint, ${groupId}::bigint, ${amount}::numeric, now(), now())`);
  }
  for (const part of slices(set, 2000)) await tx.execute(sql`
    insert into repair_model_charges (business_id, model_id, charge_type_id, price_group_id, amount, created_at, updated_at) values ${sql.join(part, sql`, `)}
    on conflict (model_id, charge_type_id, coalesce(price_group_id, 0)) do update set amount = excluded.amount, updated_at = excluded.updated_at
     where repair_model_charges.amount is distinct from excluded.amount`);
  for (const part of slices(clear, 3000)) await tx.execute(sql`
    update repair_model_charges c set amount = null, updated_at = now() from (values ${sql.join(part, sql`, `)}) as x(m, t, g)
     where c.business_id = ${bid} and c.model_id = x.m and c.charge_type_id = x.t and coalesce(c.price_group_id, 0) = x.g and c.amount is not null`);
  for (const c of change) if (!c.remove && c.prices && Object.keys(c.prices).length) note(c.id, "prices_updated", { prices: c.prices });
  for (const part of slices(log, 1000)) await logEvent(tx, part as never);
  return { models: change.length + added.length, added: added.map((a) => a.id) };
}

/** The grid's Save: new, renamed, removed and priced models together. */
export async function saveRepairPrices(tx: Tx, session: Session, input: z.output<typeof saveRepairPricesSchema>) {
  need(session, RP.open);
  return writeModels(tx, session, input, "grid");
}

// ---------- brands ----------

export const renameBrandSchema = z.object({ id: z.coerce.number().int(), name: brandName });
export const removeBrandSchema = z.object({ id: z.coerce.number().int() });
async function loadBrand(tx: Tx, session: Session, id: number) {
  const [b] = await tx.select().from(s.repairBrands).where(and(eq(s.repairBrands.id, id), eq(s.repairBrands.businessId, session.business!.id), isNull(s.repairBrands.deletedAt))).for("update");
  if (!b) throw new AppError("Brand not found");
  return b;
}
export async function renameBrand(tx: Tx, session: Session, input: z.output<typeof renameBrandSchema>) {
  need(session, RP.rename);
  const bid = session.business!.id; await oneAtATime(tx, bid);
  const b = await loadBrand(tx, session, input.id), twin = await findBrand(tx, bid, input.name);
  if (twin && twin.id !== b.id) throw new AppError(`${twin.name} is already in the list`, "name", "CONFLICT");
  await tx.update(s.repairBrands).set({ name: input.name, updatedAt: new Date() }).where(eq(s.repairBrands.id, b.id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "repair_brand", entityId: b.id, action: "updated", changes: { from: b.name, name: input.name } });
  return { id: b.id, name: input.name };
}
/** Removes a brand with its models. Both get the same time, so ticking the brand in the ready-made list can bring them back. */
export async function removeBrand(tx: Tx, session: Session, input: z.output<typeof removeBrandSchema>) {
  need(session, RP.remove);
  const bid = session.business!.id; await oneAtATime(tx, bid);
  const b = await loadBrand(tx, session, input.id), at = new Date();
  const models = await tx.update(s.repairModels).set({ deletedAt: at, updatedAt: at }).where(and(eq(s.repairModels.brandId, b.id), isNull(s.repairModels.deletedAt))).returning({ id: s.repairModels.id });
  await tx.update(s.repairBrands).set({ deletedAt: at, updatedAt: at }).where(eq(s.repairBrands.id, b.id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "repair_brand", entityId: b.id, action: "deleted", changes: { name: b.name, models: models.length } });
  return { id: b.id, models: models.length };
}

// ---------- charges ----------

export const saveChargeTypesSchema = z.object({
  charges: z.array(z.object({ id: z.coerce.number().int().nullable().default(null), name: name(60, "charge"), onNewJobs: z.boolean().default(true) })).min(1, "Keep at least one charge").max(20, "At most 20 charges"),
});
/** The whole list of charges in order, as the window shows it: one left out is removed (jobs and old bills keep theirs). */
export async function saveChargeTypes(tx: Tx, session: Session, input: z.output<typeof saveChargeTypesSchema>) {
  need(session, RP.charges);
  const bid = session.business!.id; await oneAtATime(tx, bid);
  const have = await tx.select().from(s.repairChargeTypes).where(and(eq(s.repairChargeTypes.businessId, bid), isNull(s.repairChargeTypes.deletedAt))).for("update");
  const seen = new Set<string>();
  for (const c of input.charges) { const k = c.name.toLowerCase(); if (seen.has(k)) throw new AppError(`${c.name} is in the list twice`, "charges", "CONFLICT"); seen.add(k); }
  if (input.charges.some((c) => c.id && !have.some((h) => h.id === c.id))) throw new AppError("A charge was removed meanwhile. Reload the page and try again.");
  const at = new Date(), keep = new Set(input.charges.map((c) => c.id));
  for (const h of have) if (!keep.has(h.id)) await tx.update(s.repairChargeTypes).set({ deletedAt: at, updatedAt: at }).where(eq(s.repairChargeTypes.id, h.id));
  const renamed = input.charges.filter((c) => have.some((h) => h.id === c.id && h.name.toLowerCase() !== c.name.toLowerCase()));
  // two names swapped: step aside first, so neither meets the other in the unique index
  for (const c of renamed) await tx.update(s.repairChargeTypes).set({ name: `~${c.id}` }).where(eq(s.repairChargeTypes.id, c.id!));
  for (const [i, c] of input.charges.entries()) {
    const h = have.find((x) => x.id === c.id);
    if (!h) await tx.insert(s.repairChargeTypes).values({ businessId: bid, name: c.name, sortOrder: i, onNewJobs: c.onNewJobs });
    else if (h.name !== c.name || h.sortOrder !== i || h.onNewJobs !== c.onNewJobs) await tx.update(s.repairChargeTypes).set({ name: c.name, sortOrder: i, onNewJobs: c.onNewJobs, updatedAt: at }).where(eq(s.repairChargeTypes.id, h.id));
  }
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "repair_charge_types", entityId: bid, action: "updated", changes: { from: have.map((h) => h.name), to: input.charges.map((c) => c.name) } });
  return chargeTypesOf(tx, bid);
}

// ---------- the ready-made phone list ----------

type PhoneList = { from: string; upTo: string; brands: Array<{ name: string; models: string[] }> };
const phoneList = async (): Promise<PhoneList> => (await import("@/data/repair-phones.json")).default;
/** Which line of the list a row came from. The same on every PC and in every later version of the list. */
const seedPart = (v: string) => v.toLowerCase().replace(/[^a-z0-9+]/g, "");
export const brandSeedKey = (b: string) => seedPart(b);
export const modelSeedKey = (b: string, m: string) => `${seedPart(b)}:${seedPart(m)}`;

/** The brands to tick. `removed`: the shop took this one out before, so it starts without a tick. */
export async function phoneListBrands(db: Tx, session: Session) {
  need(session, RP.readyList);
  const list = await phoneList();
  const gone = new Set((await db.execute<{ k: string }>(sql`select seed_key as k from repair_brands b where business_id = ${session.business!.id} and deleted_at is not null and seed_key is not null
    and not exists (select 1 from repair_brands o where o.business_id = b.business_id and o.deleted_at is null and lower(o.name) = lower(b.name))`)).map((r) => r.k));
  return { upTo: list.upTo, brands: list.brands.map((b) => ({ name: b.name, models: b.models.length, removed: gone.has(brandSeedKey(b.name)) })) };
}

export const addPhoneListSchema = z.object({ brands: z.array(z.string().max(80)).min(1, "Tick at least one brand").max(100) });
/**
 * Adds the ticked brands' models: names only, no prices. Pressing it again adds only what is new in the list: a line that
 * was added before is known by its seed_key, also after it was renamed or removed, and a name the shop typed itself is
 * taken as that line. Rows get a uid worked out from the business and the key, so the website and a shop PC that both
 * add the list make the same rows.
 */
export async function addPhoneList(tx: Tx, session: Session, input: z.output<typeof addPhoneListSchema>) {
  need(session, RP.readyList);
  const bid = session.business!.id, list = await phoneList();
  const picked = list.brands.filter((b) => input.brands.includes(b.name));
  if (!picked.length) throw new AppError("Tick at least one brand", "brands");
  await oneAtATime(tx, bid);
  let added = 0;
  for (const b of picked) {
    const key = brandSeedKey(b.name);
    const known = await tx.execute<{ id: number; name: string; seed_key: string | null; deleted_at: string | null }>(sql`
      select id, name, seed_key, deleted_at::text from repair_brands where business_id = ${bid} and (seed_key = ${key} or (deleted_at is null and lower(name) = lower(${b.name})))`);
    const keyed = known.find((r) => r.seed_key === key), live = known.find((r) => r.seed_key === key && !r.deleted_at) ?? known.find((r) => !r.deleted_at);
    let brandId: number;
    if (live) {
      brandId = Number(live.id);
      if (!keyed) await tx.execute(sql`update repair_brands set seed_key = ${key}, updated_at = now() where id = ${brandId} and seed_key is null`);
    } else if (keyed) {
      // removed before and ticked again: it comes back, with the models that went away together with it
      brandId = Number(keyed.id);
      const back = await tx.execute(sql`update repair_models m set deleted_at = null, updated_at = now() from repair_brands b where b.id = ${brandId} and m.brand_id = b.id and m.deleted_at = b.deleted_at returning m.id`);
      await tx.execute(sql`update repair_brands set deleted_at = null, updated_at = now() where id = ${brandId}`);
      added += back.length;
    } else {
      const [n] = await tx.execute<{ id: number }>(sql`insert into repair_brands (uid, business_id, name, seed_key)
        select md5(uid::text || ':repair_seed:' || ${key}::text)::uuid, id, ${b.name}, ${key} from businesses where id = ${bid} returning id`);
      brandId = Number(n!.id);
    }
    const lines = JSON.stringify(b.models.map((m) => ({ name: m, key: modelSeedKey(b.name, m) })));
    // a name typed by the shop itself (or copied from Products › Brands) becomes the list's line
    await tx.execute(sql`update repair_models m set seed_key = l.key, updated_at = now() from jsonb_to_recordset(${lines}::text::jsonb) as l(name text, key text)
      where m.brand_id = ${brandId} and m.category = 'phone' and m.deleted_at is null and m.seed_key is null and lower(m.name) = lower(l.name)
        and not exists (select 1 from repair_models o where o.business_id = ${bid} and o.seed_key = l.key)`);
    const done = await tx.execute(sql`insert into repair_models (uid, business_id, brand_id, category, name, seed_key)
      select md5(z.uid::text || ':repair_seed:' || l.key)::uuid, z.id, ${brandId}, 'phone', l.name, l.key
        from businesses z, jsonb_to_recordset(${lines}::text::jsonb) as l(name text, key text)
       where z.id = ${bid} and not exists (select 1 from repair_models o where o.business_id = z.id and o.seed_key = l.key)
         and not exists (select 1 from repair_models o where o.brand_id = ${brandId} and o.category = 'phone' and o.deleted_at is null and lower(o.name) = lower(l.name)) returning id`);
    added += done.length;
  }
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "repair_models", entityId: bid, action: "phone_list_added", changes: { brands: picked.map((b) => b.name), added, upTo: list.upTo } });
  return { added, brands: picked.length };
}

// ---------- Excel ----------

const EXPORT_MAX = 20_000;
/** The models listed now as the file to edit: header + rows. Prices are numbers, so Excel can work on them. */
export async function repairPriceExport(db: Tx, session: Session, q: RepairPriceQuery) {
  assertServerSession(session); need(session, RP.open); need(session, RP.download);
  const bid = session.business!.id, rights = repairPriceRights(session), types = repairSettings(session.business!.settings).itemTypes;
  const cols = rights.see ? priceColumns(await chargeTypesOf(db, bid), await visibleGroups(db, session)) : [];
  const rows = await selectModels(db, session, listWhere(session, q), EXPORT_MAX, 0);
  return {
    header: [FILE_HEAD.ref, FILE_HEAD.category, FILE_HEAD.brand, FILE_HEAD.model, ...cols.map((c) => c.label)],
    rows: rows.map((r): Array<string | number | null> => [r.ref, itemTypeOf(types, r.category).label, r.brand, r.name, ...cols.map((c) => (r.prices[c.key] == null ? null : Number(shownPrice(r.prices[c.key]))))]),
  };
}

export const repairFileSchema = z.object({ table: z.array(z.array(z.string().max(500)).max(300)).min(2, "The file has no rows under the header").max(EXPORT_MAX + 1, "Upload at most 20,000 rows at a time") });
export type FileRowCheck = { row: number; model: string; kind: "new" | "change" | "same" | "problem"; what: Array<{ label: string; from?: string; to: string }>; problems: string[]; add?: Add; change?: Change };
type FileContext = { types: Array<{ id: number; name: string }>; groups: Array<{ id: number; name: string }>; categories: Array<{ key: string; name: string }>; brands: string[]; models: RepairPriceRow[]; aliases: Map<string, string>; rights: RepairPriceRights };

/** Checks every row against the list as it is now. Pure: the tests call it directly. */
export function checkRepairFile(table: string[][], x: FileContext): { ignored: string[]; rows: FileRowCheck[] } {
  const header = table[0] ?? [], cols = mapFileHeader(header, x.types, x.groups);
  if (!cols.includes("model") && !cols.includes("ref")) throw new AppError("The file needs the Ref, Brand and Model columns. Download the list to get the right columns.");
  const labels = new Map<string, string>(priceColumns(x.types, x.groups).map((c) => [c.key, c.label]));
  const ignored = header.filter((h, i) => !cols[i] && h.trim()).map((h) => h.trim());
  const at = (c: string) => cols.indexOf(c as never);
  const catOf = (v: string) => x.categories.find((c) => c.name.toLowerCase() === v.toLowerCase() || c.key === v.toLowerCase());
  const catName = (k: string) => x.categories.find((c) => c.key === k)?.name ?? k;
  const byRef = new Map(x.models.map((m) => [m.ref, m]));
  const nameKey = (category: string, brand: string, model: string) => `${category}|${brand.toLowerCase()}|${model.toLowerCase()}`;
  // who holds each name, kept up to date row by row, so two rows of the file can't end with the same name
  const holder = new Map<string, number>(x.models.map((m) => [nameKey(m.category, m.brand, m.name), m.id]));
  const brands = new Map(x.brands.map((b) => [b.toLowerCase(), b])), rowOf = new Map<string, number>();
  const out: FileRowCheck[] = [];
  for (const [i, cells] of table.slice(1).entries()) {
    const row = i + 2, get = (c: string) => { const n = at(c); return n < 0 ? "" : tidyName(cells[n] ?? ""); };
    if (!cells.some((c) => c.trim())) continue;
    const problems: string[] = [], what: FileRowCheck["what"] = [];
    const ref = get("ref").toLowerCase(), brandIn = get("brand"), modelIn = get("model"), catIn = get("category"), cat = catIn ? catOf(catIn) : undefined;
    const cur0 = ref ? byRef.get(x.aliases.get(ref) ?? ref) : cat && brandIn && modelIn ? x.models.find((m) => m.id === holder.get(nameKey(cat.key, brandIn, modelIn))) : undefined;
    const cur = cur0;
    if (catIn && !cat) problems.push(`${catIn} is not a category. Use one of: ${x.categories.map((c) => c.name).join(", ")}`);
    if (ref && !cur) problems.push("This Ref is not in the list (the model was removed?). Empty the Ref to add it as a new model.");
    if (!ref) { if (!catIn) problems.push("Category is empty"); if (!brandIn) problems.push("Brand is empty"); if (!modelIn) problems.push("Model is empty"); }
    if (brandIn.length > 80) problems.push("The brand name is too long"); if (modelIn.length > 120) problems.push("The model name is too long");
    const to = { category: cat?.key ?? cur?.category ?? "", brand: brandIn ? brands.get(brandIn.toLowerCase()) ?? brandIn : cur?.brand ?? "", name: modelIn || (cur?.name ?? "") };
    const label = tidyName(`${to.brand} ${to.name}`), key = nameKey(to.category, to.brand, to.name);
    const once = cur ? `#${cur.id}` : key, twin = rowOf.get(once);
    if (!problems.length) {
      if (twin) problems.push(`The same model is also on row ${twin}`);
      else if (holder.has(key) && holder.get(key) !== cur?.id) problems.push(`${label} is already in the list`);
    }
    const prices: Record<string, string> = {};
    for (const [n, c] of cols.entries()) {
      if (!c || !c.includes(":")) continue;
      const typed = (cells[n] ?? "").trim(); if (!typed) continue; // empty: stays as it is
      const p = readPrice(typed);
      if (!p.ok) { problems.push(`${labels.get(c)}: "${typed}" is not a price`); continue; }
      const was = cur?.prices[c as PriceKey] ?? "";
      if (p.value === "" || samePrice(was, p.value)) continue;
      prices[c] = p.value; what.push({ label: labels.get(c)!, ...(was ? { from: shownPrice(was) } : {}), to: shownPrice(p.value) });
    }
    if (Object.keys(prices).length && !x.rights.change) problems.push("You don't have permission to change charge prices");
    const newBrand = !!to.brand && !brands.has(to.brand.toLowerCase());
    if (!cur) {
      if (!problems.length && !x.rights.add) problems.push("You don't have permission to add models");
      if (newBrand) what.unshift({ label: "New brand", to: to.brand });
    } else {
      const moved: FileRowCheck["what"] = [];
      if (to.name !== cur.name) moved.push({ label: "Model", from: cur.name, to: to.name });
      if (to.brand.toLowerCase() !== cur.brand.toLowerCase()) moved.push({ label: newBrand ? "New brand" : "Brand", from: cur.brand, to: to.brand });
      if (to.category !== cur.category) moved.push({ label: "Category", from: catName(cur.category), to: catName(to.category) });
      if (moved.length && ref && !x.rights.rename) problems.push("You don't have permission to rename models");
      if (moved.length && newBrand && !x.rights.add) problems.push("You don't have permission to add brands");
      // matched by name, only upper / lower case differs: the list keeps its own spelling
      if (ref) what.unshift(...moved);
    }
    if (problems.length) { out.push({ row, model: label, kind: "problem", what: [], problems }); continue; }
    rowOf.set(once, row);
    if (to.brand) brands.set(to.brand.toLowerCase(), brands.get(to.brand.toLowerCase()) ?? to.brand);
    if (!cur) { holder.set(key, -row); out.push({ row, model: label, kind: "new", what, problems, add: { category: to.category, brand: to.brand, name: to.name, prices } }); continue; }
    if (!what.length) { out.push({ row, model: label, kind: "same", what, problems }); continue; }
    const change: Change = { id: cur.id };
    if (ref) {
      if (to.name !== cur.name) change.name = to.name;
      if (to.brand.toLowerCase() !== cur.brand.toLowerCase()) change.brand = to.brand;
      if (to.category !== cur.category) change.category = to.category;
      if (change.name !== undefined || change.brand !== undefined || change.category !== undefined) { holder.delete(nameKey(cur.category, cur.brand, cur.name)); holder.set(key, cur.id); }
    }
    if (Object.keys(prices).length) change.prices = prices;
    out.push({ row, model: label, kind: "change", what, problems, change });
  }
  return { ignored, rows: out };
}

async function checkFile(tx: Tx, session: Session, table: string[][]) {
  assertServerSession(session); need(session, RP.open); need(session, RP.upload);
  const bid = session.business!.id, rights = repairPriceRights(session), o = await repairPriceOptions(tx, session);
  const models = await selectModels(tx, session, sql`m.business_id = ${bid} and m.deleted_at is null and b.deleted_at is null`, 100_000, 0);
  // a model made on two PCs is one row with two refs: a file from the other PC finds it too
  const aliases = new Map((await tx.execute<{ uid: string; local: string }>(sql`select uid::text as uid, local_uid::text as local from sync_aliases where tbl = 'repair_models'`)).map((r) => [r.uid, r.local]));
  return checkRepairFile(table, { types: rights.see ? o.charges : [], groups: o.groups, categories: o.categories, brands: o.brands.map((b) => b.name), models, aliases, rights });
}
const summary = (c: Awaited<ReturnType<typeof checkFile>>) => {
  const n = (k: FileRowCheck["kind"]) => c.rows.filter((r) => r.kind === k).length;
  return { ignored: c.ignored, new: n("new"), change: n("change"), same: n("same"), problems: n("problem"), rows: c.rows.filter((r) => r.kind !== "same").map(({ add: _a, change: _c, ...r }) => r) };
};
export type RepairFileSummary = ReturnType<typeof summary>;
/** What each row would do. Saves nothing. */
export async function previewRepairFile(tx: Tx, session: Session, table: string[][]) { return summary(await checkFile(tx, session, table)); }
/** Saves the rows without a problem, in the caller's transaction. */
export async function applyRepairFile(tx: Tx, session: Session, table: string[][]) {
  await oneAtATime(tx, session.business!.id);
  const c = await checkFile(tx, session, table);
  const add = c.rows.flatMap((r) => r.add ?? []), change = c.rows.flatMap((r) => r.change ?? []);
  if (add.length || change.length) await writeModels(tx, session, { add, change }, "file");
  return summary(c);
}

// ---------- on a job ----------

/** Every brand with its models, for the job forms. */
export async function repairBrandList(db: Tx, bid: number) {
  const rows = await db.execute<{ id: number; name: string; models: Array<{ id: number; name: string; kind: string }> | null }>(sql`
    select b.id, b.name, (select json_agg(json_build_object('id', m.id, 'name', m.name, 'kind', m.category) order by ${NATURAL}) from repair_models m where m.brand_id = b.id and m.deleted_at is null) as models
      from repair_brands b where b.business_id = ${bid} and b.deleted_at is null order by lower(b.name)`);
  return rows.map((b) => ({ id: Number(b.id), name: b.name, models: b.models ?? [] }));
}
export const quickBrandSchema = z.object({ name: brandName });
export const quickModelSchema = z.object({ brandId: z.coerce.number().int(), category: z.string().min(1).max(40).default("phone"), name: modelName });
/** "+ Add new…" on a job: a brand that is there already is given back instead. */
export async function quickAddBrand(tx: Tx, session: Session, input: z.output<typeof quickBrandSchema>) {
  need(session, RP.add); await oneAtATime(tx, session.business!.id);
  return brandFor(tx, session, input.name);
}
export async function quickAddModel(tx: Tx, session: Session, input: z.output<typeof quickModelSchema>) {
  need(session, RP.add); await oneAtATime(tx, session.business!.id);
  const [b] = await tx.select().from(s.repairBrands).where(and(eq(s.repairBrands.id, input.brandId), eq(s.repairBrands.businessId, session.business!.id), isNull(s.repairBrands.deletedAt)));
  if (!b) throw new AppError("Pick the brand first", "brandId");
  const have = await sameModel(tx, b.id, input.category, input.name);
  if (have) return have;
  const r = await writeModels(tx, session, { add: [{ category: input.category, brand: b.name, name: input.name, prices: {} }], change: [] }, "job");
  return { id: r.added[0]!, name: input.name };
}
/** The model of a brand by name; of two with the same name, the one of this kind of item. */
export async function findRepairModel(db: Tx, brandId: number, model: string, category?: string | null) {
  const [m] = await db.execute<{ id: number; name: string }>(sql`select id, name from repair_models where brand_id = ${brandId} and deleted_at is null and lower(name) = lower(${model}) order by (category = ${category ?? ""}) desc, id limit 1`);
  return m ? { id: Number(m.id), name: m.name } : undefined;
}

/** The customer's price group: their own, else their customer group's, else the branch's. null = Normal prices. */
export async function customerPriceGroup(db: Tx, bid: number, contactId: number, locationId: number | null) {
  const [g] = await db.execute<{ id: number; name: string }>(sql`
    select g.id, g.name from contacts c
      left join customer_groups cg on cg.id = c.customer_group_id and cg.deleted_at is null
      left join locations l on l.id = ${locationId}::bigint and l.business_id = c.business_id
      join price_groups g on g.id = coalesce(c.price_group_id, cg.price_group_id, l.default_price_group_id) and g.business_id = c.business_id and g.deleted_at is null and g.is_active
     where c.id = ${contactId} and c.business_id = ${bid}`);
  return g ? { id: Number(g.id), name: g.name } : null;
}

export const jobChargesSchema = z.object({ contactId: z.coerce.number().int(), locationId: z.coerce.number().int().nullable().default(null), brand: z.string().max(80), model: z.string().max(120), deviceType: z.string().max(40).default("phone") });
export type JobCharges = { group: string | null; charges: Array<{ chargeTypeId: number; name: string; amount: string; /** the group has no price of its own */ normal: boolean; onNewJobs: boolean }> };
/** What this customer pays for each charge on this model. Charges without a price are left out: the amount is typed. */
export async function jobCharges(db: Tx, bid: number, input: z.output<typeof jobChargesSchema>): Promise<JobCharges> {
  const group = await customerPriceGroup(db, bid, input.contactId, input.locationId);
  const brand = input.brand.trim() ? await findBrand(db, bid, tidyName(input.brand)) : undefined;
  const model = brand && input.model.trim() ? await findRepairModel(db, brand.id, tidyName(input.model), input.deviceType) : undefined;
  if (!model) return { group: group && groupLabel(group), charges: [] };
  const rows = await db.execute<{ id: number; name: string; on_new_jobs: boolean; own: string | null; normal: string | null }>(sql`
    select t.id, t.name, t.on_new_jobs,
      (select x.amount::text from repair_model_charges x where x.model_id = ${model.id} and x.charge_type_id = t.id and x.price_group_id = ${group?.id ?? null}::bigint) as own,
      (select x.amount::text from repair_model_charges x where x.model_id = ${model.id} and x.charge_type_id = t.id and x.price_group_id is null) as normal
      from repair_charge_types t where t.business_id = ${bid} and t.deleted_at is null order by t.sort_order, t.id`);
  return { group: group && groupLabel(group), charges: rows.filter((r) => r.own != null || r.normal != null).map((r) => ({ chargeTypeId: Number(r.id), name: r.name, amount: shownPrice(r.own ?? r.normal), normal: !!group && r.own == null, onNewJobs: r.on_new_jobs })) };
}

/**
 * Brand and model for a repair job. With "Pick from the list only" (Settings › Repair) both must be on the list and
 * are saved as the list spells them. An item the shop already knows (this customer's, or the same number) keeps the
 * names its earlier job has, so a list made later never blocks it.
 */
export async function jobBrandModel(tx: Tx, session: Session, d: { brand: string | null; model: string | null; imei?: string | null; deviceType?: string | null; contactId: number }) {
  const as = { brand: d.brand, model: d.model };
  if (repairSettings(session.business!.settings).brandModel !== "list" || (!d.brand && !d.model)) return as;
  const bid = session.business!.id;
  const brand = d.brand ? await findBrand(tx, bid, d.brand) : undefined;
  const model = brand && d.model ? await findRepairModel(tx, brand.id, d.model, d.deviceType) : undefined;
  if (brand && (!d.model || model)) return { brand: brand.name, model: model?.name ?? null };
  const number = d.imei ? normaliseSerial(d.imei) : null;
  const [known] = await tx.execute<{ id: number }>(sql`
    select id from repair_jobs where business_id = ${bid} and deleted_at is null
      and lower(coalesce(brand, '')) = lower(${d.brand ?? ""}) and lower(coalesce(model, '')) = lower(${d.model ?? ""})
      and (contact_id = ${d.contactId}${number ? sql` or imei = ${number}` : sql``}) limit 1`);
  if (known) return as;
  if (!d.brand) throw new AppError("Pick the brand first, then the model", "brand");
  if (!brand) throw new AppError(`${d.brand} is not in the brand list — pick one, or add it under Repairs › Repair prices`, "brand");
  throw new AppError(`${d.model} is not in ${brand.name}'s models — pick one, or add it under Repairs › Repair prices`, "model");
}
