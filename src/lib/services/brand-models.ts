import "server-only";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import { logEvent } from "@/lib/db/log";
import { normaliseSerial } from "@/lib/serials";
import type { Tx } from "./stock";
import { repairSettings } from "./repair-settings";

/**
 * Products › Brands and models: one list per business for products and repairs, the same in every branch
 * (modules/products.md). A brand is the products' `brands` row; its models live in `brand_models`. Repair jobs keep
 * the names as text, so a renamed or deleted model never changes an old job.
 */
export type BrandWithModels = { id: number; name: string; models: Array<{ id: number; name: string }> };

const name = (max: number, what: string) => z.string().trim().min(1, `Type the ${what}`).max(max);
export const addBrandSchema = z.object({ name: name(80, "brand") });
export const addModelSchema = z.object({ brandId: z.coerce.number().int(), name: name(120, "model") });
export const renameModelSchema = z.object({ id: z.coerce.number().int(), name: name(120, "model") });
export const deleteModelSchema = z.object({ id: z.coerce.number().int() });

/** Every brand with its models, A to Z. */
export async function brandList(session: Session): Promise<BrandWithModels[]> {
  const db = await getDb(); const bid = session.business!.id;
  const [brands, models] = await Promise.all([
    db.select({ id: s.brands.id, name: s.brands.name }).from(s.brands).where(and(eq(s.brands.businessId, bid), isNull(s.brands.deletedAt))).orderBy(asc(sql`lower(${s.brands.name})`)),
    db.select({ id: s.brandModels.id, brandId: s.brandModels.brandId, name: s.brandModels.name }).from(s.brandModels).where(and(eq(s.brandModels.businessId, bid), isNull(s.brandModels.deletedAt))).orderBy(asc(sql`lower(${s.brandModels.name})`)),
  ]);
  const by = new Map<number, BrandWithModels>(brands.map((b) => [b.id, { ...b, models: [] }]));
  for (const m of models) by.get(m.brandId)?.models.push({ id: m.id, name: m.name });
  return [...by.values()];
}

const findBrand = async (tx: Tx, bid: number, brand: string) =>
  (await tx.select({ id: s.brands.id, name: s.brands.name }).from(s.brands).where(and(eq(s.brands.businessId, bid), isNull(s.brands.deletedAt), sql`lower(${s.brands.name}) = lower(${brand})`)).orderBy(asc(s.brands.id)).limit(1))[0];
const findModel = async (tx: Tx, brandId: number, model: string) =>
  (await tx.select({ id: s.brandModels.id, name: s.brandModels.name }).from(s.brandModels).where(and(eq(s.brandModels.brandId, brandId), isNull(s.brandModels.deletedAt), sql`lower(${s.brandModels.name}) = lower(${model})`)).orderBy(asc(s.brandModels.id)).limit(1))[0];
/** Two people adding at once, or a double tap: they queue, so the same name is never made twice. */
const oneAtATime = (tx: Tx, bid: number) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('brand_models'), ${bid}::int)`);

/** Adds a brand; one that is already there (any upper / lower case) is given back instead. */
export async function addBrand(tx: Tx, session: Session, input: z.infer<typeof addBrandSchema>) {
  const bid = session.business!.id;
  await oneAtATime(tx, bid);
  const have = await findBrand(tx, bid, input.name);
  if (have) return { ...have, added: false };
  const [b] = await tx.insert(s.brands).values({ businessId: bid, name: input.name }).returning({ id: s.brands.id, name: s.brands.name });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "brands", entityId: b!.id, action: "created", changes: { name: input.name } });
  return { ...b!, added: true };
}

/** Adds a model to a brand; one that is already there is given back instead. */
export async function addModel(tx: Tx, session: Session, input: z.infer<typeof addModelSchema>) {
  const bid = session.business!.id;
  await oneAtATime(tx, bid);
  const [brand] = await tx.select({ id: s.brands.id }).from(s.brands).where(and(eq(s.brands.id, input.brandId), eq(s.brands.businessId, bid), isNull(s.brands.deletedAt)));
  if (!brand) throw new AppError("Pick the brand first", "brandId");
  const have = await findModel(tx, brand.id, input.name);
  if (have) return { ...have, brandId: brand.id, added: false };
  const [m] = await tx.insert(s.brandModels).values({ businessId: bid, brandId: brand.id, name: input.name }).returning({ id: s.brandModels.id, name: s.brandModels.name });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "brand_models", entityId: m!.id, action: "created", changes: { brandId: brand.id, name: input.name } });
  return { ...m!, brandId: brand.id, added: true };
}

async function loadModel(tx: Tx, session: Session, id: number) {
  const [m] = await tx.select().from(s.brandModels).where(and(eq(s.brandModels.id, id), eq(s.brandModels.businessId, session.business!.id), isNull(s.brandModels.deletedAt))).for("update");
  if (!m) throw new AppError("Model not found");
  return m;
}

export async function renameModel(tx: Tx, session: Session, input: z.infer<typeof renameModelSchema>) {
  const bid = session.business!.id;
  await oneAtATime(tx, bid);
  const m = await loadModel(tx, session, input.id);
  const same = await findModel(tx, m.brandId, input.name);
  if (same && same.id !== m.id) throw new AppError(`${same.name} is already in the list`, "name");
  await tx.update(s.brandModels).set({ name: input.name, updatedAt: new Date() }).where(eq(s.brandModels.id, m.id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "brand_models", entityId: m.id, action: "updated", changes: { from: m.name, name: input.name } });
  return { id: m.id, name: input.name };
}

export async function deleteModel(tx: Tx, session: Session, input: z.infer<typeof deleteModelSchema>) {
  const m = await loadModel(tx, session, input.id);
  await tx.update(s.brandModels).set({ deletedAt: new Date(), updatedAt: new Date() }).where(eq(s.brandModels.id, m.id));
  await logEvent(tx, { businessId: m.businessId, userId: session.user.id, entity: "brand_models", entityId: m.id, action: "deleted", changes: { name: m.name } });
  return { id: m.id };
}

/**
 * Brand and model for a repair job. With "Pick from the list only" (Settings › Repair) both must be on the list and
 * are saved as the list spells them. An item the shop already knows (this customer's, or the same number) keeps the
 * names its earlier job has, so a list made later never blocks it.
 */
export async function jobBrandModel(tx: Tx, session: Session, d: { brand: string | null; model: string | null; imei?: string | null; contactId: number }) {
  const as = { brand: d.brand, model: d.model };
  if (repairSettings(session.business!.settings).brandModel !== "list" || (!d.brand && !d.model)) return as;
  const bid = session.business!.id;
  const brand = d.brand ? await findBrand(tx, bid, d.brand) : undefined;
  const model = brand && d.model ? await findModel(tx, brand.id, d.model) : undefined;
  if (brand && (!d.model || model)) return { brand: brand.name, model: model?.name ?? null };
  const number = d.imei ? normaliseSerial(d.imei) : null;
  const [known] = await tx.execute<{ id: number }>(sql`
    select id from repair_jobs where business_id = ${bid} and deleted_at is null
      and lower(coalesce(brand, '')) = lower(${d.brand ?? ""}) and lower(coalesce(model, '')) = lower(${d.model ?? ""})
      and (contact_id = ${d.contactId}${number ? sql` or imei = ${number}` : sql``}) limit 1`);
  if (known) return as;
  if (!d.brand) throw new AppError("Pick the brand first, then the model", "brand");
  if (!brand) throw new AppError(`${d.brand} is not in the brand list — pick one, or add it under Products › Brands`, "brand");
  throw new AppError(`${d.model} is not in ${brand.name}'s models — pick one, or add it under Products › Brands`, "model");
}
