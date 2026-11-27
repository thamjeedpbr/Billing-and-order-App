"use server";
import { revalidatePath } from "next/cache";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { can, requirePermission } from "@/lib/auth/session";
import {
  addRefurbishCostTx, buyDeviceTx, buyRegister, buySchema, cancelBuyTx, checkImeiTx, editBuyPriceTx, editPriceSchema, listDevices, markInRepairTx,
  refurbishSchema, returnSchema, buyerReturnSchema, buyerReturnTx, cleanDeviceFilter, returnToSellerTx, setListedTx, updateDetailsSchema, updateDetailsTx, getDevice, paySellerSchema, paySellerTx, priceHint, modelMemory, ID_TYPE_CODE,
} from "@/lib/services/used-devices";
import { usedDeviceSettings, type UsedDeviceSettings } from "@/lib/services/used-devices-config";
import { businessCountry } from "@/lib/countries";
import { normalizePhone } from "@/lib/phone";
import { copySellerIdProof, reverseReturnSchema, reverseUsedReturnTx, sellerIdProofs, setSellerIdVerifiedTx } from "@/lib/services/used-devices-money";
import { shareTemplatesOf } from "@/lib/share-templates";
import { logEvent } from "@/lib/db/log";

/** Used devices (modules/used-devices.md): thin `action()` wrappers — Zod → `used_devices.*` permission → service in one transaction. */
const touch = (serialId?: number) => { revalidatePath("/used-devices"); if (serialId) revalidatePath(`/used-devices/${serialId}`); revalidatePath("/inventory", "layout"); };
const idOnly = z.object({ serialId: z.coerce.number().int() });

export const buyDevice = action({
  schema: buySchema, permission: "used_devices.buy",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => buyDeviceTx(tx, session, input));
    touch(r.serialId); revalidatePath("/purchases"); revalidatePath("/contacts", "layout");
    return r;
  },
});

/** Live check on the buy screen: Luhn, already in stock (blocked), sold before (a note). */
export const checkImei = action({
  schema: z.object({ imei: z.string().trim().min(1), notAPhone: z.boolean().default(false) }), permission: "used_devices.buy",
  run: async ({ imei, notAPhone }, session) => checkImeiTx(await getDb(), session.business!.id, imei, notAPhone),
});

/** Seller look-up by mobile on the buy screen (no contacts permission needed to buy a phone). */
export const findSeller = action({
  schema: z.object({ mobile: z.string().trim().min(6) }), permission: "used_devices.buy",
  run: async ({ mobile }, session) => {
    const db = await getDb();
    const ph = normalizePhone(mobile, businessCountry(session.business));
    if (!ph.ok || !ph.value) return null;
    const [c] = await db.select({ id: s.contacts.id, name: s.contacts.displayName, mobile: s.contacts.mobile, kind: s.contacts.kind, notes: s.contacts.notes, idType: s.contacts.idType, idNumber: s.contacts.idNumber, idVerifiedAt: s.contacts.idVerifiedAt }).from(s.contacts)
      .where(and(eq(s.contacts.businessId, session.business!.id), eq(s.contacts.mobile, ph.value), isNull(s.contacts.deletedAt), eq(s.contacts.isDefault, false))).orderBy(s.contacts.id).limit(1);
    if (!c) return null;
    // the last ID this person showed us (from their latest buy)
    const [last] = await db.execute<{ t: string | null; n: string | null; a: string | null }>(sql`
      select meta->'usedDevice'->>'idProofType' as t, meta->'usedDevice'->>'idProofNumber' as n, meta->'usedDevice'->>'sellerAddress' as a from documents
       where business_id = ${session.business!.id} and contact_id = ${c.id} and sub_type = 'used_buy' order by id desc limit 1`);
    const seeId = can(session, "used_devices.view_seller");
    // the contact's own ID (rentals / an earlier buy put it there) first, else the last buy's
    const typeLabel = c.idType ? Object.entries(ID_TYPE_CODE).find(([, v]) => v === c.idType)?.[0] ?? "Other" : null;
    return { id: c.id, name: c.name, mobile: c.mobile, address: seeId ? last?.a ?? null : null,
      idProofType: seeId ? (c.idNumber ? typeLabel : last?.t ?? null) : null, idProofNumber: seeId ? c.idNumber ?? last?.n ?? null : null, idVerified: !!c.idVerifiedAt };
  },
});

export const updateDetails = action({
  schema: updateDetailsSchema, permission: "used_devices.edit",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((tx) => updateDetailsTx(tx, session, input)); touch(r.serialId); return r; },
});

export const setListed = action({
  schema: z.object({ serialId: z.coerce.number().int(), listed: z.boolean() }), permission: "used_devices.edit",
  run: async ({ serialId, listed }, session) => { const db = await getDb(); const r = await db.transaction((tx) => setListedTx(tx, session, serialId, listed)); touch(serialId); return r; },
});

export const addRefurbishCost = action({
  schema: refurbishSchema, permission: "used_devices.refurbish",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((tx) => addRefurbishCostTx(tx, session, input)); touch(input.serialId); if (input.paidNow) revalidatePath("/expenses"); return r; },
});

/** Pay the seller what is still due on the buy (bought "pay later"). */
export const paySeller = action({
  schema: paySellerSchema, permission: "used_devices.buy",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((tx) => paySellerTx(tx, session, input)); touch(input.serialId); revalidatePath("/purchases"); return r; },
});

/** Buy screen: how phones of this brand / model sold before (price suggestion). */
export const modelMemoryAction = action({
  schema: z.object({ brand: z.string().trim().max(60), model: z.string().trim().max(120) }), permission: "used_devices.buy",
  run: async ({ brand, model }, session) => modelMemory(await getDb(), session, brand, model),
});

export const priceHintAction = action({
  schema: z.object({ brand: z.string().trim().max(60), model: z.string().trim().max(120), storage: z.string().trim().max(40).nullable().default(null) }), permission: "used_devices.buy",
  run: async ({ brand, model, storage }, session) => priceHint(await getDb(), session, brand, model, storage),
});

/** Refurbish with Repair on: an internal job for the shop's own phone (the Repair module adds its cost to the phone when delivered). */
export const sendToRepair = action({
  schema: z.object({ serialId: z.coerce.number().int(), problems: z.array(z.string().trim().min(1)).default([]), description: z.string().trim().max(1000).nullable().default(null) }),
  permission: "used_devices.refurbish",
  run: async ({ serialId, problems, description }, session) => {
    if (!session.business!.enabledModules?.repair) throw new AppError("Switch on the Repair module to send devices for repair");
    // services/repair.ts belongs to the Repair module: loaded only when that module is on
    const { startInternalJob } = await import("@/lib/services/repair");
    const db = await getDb();
    const job = await db.transaction(async (tx) => {
      const d = await markInRepairTx(tx, session, serialId);
      if (d.status !== "in_stock") throw new AppError("Only a device in stock can be sent to repair");
      return startInternalJob(tx, session, { serialId, problems, description });
    });
    touch(serialId); revalidatePath("/repairs");
    return { job };
  },
});

export const returnToSeller = action({
  schema: returnSchema, permission: "used_devices.return_to_seller",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((tx) => returnToSellerTx(tx, session, input)); touch(input.serialId); revalidatePath("/purchases"); return r; },
});

export const cancelBuy = action({
  schema: idOnly.extend({ reason: z.string().trim().max(300).nullable().default(null) }), permission: "used_devices.cancel_buy",
  run: async ({ serialId, reason }, session) => { const db = await getDb(); const r = await db.transaction((tx) => cancelBuyTx(tx, session, serialId, reason)); touch(serialId); revalidatePath("/purchases"); return r; },
});

export const editBuyPrice = action({
  schema: editPriceSchema, permission: "used_devices.edit_buy_price",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((tx) => editBuyPriceTx(tx, session, input)); touch(input.serialId); revalidatePath("/purchases"); return r; },
});

/** InfiniteTable's next page (list-actions pattern): plain rows, permission-checked. */
export async function usedDevicesPage(f: Record<string, unknown>, page: number) {
  const session = await requirePermission("used_devices.view");
  const r = await listDevices(await getDb(), session, cleanDeviceFilter(f ?? {}), Math.max(1, Math.floor(Number(page) || 1)));
  return { rows: r.rows, total: r.total };
}

export const getDeviceAction = action({
  schema: idOnly, permission: "used_devices.view",
  run: async ({ serialId }, session) => getDevice(await getDb(), session, serialId),
});

export const buyRegisterAction = action({
  schema: z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), permission: "used_devices.kyc_register",
  run: async ({ from, to }, session) => buyRegister(await getDb(), session, from, to),
});

// ───────────────────────────── settings ─────────────────────────────
const keyRe = z.string().trim().regex(/^[a-z0-9_]{1,40}$/, "Use a–z, 0–9 and _");
const questionList = z.array(z.object({ key: keyRe, label: z.string().trim().min(1).max(120), category: z.enum(["health", "functional", "screen_body", "accessories"]), weight: z.coerce.number().int().min(0).max(100) })).min(1).max(60)
  .refine((q) => new Set(q.map((x) => x.key)).size === q.length, { message: "Two questions have the same key" });
const deviceTypeSchema = z.object({
  key: keyRe, label: z.string().trim().min(1, "Name the device type").max(40), icon: z.string().trim().max(8).default("📦"), hidden: z.boolean().default(false),
  idKind: z.enum(["imei", "serial"]), idLabel: z.string().trim().min(1).max(40), extraIdLabel: z.string().trim().max(40).nullable().default(null),
  specs: z.array(z.object({ key: keyRe, label: z.string().trim().min(1, "Name the spec box").max(40), kind: z.enum(["text", "pick", "number"]), choices: z.array(z.string().trim().min(1).max(40)).max(30).optional(), unit: z.string().trim().max(10).optional() })).max(20)
    .refine((f) => new Set(f.map((x) => x.key)).size === f.length, { message: "Two spec boxes have the same key" }),
  questions: questionList.nullable(),
  included: z.array(z.string().trim().min(1).max(40)).max(20),
  productWord: z.string().trim().min(1).max(30),
  marginPercent: z.coerce.number().min(0).max(500).nullable().default(null),
  requireWipe: z.boolean().default(false), stolenCheck: z.boolean().default(false),
});
const settingsSchema = z.object({
  productStyle: z.enum(["generic", "per_model"]),
  questions: questionList,
  deviceTypes: z.array(deviceTypeSchema).min(1).max(30).refine((t) => new Set(t.map((x) => x.key)).size === t.length, { message: "Two device types have the same key" })
    .refine((t) => t.some((x) => !x.hidden), { message: "Show at least one device type" }),
  grades: z.array(z.object({ grade: z.enum(["A", "B", "C", "D"]), label: z.string().trim().min(1).max(30), minScore: z.coerce.number().int().min(0).max(100) })).length(4),
  idRequired: z.boolean(),
  marginPercent: z.coerce.number().min(0).max(500),
  minMarginPercent: z.coerce.number().min(0).max(500),
  warrantyDays: z.coerce.number().int().min(0).max(365),
  marginSchemeDefault: z.boolean(),
  declarationText: z.string().trim().min(1).max(1000),
}).refine((v) => v.minMarginPercent <= v.marginPercent, { message: "Minimum margin can't be above the asking margin", path: ["minMarginPercent"] });

export const saveUsedDeviceSettings = action({
  schema: settingsSchema, permission: "used_devices.settings",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id;
    const value: UsedDeviceSettings = usedDeviceSettings({ used_devices: input });
    await db.transaction(async (tx) => {
      await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{used_devices}', ${JSON.stringify(value)}::jsonb), updated_at = now() where id = ${bid}`);
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "business", entityId: bid, action: "used_devices_settings" });
    });
    revalidatePath("/settings/used-devices"); revalidatePath("/used-devices", "layout");
    return { ok: true };
  },
});

/** The buyer brings the phone back (a credit note on its sale + fee / wallet / relist): modules/used-devices.md §3. */
export const buyerReturn = action({
  schema: buyerReturnSchema, permission: "sale.return.create",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => buyerReturnTx(tx, session, input));
    touch(input.serialId); revalidatePath("/sales"); revalidatePath("/sales/returns"); revalidatePath("/contacts", "layout");
    return r;
  },
});

// ───────────────────────────── round 2: returns, seller ID, share texts ─────────────────────────────
/** Reverse a buyer return / a return to the seller from the phone's page (the key is checked by the service: sale.return.delete / purchase.return.delete). */
export const reverseUsedReturn = action({
  schema: reverseReturnSchema, permission: "used_devices.view",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => reverseUsedReturnTx(tx, session, input));
    touch(input.serialId); revalidatePath(r.kind === "buyer" ? "/sales" : "/purchases", "layout"); revalidatePath("/contacts", "layout");
    return r;
  },
});

/** "ID verified" on the seller (kept on their contact): needs to see the seller. */
export const setSellerIdVerified = action({
  schema: z.object({ serialId: z.coerce.number().int(), verified: z.boolean() }), permission: "used_devices.view_seller",
  run: async ({ serialId, verified }, session) => { const db = await getDb(); const r = await db.transaction((tx) => setSellerIdVerifiedTx(tx, session, serialId, verified)); touch(serialId); revalidatePath(`/contacts/${r.contactId}`); return r; },
});

/** Buy screen: the ID-proof images already stored for this seller (images only with view_seller). */
export const sellerIdProofsAction = action({
  schema: z.object({ contactId: z.coerce.number().int() }), permission: "used_devices.buy",
  run: async ({ contactId }, session) => sellerIdProofs(await getDb(), session, contactId),
});

/** After the buy: put the seller's stored ID-proof image on the new phone (instead of a new photo). */
export const copyStoredIdProof = action({
  schema: idOnly, permission: "used_devices.buy",
  run: async ({ serialId }, session) => { const n = await copySellerIdProof(await getDb(), session, serialId); touch(serialId); return { copied: n }; },
});

/** The shop's share texts (Settings › Share messages) for the used-phone send dialog. */
export const usedShareTemplates = action({
  schema: z.object({}), permission: "used_devices.view",
  run: async (_i, session) => { const t = shareTemplatesOf(session.business!.settings); return { usedBought: t.usedBought, usedSold: t.usedSold }; },
});
