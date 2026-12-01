"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import * as P from "@/lib/services/print-templates";

/** Settings › Print templates (docs/33 §6): Zod → permission → services/print-templates.ts. */
const id = z.object({ id: z.coerce.number().int().positive() });
const fresh = () => revalidatePath("/settings/print-templates", "layout");

export const saveAssignmentAction = action({
  schema: P.assignmentSchema, permission: "settings.print_templates",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => P.saveAssignment(t, session, input)); fresh(); return r; },
});
export const applyCountryPackAction = action({
  schema: z.object({}), permission: "settings.print_templates",
  run: async (_i, session) => { const r = await (await getDb()).transaction((t) => P.applyCountryPack(t, session)); fresh(); return r; },
});
export const createPrintTemplateAction = action({
  schema: P.newTemplateSchema, permission: "settings.print_templates.edit",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => P.createCompanyTemplate(t, session, input)); fresh(); return r; },
});
export const savePrintTemplateAction = action({
  schema: P.saveTemplateSchema, permission: "settings.print_templates.edit",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => P.saveCompanyTemplate(t, session, input)); fresh(); return r; },
});
export const restorePrintTemplateAction = action({
  schema: z.object({ id: z.coerce.number().int().positive(), version: z.union([z.coerce.number().int().positive(), z.literal("builtin")]) }), permission: "settings.print_templates.edit",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => P.restoreTemplateVersion(t, session, input.id, input.version)); fresh(); return r; },
});
export const deletePrintTemplateAction = action({
  schema: id, permission: "settings.print_templates.edit",
  run: async (input, session) => { await (await getDb()).transaction((t) => P.deleteCompanyTemplate(t, session, input.id)); fresh(); return { ok: true }; },
});
