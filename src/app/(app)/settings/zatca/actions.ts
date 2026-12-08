"use server";
import { revalidatePath } from "next/cache";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { taxWords } from "@/lib/tax-system";
import { ZatcaPacer } from "@/lib/zatca/pace";
import { saveShopZatcaAddress, zatcaOnboard, zatcaRenew, zatcaResign, zatcaResignTestBills, zatcaRetry, zatcaSignMissing, zatcaSubmitOne } from "@/lib/services/zatca";
import { cleanBillFilter, listZatcaBills, zatcaChainCheck, billRowView } from "@/lib/services/zatca-monitor";
import { requirePermission, type Session } from "@/lib/auth/session";
import { cleanArchiveFilter, zatcaArchiveSummary } from "@/lib/services/zatca-archive";
import { saveSendSchedule, sendScheduleInput } from "@/lib/services/send-schedule";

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
    /** SAR per one unit of the business currency, when it isn't SAR (docs/36 C6) */
    sarRate: z.string().trim().regex(/^(\d+(\.\d{1,8})?)?$/, "Rate to SAR: a number like 3.75").default(""),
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
    // the company and branch this device signs as (kept on the device: its CSR and every bill it signs)
    sellerName: z.string().trim().min(1, "The legal name the VAT number is registered under").max(127),
    vatNumber: z.string().trim().regex(/^3\d{13}3$/, "15 digits, starting and ending with 3"),
    crn: z.string().trim().regex(/^(\d{10})?$/, "10 digits").default(""),
    industry: z.string().trim().max(64).default(""),
    street: z.string().trim().min(1, "Street").max(127),
    building: z.string().trim().regex(/^\d{4}$/, "4 digits"),
    district: z.string().trim().min(1, "District").max(127),
    city: z.string().trim().min(1, "City").max(127),
    postalZone: z.string().trim().regex(/^\d{5}$/, "5 digits"),
    additional: z.string().trim().regex(/^(\d{4})?$/, "4 digits").default(""),
  }),
  permission: "settings.business",
  run: async (i, session) => {
    saudiOnly(session);
    const input = { env: i.env, otp: i.otp, commonName: i.commonName, serialNumber: i.serialNumber, orgUnit: i.orgUnit, invoiceTypes: i.invoiceTypes, locationId: i.locationId,
      seller: { name: i.sellerName, vatNumber: i.vatNumber, crn: i.crn, industry: i.industry, address: { street: i.street, building: i.building, district: i.district, city: i.city, postalZone: i.postalZone, additional: i.additional } } };
    const r = await zatcaOnboard(session.business!.id, session.user.id, input);
    revalidatePath("/settings/zatca");
    return r;
  },
});

/** docs/36 L1: renew a device's certificate with an OTP — keeps its counter and chain. */
export const zatcaRenewAction = action({
  schema: z.object({
    unitId: z.coerce.number().int().positive(),
    otp: z.string().trim().regex(/^\d{6}$/, "The 6-digit OTP from the Fatoora portal"),
  }),
  permission: "settings.business",
  run: async (input, session) => {
    saudiOnly(session);
    const r = await zatcaRenew(session.business!.id, session.user.id, input);
    revalidatePath("/settings/zatca"); revalidatePath("/", "layout");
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

/** Bills signed on a test device (sandbox / simulation) signed again on their shop's Production device (zatcaResignTestBills). */
export const zatcaResignTestBillsAction = action({
  schema: z.object({}),
  permission: "settings.business",
  run: async (_i, session) => { saudiOnly(session); const r = await zatcaResignTestBills(session.business!.id, session.user.id); revalidatePath("/settings/zatca"); return r; },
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

/** Settings › ZATCA › Bills: the next page of the list (filters as in the URL). */
export async function zatcaBillsPage(f: Record<string, unknown>, page: number) {
  const session = await requirePermission("settings.business");
  saudiOnly(session);
  const r = await listZatcaBills(session.business!.id, session.business!.timeZone || "Asia/Riyadh", cleanBillFilter(f ?? {}), Math.max(1, Math.floor(Number(page) || 1)));
  return { rows: r.rows.map(billRowView), total: r.total };
}

/** Settings › ZATCA › Bills › Download XML archive: what the ZIP will hold, before the download (docs/36 L3). */
export async function zatcaArchiveSummaryRead(f: Record<string, unknown>) {
  const session = await requirePermission("settings.business");
  saudiOnly(session);
  return zatcaArchiveSummary(session.business!.id, session.business!.timeZone || "Asia/Riyadh", cleanArchiveFilter(f ?? {}));
}

const docId = z.object({ documentId: z.coerce.number().int().positive() });
const unitId = z.object({ unitId: z.coerce.number().int().positive() });

/** Send one waiting bill to ZATCA now, instead of waiting for the next run. */
export const zatcaSendNowAction = action({
  schema: docId, permission: "settings.business",
  run: async ({ documentId }, session) => {
    saudiOnly(session);
    const r = await zatcaSubmitOne(documentId, session.business!.id);
    revalidatePath("/settings/zatca");
    return r.result as { status?: string; http?: number; skipped?: string; error?: string };
  },
});

/** "Fix and sign again" (docs/36 C1): a rejected bill, after its details were corrected, signed as a new entry and sent. */
export const zatcaResignAction = action({
  schema: docId, permission: "settings.business",
  run: async ({ documentId }, session) => {
    saudiOnly(session);
    const r = await zatcaResign(session.business!.id, documentId, session.user.id);
    revalidatePath("/settings/zatca");
    return { status: r.status ?? null, http: r.http ?? null };
  },
});

/** Send every waiting bill of one device now (oldest first, at most 30 a click: about a second apart, so the click answers within a minute). */
export const zatcaSendUnitAction = action({
  schema: unitId, permission: "settings.business",
  run: async ({ unitId }, session) => {
    saudiOnly(session);
    const db = await getDb();
    const rows = await db.select({ id: s.zatcaDocuments.documentId }).from(s.zatcaDocuments)
      .where(and(eq(s.zatcaDocuments.businessId, session.business!.id), eq(s.zatcaDocuments.unitId, unitId), inArray(s.zatcaDocuments.status, ["pending", "error"])))
      .orderBy(s.zatcaDocuments.icv).limit(30);
    let accepted = 0, failed = 0;
    const pace = new ZatcaPacer(); // a pause between bills: a burst gets HTTP 429 from ZATCA
    for (const r of rows) {
      await pace.next();
      const x = await zatcaSubmitOne(r.id, session.business!.id);
      const st = (x.result as { status?: string }).status;
      if (st && ["reported", "cleared", "warning"].includes(st)) accepted++; else failed++;
      if (x.retry) break; // the link is down: stop hammering ZATCA, the job retries later
    }
    revalidatePath("/settings/zatca");
    return { sent: accepted + failed, accepted, failed };
  },
});

/** Check a device's counter and hash chain. */
export const zatcaChainCheckAction = action({
  schema: unitId, permission: "settings.business",
  run: async ({ unitId }, session) => { saudiOnly(session); return zatcaChainCheck(session.business!.id, unitId); },
});

/** When bills go to ZATCA: B2C and B2B each straight away or at the set times (docs/36 §7). */
export const saveZatcaScheduleAction = action({
  schema: sendScheduleInput, permission: "settings.business",
  run: async (input, session) => {
    saudiOnly(session);
    const v = await saveSendSchedule(session.business!.id, session.user.id, "zatca", input);
    revalidatePath("/", "layout");
    return v;
  },
});
