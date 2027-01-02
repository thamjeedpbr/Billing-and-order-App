"use server";
import { getRepairLayout, sampleLabels } from "@/lib/services/repair-layouts";
import { linkOrigin } from "@/lib/link-origin";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action, sessionAction } from "@/lib/actions";
import { can, ForbiddenError } from "@/lib/auth/session";
import { labelRunItemSchema, labelTemplateSchema, MAX_RUN_ITEMS } from "@/lib/labels";
import { scaleBarcodeSchema } from "@/lib/barcode/scan-settings";
import { glyphWireSchema, MAX_GLYPHS } from "@/lib/print/bitmap";
import { labelUsesSchema } from "@/lib/label-kinds";
import { AppError } from "@/lib/errors";
import { repairStickerLabels, usedTagLabels } from "@/lib/services/label-uses";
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
/** Which template the used-phone price tag and the repair sticker print on. */
export const saveLabelUsesAction = action({
  schema: labelUsesSchema, permission: "settings.labels",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => L.saveLabelUses(t, session, input)); fresh(); return r; },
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
/** Lines in other scripts, drawn by the browser at the printer's dpi (lib/print/bitmap.ts). */
const glyphs = z.array(glyphWireSchema).max(MAX_GLYPHS).default([]);
const run = z.object({ printerId: z.coerce.number().int().positive(), template: labelTemplateSchema, items: z.array(labelRunItemSchema).min(1, "Add an item first").max(MAX_RUN_ITEMS), glyphs });

/** Print the run on a network label printer, exactly as previewed (the template as changed for this print). */
export const printLabelsOnPrinterAction = action({
  schema: run, permission: "product.print_labels",
  run: async (input, session) => {
    const r = await (await getDb()).transaction((t) => L.queueLabelPrint(t, session, input));
    await notifyLocation(r.locationId);
    return { jobId: r.jobId as number | null, commands: null as string | null, fileName: null as string | null, labels: r.labels, skippedLines: r.skippedLines };
  },
});

/**
 * The same commands as a byte string — saved as a .prn file, or written straight to a USB / serial label printer on
 * this computer by the browser (lib/print/local-device.ts).
 */
export const labelCommandsAction = action({
  schema: run, permission: "product.print_labels",
  run: async (input, session) => {
    const p = (await L.labelPrinters(session)).find((x) => x.id === input.printerId);
    if (!p) throw new AppError("Pick a label printer", "printerId");
    const r = L.labelRunCommands(session, p.cfg, input.template, input.items, input.glyphs);
    return { jobId: null as number | null, commands: r.commands as string | null, fileName: `labels-${p.cfg.profile}.prn` as string | null, labels: r.labels, skippedLines: r.skippedLines };
  },
});

/**
 * The used-phone price tag / repair job sticker on a label printer (lib/services/label-uses.ts builds the same labels
 * the print page shows): queued for a network printer, or handed back as commands (.prn / USB on this computer).
 */
export const printUseLabelsAction = sessionAction({
  schema: z.object({
    use: z.enum(["usedTag", "repairSticker", "layoutTest"]), id: z.coerce.number().int().positive(), qty: z.coerce.number().int().min(1).max(50).default(1), one: z.boolean().default(false),
    t: z.string().max(20).nullable().default(null), printerId: z.coerce.number().int().positive(), glyphs, download: z.boolean().default(false),
  }),
  run: async (input, session) => {
    const perm = input.use === "usedTag" ? "used_devices.view" : input.use === "layoutTest" ? "repair.settings" : "repair.print";
    if (!can(session, perm)) throw new ForbiddenError(perm);
    const test = input.use === "layoutTest" ? await getRepairLayout(session, input.id) : null;
    const r = input.use === "usedTag" ? await usedTagLabels(session, input.id, input.qty, input.t)
      : input.use === "layoutTest" ? test?.kind === "sticker" ? sampleLabels(test, session.business!.name) : null
      : await repairStickerLabels(session, input.id, input.one, input.t, input.qty, await linkOrigin(session.business!.id));
    if (!r) throw new AppError(input.use === "usedTag" ? "Phone not found" : input.use === "layoutTest" ? "That layout no longer exists" : "Job not found");
    if (!r.template) throw new AppError("These print with the built-in layout — pick a label template for them in Settings › Labels to use a label printer");
    if (r.template.media !== "roll") throw new AppError("A label printer needs a roll template — pick one (or print this sheet from the browser)");
    if (input.download) {
      const p = (await L.labelPrinters(session)).find((x) => x.id === input.printerId);
      if (!p) throw new AppError("Pick a label printer", "printerId");
      const c = L.labelRunCommands(session, p.cfg, r.template, r.items, input.glyphs);
      return { jobId: null as number | null, commands: c.commands as string | null, fileName: `${input.use === "usedTag" ? "price-tag" : "sticker"}-${p.cfg.profile}.prn` as string | null, labels: c.labels, skippedLines: c.skippedLines };
    }
    const q = await (await getDb()).transaction((t) => L.queueLabelPrint(t, session, { printerId: input.printerId, template: r.template!, items: r.items, glyphs: input.glyphs }));
    await notifyLocation(q.locationId);
    return { jobId: q.jobId as number | null, commands: null as string | null, fileName: null as string | null, labels: q.labels, skippedLines: q.skippedLines };
  },
});

/** Where a queued label job got to (the label screen, price tag and sticker pages follow it for a few seconds). */
export const labelJobStatusAction = sessionAction({
  schema: z.object({ jobId: z.coerce.number().int() }),
  run: async ({ jobId }, session) => {
    if (!["product.print_labels", "used_devices.view", "repair.print", "printer.test_print"].some((k) => can(session, k))) throw new ForbiddenError("product.print_labels");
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
