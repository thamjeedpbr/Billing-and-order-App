import "server-only";
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import { activeCountries, businessCountry, type CountryRow } from "@/lib/countries";
import { checkNational, joinPhone, normalizePhone, type PhoneCheck } from "@/lib/phone";
import { normaliseSerial } from "@/lib/serials";
import { BATCH_MAX, IMPORT_MAX } from "@/lib/repair-import-shape";
import { canSeeJob, createJobs, deviceSchema } from "./repair";
import { jobBrandModel, jobCharges, type JobCharges } from "./repair-prices";
import { REPAIR_OPEN, repairSettings } from "./repair-settings";
import { quickAddCustomerAction } from "./sales";
import type { Tx } from "./stock";

/**
 * Repair jobs from Excel (modules/repair.md §Import from Excel): finds each row's customer by mobile number, says which
 * items are in the shop already, and makes the jobs of one customer at a time through the normal `createJobs`.
 */

const COUNTRY_WORDS: Record<string, string> = { uae: "AE", ksa: "SA", uk: "GB", usa: "US", "saudi": "SA" };
/** "+971", "00971", "971", "AE" or "United Arab Emirates" → the country. */
export function countryOfCode(typed: string, home: CountryRow): CountryRow | undefined {
  const t = typed.trim(), d = t.replace(/\D/g, "").replace(/^0+/, "");
  if (d) return home.dialCode === d ? home : activeCountries().find((c) => c.dialCode === d);
  const k = t.toLowerCase(), iso = COUNTRY_WORDS[k] ?? t.toUpperCase();
  return activeCountries(home.id).find((c) => c.code === iso || c.name.toLowerCase() === k);
}
/** Country code column + mobile column → the stored number. A number that carries its own code (+ or 00) keeps it. */
export function importMobile(mobile: string, code: string, home: CountryRow): PhoneCheck {
  const m = mobile.trim();
  if (!m) return { ok: false, message: "Mobile number is missing" };
  if (!code.trim() || /^(\+|00)/.test(m)) return normalizePhone(m, home, { required: true });
  const c = countryOfCode(code, home);
  if (!c) return { ok: false, message: `Country code "${code}" is not known` };
  const r = checkNational(m, c, { required: true });
  return r.ok ? { ok: true, value: joinPhone(r.value!, c) } : r;
}

type Found = { id: number; name: string; mobile: string };
/** The customers with these stored numbers ("+919876543210"); numbers saved long ago without a code count as home ones. */
export async function customersByMobile(tx: Pick<Tx, "select">, session: Session, mobiles: string[]): Promise<Map<string, Found>> {
  const out = new Map<string, Found>(); if (!mobiles.length) return out;
  const home = businessCountry(session.business), byDigits = new Map<string, string>();
  for (const m of new Set(mobiles)) { const d = m.slice(1); byDigits.set(d, m); if (d.startsWith(home.dialCode)) byDigits.set(d.slice(home.dialCode.length), m); }
  const c = s.contacts, digits = sql<string>`regexp_replace(coalesce(${c.mobile}, ''), '\\D', '', 'g')`;
  const rows = await tx.select({ id: c.id, name: c.displayName, mobile: c.mobile, digits }).from(c)
    .where(and(eq(c.businessId, session.business!.id), isNull(c.deletedAt), eq(c.isActive, true), inArray(c.kind, ["customer", "both"]), eq(c.isDefault, false), sql`coalesce(${c.code}, '') <> 'OWN-SHOP'`, inArray(digits, [...byDigits.keys()])))
    .orderBy(asc(c.id));
  for (const r of rows) { const m = byDigits.get(r.digits)!; if (!out.has(m)) out.set(m, { id: r.id, name: r.name, mobile: r.mobile ?? m }); }
  return out;
}

const text = (max: number) => z.string().max(max).default("");
export const checkImportSchema = z.object({
  /** false: rows added to one job form, whose customer is picked there */ customers: z.boolean(),
  rows: z.array(z.object({ row: z.number().int(), name: text(200), countryCode: text(60), mobile: text(60), imei: text(60), brand: text(200), model: text(200), deviceType: text(40) })).min(1, "The file has no rows").max(IMPORT_MAX, `Upload at most ${IMPORT_MAX} rows at a time`),
});
export type ImportCheck = {
  row: number;
  /** the number as it is stored, or why it can't be */ mobile: string | null; mobileProblem: string | null;
  customer: Found | null;
  /** open jobs with the same item number */ openJob: { id: number | null; jobNo: string } | null;
  /** the brand or model is not on the shop's list ("Pick from the list only") */ nameProblem: string | null;
};
export async function checkRepairImport(session: Session, input: z.infer<typeof checkImportSchema>): Promise<ImportCheck[]> {
  const db = (await getDb()) as unknown as Tx, bid = session.business!.id, home = businessCountry(session.business);
  const phones = input.rows.map((r) => (input.customers ? importMobile(r.mobile, r.countryCode, home) : null));
  const found = await customersByMobile(db, session, phones.flatMap((p) => (p?.ok && p.value ? [p.value] : [])));
  const nos = [...new Set(input.rows.map((r) => normaliseSerial(r.imei)).filter((n) => n.length >= 4))];
  const j = s.repairJobs;
  const open = nos.length ? await db.select({ id: j.id, jobNo: j.jobNo, imei: j.imei, imei2: j.imei2, locationId: j.locationId, technicianId: j.technicianId, createdBy: j.createdBy }).from(j)
    .where(and(eq(j.businessId, bid), isNull(j.deletedAt), inArray(j.status, [...REPAIR_OPEN]), or(inArray(j.imei, nos), inArray(j.imei2, nos)))).orderBy(desc(j.id)) : [];
  const listOnly = repairSettings(session.business!.settings).brandModel === "list", names = new Map<string, string | null>();
  const out: ImportCheck[] = [];
  for (const [i, r] of input.rows.entries()) {
    const p = phones[i], mobile = p?.ok ? p.value : null, customer = mobile ? found.get(mobile) ?? null : null, no = normaliseSerial(r.imei);
    const o = no.length >= 4 ? open.find((x) => x.imei === no || x.imei2 === no) : undefined;
    let nameProblem: string | null = null;
    if (listOnly && (r.brand || r.model)) {
      const key = [customer?.id ?? 0, no, r.deviceType, r.brand, r.model].join("|").toLowerCase();
      if (!names.has(key)) names.set(key, await jobBrandModel(db, session, { brand: r.brand || null, model: r.model || null, imei: no || null, deviceType: r.deviceType, contactId: customer?.id ?? 0 }).then(() => null, (e) => { if (e instanceof AppError) return e.message; throw e; }));
      nameProblem = names.get(key)!;
    }
    out.push({ row: r.row, mobile, mobileProblem: p && !p.ok ? p.message : null, customer, openJob: o ? { id: canSeeJob(session, o) ? o.id : null, jobNo: o.jobNo } : null, nameProblem });
  }
  return out;
}

export const importJobsSchema = z.object({
  /** an existing customer … */ contactId: z.number().int().positive().nullable(),
  /** … or the name and stored number of one: found by the number, else added */ customer: z.object({ name: z.string().trim().max(120), mobile: z.string().trim().min(1).max(24) }).nullable(),
  locationId: z.number().int().positive().nullable(),
  /** one batch (one job card, delivered together), or a job of its own for each item */ together: z.boolean(),
  waUpdates: z.boolean(),
  devices: z.array(deviceSchema).min(1).max(BATCH_MAX),
}).refine((v) => v.contactId != null || v.customer != null, { message: "Pick the customer", path: ["contactId"] });

/**
 * The customer of these rows. A new one is saved before the jobs, through the normal "add customer" with its own
 * permission; if the jobs then fail, the next try finds them by their number.
 */
export async function importCustomer(session: Session, input: Pick<z.infer<typeof importJobsSchema>, "contactId" | "customer">): Promise<{ id: number; added: boolean }> {
  if (input.contactId != null) return { id: input.contactId, added: false };
  const p = normalizePhone(input.customer!.mobile, businessCountry(session.business), { required: true });
  if (!p.ok) throw new AppError(p.message, "mobile");
  const have = (await customersByMobile((await getDb()) as unknown as Tx, session, [p.value!])).get(p.value!);
  if (have) return { id: have.id, added: false };
  if (!input.customer!.name) throw new AppError("Customer name is missing", "name");
  const r = await quickAddCustomerAction({ name: input.customer!.name, mobile: p.value! });
  if (!r.ok) throw new AppError(Object.values(r.error.fieldErrors ?? {})[0]?.[0] ?? r.error.message);
  return { id: r.data.id, added: true };
}

/** One customer's rows → jobs, all of them or none. The charges of Repair prices come along as on New job. */
export async function importJobs(tx: Tx, session: Session, contactId: number, input: z.infer<typeof importJobsSchema>) {
  const bid = session.business!.id, prices = new Map<string, JobCharges>();
  const devices = [];
  for (const d of input.devices) {
    let charges = d.charges;
    if (d.brand && d.model) {
      const key = [d.deviceType, d.brand, d.model].join("|").toLowerCase();
      const list = prices.get(key) ?? await jobCharges(tx, bid, { contactId, locationId: input.locationId, brand: d.brand, model: d.model, deviceType: d.deviceType });
      prices.set(key, list);
      const wrong = new Set(d.problems.map((p) => p.toLowerCase()));
      charges = list.charges.filter((c) => c.onNewJobs || wrong.has(c.name.toLowerCase())).map((c) => ({ chargeTypeId: c.chargeTypeId, amount: null }));
    }
    devices.push({ ...d, charges, waUpdates: input.waUpdates });
  }
  const base = { contactId, locationId: input.locationId, technicianId: null, promisedAt: null, receivedAt: null, commissionAgentId: null, advance: [] };
  if (input.together) return createJobs(tx, session, { ...base, devices });
  const ids: number[] = [], jobNos: string[] = [];
  for (const d of devices) { const r = await createJobs(tx, session, { ...base, devices: [d] }); ids.push(...r.ids); jobNos.push(...r.jobNos); }
  return { ids, jobNos, batchNo: null };
}
