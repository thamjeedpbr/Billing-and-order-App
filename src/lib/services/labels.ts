import "server-only";
import { desc, eq, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import {
  FALLBACK_TEMPLATE, LABEL_PRESETS, MAX_LABELS_PER_ITEM, barcodeValue, labelTemplateSchema, legacyToTemplate, normalizeFields, templateProblem,
  type LabelRunItem, type LabelTemplate, type SavedLabelTemplate,
} from "@/lib/labels";
import { isBarcodeType } from "@/lib/barcode";
import { instoreEan13 } from "@/lib/barcode/ean";
import { scaleBarcodeSchema } from "@/lib/barcode/scan-settings";
import type { ScaleBarcode } from "@/lib/barcode/scan";
import { buildThermalJob, calibrateLabels, encodeLabels, isLabelProfile, labelPayloadForQueue, thermalSym, type LabelPrinter, type ThermalItem } from "@/lib/print/label";
import { glyphMap, type GlyphWire } from "@/lib/print/bitmap";
import { LABEL_USES, labelUsesSchema, type LabelUses } from "@/lib/label-kinds";
import { nextNumber } from "./numbering";
import { enqueueJob } from "./print";
import type { Tx } from "./stock";
import { logEvent } from "@/lib/db/log";

/**
 * Barcode labels (modules/products.md §Labels): templates, the rows of a label run (from products, a purchase, serial
 * numbers), the shop's own generated barcodes, and printing on a label printer through the print queue.
 * Not a "use server" file: `app/(app)/products/labels/actions.ts` wraps the writes; pages call the reads.
 */

// ---------- templates ----------
type TemplateRow = typeof s.labelTemplates.$inferSelect;
const fromRow = (r: TemplateRow): SavedLabelTemplate => ({
  ...labelTemplateSchema.parse({
    name: r.name, media: r.media, pageWMm: r.pageWMm, pageHMm: r.pageHMm, labelWMm: r.labelWMm, labelHMm: r.labelHMm, across: r.across, rowsPerPage: r.rowsPerPage,
    topMm: r.topMm, leftMm: r.leftMm, colGapMm: r.colGapMm, rowGapMm: r.rowGapMm, rollGapMm: r.rollGapMm, rollMark: r.rollMark,
    barcodeType: isBarcodeType(r.barcodeType) ? r.barcodeType : "C128", showCodeText: r.showCodeText, priceMode: r.priceMode === "exc" ? "exc" : "inc", customText: r.customText, fields: r.fields,
  }),
  id: Number(r.id), isDefault: r.isDefault,
});
const toRow = (t: LabelTemplate) => ({
  name: t.name, media: t.media, pageWMm: String(t.pageWMm), pageHMm: String(t.pageHMm), labelWMm: String(t.labelWMm), labelHMm: String(t.labelHMm), across: t.across,
  rowsPerPage: t.media === "roll" ? 1 : t.rowsPerPage, topMm: String(t.topMm), leftMm: String(t.leftMm), colGapMm: String(t.colGapMm), rowGapMm: String(t.rowGapMm),
  rollGapMm: String(t.rollGapMm), rollMark: t.rollMark, barcodeType: t.barcodeType, showCodeText: t.showCodeText, priceMode: t.priceMode, customText: t.customText,
  fields: normalizeFields(t.fields),
});

async function selectTemplates(tx: Tx, bid: number) {
  const rows = await tx.select().from(s.labelTemplates).where(eq(s.labelTemplates.businessId, bid)).orderBy(desc(s.labelTemplates.isDefault), sql`lower(${s.labelTemplates.name})`);
  return rows.map(fromRow);
}

/**
 * The shop's templates, default first. The first time a shop that used the old single layout
 * (`businesses.settings.labels`) is read, that layout becomes its first template, "Shop labels" — done here, in code,
 * not in a migration. A shop with neither gets an empty list (the screens then offer the ready-made sizes).
 */
export async function listLabelTemplates(session: Session): Promise<SavedLabelTemplate[]> {
  const db = await getDb(); const bid = session.business!.id;
  const have = await selectTemplates(db, bid);
  if (have.length) return have;
  const legacy = legacyToTemplate((session.business!.settings as Record<string, unknown> | null)?.labels);
  if (!legacy) return [];
  return db.transaction(async (tx) => {
    // two tabs opening at once: the name / default indexes let only one in
    await tx.execute(sql`insert into label_templates (business_id, name, is_default, media, page_w_mm, page_h_mm, label_w_mm, label_h_mm, across, rows_per_page, top_mm, left_mm, col_gap_mm, row_gap_mm, roll_gap_mm, roll_mark, barcode_type, show_code_text, price_mode, custom_text, fields)
      select ${bid}, ${legacy.name}, true, ${legacy.media}, ${legacy.pageWMm}, ${legacy.pageHMm}, ${legacy.labelWMm}, ${legacy.labelHMm}, ${legacy.across}, ${legacy.rowsPerPage}, ${legacy.topMm}, ${legacy.leftMm}, ${legacy.colGapMm}, ${legacy.rowGapMm},
        ${legacy.rollGapMm}, ${legacy.rollMark}, ${legacy.barcodeType}, ${legacy.showCodeText}, ${legacy.priceMode}, ${legacy.customText}, ${JSON.stringify(legacy.fields)}::jsonb
      where not exists (select 1 from label_templates where business_id = ${bid}) on conflict do nothing`);
    return selectTemplates(tx, bid);
  });
}

/** The template a label run starts with: the one asked for, else the default, else a built-in 50 × 25 mm roll. */
export function pickTemplate(list: SavedLabelTemplate[], id?: number | null): LabelTemplate & { id: number | null } {
  return list.find((t) => t.id === id) ?? list.find((t) => t.isDefault) ?? list[0] ?? { ...FALLBACK_TEMPLATE, id: null };
}

async function assertName(tx: Tx, bid: number, name: string, exceptId: number | null) {
  const [dup] = await tx.execute<{ id: number }>(sql`select id from label_templates where business_id = ${bid} and lower(name) = lower(${name}) and id <> ${exceptId ?? 0} limit 1`);
  if (dup) throw new AppError(`There is already a template called "${name}"`, "name");
}
const audit = (tx: Tx, session: Session, entityId: number, action: string, changes?: unknown) =>
  logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "label_template", entityId, action, changes: (changes ?? null) as never });

/** Add or change a template. The shop's first template becomes the default. */
export async function saveLabelTemplate(tx: Tx, session: Session, input: LabelTemplate & { id?: number | null; isDefault?: boolean }): Promise<SavedLabelTemplate> {
  const bid = session.business!.id;
  const t = labelTemplateSchema.parse(input);
  const bad = templateProblem(t);
  if (bad) throw new AppError(bad.message, bad.field);
  await assertName(tx, bid, t.name, input.id ?? null);
  let id = input.id ?? null;
  if (id) {
    const r = await tx.update(s.labelTemplates).set({ ...toRow(t), updatedAt: new Date() }).where(sql`${s.labelTemplates.id} = ${id} and ${s.labelTemplates.businessId} = ${bid}`).returning({ id: s.labelTemplates.id });
    if (!r.length) throw new AppError("That template no longer exists");
    await audit(tx, session, id, "updated", t);
  } else {
    const [{ n } = { n: 0 }] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from label_templates where business_id = ${bid}`);
    const [r] = await tx.insert(s.labelTemplates).values({ ...toRow(t), businessId: bid, isDefault: Number(n) === 0 }).returning({ id: s.labelTemplates.id });
    id = Number(r!.id);
    await audit(tx, session, id, "created", t);
  }
  if (input.isDefault) await setDefaultLabelTemplate(tx, session, id);
  return (await selectTemplates(tx, bid)).find((x) => x.id === id)!;
}

/** Exactly one default per shop. */
export async function setDefaultLabelTemplate(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const [t] = await tx.execute<{ id: number }>(sql`select id from label_templates where id = ${id} and business_id = ${bid} for update`);
  if (!t) throw new AppError("That template no longer exists");
  await tx.execute(sql`update label_templates set is_default = false where business_id = ${bid} and is_default and id <> ${id}`);
  await tx.execute(sql`update label_templates set is_default = true, updated_at = now() where id = ${id}`);
}

/** Copy a template as "<name> (copy)" — never the default. */
export async function duplicateLabelTemplate(tx: Tx, session: Session, id: number): Promise<SavedLabelTemplate> {
  const bid = session.business!.id;
  const list = await selectTemplates(tx, bid);
  const src = list.find((t) => t.id === id);
  if (!src) throw new AppError("That template no longer exists");
  const names = new Set(list.map((t) => t.name.toLowerCase()));
  let name = `${src.name} (copy)`;
  for (let i = 2; names.has(name.toLowerCase()); i++) name = `${src.name} (copy ${i})`;
  const { id: _id, isDefault: _d, ...rest } = src;
  void _id; void _d;
  return saveLabelTemplate(tx, session, { ...rest, name: name.slice(0, 60) });
}

/** Remove a template. When it was the default, the first one left becomes the default. */
export async function deleteLabelTemplate(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const r = await tx.execute<{ is_default: boolean }>(sql`delete from label_templates where id = ${id} and business_id = ${bid} returning is_default`);
  if (!r.length) throw new AppError("That template no longer exists");
  if (r[0]!.is_default) await tx.execute(sql`update label_templates set is_default = true where id = (select id from label_templates where business_id = ${bid} order by lower(name) limit 1)`);
  await audit(tx, session, id, "deleted");
}

/** Add ready-made sizes (lib/labels.ts LABEL_PRESETS) the shop doesn't have yet. Returns how many were added. */
export async function addLabelPresets(tx: Tx, session: Session, keys: string[]): Promise<number> {
  const bid = session.business!.id;
  const have = new Set((await selectTemplates(tx, bid)).map((t) => t.name.toLowerCase()));
  let n = 0;
  for (const p of LABEL_PRESETS) {
    if (!keys.includes(p.key) || have.has(p.template.name.toLowerCase())) continue;
    await saveLabelTemplate(tx, session, p.template);
    n++;
  }
  return n;
}

// ---------- rows of a label run ----------
/** One row of the label screen: what the label carries, plus what the screen needs to help (stock, price groups). */
export type LabelRow = LabelRunItem & { productId: number | null; stock: string | null; groupPrices: Record<string, { inc: string; exc: string }>; hasBarcode: boolean; serial?: boolean };

type Raw = {
  variation_id: number; product_id: number; product: string; variation: string; sku: string | null; barcode: string | null; barcode_type: string | null;
  price_inc: string; price_exc: string; unit: string | null; by_weight: boolean; mrp: string | null; lot: string | null; expiry: string | null; mfg: string | null;
  stock: string | null; group_prices: Record<string, string> | null;
};
const SELECT = sql`
  select v.id::int as variation_id, p.id::int as product_id, p.name as product, v.name as variation, v.sku, v.barcode, p.barcode_type,
    v.sell_price_inc::text as price_inc, v.sell_price_exc::text as price_exc, u.short_name as unit, p.sold_by_weight as by_weight,
    nullif(coalesce(p.custom_fields->>'mrp', p.custom_fields->>'MRP'), '') as mrp,
    (select sum(sl.qty_on_hand)::text from stock_levels sl where sl.variation_id = case when v.base_variation_id is not null and not v.own_stock then v.base_variation_id else v.id end) as stock,
    (select json_object_agg(vp.price_group_id, case when vp.price_type = 'percentage' then round(v.sell_price_inc * (1 - vp.value / 100), 2) else vp.value end)
       from variation_prices vp where vp.variation_id = v.id) as group_prices`;

function toLabelRow(x: Raw, extra: { key?: string; qty?: number; batch?: string | null; expiry?: string | null; packed?: string | null } = {}): LabelRow {
  const inc = new Decimal(x.price_inc || 0), exc = new Decimal(x.price_exc || 0);
  const ratio = inc.gt(0) ? exc.div(inc) : new Decimal(1);
  const groupPrices: LabelRow["groupPrices"] = {};
  for (const [g, p] of Object.entries(x.group_prices ?? {})) if (p != null) groupPrices[g] = { inc: new Decimal(p).toFixed(2), exc: new Decimal(p).mul(ratio).toFixed(2) };
  return {
    key: extra.key ?? `v${x.variation_id}`, variationId: Number(x.variation_id), productId: Number(x.product_id), product: x.product, variation: x.variation && x.variation !== "DEFAULT" ? x.variation : null,
    sku: x.sku, code: barcodeValue(x), hasBarcode: !!x.barcode?.trim(), barcodeType: isBarcodeType(x.barcode_type) && x.barcode_type !== "C128" ? x.barcode_type : null,
    priceInc: inc.toFixed(2), priceExc: exc.toFixed(2), mrp: x.mrp && Number.isFinite(Number(x.mrp)) ? x.mrp : null, unit: x.unit, byWeight: !!x.by_weight,
    batch: extra.batch !== undefined ? extra.batch : x.lot, expiry: extra.expiry !== undefined ? extra.expiry : x.expiry, packed: extra.packed !== undefined ? extra.packed : x.mfg,
    stock: x.stock, groupPrices, qty: extra.qty ?? 1,
  };
}

/**
 * Variations to print, scoped to the business. Batch / expiry / made-on = the oldest batch still in stock (FEFO order),
 * only when the product tracks batches or expiry.
 */
async function rows(session: Session, where: ReturnType<typeof sql>, limit = 400) {
  const db = await getDb();
  const r = await db.execute<Raw>(sql`${SELECT},
      case when p.track_batches or p.track_expiry then l.lot_number end as lot, case when p.track_batches or p.track_expiry then l.expiry_date::text end as expiry,
      case when p.track_batches or p.track_expiry then l.mfg_date::text end as mfg
    from variations v join products p on p.id = v.product_id left join units u on u.id = p.unit_id
    left join lateral (select lot_number, expiry_date, mfg_date from stock_layers sl where sl.variation_id = v.id and sl.qty_remaining > 0 and (sl.lot_number is not null or sl.expiry_date is not null)
                       order by sl.expiry_date nulls last, sl.id limit 1) l on true
    where v.business_id = ${session.business!.id} and v.deleted_at is null and p.deleted_at is null and ${where}
    order by p.name, v.base_variation_id nulls first, v.id limit ${limit}`);
  return r.map((x) => toLabelRow(x));
}
const idList = (ids: number[]) => sql.join(ids.map((i) => sql`${i}`), sql`, `);
const cleanIds = (ids: number[], max = 200) => [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))].slice(0, max);

/** Every variation of these products (the label screen lists one row each). */
export async function labelVariationsOfProducts(session: Session, productIds: number[]) {
  const ids = cleanIds(productIds);
  return ids.length ? rows(session, sql`p.id in (${idList(ids)})`) : [];
}

/** These variations, in the order asked. */
export async function labelVariations(session: Session, variationIds: number[]) {
  const ids = cleanIds(variationIds);
  if (!ids.length) return [];
  const found = await rows(session, sql`v.id in (${idList(ids)})`);
  const by = new Map(found.map((r) => [r.variationId, r]));
  return ids.map((id) => by.get(id)).filter((r): r is LabelRow => !!r);
}

/** Search to add products to the label list: name, SKU or barcode — an exact barcode or SKU (a scan) comes first. */
export async function searchLabelVariations(session: Session, q: string) {
  const t = q.trim();
  if (t.length < 1) return [];
  const like = `%${t}%`;
  const found = await rows(session, sql`(p.name ilike ${like} or p.name_ar ilike ${like} or v.sku ilike ${like} or v.barcode = ${t} or (v.name <> 'DEFAULT' and v.name ilike ${like}))`, 60);
  const rank = (r: LabelRow) => (r.hasBarcode && r.code === t ? 0 : (r.sku ?? "").toLowerCase() === t.toLowerCase() ? 1 : 2);
  return found.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map((x) => x.r).slice(0, 20);
}

const labelCount = (qty: string | number, byWeight: boolean) => (byWeight ? 1 : Math.max(1, Math.min(MAX_LABELS_PER_ITEM, Math.ceil(Number(qty) || 0))));

/**
 * Labels for what a purchase (or opening stock / a stock adjustment that added stock) brought in: one row per item
 * and batch, as many labels as were received, with THAT document's batch, expiry and made-on date — read from the
 * stock layers it created (`stock_layers.source_document_id`). Goods sold by weight get one label.
 */
export async function labelRowsForDocument(session: Session, documentId: number, tx?: Tx): Promise<{ docNo: string | null; type: string; rows: LabelRow[] } | null> {
  const db = tx ?? (await getDb()); const bid = session.business!.id;
  const [doc] = await db.execute<{ id: number; doc_no: string | null; type: string }>(sql`
    select id, doc_no, type from documents where id = ${documentId} and business_id = ${bid} and type in ('purchase', 'opening_stock', 'stock_adjustment', 'production')`);
  if (!doc) return null;
  const r = await db.execute<Raw & { layer_qty: string; layer_lot: string | null; layer_expiry: string | null; layer_mfg: string | null; n: number }>(sql`${SELECT},
      null::text as lot, null::text as expiry, null::text as mfg, g.qty::text as layer_qty, g.lot as layer_lot, g.expiry::text as layer_expiry, g.mfg::text as layer_mfg, g.n::int as n
    from (select variation_id, lot_number as lot, expiry_date as expiry, mfg_date as mfg, sum(qty_in) as qty, min(id) as n
          from stock_layers where source_document_id = ${documentId} and business_id = ${bid} and qty_in > 0 group by variation_id, lot_number, expiry_date, mfg_date) g
    join variations v on v.id = g.variation_id join products p on p.id = v.product_id left join units u on u.id = p.unit_id
    where v.business_id = ${bid} order by g.n limit 400`);
  return { docNo: doc.doc_no, type: doc.type, rows: r.map((x) => toLabelRow(x, { key: `v${x.variation_id}-l${x.n}`, qty: labelCount(x.layer_qty, !!x.by_weight), batch: x.layer_lot, expiry: x.layer_expiry, packed: x.layer_mfg })) };
}

/** IMEI / serial labels: one label per unit, the barcode holds the serial number (the POS finds the unit by scanning it). */
export async function labelRowsForSerials(session: Session, serialIds: number[]): Promise<LabelRow[]> {
  const ids = cleanIds(serialIds);
  if (!ids.length) return [];
  const db = await getDb(); const bid = session.business!.id;
  const r = await db.execute<Raw & { serial_id: number; serial_number: string }>(sql`${SELECT},
      null::text as lot, null::text as expiry, null::text as mfg, ps.id::int as serial_id, ps.serial_number
    from product_serials ps join variations v on v.id = ps.variation_id join products p on p.id = v.product_id left join units u on u.id = p.unit_id
    where ps.business_id = ${bid} and ps.id in (${idList(ids)}) order by ps.id`);
  return r.map((x) => ({ ...toLabelRow(x, { key: `s${x.serial_id}`, batch: null, expiry: null, packed: null }), code: x.serial_number, barcodeType: null, hasBarcode: true, serial: true }));
}

/** Price groups a row's price can be taken from (none → the picker is hidden). */
export async function labelPriceGroups(session: Session) {
  const r = await (await getDb()).execute<{ id: number; name: string }>(sql`select id, name from price_groups where business_id = ${session.business!.id} and deleted_at is null and is_active order by name`);
  return r.map((x) => ({ id: Number(x.id), name: x.name }));
}

// ---------- barcodes: one product per code, and the shop's own generated codes ----------
/**
 * A barcode may sit on one item only (index `variations_barcode_uq`): a scan must find exactly one product. Throws a
 * message naming the product that already has it. `exceptIds` = the variations being saved now.
 */
export async function assertBarcodeFree(tx: Tx, businessId: number, barcode: string | null | undefined, exceptIds: number[] = [], field = "barcode") {
  const code = barcode?.trim();
  if (!code) return;
  const [dup] = await tx.execute<{ product: string; variation: string }>(sql`
    select p.name as product, v.name as variation from variations v join products p on p.id = v.product_id
    where v.business_id = ${businessId} and v.deleted_at is null and v.barcode = ${code} ${exceptIds.length ? sql`and v.id not in (${idList(exceptIds)})` : sql``} limit 1`);
  if (dup) throw new AppError(`Barcode ${code} is already on "${dup.product}${dup.variation && dup.variation !== "DEFAULT" ? ` - ${dup.variation}` : ""}" — a barcode can be on one item only`, field);
}

/** 00 on the website; a PC's number (S3 → 03) in the desktop app, so two PCs never make the same code while apart. */
async function nodeDigits(tx: Tx): Promise<number> {
  const [r] = await tx.execute<{ n: string | null }>(sql`select sync_node() as n`);
  const m = /(\d+)/.exec(r?.n ?? "");
  return m ? Number(m[1]) % 100 : 0;
}

/**
 * The next in-store EAN-13 (lib/barcode/ean.ts `instoreEan13`). The running number comes from the business's number
 * sequence (`number_sequences`, doc type "barcode", row-locked by `nextNumber`) — never worked out in JS. A number whose
 * code is somehow already on a product is skipped. Call inside a transaction.
 */
export async function nextInstoreBarcode(tx: Tx, businessId: number): Promise<string> {
  const node = await nodeDigits(tx);
  for (let i = 0; i < 200; i++) {
    const seq = Number(/(\d+)$/.exec(await nextNumber(tx as never, { businessId, locationId: null, docType: "barcode" }))?.[1] ?? NaN);
    const code = instoreEan13(seq, node);
    const [taken] = await tx.execute<{ id: number }>(sql`select id from variations where business_id = ${businessId} and barcode = ${code} and deleted_at is null limit 1`);
    if (!taken) return code;
  }
  throw new AppError("Could not find a free barcode number — try again");
}

/** Give an in-store barcode to each of these items that has none. Returns variation id → new barcode. */
export async function generateBarcodes(tx: Tx, session: Session, variationIds: number[]): Promise<Record<number, string>> {
  const bid = session.business!.id;
  const ids = cleanIds(variationIds, 500);
  if (!ids.length) return {};
  const todo = await tx.execute<{ id: number }>(sql`select id from variations where business_id = ${bid} and deleted_at is null and id in (${idList(ids)}) and coalesce(btrim(barcode), '') = '' order by id for update`);
  const out: Record<number, string> = {};
  for (const v of todo) {
    const code = await nextInstoreBarcode(tx, bid);
    await tx.execute(sql`update variations set barcode = ${code}, updated_at = now() where id = ${v.id}`);
    out[Number(v.id)] = code;
  }
  if (todo.length) await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "variation", entityId: Number(todo[0]!.id), action: "barcodes_generated", changes: out });
  return out;
}

// ---------- weighing-scale labels (Settings › Labels) ----------
export async function saveScaleBarcode(tx: Tx, session: Session, input: ScaleBarcode) {
  const v = scaleBarcodeSchema.parse(input);
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{scaleBarcode}', ${JSON.stringify(v)}::jsonb), updated_at = now() where id = ${session.business!.id}`);
  await logEvent(tx, { businessId: session.business!.id, userId: session.user.id, entity: "label_settings", entityId: session.business!.id, action: "scale_barcode", changes: v });
  return v;
}

// ---------- which template the other modules' labels use (Settings › Labels) ----------
/** The used-phone price tag / repair sticker template choices (lib/label-kinds.ts), checked against the shop's templates. */
export async function saveLabelUses(tx: Tx, session: Session, input: LabelUses) {
  const bid = session.business!.id;
  const v = labelUsesSchema.parse(input);
  for (const k of LABEL_USES) {
    const c = v[k];
    if (typeof c !== "number") continue;
    const [t] = await tx.execute<{ id: number }>(sql`select id from label_templates where id = ${c} and business_id = ${bid}`);
    if (!t) throw new AppError("That template no longer exists", k);
  }
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{labelUses}', ${JSON.stringify(v)}::jsonb), updated_at = now() where id = ${bid}`);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "label_settings", entityId: bid, action: "label_uses", changes: v });
  return v;
}

// ---------- label printers (TSPL / ZPL) through the print queue ----------
export type LabelPrinterRow = { id: number; name: string; locationId: number | null; connection: string; ip: string | null; port: number; cfg: LabelPrinter };

/** Active label printers (profile tspl / zpl) the user's locations can use. */
export async function labelPrinters(session: Session, tx?: Tx): Promise<LabelPrinterRow[]> {
  const db = tx ?? (await getDb());
  const r = await db.execute<{ id: number; name: string; location_id: number | null; connection: string; ip: string | null; port: number; profile: string; dpi: number; darkness: number; speed: number; ox: string; oy: string; gap: string | null }>(sql`
    select id, name, location_id, connection, ip_address as ip, port, profile, dpi, darkness, speed, offset_x_mm::text as ox, offset_y_mm::text as oy, label_gap_mm::text as gap
    from printers where business_id = ${session.business!.id} and is_active and profile in ('tspl', 'zpl') order by name`);
  return r.filter((p) => p.location_id == null || session.permissions.has("location.access_all") || session.locationIds.includes(Number(p.location_id))).map((p) => ({
    id: Number(p.id), name: p.name, locationId: p.location_id == null ? null : Number(p.location_id), connection: p.connection, ip: p.ip, port: Number(p.port),
    cfg: { profile: isLabelProfile(p.profile) ? p.profile : "tspl", dpi: Number(p.dpi) === 300 ? 300 : 203, darkness: Number(p.darkness), speed: Number(p.speed), offsetXMm: Number(p.ox), offsetYMm: Number(p.oy), gapMm: p.gap == null ? null : Number(p.gap) },
  }));
}

/** What the "Print to label printer" box needs to know about a printer (components/print/LabelPrinterBox.tsx). */
export const labelPrinterOption = (p: LabelPrinterRow) => ({ id: p.id, name: p.name, profile: p.cfg.profile, dpi: p.cfg.dpi, connection: p.connection, queued: !notQueueable(p) });

async function labelPrinter(tx: Tx, session: Session, printerId: number) {
  const p = (await labelPrinters(session, tx)).find((x) => x.id === printerId);
  if (!p) throw new AppError("Pick a label printer (Settings › Printers, command profile TSPL or ZPL)", "printerId");
  const [loc] = await tx.execute<{ id: number }>(sql`select coalesce(${p.locationId}, (select id from locations where business_id = ${session.business!.id} order by id limit 1)) as id`);
  if (!loc?.id) throw new AppError("Give the printer a location first");
  return { ...p, jobLocationId: Number(loc.id) };
}

/**
 * The commands for a run on a given printer — what goes in the queue, what "Download .prn" saves and what a USB
 * printer on this computer is sent. `glyphs` = the lines in other scripts as pictures the browser drew at this
 * printer's dpi (lib/print/bitmap.ts); without one, a line is printed with the currency code or left out.
 */
export function labelRunCommands(session: Session, cfg: LabelPrinter, template: LabelTemplate, items: ThermalItem[], glyphs?: GlyphWire[] | null) {
  const b = session.business!;
  const sym = b.currencySymbol ?? "";
  const { job, labels, skippedLines } = buildThermalJob(template, items, { shop: b.name, sym }, cfg.gapMm, { dpi: cfg.dpi, glyphs: glyphMap(glyphs), asciiSym: thermalSym(sym, b.currencyCode) });
  if (!labels) throw new AppError("Set how many labels to print");
  return { commands: encodeLabels(job, cfg), labels, skippedLines };
}

/** Why a printer can't take a queued job (it has no network address / it is plugged into a computer), or null. A Bluetooth one is printed by the device it is paired with. */
function notQueueable(p: { connection: string; ip: string | null }) {
  if (p.connection === "usb_local") return "This label printer is plugged into a computer — print from Chrome or Edge on that computer, or use Download .prn";
  if (p.connection === "bluetooth") return null;
  if (p.connection !== "network" || !p.ip) return "This label printer has no network address — set its IP in Settings › Printers, or use Download .prn";
  return null;
}

/**
 * Queue a label run on a network or Bluetooth label printer (`print_jobs.kind = 'label'`; the shop PC / print agent, or
 * the device the Bluetooth printer is paired with, sends the commands as they are — lib/print/bytes.ts). Returns the job id, how many labels, and how many lines were left out
 * (another script with no picture for it). `items` may be product labels or labels already placed (lib/label-kinds.ts).
 */
export async function queueLabelPrint(tx: Tx, session: Session, input: { printerId: number; template: LabelTemplate; items: ThermalItem[]; glyphs?: GlyphWire[] | null }) {
  const p = await labelPrinter(tx, session, input.printerId);
  const why = notQueueable(p);
  if (why) throw new AppError(why);
  const template = labelTemplateSchema.parse(input.template);
  if (template.media !== "roll") throw new AppError("A label printer needs a roll template — pick one (or print this sheet from the browser)");
  const { commands, labels, skippedLines } = labelRunCommands(session, p.cfg, template, input.items, input.glyphs);
  const jobId = await enqueueJob(tx, { businessId: session.business!.id, locationId: p.jobLocationId, printerId: p.id, kind: "label", payload: labelPayloadForQueue(commands),
    previewText: `${labels} label${labels === 1 ? "" : "s"} · ${template.name}`, refTable: "printers", refId: p.id });
  return { jobId, labels, skippedLines, locationId: p.jobLocationId };
}

const TEST_ITEM: LabelRunItem = { key: "test", variationId: null, product: "TEST LABEL", variation: null, sku: "TEST-0001", code: "TEST-0001", priceInc: "123.45", priceExc: "123.45", qty: 1 };

/** The test label / calibrate commands for a printer, sized by the shop's default roll template (else 50 × 25 mm). */
export async function labelPrinterTool(tx: Tx, session: Session, printerId: number, what: "test" | "calibrate") {
  const p = await labelPrinter(tx, session, printerId);
  const list = await selectTemplates(tx, session.business!.id);
  const t = list.find((x) => x.isDefault && x.media === "roll") ?? list.find((x) => x.media === "roll") ?? FALLBACK_TEMPLATE;
  if (what === "calibrate") {
    if (t.rollMark === "continuous") throw new AppError("A continuous roll has no gap to find — nothing to calibrate");
    return { printer: p, template: t, commands: calibrateLabels({ widthMm: buildThermalJob(t, [], { shop: "", sym: "" }).job.widthMm, heightMm: t.labelHMm, gapMm: p.cfg.gapMm ?? t.rollGapMm, mark: t.rollMark }, p.cfg) };
  }
  const tpl: LabelTemplate = { ...t, barcodeType: "C128", showCodeText: true, fields: normalizeFields([{ key: "name", on: true, size: "M", bold: true }, { key: "barcode", on: true, size: "M", bold: false }, { key: "price", on: true, size: "L", bold: true }]) };
  const { commands } = labelRunCommands(session, p.cfg, tpl, [{ ...TEST_ITEM, product: `TEST ${p.name}`.replace(/[^\x20-\x7e]/g, "").slice(0, 24), qty: t.across }]);
  return { printer: p, template: t, commands };
}

/** Queue a test label or a calibration on a network label printer. */
export async function queueLabelPrinterTool(tx: Tx, session: Session, printerId: number, what: "test" | "calibrate") {
  const { printer, commands, template } = await labelPrinterTool(tx, session, printerId, what);
  const why = notQueueable(printer);
  if (why) throw new AppError(why);
  const jobId = await enqueueJob(tx, { businessId: session.business!.id, locationId: printer.jobLocationId, printerId: printer.id, kind: "label", payload: labelPayloadForQueue(commands),
    previewText: `${what === "test" ? "Test label" : "Calibrate"} · ${template.name}`, refTable: "printers", refId: printer.id });
  return { jobId, locationId: printer.jobLocationId };
}
