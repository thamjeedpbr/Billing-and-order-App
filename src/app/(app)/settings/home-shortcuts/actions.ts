"use server";
import { revalidatePath } from "next/cache";
import { action } from "@/lib/actions";
import { getDb } from "@/lib/db/client";
import { homeShortcutsSchema } from "@/lib/home-shortcuts";
import { saveHomeShortcuts } from "@/lib/services/home-shortcuts";

export const saveHomeShortcutsAction = action({
  schema: homeShortcutsSchema, permission: "settings.business",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((t) => saveHomeShortcuts(t, session, input));
    revalidatePath("/dashboard"); revalidatePath("/settings/home-shortcuts");
    return r;
  },
});
