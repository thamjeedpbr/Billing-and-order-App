"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { action, AppError } from "@/lib/actions";
import { getDb } from "@/lib/db/client";
import { isDesktop } from "@/lib/runtime";
import { apply } from "@/lib/sync/engine";
import { WEB_NODE } from "@/lib/sync/node";

/**
 * Settings › Sync (docs/18 §7i): try the held-back records again now. They are retried by every download anyway; this
 * runs the same step without waiting for one. Each keeps the node that sent it.
 */
export const retryHeld = action({
  schema: z.object({}),
  permission: "settings.business",
  run: async () => {
    if (!isDesktop()) throw new AppError("Only on the desktop app");
    const sql = (await getDb()).$client;
    const [b] = await sql<{ id: string }[]>`select id::text from businesses order by id limit 1`;
    const r = await apply(sql, WEB_NODE, [], b ? Number(b.id) : null);
    revalidatePath("/settings/sync");
    return { applied: r.applied, waiting: r.waiting, conflicts: r.conflicts };
  },
});
