"use server";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { taxWords } from "@/lib/tax-system";

/** Settings › UAE VAT & e-invoicing (UAE only). */
export const saveUaeSettingsAction = action({
  schema: z.object({
    revenue: z.enum(["50m+", "below", "government"]).default("below"),
    freeZone: z.boolean().default(false),
    marginScheme: z.boolean().default(false),
    aspName: z.string().trim().max(100).default(""),
  }),
  permission: "settings.business",
  run: async (input, session) => {
    if (!taxWords(session.business).uae) throw new AppError("These settings are for a business in the UAE (Settings › Business).");
    const db = await getDb();
    const cur = (session.business!.settings as Record<string, unknown>) ?? {};
    await db.update(s.businesses).set({ settings: { ...cur, uae: { ...((cur.uae as Record<string, unknown>) ?? {}), ...input } }, updatedAt: new Date() }).where(eq(s.businesses.id, session.business!.id));
    revalidatePath("/", "layout");
    return { ok: true };
  },
});
