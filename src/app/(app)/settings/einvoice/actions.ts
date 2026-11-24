"use server";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { taxWords } from "@/lib/tax-system";
import { seal } from "@/lib/db/secret-box";
import type { Session } from "@/lib/auth/session";

/** Settings › e-Invoice (India only): on/off, portal files or the NIC API, credentials — services/einvoice.ts. */
function indiaOnly(session: Session) {
  if (!taxWords(session.business).india) throw new AppError("E-invoicing on the IRP is for a business in India on GST (Settings › Business).");
}

export const saveEinvoiceSettingsAction = action({
  schema: z.object({
    enabled: z.boolean().default(false),
    aato: z.enum(["5-10", "10-500", "500+"]).default("5-10"),
    mode: z.enum(["portal", "api"]).default("portal"),
    env: z.enum(["sandbox", "production"]).default("sandbox"),
    apiBase: z.string().trim().max(200).refine((v) => !v || /^https:\/\/[^\s]+$/.test(v), "An https:// address").default(""),
    ewbApiBase: z.string().trim().max(200).refine((v) => !v || /^https:\/\/[^\s]+$/.test(v), "An https:// address").default(""),
    clientId: z.string().trim().max(100).default(""),
    username: z.string().trim().max(100).default(""),
    /** blank = keep the stored one */
    clientSecret: z.string().max(200).default(""),
    password: z.string().max(200).default(""),
    auto: z.boolean().default(false),
    ewbEnabled: z.boolean().default(false),
    ewbLimit: z.coerce.number().min(0).max(100000000).default(50000),
    ewbDefaultMode: z.enum(["1", "2", "3", "4"]).default("1"),
    ewbTransporterId: z.string().trim().toUpperCase().refine((v) => !v || /^\d{2}[A-Z0-9]{13}$/.test(v), "A GSTIN or 15-character TRANSIN").default(""),
    ewbTransporterName: z.string().trim().max(100).default(""),
  }),
  permission: "settings.business",
  run: async ({ clientSecret, password, ...input }, session) => {
    indiaOnly(session);
    if (input.mode === "api" && !input.apiBase) throw new AppError("The API address of your GSP (or NIC) is needed", "apiBase");
    if (input.mode === "api" && (!input.clientId || !input.username)) throw new AppError("Client ID and user name are needed for the API", input.clientId ? "username" : "clientId");
    const db = await getDb();
    const cur = (session.business!.settings as Record<string, unknown>) ?? {};
    const prev = (cur.einvoice as Record<string, unknown>) ?? {};
    const next: Record<string, unknown> = { ...prev, ...input };
    if (clientSecret) next.clientSecretSealed = await seal(clientSecret);
    if (password) next.passwordSealed = await seal(password);
    if (input.mode === "api" && (!next.clientSecretSealed || !next.passwordSealed)) throw new AppError("Enter the client secret and the API password", next.clientSecretSealed ? "password" : "clientSecret");
    await db.update(s.businesses).set({ settings: { ...cur, einvoice: next }, updatedAt: new Date() }).where(eq(s.businesses.id, session.business!.id));
    revalidatePath("/", "layout");
    return { ok: true };
  },
});
