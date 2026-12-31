import "server-only";
import { and, asc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { assertServerSession, can, ForbiddenError, type Session } from "@/lib/auth/session";
import { logEvent } from "@/lib/db/log";
import { FILE_HEAD, groupLabel, isDefaultWord, issueColumns, mapFileHeader, mapIssueHeader, NORMAL, priceColumns, priceKey, readPrice, resolvePrice, samePrice, shownPrice, splitKey, tidyName, usedForItem, type PriceKey, type PriceSource } from "@/lib/repair-price-shape";
import { DEVICE_KINDS, LIVE_KINDS, PLAY_LIST_URL, readPlayList, seedPart, type DeviceKind, type PlayDevice } from "@/lib/repair-device-names";
import { normaliseSerial } from "@/lib/serials";
import type { Tx } from "./stock";
import { priceGroupsOf } from "./price-update";
import { chipsFor, repairSettings } from "./repair-settings";
import { itemTypeOf } from "./repair-items";

/**
 * Repairs › Repair prices (modules/repair.md §Repair prices): the shop's brands and models for repairs, and what each
 * issue (Labour, Display change…: one issue = one charge) costs per model and price group, with default charges for the
 * models that have no price of their own (`resolvePrice` holds the order). Not a "use server" file: `app/(app)/repairs/prices/actions.ts`
 * wraps it. Everything the screen saves and everything an Excel file changes goes through `writeModels`.
 *
 * Repair jobs keep brand, model and amounts as their own text / lines, so nothing here changes an old job. An empty
 * price falls back as `resolvePrice` says; prices include tax. A model's category is an item type's key (Settings › Repair).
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
  return db.select({ id: s.repairChargeTypes.id, name: s.repairChargeTypes.name, onNewJobs: s.repairChargeTypes.onNewJobs, usedFor: s.repairChargeTypes.usedFor }).from(s.repairChargeTypes)
    .where(and(eq(s.repairChargeTypes.businessId, bid), isNull(s.repairChargeTypes.deletedAt))).orderBy(asc(s.repairChargeTypes.sortOrder), asc(s.repairChargeTypes.id));
}
export type RepairIssue = Awaited<ReturnType<typeof chargeTypesOf>>[number];
export type DefaultCharges = Partial<Record<PriceKey, string>>;
/** The default charges that are set. `groups` false: only the Normal ones. */
async function defaultsOf(db: Tx, bid: number, groups = true): Promise<DefaultCharges> {
  const rows = await db.execute<{ t: number; g: number; amount: string }>(sql`
    select d.charge_type_id as t, coalesce(d.price_group_id, 0) as g, d.amount::text as amount from repair_charge_defaults d
      join repair_charge_types c on c.id = d.charge_type_id and c.deleted_at is null
     where d.business_id = ${bid} and d.amount is not null ${groups ? sql`` : sql`and d.price_group_id is null`}`);
  return Object.fromEntries(rows.map((x) => [priceKey(Number(x.t), Number(x.g)), shownPrice(x.amount)]));
}
/** Normal (id 0) first, then the active price groups the user may see. */
async function visibleGroups(db: Tx, session: Session) {
  return [{ id: 0, name: NORMAL }, ...(repairPriceRights(session).groups ? await priceGroupsOf(db, session.business!.id) : [])];
}

/** What the page's filters, columns and price-group switch need. */
export async function repairPriceOptions(db: Tx, session: Session) {
  assertServerSession(session); need(session, RP.open);
  const bid = session.business!.id, settings = repairSettings(session.business!.settings), types = settings.itemTypes, rights = repairPriceRights(session);
  const [brands, used, charges, groups, defaults] = await Promise.all([
    db.execute<{ id: number; name: string }>(sql`select id, name from repair_brands where business_id = ${bid} and deleted_at is null order by lower(name)`),
    db.execute<{ category: string; brand_id: number; n: number }>(sql`select m.category, m.brand_id, count(*)::int as n from repair_models m join repair_brands b on b.id = m.brand_id and b.deleted_at is null
      where m.business_id = ${bid} and m.deleted_at is null group by 1, 2`),
    chargeTypesOf(db, bid), visibleGroups(db, session), rights.see ? defaultsOf(db, bid, rights.groups) : ({} as DefaultCharges),
  ]);
  const count = (k: string) => used.reduce((n, u) => (u.category === k ? n + Number(u.n) : n), 0);
  const categories = types.filter((t) => t.on || count(t.key)).map((t) => ({ key: t.key, name: t.label, models: count(t.key) }));
  for (const { category: k } of used) if (!categories.some((c) => c.key === k)) categories.push({ key: k, name: itemTypeOf(types, k).label, models: count(k) });
  // the "What's wrong" words that are no issue yet: offered when one is added
  const named = new Set(charges.map((c) => c.name.toLowerCase()));
  const words = Object.fromEntries(categories.map((c) => [c.key, chipsFor(settings, c.key).problems.filter((w) => w.toLowerCase() !== "other" && !named.has(w.toLowerCase()))]));
  return { categories, brands: brands.map((b) => ({ id: Number(b.id), name: b.name, /** how many models it has under each item */ models: Object.fromEntries(used.filter((u) => Number(u.brand_id) === Number(b.id)).map((u) => [u.category, Number(u.n)])) as Record<string, number> })), charges, groups, defaults, words };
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
  .extend({ /** default charges, "<charge id>:<group id>" */ defaults: pricesIn.default({}) })
  .refine((v) => v.add.length + v.change.length + Object.keys(v.defaults).length > 0, "Nothing to save");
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

/** May this user write these prices, and do their charges and price groups still exist? */
async function checkPriceKeys(tx: Tx, session: Session, keys: string[]) {
  if (!keys.length) return;
  const bid = session.business!.id;
  need(session, RP.see); need(session, RP.change);
  if (keys.some((k) => splitKey(k).groupId)) need(session, RP.groups);
  const types = new Set((await chargeTypesOf(tx, bid)).map((t) => t.id)), groups = new Set((await priceGroupsOf(tx, bid)).map((g) => g.id));
  for (const k of keys) {
    const { typeId, groupId } = splitKey(k);
    if (!types.has(typeId)) throw new AppError("A charge was removed meanwhile. Reload the page and try again.");
    if (groupId && !groups.has(groupId)) throw new AppError("A price group was removed meanwhile. Reload the page and try again.");
  }
}
type Source = "grid" | "file" | "job" | "ai" | "issue";
/** The default charges. A cleared one keeps its row with no amount, like a model's price. */
async function writeDefaults(tx: Tx, session: Session, prices: Record<string, string | null>, source: Source) {
  const all = Object.entries(prices), bid = session.business!.id;
  if (!all.length) return;
  await checkPriceKeys(tx, session, all.map(([k]) => k));
  await oneAtATime(tx, bid);
  await tx.execute(sql`
    insert into repair_charge_defaults (business_id, charge_type_id, price_group_id, amount, created_at, updated_at)
    select ${bid}::bigint, v.t, v.g, v.a, now(), now() from (values ${sql.join(all.map(([k, a]) => { const { typeId, groupId } = splitKey(k); return sql`(${typeId}::bigint, ${groupId}::bigint, ${a}::numeric)`; }), sql`, `)}) as v(t, g, a)
     where v.a is not null or exists (select 1 from repair_charge_defaults d where d.charge_type_id = v.t and coalesce(d.price_group_id, 0) = coalesce(v.g, 0))
    on conflict (charge_type_id, coalesce(price_group_id, 0)) do update set amount = excluded.amount, updated_at = excluded.updated_at
     where repair_charge_defaults.amount is distinct from excluded.amount`);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "repair_charge_types", entityId: bid, action: "defaults_updated", changes: { source, prices } });
}

/** Adds, renames, removes and prices models in the caller's transaction. Each kind of change needs its own permission. */
async function writeModels(tx: Tx, session: Session, input: { add: Add[]; change: Change[] }, source: Source) {
  assertServerSession(session);
  const bid = session.business!.id, now = new Date();
  const { add, change } = input;
  if (add.length) need(session, RP.add);
  if (change.some((c) => c.name !== undefined || c.brand !== undefined || c.category !== undefined)) need(session, RP.rename);
  if (change.some((c) => c.remove)) need(session, RP.remove);
  await checkPriceKeys(tx, session, [...new Set([...add, ...change].flatMap((c) => Object.keys(c.prices ?? {})))]);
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

/** The screen's Save: new, renamed, removed and priced models, and the default charges, together. */
export async function saveRepairPrices(tx: Tx, session: Session, input: z.output<typeof saveRepairPricesSchema>) {
  assertServerSession(session); need(session, RP.open);
  await writeDefaults(tx, session, input.defaults, "grid");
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

// ---------- issues and their charges ----------

const ISSUES_MAX = 60;
const issueName = name(60, "issue");
export const saveIssueSchema = z.object({
  id: z.coerce.number().int().positive().nullable().default(null),
  name: issueName,
  /** item type keys; null = every item */
  usedFor: z.array(z.string().max(40)).min(1, "Tick at least one item").max(60).nullable().default(null),
  onNewJobs: z.boolean().default(false),
  /** group id (0 = Normal) → default charge; one left out stays as it is */
  defaults: z.record(z.string().regex(/^\d+$/), priceIn).default({}),
});
const sameSet = (a: string[] | null, b: string[] | null) => (a === null || b === null ? a === b : a.length === b.length && a.every((x) => b.includes(x)));

/** Adds or changes one issue. Its name, items and "on every job" need one permission, its default charges the price ones. */
async function writeIssue(tx: Tx, session: Session, input: z.output<typeof saveIssueSchema>, source: Source) {
  assertServerSession(session); need(session, RP.open);
  const bid = session.business!.id;
  await oneAtATime(tx, bid);
  const have = await tx.select().from(s.repairChargeTypes).where(and(eq(s.repairChargeTypes.businessId, bid), isNull(s.repairChargeTypes.deletedAt))).for("update");
  const cur = input.id ? have.find((h) => h.id === input.id) : undefined;
  if (input.id && !cur) throw new AppError("This issue was removed meanwhile. Reload the page and try again.");
  const usedFor = input.usedFor && [...new Set(input.usedFor)];
  if (usedFor?.some((k) => !knownCategory(session, k) && !cur?.usedFor?.includes(k))) throw new AppError("Pick the items from the list", "usedFor");
  const twin = have.find((h) => h.id !== cur?.id && h.name.toLowerCase() === input.name.toLowerCase());
  if (twin) throw new AppError(`${twin.name} is already in the list`, "name", "CONFLICT");
  let id = cur?.id ?? 0;
  if (!cur) {
    need(session, RP.charges);
    if (have.length >= ISSUES_MAX) throw new AppError(`At most ${ISSUES_MAX} issues`);
    const [n] = await tx.insert(s.repairChargeTypes).values({ businessId: bid, name: input.name, usedFor, onNewJobs: input.onNewJobs, sortOrder: Math.max(-1, ...have.map((h) => h.sortOrder)) + 1 }).returning({ id: s.repairChargeTypes.id });
    id = n!.id;
    await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "repair_charge_type", entityId: id, action: "created", changes: { source, name: input.name, usedFor, onNewJobs: input.onNewJobs } });
  } else if (cur.name !== input.name || cur.onNewJobs !== input.onNewJobs || !sameSet(cur.usedFor, usedFor)) {
    need(session, RP.charges);
    await tx.update(s.repairChargeTypes).set({ name: input.name, usedFor, onNewJobs: input.onNewJobs, updatedAt: new Date() }).where(eq(s.repairChargeTypes.id, id));
    await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "repair_charge_type", entityId: id, action: "updated", changes: { source, from: { name: cur.name, usedFor: cur.usedFor, onNewJobs: cur.onNewJobs }, name: input.name, usedFor, onNewJobs: input.onNewJobs } });
  }
  await writeDefaults(tx, session, Object.fromEntries(Object.entries(input.defaults).map(([g, a]) => [priceKey(id, Number(g)), a])), source);
  return { id, name: input.name };
}
export const saveIssue = (tx: Tx, session: Session, input: z.output<typeof saveIssueSchema>) => writeIssue(tx, session, input, "issue");

export const removeIssueSchema = z.object({ id: z.coerce.number().int().positive() });
/** Takes an issue with its prices off the list. Jobs and old bills keep their lines. */
export async function removeIssue(tx: Tx, session: Session, input: z.output<typeof removeIssueSchema>) {
  assertServerSession(session); need(session, RP.open); need(session, RP.charges);
  const bid = session.business!.id, at = new Date();
  await oneAtATime(tx, bid);
  const [gone] = await tx.update(s.repairChargeTypes).set({ deletedAt: at, updatedAt: at }).where(and(eq(s.repairChargeTypes.id, input.id), eq(s.repairChargeTypes.businessId, bid), isNull(s.repairChargeTypes.deletedAt))).returning({ name: s.repairChargeTypes.name });
  if (!gone) throw new AppError("This issue was removed already. Reload the page.");
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "repair_charge_type", entityId: input.id, action: "deleted", changes: { name: gone.name } });
  return { id: input.id, name: gone.name };
}

// ---------- the ready-made lists: "Add devices from online" ----------

type ListBrand = { name: string; models: string[] };
type DeviceList = { upTo: string; /** the newest names were read from Google just now (or earlier today) */ online: boolean; brands: ListBrand[] };
/** Which line of the list a row came from. The same on every PC and in every later version of the list. */
export const brandSeedKey = (b: string) => seedPart(b);
/** Phones came first and have no kind in their key. */
export const modelSeedKey = (b: string, m: string, kind: DeviceKind = "phone") => `${kind === "phone" ? "" : `${kind}:`}${seedPart(b)}:${seedPart(m)}`;

/** The names in this version of the app. */
async function savedList(kind: DeviceKind): Promise<{ upTo: string; brands: ListBrand[] }> {
  if (kind === "phone") { const l = (await import("@/data/repair-phones.json")).default; return { upTo: l.upTo, brands: l.brands }; }
  const l = (await import("@/data/repair-devices.json")).default; return { upTo: l.upTo, brands: l.kinds[kind] };
}

/** Names Google lists now that it did not when our lists were made. Plain data, so it is kept for a while. */
let fresh: { at: number; names: PlayDevice[] } | null = null;
const FRESH_MS = 12 * 3600_000, WAIT_MS = 20_000, MAX_BYTES = 40_000_000;
async function newOnline(): Promise<PlayDevice[] | null> {
  if (fresh && Date.now() - fresh.at < FRESH_MS) return fresh.names;
  try {
    const res = await fetch(PLAY_LIST_URL, { signal: AbortSignal.timeout(WAIT_MS), cache: "no-store" });
    if (!res.ok || Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) return null;
    const now = readPlayList(new TextDecoder("utf-16le").decode(await res.arrayBuffer()));
    if (now.size < 1000) return null; // not the file we know
    const marks = (await import("@/data/repair-devices.json")).default.playSeen, seen = new Set<string>();
    for (let i = 0; i < marks.length; i += 8) seen.add(marks.slice(i, i + 8));
    fresh = { at: Date.now(), names: [...now].filter(([mark]) => !seen.has(mark)).map(([, d]) => d) };
    return fresh.names;
  } catch { return null; } // no internet (a shop PC): the names in the app are used
}
/** The app's own names and, for phones, tablets and watches, the newest ones from Google. Call it outside a transaction. */
export async function deviceList(kind: DeviceKind, live = true): Promise<DeviceList> {
  const own = await savedList(kind), news = live && LIVE_KINDS.includes(kind) ? await newOnline() : null;
  return { upTo: own.upTo, online: !!news, brands: withNew(own.brands, (news ?? []).filter((d) => d.kind === kind)) };
}
/** Adds names to the brands they belong to; one that is there in another spelling of capitals or spaces is not added. */
export function withNew(brands: ListBrand[], news: Array<{ brand: string; name: string }>): ListBrand[] {
  const out = brands.map((b) => ({ name: b.name, models: [...b.models] }));
  for (const d of news) {
    let b = out.find((x) => seedPart(x.name) === seedPart(d.brand));
    if (!b) out.push(b = { name: d.brand, models: [] });
    if (!b.models.some((m) => seedPart(m) === seedPart(d.name))) b.models.push(d.name);
  }
  return out;
}

export const deviceKindSchema = z.object({ kind: z.enum(DEVICE_KINDS) });
/** The brands to tick. `removed`: the shop took this one out before, so it starts without a tick. `have`: models of this kind it has already. */
export async function deviceListBrands(db: Tx, session: Session, kind: DeviceKind, list?: DeviceList) {
  need(session, RP.readyList);
  const l = list ?? await deviceList(kind, false), bid = session.business!.id;
  const [gone, have] = await Promise.all([
    db.execute<{ k: string }>(sql`select seed_key as k from repair_brands b where business_id = ${bid} and deleted_at is not null and seed_key is not null
      and not exists (select 1 from repair_brands o where o.business_id = b.business_id and o.deleted_at is null and lower(o.name) = lower(b.name))`),
    db.execute<{ k: string }>(sql`select seed_key as k from repair_models where business_id = ${bid} and category = ${kind} and seed_key is not null`),
  ]);
  const off = new Set(gone.map((r) => r.k)), known = new Set(have.map((r) => r.k));
  return { kind, upTo: l.upTo, online: l.online, brands: l.brands.map((b) => {
    const removed = off.has(brandSeedKey(b.name));
    return { name: b.name, models: b.models.length, /** models not added yet */ left: removed ? b.models.length : b.models.filter((m) => !known.has(modelSeedKey(b.name, m, kind))).length, removed };
  }) };
}

export const addDeviceListSchema = z.object({ kind: z.enum(DEVICE_KINDS).default("phone"), brands: z.array(z.string().max(80)).min(1, "Tick at least one brand").max(100) });
/**
 * Adds the ticked brands' models: names only, no prices. Pressing it again adds only what is new in the list: a line that
 * was added before is known by its seed_key, also after it was renamed or removed, and a name the shop typed itself is
 * taken as that line. Rows get a uid worked out from the business and the key, so the website and a shop PC that both
 * add the list make the same rows.
 */
export async function addDeviceList(tx: Tx, session: Session, input: z.input<typeof addDeviceListSchema>, from?: DeviceList) {
  need(session, RP.readyList);
  const kind = input.kind ?? "phone", bid = session.business!.id, list = from ?? await deviceList(kind, false);
  if (!knownCategory(session, kind)) throw new AppError("This item is not in Settings › Repair › Items any more");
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
    const lines = JSON.stringify(b.models.map((m) => ({ name: m, key: modelSeedKey(b.name, m, kind) })));
    // a name typed by the shop itself (or copied from Products › Brands) becomes the list's line
    await tx.execute(sql`update repair_models m set seed_key = l.key, updated_at = now() from jsonb_to_recordset(${lines}::text::jsonb) as l(name text, key text)
      where m.brand_id = ${brandId} and m.category = ${kind} and m.deleted_at is null and m.seed_key is null and lower(m.name) = lower(l.name)
        and not exists (select 1 from repair_models o where o.business_id = ${bid} and o.seed_key = l.key)`);
    const done = await tx.execute(sql`insert into repair_models (uid, business_id, brand_id, category, name, seed_key)
      select md5(z.uid::text || ':repair_seed:' || l.key)::uuid, z.id, ${brandId}, ${kind}, l.name, l.key
        from businesses z, jsonb_to_recordset(${lines}::text::jsonb) as l(name text, key text)
       where z.id = ${bid} and not exists (select 1 from repair_models o where o.business_id = z.id and o.seed_key = l.key)
         and not exists (select 1 from repair_models o where o.brand_id = ${brandId} and o.category = ${kind} and o.deleted_at is null and lower(o.name) = lower(l.name)) returning id`);
    added += done.length;
  }
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "repair_models", entityId: bid, action: "device_list_added", changes: { kind, brands: picked.map((b) => b.name), added, upTo: list.upTo, online: list.online } });
  return { added, brands: picked.length };
}

// ---------- Excel ----------

const EXPORT_MAX = 20_000;
const ALL_ITEMS = "All";
/**
 * The models listed now as the file to edit: header + rows, and the issues with their default charges as a second sheet.
 * Prices are numbers, so Excel can work on them. A model shows only its own prices: an empty cell = the default charge.
 */
export async function repairPriceExport(db: Tx, session: Session, q: RepairPriceQuery) {
  assertServerSession(session); need(session, RP.open); need(session, RP.download);
  const bid = session.business!.id, rights = repairPriceRights(session), types = repairSettings(session.business!.settings).itemTypes;
  const charges = await chargeTypesOf(db, bid), groups = await visibleGroups(db, session), defaults = rights.see ? await defaultsOf(db, bid, rights.groups) : {};
  // only the issues of this item: a phone list has no Keyboard column
  const cols = rights.see ? priceColumns(charges.filter((c) => usedForItem(c, q.category)), groups) : [];
  const cell = (v: string | undefined) => (v == null ? null : Number(shownPrice(v)));
  const rows = await selectModels(db, session, listWhere(session, q), EXPORT_MAX, 0);
  return {
    header: [FILE_HEAD.ref, FILE_HEAD.category, FILE_HEAD.brand, FILE_HEAD.model, ...cols.map((c) => c.label)],
    rows: rows.map((r): Array<string | number | null> => [r.ref, itemTypeOf(types, r.category).label, r.brand, r.name, ...cols.map((c) => cell(r.prices[c.key]))]),
    issues: rights.see ? [issueColumns(groups), ...charges.map((c): Array<string | number | null> => [c.name, c.usedFor ? c.usedFor.map((k) => itemTypeOf(types, k).label).join(", ") : ALL_ITEMS, c.onNewJobs ? "Yes" : "No", ...groups.map((g) => cell(defaults[priceKey(c.id, g.id)]))])] : [],
  };
}

const sheet = (max: number, over: string) => z.array(z.array(z.string().max(500)).max(300)).max(max + 1, over).default([]);
export const repairFileSchema = z.object({ /** sheet "Models" */ table: sheet(EXPORT_MAX, "Upload at most 20,000 rows at a time"), /** sheet "Issues" */ issues: sheet(200, "At most 200 issues in the file") })
  .refine((v) => v.table.length > 1 || v.issues.length > 1, "The file has no rows under the header");
export type FileRowCheck = { row: number; model: string; kind: "new" | "change" | "same" | "problem"; what: Array<{ label: string; from?: string; to: string }>; problems: string[]; add?: Add; change?: Change };
type FileContext = { types: Array<{ id: number; name: string }>; groups: Array<{ id: number; name: string }>; categories: Array<{ key: string; name: string }>; brands: string[]; models: RepairPriceRow[]; aliases: Map<string, string>; rights: RepairPriceRights };

export type IssueRowCheck = Omit<FileRowCheck, "model" | "add" | "change"> & { issue: string; save?: z.output<typeof saveIssueSchema> };
/**
 * Checks the sheet "Issues": found by name, a new name is a new issue. An empty cell stays as it is; "default" on a price
 * takes it away. `types`: the issues as they will be, new ones with a negative id, so the Models sheet can already use them.
 */
export function checkIssueSheet(table: string[][], x: { issues: RepairIssue[]; defaults: DefaultCharges; groups: FileContext["groups"]; categories: FileContext["categories"]; rights: RepairPriceRights }): { ignored: string[]; rows: IssueRowCheck[]; types: RepairIssue[] } {
  const types = [...x.issues], rows: IssueRowCheck[] = [];
  if (table.length < 2) return { ignored: [], rows, types };
  const header = table[0]!, cols = mapIssueHeader(header, x.groups), seen = new Map<string, number>();
  const itemsText = (u: string[] | null) => (u ? u.map((k) => x.categories.find((c) => c.key === k)?.name ?? k).join(", ") : ALL_ITEMS);
  for (const [i, cells] of table.slice(1).entries()) {
    const row = i + 2, get = (c: string) => { const n = cols.indexOf(c as never); return n < 0 ? "" : tidyName(cells[n] ?? ""); };
    if (!cells.some((c) => c.trim())) continue;
    const label = get("name"), key = label.toLowerCase(), cur = x.issues.find((t) => t.name.toLowerCase() === key), problems: string[] = [], what: FileRowCheck["what"] = [];
    if (!label) problems.push("Issue is empty"); else if (label.length > 60) problems.push("The issue name is too long");
    if (label && seen.has(key)) problems.push(`The same issue is also on row ${seen.get(key)}`);
    seen.set(key, row);
    let usedFor = cur?.usedFor ?? null, onNewJobs = cur?.onNewJobs ?? false;
    const itemsIn = get("usedFor"), every = get("everyJob").toLowerCase();
    if (itemsIn) {
      if (itemsIn.toLowerCase() === ALL_ITEMS.toLowerCase()) usedFor = null;
      else {
        const parts = itemsIn.split(",").map(tidyName).filter(Boolean), found = parts.map((p) => x.categories.find((c) => c.name.toLowerCase() === p.toLowerCase() || c.key === p.toLowerCase()));
        const bad = parts.filter((_, n) => !found[n]);
        if (bad.length) problems.push(`${bad.join(", ")} is not an item. Use All, or: ${x.categories.map((c) => c.name).join(", ")}`);
        usedFor = [...new Set(found.flatMap((c) => c?.key ?? []))];
      }
    }
    if (every) { if (["yes", "y", "true", "1"].includes(every)) onNewJobs = true; else if (["no", "n", "false", "0"].includes(every)) onNewJobs = false; else problems.push("On every job: write Yes or No"); }
    const defaults: Record<string, string | null> = {};
    for (const [n, c] of cols.entries()) {
      const typed = (cells[n] ?? "").trim();
      if (!/^g\d+$/.test(c) || !typed) continue;
      const g = x.groups.find((y) => `g${y.id}` === c)!, was = cur ? x.defaults[priceKey(cur.id, g.id)] ?? "" : "";
      if (isDefaultWord(typed)) { if (was) { defaults[g.id] = null; what.push({ label: groupLabel(g), from: shownPrice(was), to: g.id ? "Same as Normal" : "No default" }); } continue; }
      const p = readPrice(typed);
      if (!p.ok) { problems.push(`${groupLabel(g)}: "${typed}" is not a price`); continue; }
      if (p.value === "" || samePrice(was, p.value)) continue;
      defaults[g.id] = p.value; what.push({ label: groupLabel(g), ...(was ? { from: shownPrice(was) } : {}), to: shownPrice(p.value) });
    }
    if (Object.keys(defaults).length && !x.rights.change) problems.push("You don't have permission to change charge prices");
    if (cur) { // found by its name, so capitals typed another way are not a rename
      const shape: FileRowCheck["what"] = [];
      if (!sameSet(cur.usedFor, usedFor)) shape.push({ label: "Used for", from: itemsText(cur.usedFor), to: itemsText(usedFor) });
      if (cur.onNewJobs !== onNewJobs) shape.push({ label: "On every job", from: cur.onNewJobs ? "Yes" : "No", to: onNewJobs ? "Yes" : "No" });
      if (shape.length && !x.rights.charges) problems.push("You don't have permission to change issues");
      what.unshift(...shape);
    } else if (!problems.length && !x.rights.charges) problems.push("You don't have permission to add issues");
    if (problems.length) { rows.push({ row, issue: label, kind: "problem", what: [], problems }); continue; }
    if (cur && !what.length) { rows.push({ row, issue: label, kind: "same", what, problems }); continue; }
    if (!cur) types.push({ id: -row, name: label, usedFor, onNewJobs });
    rows.push({ row, issue: label, kind: cur ? "change" : "new", what, problems, save: { id: cur?.id ?? null, name: cur?.name ?? label, usedFor, onNewJobs, defaults } });
  }
  return { ignored: header.filter((h, i) => !cols[i] && h.trim()).map((h) => h.trim()), rows, types };
}

/** Checks every row against the list as it is now. Pure: the tests call it directly. */
export function checkRepairFile(table: string[][], x: FileContext): { ignored: string[]; rows: FileRowCheck[] } {
  const header = table[0] ?? [], cols = mapFileHeader(header, x.types, x.groups);
  if (!cols.includes("model") && !cols.includes("ref")) throw new AppError("The file needs the Ref, Item, Brand and Model columns. Download the list to get the right columns.");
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
    if (catIn && !cat) problems.push(`${catIn} is not an item. Use one of: ${x.categories.map((c) => c.name).join(", ")}`);
    if (ref && !cur) problems.push("This Ref is not in the list (the model was removed?). Empty the Ref to add it as a new model.");
    if (!ref) { if (!catIn) problems.push("Item is empty"); if (!brandIn) problems.push("Brand is empty"); if (!modelIn) problems.push("Model is empty"); }
    if (brandIn.length > 80) problems.push("The brand name is too long"); if (modelIn.length > 120) problems.push("The model name is too long");
    const to = { category: cat?.key ?? cur?.category ?? "", brand: brandIn ? brands.get(brandIn.toLowerCase()) ?? brandIn : cur?.brand ?? "", name: modelIn || (cur?.name ?? "") };
    const label = tidyName(`${to.brand} ${to.name}`), key = nameKey(to.category, to.brand, to.name);
    const once = cur ? `#${cur.id}` : key, twin = rowOf.get(once);
    if (!problems.length) {
      if (twin) problems.push(`The same model is also on row ${twin}`);
      else if (holder.has(key) && holder.get(key) !== cur?.id) problems.push(`${label} is already in the list`);
    }
    const prices: Record<string, string | null> = {};
    for (const [n, c] of cols.entries()) {
      if (!c || !c.includes(":")) continue;
      const typed = (cells[n] ?? "").trim(); if (!typed) continue; // empty: stays as it is
      const was = cur?.prices[c as PriceKey] ?? "";
      if (isDefaultWord(typed)) { if (was) { prices[c] = null; what.push({ label: labels.get(c)!, from: shownPrice(was), to: "Default charge" }); } continue; }
      const p = readPrice(typed);
      if (!p.ok) { problems.push(`${labels.get(c)}: "${typed}" is not a price`); continue; }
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
      if (to.category !== cur.category) moved.push({ label: "Item", from: catName(cur.category), to: catName(to.category) });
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

async function checkFile(tx: Tx, session: Session, table: string[][], issues: string[][]) {
  assertServerSession(session); need(session, RP.open); need(session, RP.upload);
  const bid = session.business!.id, rights = repairPriceRights(session), o = await repairPriceOptions(tx, session);
  const models = await selectModels(tx, session, sql`m.business_id = ${bid} and m.deleted_at is null and b.deleted_at is null`, 100_000, 0);
  // a model made on two PCs is one row with two refs: a file from the other PC finds it too
  const aliases = new Map((await tx.execute<{ uid: string; local: string }>(sql`select uid::text as uid, local_uid::text as local from sync_aliases where tbl = 'repair_models'`)).map((r) => [r.uid, r.local]));
  const i = checkIssueSheet(rights.see ? issues : [], { issues: o.charges, defaults: o.defaults, groups: o.groups, categories: o.categories, rights });
  if (table.length < 2) return { ignored: i.ignored, rows: [], issues: i.rows };
  const c = checkRepairFile(table, { types: rights.see ? i.types : [], groups: o.groups, categories: o.categories, brands: o.brands.map((b) => b.name), models, aliases, rights });
  return { ignored: [...new Set([...c.ignored, ...i.ignored])], rows: c.rows, issues: i.rows };
}
const summary = (c: Awaited<ReturnType<typeof checkFile>>) => {
  const n = (k: FileRowCheck["kind"]) => c.rows.filter((r) => r.kind === k).length + c.issues.filter((r) => r.kind === k).length;
  return { ignored: c.ignored, new: n("new"), change: n("change"), same: n("same"), problems: n("problem"), rows: [
    ...c.issues.filter((r) => r.kind !== "same").map(({ save: _s, issue, ...r }) => ({ ...r, sheet: "issues" as const, model: issue })),
    ...c.rows.filter((r) => r.kind !== "same").map(({ add: _a, change: _c, ...r }) => ({ ...r, sheet: "models" as const })),
  ] };
};
export type RepairFileSummary = ReturnType<typeof summary>;
/** What each row would do. Saves nothing. */
export async function previewRepairFile(tx: Tx, session: Session, table: string[][], issues: string[][] = []) { return summary(await checkFile(tx, session, table, issues)); }
/** Saves the rows without a problem, in the caller's transaction: the issues first, so the models can have prices for new ones. */
export async function applyRepairFile(tx: Tx, session: Session, table: string[][], issues: string[][] = []) {
  await oneAtATime(tx, session.business!.id);
  const first = await checkFile(tx, session, table, issues), saves = first.issues.flatMap((r) => r.save ?? []);
  for (const i of saves) await writeIssue(tx, session, i, "file");
  const c = saves.length ? await checkFile(tx, session, table, []) : first; // now with the real ids of the new issues
  const add = c.rows.flatMap((r) => r.add ?? []), change = c.rows.flatMap((r) => r.change ?? []);
  if (add.length || change.length) await writeModels(tx, session, { add, change }, "file");
  return summary({ ...c, ignored: first.ignored, issues: first.issues });
}

// ---------- by name, for the AI connector (lib/mcp) ----------

const aiPrice = z.union([z.string().max(40), z.number(), z.null()]).transform((v) => (typeof v === "number" ? String(v) : v)).pipe(priceIn);
const groupIn = z.string().trim().min(1).max(80).default(NORMAL).describe("Price group name; Normal when left out");
export const setPricesSchema = z.object({
  models: z.array(z.object({ brand: brandName, model: modelName, item: z.string().trim().max(60).optional().describe("Phone, Laptop…: only needed when the same model is under two items"), issue: issueName, group: groupIn, price: aiPrice.describe("New price, tax included; null = use the default charge again") })).max(1000).default([]),
  defaults: z.array(z.object({ issue: issueName, group: groupIn, price: aiPrice.describe("New default charge, tax included; null = none") })).max(200).default([]).describe("Default charges, used by every model without a price of its own"),
}).refine((v) => v.models.length + v.defaults.length > 0, "Give at least one price");
export const setIssueSchema = z.object({
  issue: issueName.describe("The issue's name; a new name adds an issue"),
  new_name: issueName.optional(),
  used_for: z.array(z.string().trim().min(1).max(60)).min(1).max(60).optional().describe('Items it belongs to, by name (Phone, Laptop…), or ["All"]'),
  every_job: z.boolean().optional().describe("true = added to every new repair job by itself (Labour, Diagnosis)"),
  defaults: z.array(z.object({ group: groupIn, price: aiPrice })).max(50).default([]).describe("Default charge per price group"),
});

/** The names an assistant used → ids. Everything it got wrong is told at once, and nothing is saved then. */
async function byName(tx: Tx, session: Session) {
  const o = await repairPriceOptions(tx, session), wrong = new Set<string>();
  const list = (xs: Array<{ name: string }>) => xs.slice(0, 30).map((x) => x.name).join(", ") || "none yet";
  const find = <T extends { name: string }>(xs: T[], v: string, what: string, names = xs as Array<{ name: string }>) => {
    const hit = xs.find((x) => x.name.toLowerCase() === v.toLowerCase());
    if (!hit) wrong.add(`There is no ${what} "${v}". There is: ${list(names)}`);
    return hit;
  };
  const groups = o.groups.map((g) => ({ id: g.id, name: groupLabel(g) }));
  return {
    o, wrong, group: (v: string) => find(groups, v, "price group"), issue: (v: string) => find(o.charges, v, "issue"),
    item: (v: string) => o.categories.find((c) => c.key === v.toLowerCase()) ?? find(o.categories, v, "item"),
    check: () => { if (wrong.size) throw new AppError(`Nothing was saved. ${[...wrong].slice(0, 10).join(". ")}`); },
  };
}

/** Prices of models and default charges, given by name. Answers with the old and new price of each. */
export async function setPricesByName(tx: Tx, session: Session, input: z.output<typeof setPricesSchema>) {
  assertServerSession(session); need(session, RP.open); need(session, RP.see); need(session, RP.change);
  await oneAtATime(tx, session.business!.id);
  const n = await byName(tx, session), wanted = input.models.map((m) => ({ ...m, category: m.item ? n.item(m.item)?.key : undefined }));
  const names = [...new Set(wanted.map((m) => m.model.toLowerCase()))];
  const rows = names.length ? await selectModels(tx, session, sql`m.business_id = ${session.business!.id} and m.deleted_at is null and b.deleted_at is null and lower(m.name) in ${names}`, 20_000, 0) : [];
  const change = new Map<number, Change & { prices: Record<string, string | null> }>(), defaults: Record<string, string | null> = {};
  const changes: Array<{ model?: string; issue: string; group: string; before: string | null; now: string | null }> = [];
  for (const m of wanted) {
    const issue = n.issue(m.issue), group = n.group(m.group);
    const hits = rows.filter((x) => x.name.toLowerCase() === m.model.toLowerCase() && x.brand.toLowerCase() === m.brand.toLowerCase() && (!m.category || x.category === m.category));
    if (!hits.length) n.wrong.add(`${m.brand} ${m.model} is not in the list`);
    if (hits.length > 1) n.wrong.add(`${m.brand} ${m.model} is under more than one item: say which (${hits.map((x) => n.o.categories.find((c) => c.key === x.category)?.name ?? x.category).join(" or ")})`);
    if (!issue || !group || hits.length !== 1) continue;
    const hit = hits[0]!, k = priceKey(issue.id, group.id), c = change.get(hit.id) ?? { id: hit.id, prices: {} };
    if (k in c.prices) n.wrong.add(`${m.brand} ${m.model}, ${issue.name}, ${group.name} is given twice`);
    c.prices[k] = m.price; change.set(hit.id, c);
    changes.push({ model: `${hit.brand} ${hit.name}`, issue: issue.name, group: group.name, before: hit.prices[k] == null ? null : shownPrice(hit.prices[k]), now: m.price });
  }
  for (const d of input.defaults) {
    const issue = n.issue(d.issue), group = n.group(d.group); if (!issue || !group) continue;
    const k = priceKey(issue.id, group.id);
    if (k in defaults) n.wrong.add(`The default charge of ${issue.name}, ${group.name} is given twice`);
    defaults[k] = d.price; changes.push({ issue: issue.name, group: group.name, before: n.o.defaults[k] ?? null, now: d.price });
  }
  n.check();
  await writeDefaults(tx, session, defaults, "ai");
  if (change.size) await writeModels(tx, session, { add: [], change: [...change.values()] }, "ai");
  return { saved: changes.length, changes: changes.slice(0, 200) };
}

/** Adds an issue or changes one, by name: what isn't given stays. */
export async function setIssueByName(tx: Tx, session: Session, input: z.output<typeof setIssueSchema>) {
  assertServerSession(session); need(session, RP.open);
  await oneAtATime(tx, session.business!.id);
  const n = await byName(tx, session), cur = n.o.charges.find((c) => c.name.toLowerCase() === input.issue.toLowerCase());
  if (!cur && input.new_name) throw new AppError(`There is no issue "${input.issue}" to rename`);
  const all = input.used_for?.some((x) => /^all( items)?$/i.test(x));
  const usedFor = !input.used_for ? cur?.usedFor ?? null : all ? null : input.used_for.flatMap((x) => n.item(x)?.key ?? []);
  const defaults = Object.fromEntries(input.defaults.flatMap((d) => { const g = n.group(d.group); return g ? [[String(g.id), d.price]] : []; }));
  n.check();
  const r = await writeIssue(tx, session, { id: cur?.id ?? null, name: input.new_name ?? cur?.name ?? input.issue, usedFor, onNewJobs: input.every_job ?? cur?.onNewJobs ?? false, defaults }, "ai");
  return { ...r, added: !cur };
}

/** The price list as an assistant reads it: names, not ids. With `issue`, also what each price group pays now. */
export async function readPricesByName(db: Tx, session: Session, q: { item?: string; brand?: string; issue?: string; search?: string; page: number }) {
  assertServerSession(session); need(session, RP.open);
  const n = await byName(db, session), { o } = n;
  const item = q.item ? n.item(q.item) : o.categories[0], issue = q.issue ? n.issue(q.issue) : undefined;
  const brand = q.brand ? o.brands.find((b) => b.name.toLowerCase() === q.brand!.toLowerCase()) : undefined;
  if (q.brand && !brand) n.wrong.add(`There is no brand "${q.brand}"`);
  if (n.wrong.size || !item) throw new AppError([...n.wrong].join(". ") || "No items are switched on in Settings › Repair");
  const see = repairPriceRights(session).see, r = await listRepairPrices(db, session, { category: item.key, brandId: brand?.id, search: q.search, page: q.page, pageSize: 50 });
  const cols = priceColumns(issue ? [issue] : o.charges, o.groups);
  return {
    item: item.name, items: o.categories.map((c) => ({ item: c.name, models: c.models })), price_groups: o.groups.map(groupLabel),
    issues: o.charges.filter((c) => !issue || c.id === issue.id).map((c) => ({ charge_type_id: c.id, issue: c.name, used_for: c.usedFor ? c.usedFor.map((k) => o.categories.find((x) => x.key === k)?.name ?? k) : [ALL_ITEMS], every_job: c.onNewJobs,
      ...(see ? { default_charges: Object.fromEntries(o.groups.flatMap((g) => (o.defaults[priceKey(c.id, g.id)] != null ? [[groupLabel(g), o.defaults[priceKey(c.id, g.id)]]] : []))) } : {}) })),
    price_order: "The model's own price for the customer's group, else the model's Normal price, else the default charge of the group, else the default Normal charge.",
    models: r.rows.map((m) => ({ brand: m.brand, model: m.name, ...(see ? { own_prices: Object.fromEntries(cols.flatMap((c) => (m.prices[c.key] != null ? [[c.label, shownPrice(m.prices[c.key])]] : []))) } : {}),
      ...(see && issue ? { pays_now: Object.fromEntries(o.groups.map((g) => [groupLabel(g), shownPrice(resolvePrice({ model: (k) => m.prices[k], fallback: (k) => o.defaults[k] }, issue.id, g.id)?.value) || null])) } : {}) })),
    total: r.total, page: r.page, ...(r.page * r.pageSize < r.total ? { next_page: r.page + 1 } : {}),
  };
}

// ---------- on a job ----------

/** Every brand with its models, for the job forms. */
export async function repairBrandList(db: Tx, bid: number) {
  const rows = await db.execute<{ id: number; name: string; models: Array<{ name: string; kind: string }> | null }>(sql`
    select b.id, b.name, (select json_agg(json_build_object('name', m.name, 'kind', m.category) order by ${NATURAL}) from repair_models m where m.brand_id = b.id and m.deleted_at is null) as models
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
export type JobCharges = { group: string | null; charges: Array<{ chargeTypeId: number; name: string; amount: string; from: PriceSource; onNewJobs: boolean }> };
/**
 * What this customer pays for each charge used for this item: the model's price, else the default charge (`resolvePrice`).
 * A model that isn't on the list pays the default charges. Charges without any price are left out: the amount is typed.
 */
export async function jobCharges(db: Tx, bid: number, input: z.output<typeof jobChargesSchema>): Promise<JobCharges> {
  const group = await customerPriceGroup(db, bid, input.contactId, input.locationId);
  const brand = input.brand.trim() ? await findBrand(db, bid, tidyName(input.brand)) : undefined;
  const model = brand && input.model.trim() ? await findRepairModel(db, brand.id, tidyName(input.model), input.deviceType) : undefined;
  const types = (await chargeTypesOf(db, bid)).filter((t) => usedForItem(t, input.deviceType)), defaults = await defaultsOf(db, bid);
  const own = new Map(model ? (await db.execute<{ t: number; g: number; amount: string }>(sql`select charge_type_id as t, coalesce(price_group_id, 0) as g, amount::text as amount from repair_model_charges
    where business_id = ${bid} and model_id = ${model.id} and amount is not null`)).map((x) => [priceKey(Number(x.t), Number(x.g)), x.amount]) : []);
  return { group: group && groupLabel(group), charges: types.flatMap((t) => {
    const p = resolvePrice({ model: (k) => own.get(k), fallback: (k) => defaults[k] }, t.id, group?.id ?? null);
    return p ? [{ chargeTypeId: t.id, name: t.name, amount: shownPrice(p.value), from: p.from, onNewJobs: t.onNewJobs }] : [];
  }) };
}
/** The issues to offer under "What's wrong" (those on every job are not picked, they come by themselves). */
export async function issueNames(db: Tx, bid: number) {
  return (await chargeTypesOf(db, bid)).filter((t) => !t.onNewJobs).map((t) => ({ name: t.name, usedFor: t.usedFor }));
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

/**
 * "Type freely" (Settings › Repair): a brand or model typed on a job joins the list, so it is there to pick next time.
 * Only for those who may add to the list; for the others earlier jobs keep suggesting it. Called after the jobs are
 * written (and numbered), so two people saving at once take the same locks in the same order.
 */
export async function learnModels(tx: Tx, session: Session, items: Array<{ brand: string | null; model: string | null; deviceType?: string | null }>) {
  if (!can(session, RP.add) || repairSettings(session.business!.settings).brandModel === "list") return 0;
  const bid = session.business!.id, isName = (v: string) => /[\p{L}\p{N}]/u.test(v), seen = new Set<string>();
  const typed = items.map((i) => ({ brand: tidyName(i.brand ?? "").slice(0, 80), model: tidyName(i.model ?? "").slice(0, 120), kind: i.deviceType ?? "phone" }))
    .filter((i) => { const k = JSON.stringify([i.brand.toLowerCase(), i.model.toLowerCase(), i.kind]); return isName(i.brand) && !seen.has(k) && !!seen.add(k); });
  /** what is missing; a model under another kind of item counts as there */
  const missing = async () => {
    const out: typeof typed = [];
    for (const i of typed) {
      const b = await findBrand(tx, bid, i.brand);
      if (!b || (isName(i.model) && knownCategory(session, i.kind) && !(await findRepairModel(tx, b.id, i.model, i.kind)))) out.push(i);
    }
    return out;
  };
  if (!typed.length || !(await missing()).length) return 0;
  await oneAtATime(tx, bid);
  const left = await missing();
  for (const i of left) {
    const b = await brandFor(tx, session, i.brand);
    if (!isName(i.model) || !knownCategory(session, i.kind)) continue;
    const [m] = await tx.insert(s.repairModels).values({ businessId: bid, brandId: b.id, category: i.kind, name: i.model }).returning({ id: s.repairModels.id });
    await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "repair_model", entityId: m!.id, action: "created", changes: { source: "job", brand: b.name, name: i.model } });
  }
  return left.length;
}
/** Has the shop any model to pick? "Pick from the list only" needs one. */
export async function hasRepairModels(db: Tx, bid: number) {
  const [r] = await db.execute<{ yes: boolean }>(sql`select exists (select 1 from repair_models m join repair_brands b on b.id = m.brand_id and b.deleted_at is null where m.business_id = ${bid} and m.deleted_at is null) as yes`);
  return !!r?.yes;
}
