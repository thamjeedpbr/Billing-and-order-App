"use server";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action } from "@/lib/actions";
import { OPTIONAL_MODULES } from "@/lib/auth/permissions";
import type { ActionResult } from "@/lib/validation/common";

const schema = z.object({
  name: z.string().trim().min(1, "Required"),
  currencyCode: z.string().trim().length(3).toUpperCase(),
  currencySymbol: z.string().trim().min(1),
  currencyPlacement: z.enum(["before", "after"]),
  currencyPrecision: z.coerce.number().int().min(0).max(4),
  quantityPrecision: z.coerce.number().int().min(0).max(4),
  timeZone: z.string().min(1),
  dateFormat: z.string().min(1),
  fyStartMonth: z.coerce.number().int().min(1).max(12),
  taxLabel1: z.string().trim().nullable(), taxNumber1: z.string().trim().nullable(),
  sellPriceTax: z.enum(["inclusive", "exclusive"]),
  defaultProfitPercent: z.preprocess((v) => (v === "" ? 0 : v), z.coerce.number().min(0)),
  costingMethod: z.enum(["fifo", "avco"]),
  skuPrefix: z.string().trim().nullable(),
  enableProductExpiry: z.preprocess((v) => v === "on" || v === true, z.boolean()),
  transactionEditDays: z.coerce.number().int().min(0),
  enabledModules: z.record(z.string(), z.boolean()),
  pos: z.object({ allow_overselling: z.boolean(), require_register: z.boolean(), round_to_whole: z.boolean() }),
  manufacturing: z.object({ allow_negative: z.boolean() }),
});

export const saveBusiness = action({
  schema, permission: "settings.business",
  run: async (input, session) => {
    const db = await getDb();
    const { enabledModules, pos, manufacturing, ...rest } = input;
    const cur = (session.business!.settings as Record<string, unknown>) ?? {};
    const settings = { ...cur, pos: { ...((cur.pos as Record<string, unknown>) ?? {}), ...pos }, manufacturing: { ...((cur.manufacturing as Record<string, unknown>) ?? {}), ...manufacturing } };
    await db.update(s.businesses).set({ ...rest, defaultProfitPercent: String(rest.defaultProfitPercent), enabledModules, settings, updatedAt: new Date() }).where(eq(s.businesses.id, session.business!.id));
    revalidatePath("/", "layout");
    return { ok: true };
  },
});

export async function saveBusinessForm(_prev: ActionResult<{ ok: boolean }> | null, fd: FormData) {
  const o = Object.fromEntries(fd.entries()) as Record<string, unknown>;
  o.enabledModules = Object.fromEntries(OPTIONAL_MODULES.map((m) => [m, fd.get(`module_${m}`) === "on"]));
  o.pos = { allow_overselling: fd.get("pos_allow_overselling") === "on", require_register: fd.get("pos_require_register") === "on", round_to_whole: fd.get("pos_round_to_whole") === "on" };
  o.manufacturing = { allow_negative: fd.get("mfg_allow_negative") === "on" };
  return saveBusiness(o);
}
