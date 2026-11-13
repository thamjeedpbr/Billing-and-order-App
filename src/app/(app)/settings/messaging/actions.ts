"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { WA_EVENTS } from "@/lib/services/whatsapp-settings";
import { saveWhatsappSettings, sendTestMessage } from "@/lib/services/whatsapp";

/** Settings › Messaging (WhatsApp Cloud API): Zod → settings.whatsapp_api → services/whatsapp.ts. */
const eventSchema = z.object({ on: z.boolean().default(false), template: z.string().trim().max(512).default("") });

export const saveWhatsappSettingsAction = action({
  schema: z.object({
    enabled: z.boolean().default(false),
    phoneNumberId: z.string().trim().max(40).default(""),
    accessToken: z.string().max(1000).default(""),
    clearToken: z.boolean().default(false),
    language: z.string().trim().max(15).default("en"),
    countryCode: z.string().trim().max(4).default("91"),
    linkBase: z.string().trim().max(200).default(""),
    // unknown keys are dropped by whatsappSettings() (only WA_EVENTS are kept)
    events: z.record(z.string().max(40), eventSchema).refine((v) => Object.keys(v).length <= WA_EVENTS.length * 2).default({}),
  }),
  permission: "settings.whatsapp_api",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => saveWhatsappSettings(tx, session, { ...input, events: input.events as Record<string, { on: boolean; template: string }> }));
    revalidatePath("/", "layout");
    return r;
  },
});

export const sendTestWhatsappAction = action({
  schema: z.object({ to: z.string().trim().min(6, "Type the mobile number").max(20), template: z.string().trim().regex(/^[a-z0-9_]*$/, "Lower-case letters, digits and _ only").max(512).default("hello_world"), language: z.string().trim().max(15).default("en_US") }),
  permission: "settings.whatsapp_api",
  run: async (input, session) => sendTestMessage(session, input),
});
