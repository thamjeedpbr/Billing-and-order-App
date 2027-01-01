"use server";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { taxWords } from "@/lib/tax-system";
import { seal } from "@/lib/db/secret-box";
import { uaeIdProblem } from "@/lib/uae/legal-id";
import { aspConfig, aspConfigProblems } from "@/lib/uae/asp";
import { aspTest } from "@/lib/services/asp";
import { saveCompanyProvider, testCompanyProvider } from "@/lib/services/uae-einv";
import { saveSendSchedule, sendScheduleInput } from "@/lib/services/send-schedule";

/** Settings › UAE VAT & e-invoicing (UAE only). */
export const saveUaeSettingsAction = action({
  schema: z.object({
    revenue: z.enum(["50m+", "below", "government"]).default("below"),
    freeZone: z.boolean().default(false),
    marginScheme: z.boolean().default(false),
    aspName: z.string().trim().max(100).default(""),
    legalIdType: z.enum(["TL", "EID", "PAS", "CD"]).default("TL"),
    legalId: z.string().trim().max(50).default(""),
    legalIdAuthority: z.string().trim().max(100).default(""),
    aedRate: z.string().trim().refine((v) => !v || (/^\d+(\.\d{1,6})?$/.test(v) && Number(v) > 0), "Rate to AED: a number with up to 6 decimals").default(""),
  }).superRefine((v, ctx) => {
    const m = v.legalId ? uaeIdProblem({ type: v.legalIdType, id: v.legalId, authority: v.legalIdAuthority }) : null;
    if (m) ctx.addIssue({ code: "custom", path: [m.field === "id" ? "legalId" : "legalIdAuthority"], message: m.message });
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

const https = (v: string) => !v || /^https:\/\/[^\s]+$/.test(v);
const path = (v: string) => !v || /^\/[^\s]*$/.test(v);

/** Settings › UAE › Your ASP: how this business's Accredited Service Provider takes invoices (lib/uae/asp.ts). */
export const saveAspSettingsAction = action({
  schema: z.object({
    enabled: z.boolean().default(false),
    auto: z.boolean().default(true),
    provider: z.string().trim().max(120).default(""),
    env: z.enum(["sandbox", "production"]).default("sandbox"),
    baseUrl: z.string().trim().max(300).refine(https, "An https:// address").default(""),
    sendPath: z.string().trim().max(200).refine(path, "Starts with /").default("/invoices"),
    statusPath: z.string().trim().max(200).refine(path, "Starts with /").default(""),
    authType: z.enum(["api_key", "bearer", "basic", "oauth2"]).default("api_key"),
    apiKeyHeader: z.string().trim().max(60).regex(/^[A-Za-z0-9-]*$/, "Letters, digits and -").default("X-API-Key"),
    username: z.string().trim().max(200).default(""),
    tokenUrl: z.string().trim().max(300).refine(https, "An https:// address").default(""),
    scope: z.string().trim().max(200).default(""),
    body: z.enum(["xml", "json_base64", "json_xml"]).default("xml"),
    jsonField: z.string().trim().max(80).regex(/^[A-Za-z0-9_.]*$/, "Like document or invoice.content").default("document"),
    extraHeaders: z.string().max(1000).default(""),
    idPath: z.string().trim().max(80).default("id"),
    statusField: z.string().trim().max(80).default("status"),
    errorsPath: z.string().trim().max(80).default("errors"),
    deliveredWords: z.string().trim().max(200).default(""),
    rejectedWords: z.string().trim().max(200).default(""),
    /** blank = keep the stored one */
    secret: z.string().max(4000).default(""),
  }),
  permission: "settings.business",
  run: async ({ secret, ...input }, session) => {
    if (!taxWords(session.business).uae) throw new AppError("These settings are for a business in the UAE (Settings › Business).");
    if (/authorization\s*:/i.test(input.extraHeaders)) throw new AppError("Put the key or token in the secret field, not in the extra headers", "extraHeaders");
    const db = await getDb();
    const cur = (session.business!.settings as Record<string, unknown>) ?? {};
    const uae = (cur.uae as Record<string, unknown>) ?? {};
    const prev = (uae.asp as Record<string, unknown>) ?? {};
    const next: Record<string, unknown> = { ...prev, ...input };
    if (secret) next.secretSealed = await seal(secret);
    if (input.enabled) {
      const problems = aspConfigProblems(aspConfig({ uae: { asp: next } }), !!next.secretSealed);
      if (problems.length) throw new AppError(`To switch sending on, fill in: ${problems.join(", ")}.`);
    }
    await db.update(s.businesses).set({ settings: { ...cur, uae: { ...uae, aspName: input.provider || uae.aspName, asp: next } }, updatedAt: new Date() }).where(eq(s.businesses.id, session.business!.id));
    revalidatePath("/", "layout");
    return { ok: true };
  },
});

/** Settings › UAE › Test connection: signs in to the ASP with the saved settings. */
export const testAspAction = action({
  schema: z.object({}),
  permission: "settings.business",
  run: async (_input, session) => {
    if (!taxWords(session.business).uae) throw new AppError("These settings are for a business in the UAE.");
    return aspTest(session.business!.settings);
  },
});

/** Settings › UAE › Your provider: the company's own provider and keys (when Quikpair left that to the company). */
export const saveOwnProviderAction = action({
  schema: z.object({
    providerId: z.number().int().positive(), env: z.enum(["test", "live"]).default("live"),
    username: z.string().trim().max(200).default(""), participantId: z.string().trim().max(120).default(""),
    /** blank = keep the stored one */
    secret: z.string().max(4000).default(""),
  }),
  permission: "settings.business",
  run: async (input, session) => {
    const r = await saveCompanyProvider(session.business, session.user.id, input);
    revalidatePath("/settings/uae");
    return r;
  },
});

/** Settings › UAE › Test connection for the provider chosen by Quikpair (or the company's own). */
export const testEinvProviderAction = action({
  schema: z.object({}),
  permission: "settings.business",
  run: async (_input, session) => testCompanyProvider(session.business),
});

/** When e-invoices go to the ASP: straight away, or at set times (docs/37 §12.8). "Send" on a bill always sends now. */
export const saveUaeScheduleAction = action({
  schema: sendScheduleInput, permission: "settings.business",
  run: async (input, session) => {
    if (!taxWords(session.business).uae) throw new AppError("These settings are for a business in the UAE (Settings › Business).");
    const v = await saveSendSchedule(session.business!.id, session.user.id, "uae", input);
    revalidatePath("/", "layout");
    return v;
  },
});
