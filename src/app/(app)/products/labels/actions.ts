"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action, sessionAction } from "@/lib/actions";
import { can, ForbiddenError } from "@/lib/auth/session";
import { labelRunItemSchema, labelTemplateSchema, MAX_RUN_ITEMS } from "@/lib/labels";
import { scaleBarcodeSchema } from "@/lib/barcode/scan";
import { notifyLocation } from "@/lib/live";
import * as L from "@/lib/services/labels";

/** Barcode labels (modules/products.md §Labels): Zod → permission → services/labels.ts. */
const id = z.object({ id: z.coerce.number().int().positive() });
const fresh = () => { revalidatePath("/products/labels"); revalidatePath("/settings/labels"); };

// ---- templates (Settings › Labels) ----
export const saveLabelTemplateAction = action({
  schema: labelTemplateSchema.extend({ id: z.coerce.number().int().positive().nullable().optional(), isDefault: z.boolean().optional() }), permission: "settings.labels",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => L.saveLabelTemplate(t, session, input)); fresh(); return r; },
});
export const setDefaultLabelTemplateAction = action({
  schema: id, permission: "settings.labels",
  run: async (input, session) => { await (await getDb()).transaction((t) => L.setDefaultLabelTemplate(t, session, input.id)); fresh(); return { ok: true }; },
});
export const duplicateLabelTemplateAction = action({
  schema: id, permission: "settings.labels",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => L.duplicateLabelTemplate(t, session, input.id)); fresh(); return r; },
});
export const deleteLabelTemplateAction = action({
  schema: id, permission: "settings.labels",
  run: async (input, session) => { await (await getDb()).transaction((t) => L.deleteLabelTemplate(t, session, input.id)); fresh(); return { ok: true }; },
});
export const addLabelPresetsAction = action({
  schema: z.object({ keys: z.array(z.string().max(40)).min(1, "Pick at least one size").max(20) }), permission: "settings.labels",
  run: async (input, session) => { const added = await (await getDb()).transaction((t) => L.addLabelPresets(t, session, input.keys)); fresh(); return { added }; },
});
export const saveScaleBarcodeAction = action({
  schema: scaleBarcodeSchema, permission: "settings.labels",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => L.saveScaleBarcode(t, session, input)); revalidatePath("/settings/labels"); revalidatePath("/pos"); return r; },
});

// ---- the label screen ----
export const searchLabelItemsAction = action({
  schema: z.object({ q: z.string().trim().max(80) }), permission: "product.print_labels",
  run: async (input, session) => L.searchLabelVariations(session, input.q),
});

/** "Generate for N items without a barcode": an in-store EAN-13 for each. */
export const generateBarcodesAction = action({
  schema: z.object({ variationIds: z.array(z.coerce.number().int().positive()).min(1).max(500) }), permission: "product.update",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => L.generateBarcodes(t, session, input.variationIds)); revalidatePath("/products"); return r; },
});

/** The product form's Generate button: the next in-store barcode (the number is used up even if the form is not saved). */
export const nextBarcodeAction = sessionAction({
  schema: z.object({}),
  run: async (_input, session) => {
    if (!can(session, "product.create") && !can(session, "product.update")) throw new ForbiddenError("product.update");
    return { barcode: await (await getDb()).transaction((t) => L.nextInstoreBarcode(t, session.business!.id)) };
  },
});

// ---- label printers ----
const run = z.object({ printerId: z.coerce.number().int().positive(), template: labelTemplateSchema, items: z.array(labelRunItemSchema).min(1, "Add an item first").max(MAX_RUN_ITEMS) });

/** Print the run on a network label printer, exactly as previewed (the template as changed for this print). */
export const printLabelsOnPrinterAction = action({
  schema: run, permission: "product.print_labels",
  run: async (input, session) => {
    const r = await (await getDb()).transaction((t) => L.queueLabelPrint(t, session, input));
    await notifyLocation(r.locationId);
    return { jobId: r.jobId, labels: r.labels, skippedLines: r.skippedLines };
  },
});

/** The same commands as a file (.prn) — to send to a USB label printer with its own tool, or to look at. */
export const labelCommandsAction = action({
  schema: run, permission: "product.print_labels",
  run: async (input, session) => {
    const p = (await L.labelPrinters(session)).find((x) => x.id === input.printerId);
    if (!p) throw new (await import("@/lib/errors")).AppError("Pick a label printer", "printerId");
    const r = L.labelRunCommands(session, p.cfg, input.template, input.items);
    return { ...r, fileName: `labels-${p.cfg.profile}.prn` };
  },
});

/** Where a queued label job got to (the label screen follows it for a few seconds). */
export const labelJobStatusAction = action({
  schema: z.object({ jobId: z.coerce.number().int() }), permission: "product.print_labels",
  run: async ({ jobId }, session) => {
    const { sql } = await import("drizzle-orm");
    const [j] = await (await getDb()).execute<{ status: string; last_error: string | null }>(sql`select status, last_error from print_jobs where id = ${jobId} and business_id = ${session.business!.id} and kind = 'label'`);
    return { status: j?.status ?? "missing", error: j?.last_error ?? null };
  },
});

/** Settings › Printers: Test label / Calibrate on a label printer — queued, or handed back as a .prn file. */
export const labelPrinterToolAction = action({
  schema: z.object({ printerId: z.coerce.number().int().positive(), what: z.enum(["test", "calibrate"]), download: z.boolean().default(false) }), permission: "printer.test_print",
  run: async (input, session) => {
    const db = await getDb();
    if (input.download) {
      const r = await db.transaction((t) => L.labelPrinterTool(t, session, input.printerId, input.what));
      return { jobId: null as number | null, commands: r.commands, fileName: `${input.what}-${r.printer.cfg.profile}.prn` };
    }
    const r = await db.transaction((t) => L.queueLabelPrinterTool(t, session, input.printerId, input.what));
    await notifyLocation(r.locationId);
    return { jobId: r.jobId as number | null, commands: null as string | null, fileName: null as string | null };
  },
});
