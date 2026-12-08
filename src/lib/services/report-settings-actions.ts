"use server";
import { revalidatePath } from "next/cache";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { AppError } from "@/lib/errors";
import { logEvent } from "@/lib/db/log";
import { plModulesOn, PL_MODULES, PL_SPLIT_RULES } from "@/lib/pl-modules";

/** Profit & loss › By module: the default rule for shared costs and the fixed percentages (businesses.settings.plModules). */
export const savePlSplit = action({
  schema: z.object({ split: z.enum(PL_SPLIT_RULES), fixed: z.record(z.string(), z.coerce.number().min(0, "0 or more").max(100, "At most 100")).default({}) }),
  permission: "settings.business",
  run: async (input, session) => {
    const bid = session.business!.id;
    const mods = plModulesOn(session.business?.enabledModules);
    const fixed = Object.fromEntries(PL_MODULES.filter((m) => mods.includes(m)).map((m) => [m, Math.round((input.fixed[m] ?? 0) * 100) / 100]));
    if (input.split === "fixed" && Math.abs(Object.values(fixed).reduce((a, x) => a + x, 0) - 100) > 0.01) throw new AppError("The percentages must add up to 100", "fixed");
    const next = { split: input.split, fixed };
    const db = await getDb();
    await db.transaction(async (tx) => {
      await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{plModules}', ${JSON.stringify(next)}::jsonb), updated_at = now() where id = ${bid}`);
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "business", entityId: bid, action: "updated", changes: { plModules: next } });
    });
    revalidatePath("/reports/profit-loss");
    return next;
  },
});
