"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { notifyLocation } from "@/lib/live";
import { scaleBarcodeSchema } from "@/lib/barcode/scan-settings";
import { saveScaleBarcode } from "@/lib/services/labels";
import { scaleModuleSchema } from "@/lib/scales/types";
import * as S from "@/lib/services/scales";

/** docs/35 — Weighing scales: Zod → permission → one transaction in services/scales.ts. */
const done = () => { revalidatePath("/scales", "layout"); };
/** wake the shop PC of these locations (it listens on the location's live channel, like for print jobs) */
const wake = async (ids: Array<number | null | undefined>) => { for (const id of new Set(ids.filter(Boolean))) await notifyLocation(id!).catch(() => {}); };
const idSchema = z.object({ id: z.coerce.number().int().positive() });

export const saveScaleDeviceAction = action({
  schema: S.scaleDeviceSchema, permission: "scales.manage",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => S.saveScaleDevice(t, session, input)); done(); return r; },
});
export const deleteScaleDeviceAction = action({
  schema: idSchema, permission: "scales.manage",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => S.deleteScaleDevice(t, session, input.id)); done(); return r; },
});
export const testScaleAction = action({
  schema: idSchema, permission: "scales.send",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => S.queueScaleTest(t, session, input.id)); await wake([r.locationId]); done(); return r; },
});
export const sendScaleAction = action({
  schema: z.object({ scaleId: z.coerce.number().int().positive(), mode: z.enum(["all", "changes"]) }), permission: "scales.send",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => S.queueScaleSend(t, session, input)); await wake([r.locationId]); done(); return r; },
});
export const sendAllScalesAction = action({
  schema: z.object({ locationId: z.coerce.number().int().positive().nullable().default(null), mode: z.enum(["all", "changes"]) }), permission: "scales.send",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => S.queueSendAll(t, session, input)); await wake(r.filter((x) => x.ok).map((x) => x.locationId)); done(); return r; },
});
export const cancelScaleJobAction = action({
  schema: idSchema, permission: "scales.send",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => S.cancelScaleJob(t, session, input.id)); done(); return r; },
});
export const retryScaleJobAction = action({
  schema: idSchema, permission: "scales.send",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => S.retryScaleJob(t, session, input.id)); await wake([r.locationId]); done(); return r; },
});
export const setOnScaleAction = action({
  schema: z.object({ productIds: z.array(z.coerce.number().int().positive()).min(1).max(500), on: z.boolean() }), permission: "scales.items",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => S.setOnScale(t, session, input)); done(); revalidatePath("/products"); return r; },
});
export const fillScaleCodesAction = action({
  schema: z.object({}), permission: "scales.items",
  run: async (_input, session) => { const r = await (await getDb()).transaction((t) => S.fillMissingCodes(t, session)); done(); return r; },
});
export const editScaleItemAction = action({
  schema: S.scaleItemEditSchema, permission: "scales.items",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => S.editScaleItem(t, session, input)); done(); return r; },
});
export const saveScaleModuleSettingsAction = action({
  schema: scaleModuleSchema, permission: "scales.manage",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => S.saveScaleModuleSettings(t, session, input)); done(); return r; },
});
/** The barcode format, from the scales area (same setting as Settings › Labels › Weighing-scale labels). */
export const saveScaleBarcodeFromScalesAction = action({
  schema: scaleBarcodeSchema, permission: "scales.manage",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => saveScaleBarcode(t, session, input)); done(); revalidatePath("/settings/labels"); revalidatePath("/pos"); return r; },
});
/** Products to put on the scale: a name / SKU search of the ones not on it yet. */
export const searchScaleCandidatesAction = action({
  schema: z.object({ q: z.string().trim().max(80) }), permission: "scales.items",
  run: async (input, session) => S.searchScaleCandidates(await getDb(), session.business!.id, input.q),
});
