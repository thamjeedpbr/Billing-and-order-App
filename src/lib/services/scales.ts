import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { assertServerSession, type Session } from "@/lib/auth/session";
import { logEvent } from "@/lib/db/log";
import { scaleBarcodeOf } from "@/lib/barcode/scan-settings";
import type { ScaleJobPayload } from "@/lib/db/schema";
import type { Tx } from "./stock";
import { fingerprint, itemsForScale, nextFreePlus, normalisePlu, pendingChanges, scaleItemName, snapshotOf, type ScaleItem } from "@/lib/scales/items";
import { buildFrames, templateProblems } from "@/lib/scales/template";
import { buildFile, fileNameOf } from "@/lib/scales/file";
import { CONNECTIONS, fileFormatOf, fileFormatSchema, FILE_PRESETS, scaleModuleOf, scaleModuleSchema, tcpOf, tcpSchema, type ScaleConnection, type ScaleDeviceSettings, type ScaleFileFormat } from "@/lib/scales/types";

/**
 * docs/35 — Weighing scales (module `scales`). Not a "use server" file: `app/(app)/scales/actions.ts` wraps the writes
 * (Zod → permission → one transaction here); the agent routes (`/api/scales/jobs/*`) call claim / ack.
 *
 * Items: a product ticked "On the weighing scale" (`products.on_scale`) goes to the scales with each of its active
 * variations that has a scale code (`variations.scale_plu`). A scale gets the items of its categories (none = all),
 * priced from its price group (else the selling price), tax included.
 */

const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
const textB64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

type ItemRow = { variation_id: number; product_id: number; plu: string | null; pname: string; vname: string; sku: string; barcode: string | null; category_id: number | null; category: string | null; price: string; weighed: boolean; shelf: number | null; tare: string | null };

/** Every item on the scales (with a code), priced for `priceGroupId`. `missing` = on the scale but no code yet. */
export async function scaleItems(db: Tx, businessId: number, opts: { priceGroupId?: number | null; includeMissing?: boolean } = {}) {
  const group = opts.priceGroupId ?? null;
  const rows = await db.execute<ItemRow>(sql`
    select v.id as variation_id, p.id as product_id, v.scale_plu as plu, p.name as pname, v.name as vname, v.sku, v.barcode, p.category_id, c.name as category,
      coalesce(${group == null ? sql`null` : sql`(select case when vp.price_type = 'percentage' then round(v.sell_price_inc * (1 - vp.value / 100), 2) else vp.value end
        from variation_prices vp where vp.variation_id = v.id and vp.price_group_id = ${group})`}, v.sell_price_inc)::text as price,
      p.sold_by_weight as weighed, p.scale_shelf_days as shelf, p.default_tare_g::text as tare
    from variations v join products p on p.id = v.product_id left join categories c on c.id = p.category_id
    where v.business_id = ${businessId} and p.on_scale and v.deleted_at is null and p.deleted_at is null and p.is_active and v.is_active
      ${opts.includeMissing ? sql`` : sql`and v.scale_plu is not null`}
    order by (v.scale_plu is null), length(v.scale_plu), v.scale_plu, p.name`);
  const items: ScaleItem[] = [], missing: Array<{ variationId: number; productId: number; name: string; sku: string }> = [];
  for (const r of rows) {
    const base = { variationId: Number(r.variation_id), productId: Number(r.product_id), name: scaleItemName(r.pname, r.vname), sku: r.sku };
    if (!r.plu) { missing.push(base); continue; }
    items.push({ ...base, plu: r.plu, barcode: r.barcode, categoryId: r.category_id == null ? null : Number(r.category_id), category: r.category,
      price: r.price ?? "0", weighed: Boolean(r.weighed), shelfDays: r.shelf == null ? null : Number(r.shelf), tareG: r.tare == null ? null : Number(r.tare) });
  }
  return { items, missing };
}

// ───────────────────────────── devices ─────────────────────────────

export type ScaleDevice = {
  id: number; locationId: number; location: string; name: string; section: string | null; brand: string | null; model: string | null;
  connection: ScaleConnection; ipAddress: string | null; port: number | null; folderPath: string | null; priceGroupId: number | null; categoryIds: number[];
  settings: ScaleDeviceSettings; isActive: boolean; lastSentAt: Date | null; lastStatus: string | null; lastError: string | null; sentSnapshot: Record<string, string>;
};
type DeviceRow = { id: number; location_id: number; location: string; name: string; section: string | null; brand: string | null; model: string | null; connection: ScaleConnection; ip_address: string | null; port: number | null; folder_path: string | null; price_group_id: number | null; category_ids: number[] | null; settings: ScaleDeviceSettings | null; is_active: boolean; last_sent_at: Date | null; last_status: string | null; last_error: string | null; sent_snapshot: Record<string, string> | null };
const toDevice = (r: DeviceRow): ScaleDevice => ({
  id: Number(r.id), locationId: Number(r.location_id), location: r.location, name: r.name, section: r.section, brand: r.brand, model: r.model, connection: r.connection,
  ipAddress: r.ip_address, port: r.port == null ? null : Number(r.port), folderPath: r.folder_path, priceGroupId: r.price_group_id == null ? null : Number(r.price_group_id),
  categoryIds: (r.category_ids ?? []).map(Number), settings: r.settings ?? {}, isActive: r.is_active, lastSentAt: r.last_sent_at ? new Date(r.last_sent_at) : null,
  lastStatus: r.last_status, lastError: r.last_error, sentSnapshot: r.sent_snapshot ?? {},
});
const DEVICE_COLS = sql`d.id, d.location_id, l.name as location, d.name, d.section, d.brand, d.model, d.connection, d.ip_address, d.port, d.folder_path, d.price_group_id, d.category_ids, d.settings, d.is_active, d.last_sent_at, d.last_status, d.last_error, d.sent_snapshot`;

export async function listScaleDevices(db: Tx, businessId: number, opts: { locationId?: number | null; activeOnly?: boolean } = {}): Promise<ScaleDevice[]> {
  const rows = await db.execute<DeviceRow>(sql`select ${DEVICE_COLS} from scale_devices d join locations l on l.id = d.location_id
    where d.business_id = ${businessId} and d.deleted_at is null ${opts.locationId ? sql`and d.location_id = ${opts.locationId}` : sql``} ${opts.activeOnly ? sql`and d.is_active` : sql``}
    order by d.is_active desc, l.name, d.name`);
  return rows.map(toDevice);
}
export async function getScaleDevice(db: Tx, businessId: number, id: number): Promise<ScaleDevice | null> {
  const [r] = await db.execute<DeviceRow>(sql`select ${DEVICE_COLS} from scale_devices d join locations l on l.id = d.location_id where d.id = ${id} and d.business_id = ${businessId} and d.deleted_at is null`);
  return r ? toDevice(r) : null;
}

const optText = (max: number) => z.preprocess((v) => (v === "" || v == null ? null : String(v).trim()), z.string().max(max).nullable());
const HOST = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$|^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

export const scaleDeviceSchema = z.object({
  id: z.coerce.number().int().positive().nullable().default(null),
  name: z.string().trim().min(1, "Required").max(60),
  locationId: z.coerce.number().int().positive("Pick a location"),
  section: optText(60), brand: optText(60), model: optText(60),
  connection: z.enum(["file", "folder", "tcp"]),
  ipAddress: optText(253),
  port: z.preprocess((v) => (v === "" || v == null ? null : Number(v)), z.number().int().min(1, "1 to 65535").max(65535, "1 to 65535").nullable()),
  folderPath: optText(400),
  priceGroupId: z.preprocess((v) => (v === "" || v == null ? null : Number(v)), z.number().int().positive().nullable()),
  categoryIds: z.array(z.coerce.number().int().positive()).max(200).default([]),
  isActive: z.boolean().default(true),
  file: fileFormatSchema,
  tcp: tcpSchema,
}).superRefine((v, ctx) => {
  if (v.connection === "tcp") {
    if (!v.ipAddress) ctx.addIssue({ code: "custom", path: ["ipAddress"], message: "The scale's IP address (on the scale's network menu)" });
    else if (!HOST.test(v.ipAddress)) ctx.addIssue({ code: "custom", path: ["ipAddress"], message: "Not an IP address, e.g. 192.168.1.50" });
    if (!v.port) ctx.addIssue({ code: "custom", path: ["port"], message: "The scale's port (in its manual)" });
    if (!v.tcp.line.trim()) ctx.addIssue({ code: "custom", path: ["tcp.line"], message: "What the scale expects for one item (from its manual)" });
    for (const [k, t] of [["tcp.line", v.tcp.line], ["tcp.header", v.tcp.header], ["tcp.footer", v.tcp.footer], ["tcp.deleteLine", v.tcp.deleteLine]] as const) {
      const bad = templateProblems(t);
      if (bad.length) ctx.addIssue({ code: "custom", path: [k], message: `Unknown ${bad.join(", ")}` });
    }
  }
  if (v.connection === "folder" && !v.folderPath) ctx.addIssue({ code: "custom", path: ["folderPath"], message: "The folder on the shop PC, e.g. C:\\ScaleImport" });
  if (v.connection === "folder" && v.folderPath && /(^|[\\/])\.\.([\\/]|$)/.test(v.folderPath)) ctx.addIssue({ code: "custom", path: ["folderPath"], message: "Give the folder's full path" });
});
export type ScaleDeviceInput = z.infer<typeof scaleDeviceSchema>;

export async function saveScaleDevice(tx: Tx, session: Session, input: ScaleDeviceInput): Promise<{ id: number }> {
  const bid = session.business!.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where id = ${input.locationId} and business_id = ${bid}`);
  if (!loc) throw new AppError("Pick a location", "locationId");
  if (input.priceGroupId) {
    const [g] = await tx.execute<{ id: number }>(sql`select id from price_groups where id = ${input.priceGroupId} and business_id = ${bid} and deleted_at is null`);
    if (!g) throw new AppError("Pick a price group", "priceGroupId");
  }
  const cats = [...new Set(input.categoryIds)];
  if (cats.length) {
    const ok = await tx.execute<{ id: number }>(sql`select id from categories where business_id = ${bid} and id in (${sql.join(cats.map((c) => sql`${c}`), sql`, `)})`);
    if (ok.length !== cats.length) throw new AppError("Pick valid categories", "categoryIds");
  }
  const settings: ScaleDeviceSettings = { file: input.file, tcp: input.tcp };
  const keepNet = input.connection === "tcp", keepFolder = input.connection === "folder";
  const cols = {
    name: input.name, location_id: input.locationId, section: input.section, brand: input.brand, model: input.model, connection: input.connection,
    ip_address: keepNet ? input.ipAddress : null, port: keepNet ? input.port : null, folder_path: keepFolder ? input.folderPath : null,
    price_group_id: input.priceGroupId, category_ids: JSON.stringify(cats), settings: JSON.stringify(settings), is_active: input.isActive,
  };
  let id: number;
  if (input.id) {
    const before = await getScaleDevice(tx, bid, input.id);
    if (!before) throw new AppError("This scale was removed");
    // the scale now gets other items or prices: what it holds is no longer known to match
    const reset = before.priceGroupId !== input.priceGroupId || JSON.stringify(before.categoryIds) !== JSON.stringify(cats) || before.connection !== input.connection;
    await tx.execute(sql`update scale_devices set name = ${cols.name}, location_id = ${cols.location_id}, section = ${cols.section}, brand = ${cols.brand}, model = ${cols.model},
      connection = ${cols.connection}, ip_address = ${cols.ip_address}, port = ${cols.port}, folder_path = ${cols.folder_path}, price_group_id = ${cols.price_group_id},
      category_ids = ${cols.category_ids}::jsonb, settings = ${cols.settings}::jsonb, is_active = ${cols.is_active}, updated_at = now()
      ${reset ? sql`, sent_snapshot = '{}'::jsonb` : sql``}
      where id = ${input.id} and business_id = ${bid}`);
    // a queued send was built for the old set-up
    await tx.execute(sql`update scale_jobs set status = 'cancelled', last_error = 'The scale was changed' where scale_id = ${input.id} and status = 'queued'`);
    id = input.id;
  } else {
    const [r] = await tx.execute<{ id: number }>(sql`insert into scale_devices (business_id, location_id, name, section, brand, model, connection, ip_address, port, folder_path, price_group_id, category_ids, settings, is_active)
      values (${bid}, ${cols.location_id}, ${cols.name}, ${cols.section}, ${cols.brand}, ${cols.model}, ${cols.connection}, ${cols.ip_address}, ${cols.port}, ${cols.folder_path}, ${cols.price_group_id}, ${cols.category_ids}::jsonb, ${cols.settings}::jsonb, ${cols.is_active}) returning id`);
    id = Number(r!.id);
  }
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "scale_device", entityId: id, action: input.id ? "updated" : "created" });
  return { id };
}

export async function deleteScaleDevice(tx: Tx, session: Session, id: number) {
  const bid = session.business!.id;
  const r = await tx.execute<{ id: number }>(sql`update scale_devices set deleted_at = now(), is_active = false where id = ${id} and business_id = ${bid} and deleted_at is null returning id`);
  if (!r.length) throw new AppError("This scale was already removed");
  await tx.execute(sql`update scale_jobs set status = 'cancelled', last_error = 'The scale was removed' where scale_id = ${id} and status in ('queued', 'failed')`);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "scale_device", entityId: id, action: "deleted" });
  return { id };
}

// ───────────────────────────── items: which go on the scales, their codes ─────────────────────────────

async function usedPlus(tx: Tx, bid: number): Promise<string[]> {
  return (await tx.execute<{ plu: string }>(sql`select scale_plu as plu from variations where business_id = ${bid} and deleted_at is null and scale_plu is not null`)).map((r) => r.plu);
}

/** Put products on the scales (or take them off). Putting on gives every variation without a code the next free one. */
export async function setOnScale(tx: Tx, session: Session, input: { productIds: number[]; on: boolean }) {
  const bid = session.business!.id;
  const ids = [...new Set(input.productIds)].slice(0, 500);
  if (!ids.length) return { changed: 0, coded: 0 };
  const list = sql.join(ids.map((n) => sql`${n}`), sql`, `);
  const r = await tx.execute<{ id: number }>(sql`update products set on_scale = ${input.on}, updated_at = now() where business_id = ${bid} and deleted_at is null and id in (${list}) returning id`);
  let coded = 0;
  if (input.on) coded = (await fillMissingCodes(tx, session, ids)).coded;
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "scale_items", entityId: 0, action: input.on ? "added" : "removed", changes: { productIds: ids } });
  return { changed: r.length, coded };
}

/** Give a code to every scale item that has none (only these products when given), from Settings › pluStart. */
export async function fillMissingCodes(tx: Tx, session: Session, productIds?: number[]) {
  const bid = session.business!.id;
  const want = await tx.execute<{ id: number }>(sql`select v.id from variations v join products p on p.id = v.product_id
    where v.business_id = ${bid} and p.on_scale and v.scale_plu is null and v.deleted_at is null and p.deleted_at is null
      ${productIds?.length ? sql`and p.id in (${sql.join(productIds.map((n) => sql`${n}`), sql`, `)})` : sql``}
    order by p.name, v.id for update of v`);
  if (!want.length) return { coded: 0 };
  const start = scaleModuleOf(session.business!.settings as Record<string, unknown> | null).pluStart;
  const codes = nextFreePlus(await usedPlus(tx, bid), start, want.length);
  if (codes.length < want.length) throw new AppError("No free scale codes left");
  for (const [n, v] of want.entries()) await tx.execute(sql`update variations set scale_plu = ${codes[n]!}, updated_at = now() where id = ${v.id}`);
  return { coded: want.length };
}

export const scaleItemEditSchema = z.object({
  variationId: z.coerce.number().int().positive(),
  plu: z.preprocess((v) => (v === "" || v == null ? null : String(v).trim()), z.string().nullable()),
  shelfDays: z.preprocess((v) => (v === "" || v == null ? null : Number(v)), z.number().int().min(0, "0 or more").max(999, "Up to 999").nullable()),
});

/** One row of Scale items: its code (per variation) and use-by days (per product). */
export async function editScaleItem(tx: Tx, session: Session, input: z.infer<typeof scaleItemEditSchema>) {
  const bid = session.business!.id;
  const [v] = await tx.execute<{ id: number; product_id: number }>(sql`select id, product_id from variations where id = ${input.variationId} and business_id = ${bid} and deleted_at is null`);
  if (!v) throw new AppError("This item was removed");
  const plu = input.plu == null ? null : normalisePlu(input.plu);
  if (input.plu != null && !plu) throw new AppError("A scale code is 1 to 7 digits", "plu");
  await assertPluFree(tx, bid, plu, Number(v.id));
  await tx.execute(sql`update variations set scale_plu = ${plu}, updated_at = now() where id = ${v.id}`);
  await tx.execute(sql`update products set scale_shelf_days = ${input.shelfDays}, updated_at = now() where id = ${v.product_id}`);
  return { id: Number(v.id) };
}

/** A scale code names one item in the shop: say which item has it before the unique index does. */
export async function assertPluFree(tx: Tx, bid: number, plu: string | null, exceptVariationId: number | null, field = "plu") {
  if (!plu) return;
  const [o] = await tx.execute<{ id: number; name: string }>(sql`select v.id, p.name from variations v join products p on p.id = v.product_id
    where v.business_id = ${bid} and v.deleted_at is null and v.scale_plu = ${plu} ${exceptVariationId ? sql`and v.id <> ${exceptVariationId}` : sql``} limit 1`);
  if (o) throw new AppError(`Scale code ${plu} is already on ${o.name}`, field);
}

/** The product form's scale fields (single products: the code is the core item's). Called inside the product save. */
export async function saveProductScaleFields(tx: Tx, bid: number, productId: number, f: { onScale: boolean; plu: string | null; shelfDays: number | null }, settings: Record<string, unknown> | null) {
  const plu = f.plu == null || f.plu === "" ? null : normalisePlu(f.plu);
  if (f.plu && !plu) throw new AppError("A scale code is 1 to 7 digits", "scalePlu");
  const [core] = await tx.execute<{ id: number }>(sql`select id from variations where product_id = ${productId} and deleted_at is null order by (base_variation_id is not null), id limit 1`);
  await tx.execute(sql`update products set on_scale = ${f.onScale}, scale_shelf_days = ${f.shelfDays} where id = ${productId}`);
  if (!core) return;
  if (plu) {
    await assertPluFree(tx, bid, plu, Number(core.id), "scalePlu");
    await tx.execute(sql`update variations set scale_plu = ${plu} where id = ${core.id}`);
  }
  if (f.onScale) {
    // every variation still without a code gets the next free one
    const want = await tx.execute<{ id: number }>(sql`select id from variations where product_id = ${productId} and deleted_at is null and scale_plu is null order by id`);
    if (want.length) {
      const used = (await tx.execute<{ plu: string }>(sql`select scale_plu as plu from variations where business_id = ${bid} and deleted_at is null and scale_plu is not null`)).map((r) => r.plu);
      const codes = nextFreePlus(used, scaleModuleOf(settings).pluStart, want.length);
      for (const [n, v] of want.entries()) if (codes[n]) await tx.execute(sql`update variations set scale_plu = ${codes[n]!} where id = ${v.id}`);
    }
  }
}

// ───────────────────────────── module settings ─────────────────────────────

export async function saveScaleModuleSettings(tx: Tx, session: Session, input: z.infer<typeof scaleModuleSchema>) {
  const v = scaleModuleSchema.parse(input);
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{scales}', ${JSON.stringify(v)}::jsonb), updated_at = now() where id = ${session.business!.id}`);
  return v;
}

// ───────────────────────────── export, send, test ─────────────────────────────

const ctxOf = (settings: Record<string, unknown> | null | undefined) => ({ itemDigits: scaleBarcodeOf(settings).itemDigits });

/** The import file for one scale (its layout, items and prices), or the shop's whole list in a ready-made layout. */
export async function buildExport(session: Session, opts: { scaleId?: number | null; preset?: string | null }): Promise<{ name: string; content: string; count: number }> {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const settings = session.business!.settings as Record<string, unknown> | null;
  let fmt: ScaleFileFormat, items: ScaleItem[];
  if (opts.scaleId) {
    const d = await getScaleDevice(db, bid, opts.scaleId);
    if (!d) throw new AppError("This scale was removed");
    fmt = fileFormatOf(d.settings);
    items = itemsForScale((await scaleItems(db, bid, { priceGroupId: d.priceGroupId })).items, d.categoryIds);
  } else {
    fmt = (FILE_PRESETS[opts.preset ?? "csv"] ?? FILE_PRESETS.csv!).format;
    items = (await scaleItems(db, bid)).items;
  }
  return { name: fileNameOf(fmt), content: buildFile(items, fmt, ctxOf(settings)), count: items.length };
}

/** What a scale is waiting for: its items now against what it took last time. */
export async function scaleStatus(db: Tx, bid: number, d: ScaleDevice, all?: ScaleItem[]) {
  const base = all ?? (await scaleItems(db, bid, { priceGroupId: d.priceGroupId })).items;
  const items = itemsForScale(base, d.categoryIds);
  const p = pendingChanges(items, d.sentSnapshot);
  return { items, ...p };
}

async function insertJob(tx: Tx, d: ScaleDevice, bid: number, userId: number | null, job: { kind: "send" | "test"; mode: "all" | "changes"; payload: ScaleJobPayload; itemCount: number; snapshot: Record<string, string> }) {
  // a newer send replaces one still waiting (it would put older prices on the scale)
  if (job.kind === "send") await tx.execute(sql`update scale_jobs set status = 'cancelled', last_error = 'Replaced by a newer send' where scale_id = ${d.id} and status = 'queued' and kind = 'send'`);
  const [r] = await tx.execute<{ id: number }>(sql`insert into scale_jobs (business_id, location_id, scale_id, kind, mode, payload, item_count, snapshot, status, created_by)
    values (${bid}, ${d.locationId}, ${d.id}, ${job.kind}, ${job.mode}, ${JSON.stringify(job.payload)}::jsonb, ${job.itemCount}, ${JSON.stringify(job.snapshot)}::jsonb, 'queued', ${userId}) returning id`);
  return Number(r!.id);
}

/** Build and queue one send. `changes`: only items new or changed since the last good send (network scales). */
export async function queueScaleSendFor(tx: Tx, bid: number, settings: Record<string, unknown> | null, d: ScaleDevice, mode: "all" | "changes", userId: number | null): Promise<{ jobId: number; count: number }> {
  if (!d.isActive) throw new AppError(`${d.name} is switched off`);
  if (d.connection === "file") throw new AppError(`${d.name} is set to Export file only — download its file and import it in the scale's software`);
  const st = await scaleStatus(tx, bid, d);
  if (!st.items.length && !st.removed.length) throw new AppError(`No items for ${d.name} — put items on the scale first (Scale items)`);
  if (d.connection === "folder") {
    // a file replaces the scale software's list, so it always carries every item
    const fmt = fileFormatOf(d.settings);
    const content = buildFile(st.items, fmt, ctxOf(settings));
    const jobId = await insertJob(tx, d, bid, userId, { kind: "send", mode: "all", itemCount: st.items.length, snapshot: snapshotOf(st.items),
      payload: { connection: "folder", folder: d.folderPath!, fileName: fileNameOf(fmt), data: textB64(content) } });
    return { jobId, count: st.items.length };
  }
  const tcp = tcpOf(d.settings);
  const removed = tcp.deleteLine.trim() ? st.removed : [];
  const send = mode === "changes" && !st.neverSent ? st.changed : st.items;
  if (mode === "changes" && !st.neverSent && !send.length && !removed.length) throw new AppError(`${d.name} is up to date — nothing changed since the last send`);
  const frames = buildFrames(send, removed, tcp, ctxOf(settings));
  // what the scale will hold after this send
  const after: Record<string, string> = mode === "changes" && !st.neverSent ? { ...d.sentSnapshot, ...snapshotOf(send) } : snapshotOf(st.items);
  for (const plu of removed) delete after[plu];
  if (mode === "all" && !tcp.deleteLine.trim()) for (const plu of st.removed) delete after[plu];
  const jobId = await insertJob(tx, d, bid, userId, { kind: "send", mode: mode === "changes" && !st.neverSent ? "changes" : "all", itemCount: send.length, snapshot: after,
    payload: { connection: "tcp", ip: d.ipAddress!, port: d.port!, frames: frames.map(b64), waitReply: tcp.waitReply, replyTimeoutMs: tcp.replyTimeoutMs, delayMs: tcp.delayMs } });
  return { jobId, count: send.length };
}

export async function queueScaleSend(tx: Tx, session: Session, input: { scaleId: number; mode: "all" | "changes" }) {
  const bid = session.business!.id;
  const d = await getScaleDevice(tx, bid, input.scaleId);
  if (!d) throw new AppError("This scale was removed");
  const r = await queueScaleSendFor(tx, bid, session.business!.settings as Record<string, unknown> | null, d, input.mode, session.user.id);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "scale_device", entityId: d.id, action: "send_queued", changes: { mode: input.mode, items: r.count } });
  return { ...r, locationId: d.locationId };
}

/** Send to every active connected scale (of one location, or all). Scales with nothing to send are skipped. */
export async function queueSendAll(tx: Tx, session: Session, input: { locationId?: number | null; mode: "all" | "changes" }) {
  const bid = session.business!.id;
  const devices = (await listScaleDevices(tx, bid, { locationId: input.locationId, activeOnly: true })).filter((d) => d.connection !== "file");
  const out: Array<{ name: string; ok: boolean; message: string; locationId: number }> = [];
  for (const d of devices) {
    try { const r = await queueScaleSendFor(tx, bid, session.business!.settings as Record<string, unknown> | null, d, input.mode, session.user.id); out.push({ name: d.name, ok: true, message: `${r.count} item${r.count === 1 ? "" : "s"} queued`, locationId: d.locationId }); }
    catch (e) { if (e instanceof AppError) out.push({ name: d.name, ok: false, message: e.message, locationId: d.locationId }); else throw e; }
  }
  return out;
}

/** Check the connection: network = the shop PC opens the scale's port (nothing sent); folder = writes a small test file. */
export async function queueScaleTest(tx: Tx, session: Session, scaleId: number) {
  const bid = session.business!.id;
  const d = await getScaleDevice(tx, bid, scaleId);
  if (!d) throw new AppError("This scale was removed");
  if (d.connection === "file") throw new AppError("Export file only has no connection to test — download the file instead");
  const payload: ScaleJobPayload = d.connection === "tcp"
    ? { connection: "tcp", ip: d.ipAddress!, port: d.port!, frames: [], waitReply: false, replyTimeoutMs: 2000, delayMs: 0 }
    : { connection: "folder", folder: d.folderPath!, fileName: "scale-connection-test.txt", data: textB64(`Connection test from the billing app — ${new Date().toISOString()}\r\nYou can delete this file.\r\n`) };
  const jobId = await insertJob(tx, d, bid, session.user.id, { kind: "test", mode: "all", payload, itemCount: 0, snapshot: {} });
  return { jobId, locationId: d.locationId };
}

export async function cancelScaleJob(tx: Tx, session: Session, jobId: number) {
  const r = await tx.execute<{ id: number }>(sql`update scale_jobs set status = 'cancelled', last_error = 'Cancelled' where id = ${jobId} and business_id = ${session.business!.id} and status in ('queued', 'failed') returning id`);
  if (!r.length) throw new AppError("This send is already done or on its way");
  return { id: jobId };
}

export async function retryScaleJob(tx: Tx, session: Session, jobId: number) {
  const r = await tx.execute<{ id: number; location_id: number }>(sql`update scale_jobs set status = 'queued', attempts = 0, last_error = null where id = ${jobId} and business_id = ${session.business!.id} and status = 'failed' returning id, location_id`);
  if (!r.length) throw new AppError("Only a failed send can be tried again");
  return { id: jobId, locationId: Number(r[0]!.location_id) };
}

export async function listScaleJobs(db: Tx, bid: number, opts: { scaleId?: number | null; limit?: number } = {}) {
  const rows = await db.execute<{ id: number; scale_id: number; scale: string; kind: string; mode: string; item_count: number; status: string; attempts: number; last_error: string | null; reply: string | null; created_at: Date; done_at: Date | null; by: string | null }>(sql`
    select j.id, j.scale_id, d.name as scale, j.kind, j.mode, j.item_count, j.status, j.attempts, j.last_error, j.reply, j.created_at, j.done_at,
      nullif(trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')), '') as by
    from scale_jobs j join scale_devices d on d.id = j.scale_id left join users u on u.id = j.created_by
    where j.business_id = ${bid} ${opts.scaleId ? sql`and j.scale_id = ${opts.scaleId}` : sql``}
    order by j.id desc limit ${opts.limit ?? 100}`);
  return rows.map((r) => ({ id: Number(r.id), scaleId: Number(r.scale_id), scale: r.scale, kind: r.kind, mode: r.mode, itemCount: Number(r.item_count), status: r.status, attempts: Number(r.attempts),
    lastError: r.last_error, reply: r.reply, createdAt: new Date(r.created_at), doneAt: r.done_at ? new Date(r.done_at) : null, by: r.by }));
}

// ───────────────────────────── the shop PC: claim and report ─────────────────────────────

const MAX_SCALE_ATTEMPTS = 3;
export type ClaimedScaleJob = { id: number; kind: "send" | "test"; scale: string; payload: ScaleJobPayload };

/**
 * Hand queued sends to the shop PC of a location (a print agent) or this PC's own runner (locationId null = all). One
 * statement, skip locked; a claim never reported back is handed out again after 3 minutes; 3 tries.
 */
export async function claimScaleJobs(tx: Tx, who: { businessId: number; locationId: number | null; /** only these scales (Setup D: the ones this PC reaches) */ scaleIds?: number[] }): Promise<ClaimedScaleJob[]> {
  if (who.scaleIds && !who.scaleIds.length) return [];
  const rows = await tx.execute<{ id: number; kind: "send" | "test"; payload: ScaleJobPayload; scale: string }>(sql`
    with c as (
      update scale_jobs set status = 'sent', claimed_at = now(), attempts = attempts + 1
      where id in (
        select j.id from scale_jobs j join scale_devices d on d.id = j.scale_id
        where j.business_id = ${who.businessId} and d.business_id = ${who.businessId} and d.deleted_at is null
          ${who.locationId == null ? sql`` : sql`and j.location_id = ${who.locationId}`}
          ${who.scaleIds ? sql`and d.id in (${sql.join(who.scaleIds.map((n) => sql`${n}`), sql`, `)})` : sql``}
          and j.attempts < ${MAX_SCALE_ATTEMPTS}
          and (j.status = 'queued' or (j.status = 'failed' and j.attempts < ${MAX_SCALE_ATTEMPTS} and j.kind = 'send' and j.claimed_at < now() - interval '1 minute')
               or (j.status = 'sent' and j.claimed_at < now() - interval '3 minutes'))
        order by j.id asc limit 5
        for update of j skip locked)
      returning id, kind, payload, scale_id)
    select c.id, c.kind, c.payload, d.name as scale from c join scale_devices d on d.id = c.scale_id order by c.id`);
  return rows.map((r) => ({ id: Number(r.id), kind: r.kind, payload: r.payload, scale: r.scale }));
}

/** The PC reports a send. A good send records what the scale now holds; a test only records that it answered. */
export async function ackScaleJob(tx: Tx, who: { businessId: number; locationId: number | null }, jobId: number, ok: boolean, error?: string | null, reply?: string | null): Promise<boolean> {
  const [j] = await tx.execute<{ id: number; scale_id: number; kind: string; snapshot: Record<string, string>; attempts: number }>(sql`
    update scale_jobs set status = ${ok ? "done" : "failed"}, last_error = ${ok ? null : (error ?? "failed").slice(0, 500)}, reply = ${reply ? reply.slice(0, 2000) : null},
      done_at = case when ${ok} then now() else done_at end
    where id = ${jobId} and business_id = ${who.businessId} and status = 'sent' ${who.locationId == null ? sql`` : sql`and location_id = ${who.locationId}`}
    returning id, scale_id, kind, snapshot, attempts`);
  if (!j) return false;
  const test = j.kind === "test";
  if (ok && !test) await tx.execute(sql`update scale_devices set sent_snapshot = ${JSON.stringify(j.snapshot ?? {})}::jsonb, last_sent_at = now(), last_status = 'sent', last_error = null where id = ${j.scale_id}`);
  else if (ok) await tx.execute(sql`update scale_devices set last_status = 'tested', last_error = null where id = ${j.scale_id}`);
  else await tx.execute(sql`update scale_devices set last_status = ${test ? "test_failed" : "failed"}, last_error = ${(error ?? "failed").slice(0, 500)} where id = ${j.scale_id}`);
  return true;
}

/**
 * Settings › Scale settings › "Send price changes by themselves": when the shop PC asks for work, each connected scale
 * of its location with changes waiting gets a send — at most one a minute per scale, none while one is waiting, and
 * not again within 15 minutes of a failed one (a scale that is off must not fill the log).
 */
export async function queueAutoSends(tx: Tx, who: { businessId: number; locationId: number | null }) {
  const [b] = await tx.execute<{ settings: Record<string, unknown> | null; on: boolean }>(sql`select settings, coalesce((enabled_modules->>'scales')::boolean, false) as on from businesses where id = ${who.businessId}`);
  if (!b?.on || !scaleModuleOf(b.settings).autoSend) return 0;
  const devices = (await listScaleDevices(tx, who.businessId, { locationId: who.locationId, activeOnly: true })).filter((d) => d.connection !== "file");
  if (!devices.length) return 0;
  const recent = new Set((await tx.execute<{ scale_id: number }>(sql`select distinct scale_id from scale_jobs where business_id = ${who.businessId} and kind = 'send'
    and (status in ('queued', 'sent') or created_at > now() - interval '1 minute' or (status = 'failed' and created_at > now() - interval '15 minutes'))`)).map((r) => Number(r.scale_id)));
  let queued = 0;
  const cache = new Map<string, ScaleItem[]>();
  for (const d of devices) {
    if (recent.has(d.id)) continue;
    const key = String(d.priceGroupId ?? "");
    if (!cache.has(key)) cache.set(key, (await scaleItems(tx, who.businessId, { priceGroupId: d.priceGroupId })).items);
    const st = await scaleStatus(tx, who.businessId, d, cache.get(key));
    if (st.neverSent || (!st.changed.length && !st.removed.length)) continue; // the first send is a person's choice
    try { await queueScaleSendFor(tx, who.businessId, b.settings, d, "changes", null); queued++; } catch (e) { if (!(e instanceof AppError)) throw e; }
  }
  return queued;
}

/** Overview cards: every scale with what it is waiting for. */
export async function scalesOverview(session: Session) {
  assertServerSession(session);
  const db = await getDb(); const bid = session.business!.id;
  const [devices, base, jobs] = await Promise.all([listScaleDevices(db, bid), scaleItems(db, bid, { includeMissing: true }), listScaleJobs(db, bid, { limit: 10 })]);
  const byGroup = new Map<string, ScaleItem[]>([["", base.items]]);
  const cards = [];
  for (const d of devices) {
    const key = String(d.priceGroupId ?? "");
    if (!byGroup.has(key)) byGroup.set(key, (await scaleItems(db, bid, { priceGroupId: d.priceGroupId })).items);
    const st = await scaleStatus(db, bid, d, byGroup.get(key));
    cards.push({ device: d, count: st.items.length, changed: st.neverSent ? st.items.length : st.changed.length, removed: st.removed.length, neverSent: st.neverSent });
  }
  const zeroPrice = base.items.filter((i) => Number(i.price) <= 0).length;
  return { cards, itemCount: base.items.length, missing: base.missing, zeroPrice, jobs, connections: CONNECTIONS };
}

export { fingerprint };

/** Products not on the scale yet, for "Add items" (weighed ones first). */
export async function searchScaleCandidates(db: Tx, bid: number, q: string) {
  const term = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await db.execute<{ id: number; name: string; sku: string; weighed: boolean; category: string | null; price: string }>(sql`
    select p.id, p.name, p.sku, p.sold_by_weight as weighed, c.name as category,
      (select v.sell_price_inc::text from variations v where v.product_id = p.id and v.deleted_at is null order by (v.base_variation_id is not null), v.id limit 1) as price
    from products p left join categories c on c.id = p.category_id
    where p.business_id = ${bid} and p.deleted_at is null and p.is_active and not p.on_scale and p.type <> 'combo' and not p.not_for_selling
      ${q ? sql`and (p.name ilike ${term} or p.sku ilike ${term} or c.name ilike ${term})` : sql``}
    order by p.sold_by_weight desc, p.name limit 40`);
  return rows.map((r) => ({ id: Number(r.id), name: r.name, sku: r.sku, weighed: r.weighed, category: r.category, price: r.price ?? "0" }));
}
