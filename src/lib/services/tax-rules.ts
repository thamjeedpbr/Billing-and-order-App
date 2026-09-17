"use server";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import type { ActionResult } from "@/lib/validation/common";

const componentsText = z.string().trim().transform((t, ctx) => {
  if (!t) return [] as Array<{ component: string; rate: number }>;
  const out: Array<{ component: string; rate: number }> = [];
  for (const part of t.split(",")) {
    const m = part.trim().match(/^([A-Za-z_]+)\s*[:=]\s*([0-9.]+)$/);
    if (!m) { ctx.addIssue({ code: "custom", message: `Use CODE:rate pairs, e.g. CGST:9, SGST:9 — got "${part.trim()}"` }); return z.NEVER; }
    out.push({ component: m[1]!.toUpperCase(), rate: Number(m[2]) });
  }
  return out;
});

const ruleSchema = z.object({
  id: z.preprocess((v) => (v === "" || v == null ? null : Number(v)), z.number().int().nullable()),
  taxCategoryId: z.coerce.number().int(),
  name: z.string().trim().nullable(),
  supplyType: z.preprocess((v) => (v === "" ? null : v), z.enum(["intra_state", "inter_state", "export", "sez"]).nullable()),
  customerType: z.preprocess((v) => (v === "" ? null : v), z.enum(["registered", "unregistered"]).nullable()),
  effectiveFrom: z.string().min(1),
  effectiveTo: z.preprocess((v) => (v === "" ? null : v), z.string().nullable()),
  priority: z.preprocess((v) => (v === "" ? 0 : v), z.coerce.number().int()),
  components: componentsText,
  isActive: z.preprocess((v) => v === "on" || v === true, z.boolean()),
});

export const saveTaxRule = action({
  schema: ruleSchema, permission: "settings.taxes",
  run: async (input, session) => {
    const db = await getDb();
    const { id, ...values } = input;
    if (!(await db.select({ id: s.taxCategories.id }).from(s.taxCategories).where(and(eq(s.taxCategories.id, input.taxCategoryId), eq(s.taxCategories.businessId, session.business!.id))))[0]) throw new AppError("Unknown tax category", "taxCategoryId");
    if (id) await db.update(s.taxRules).set(values).where(and(eq(s.taxRules.id, id), eq(s.taxRules.businessId, session.business!.id)));
    else await db.insert(s.taxRules).values({ ...values, businessId: session.business!.id });
    revalidatePath("/settings/taxes");
    return { id: id ?? 0 };
  },
});

export async function deleteTaxRule(id: number): Promise<ActionResult<undefined>> {
  const session = await requirePermission("settings.taxes");
  const db = await getDb();
  await db.delete(s.taxRules).where(and(eq(s.taxRules.id, id), eq(s.taxRules.businessId, session.business!.id)));
  revalidatePath("/settings/taxes");
  return { ok: true, data: undefined };
}

/** Form wrapper for useActionState */
export async function saveTaxRuleForm(_prev: ActionResult<{ id: number }> | null, fd: FormData) {
  return saveTaxRule(Object.fromEntries(fd.entries()));
}
