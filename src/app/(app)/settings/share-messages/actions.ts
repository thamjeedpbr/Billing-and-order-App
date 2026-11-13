"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action, sessionAction } from "@/lib/actions";
import { shareTemplatesOf, shareTemplatesSchema } from "@/lib/share-templates";
import { saveShareTemplates } from "@/lib/services/share-templates";

export const saveShareTemplatesAction = action({
  schema: shareTemplatesSchema, permission: "settings.messages",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((t) => saveShareTemplates(t, session, input)); revalidatePath("/settings/share-messages"); return r; },
});

/** The share buttons read the templates when they open (any signed-in user may share). */
export const shareTemplatesAction = sessionAction({
  schema: z.object({}).default({}),
  run: async (_input, session) => shareTemplatesOf(session.business!.settings),
});
