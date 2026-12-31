"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { MESSAGE_KEYS } from "@/lib/message-templates";
import { saveMessageTemplate } from "@/lib/services/message-templates";

export const saveMessageTemplateAction = action({
  schema: z.object({ key: z.enum(MESSAGE_KEYS), text: z.string().max(5000) }), permission: "settings.messages",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((t) => saveMessageTemplate(t, session, input));
    revalidatePath("/", "layout"); // every screen's send buttons read them from the layout
    return r;
  },
});
