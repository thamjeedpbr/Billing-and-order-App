"use server";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { taxWords } from "@/lib/tax-system";
import { saveShopZatcaAddress, zatcaOnboard, zatcaRetry, zatcaSignMissing } from "@/lib/services/zatca";
import type { Session } from "@/lib/auth/session";

/** Settings › ZATCA (Saudi Arabia only): seller details, Phase 2 on/off, onboarding, retry — services/zatca.ts. */
function saudiOnly(session: Session) {
  if (!taxWords(session.business).zatca) throw new AppError("ZATCA e-invoicing is for a business in Saudi Arabia on VAT (Settings › Business).");
}

const digits = (n: number, what: string) => z.string().trim().regex(new RegExp(`^(\\d{${n}})?$`), `${what}: ${n} digits`);

export const saveZatcaSettingsAction = action({
  schema: z.object({
    phase2: z.boolean().default(false),
    crn: digits(10, "Commercial registration"),
    street: z.string().trim().max(127).default(""),
    building: digits(4, "Building number"),
    district: z.string().trim().max(127).default(""),
    city: z.string().trim().max(127).default(""),
    postalZone: digits(5, "Postal code"),
    additional: z.string().trim().max(127).default(""),
    industry: z.string().trim().max(60).default("Retail"),
  }),
  permission: "settings.business",
  run: async (input, session) => {
    saudiOnly(session);
    const db = await getDb();
    const cur = (session.business!.settings as Record<string, unknown>) ?? {};
    await db.update(s.businesses).set({ settings: { ...cur, zatca: { ...((cur.zatca as Record<string, unknown>) ?? {}), ...input } }, updatedAt: new Date() }).where(eq(s.businesses.id, session.business!.id));
    revalidatePath("/", "layout");
    return { ok: true };
  },
});

export const zatcaOnboardAction = action({
  schema: z.object({
    env: z.enum(["sandbox", "simulation", "production"]),
    otp: z.string().trim().regex(/^\d{6}$/, "The 6-digit OTP from the Fatoora portal"),
    commonName: z.string().trim().min(1, "Name this device").max(64),
    serialNumber: z.string().trim().regex(/^1-[^|]+\|2-[^|]+\|3-[^|]+$/, "Like 1-Quikpair|2-POS|3-0001"),
    orgUnit: z.string().trim().min(1, "Branch name").max(64),
    invoiceTypes: z.enum(["1100", "1000", "0100"]).default("1100"),
    /** the shop this unit signs for; empty = the whole business (every shop without its own unit) */
    locationId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable()).default(null),
  }),
  permission: "settings.business",
  run: async (input, session) => {
    saudiOnly(session);
    const r = await zatcaOnboard(session.business!.id, session.user.id, input);
    revalidatePath("/settings/zatca");
    return r;
  },
});

export const zatcaRetryAction = action({
  schema: z.object({}),
  permission: "settings.business",
  run: async (_i, session) => { saudiOnly(session); const n = await zatcaRetry(session.business!.id); revalidatePath("/settings/zatca"); return { queued: n }; },
});

export const zatcaSignMissingAction = action({
  schema: z.object({}),
  permission: "settings.business",
  run: async (_i, session) => { saudiOnly(session); const r = await zatcaSignMissing(session.business!.id, session.user.id); revalidatePath("/settings/zatca"); return r; },
});

/** One shop's national address for ZATCA: it goes on that shop's unit (CSR) and invoices. Empty = the business address. */
export const saveShopZatcaAddressAction = action({
  schema: z.object({
    locationId: z.coerce.number().int().positive(),
    street: z.string().trim().max(127).default(""),
    building: digits(4, "Building number"),
    district: z.string().trim().max(127).default(""),
    city: z.string().trim().max(127).default(""),
    postalZone: digits(5, "Postal code"),
    additional: z.string().trim().max(127).default(""),
  }),
  permission: "settings.business",
  run: async ({ locationId, ...address }, session) => {
    saudiOnly(session);
    await saveShopZatcaAddress(session.business!.id, locationId, address);
    revalidatePath("/settings/zatca");
    return { ok: true };
  },
});
