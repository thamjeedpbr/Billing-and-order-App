"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { DEDUCTION_METHODS, DEDUCTION_ROUNDING } from "@/lib/db/schema";
import { loadPresetsTx, payDuesTx, removeRuleTx, saveRuleTx, setOptOutTx, setRuleActiveTx, setSalaryIsTx, duesDetail } from "./deductions";
import { requirePermission } from "@/lib/auth/session";

/** docs/32 §7.6 — deduction rule and government dues actions: Zod parse → permission → service in one transaction. */

const id = z.coerce.number().int().positive();
const optId = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable().default(null));
const pct = z.coerce.number({ message: "Enter a percent" }).min(0, "0 or more").max(100, "At most 100");
const amt = z.coerce.number({ message: "Enter an amount" }).min(0, "0 or more").max(1e12);
const optAmt = z.preprocess((v) => (v === "" || v == null ? null : v), amt.nullable().default(null));
const optDay = z.preprocess((v) => (v === "" || v == null ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date").nullable().default(null));
const txt = (max: number) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(max).nullable().default(null));

const condition = z.discriminatedUnion("field", [
  z.object({ field: z.enum(["nationality", "location", "employment_type"]), op: z.enum(["is", "is_not"]), value: z.array(z.union([z.string().trim().min(1).max(40), z.number()])).min(1, "Pick at least one") }),
  z.object({ field: z.literal("gross"), op: z.enum(["lte", "gte"]), value: amt }),
  z.object({ field: z.literal("months"), op: z.literal("in"), value: z.array(z.number().int().min(1).max(12)).min(1, "Pick at least one month") }),
]);

const ruleSchema = z.object({
  id: optId,
  name: z.string({ message: "Name it" }).trim().min(1, "Name it").max(80),
  shortName: txt(16),
  baseParts: z.array(z.string().regex(/^(basic|all_allowances|overtime|extras|allowance:\d+)$/)).max(30),
  method: z.enum(DEDUCTION_METHODS),
  employeePct: pct.default(0), employerPct: pct.default(0), employeeFixed: amt.default(0), employerFixed: amt.default(0),
  slabs: z.array(z.object({ from: amt, to: optAmt, amount: amt })).max(30).default([]),
  baseMin: optAmt, baseMax: optAmt,
  rounding: z.enum(DEDUCTION_ROUNDING),
  conditions: z.array(condition).max(10).default([]),
  startsOn: optDay, endsOn: optDay,
  active: z.boolean().default(true),
  payableLedgerId: optId, employerCategoryId: optId,
  dueDay: z.coerce.number().int().min(1, "1 – 31").max(31, "1 – 31").default(15),
});

const pages = (userId?: number) => {
  revalidatePath("/staff/settings/deductions"); revalidatePath("/staff/dues"); revalidatePath("/staff/payroll");
  if (userId) revalidatePath(`/staff/${userId}`);
};
const tx = async <T,>(fn: (t: never) => Promise<T>) => (await getDb()).transaction((t) => fn(t as never));

export const saveDeductionRule = action({
  schema: ruleSchema, permission: "hrm.settings",
  run: async ({ id, ...input }, session) => { const r = await tx((t) => saveRuleTx(t, session, id, input)); pages(); return r; },
});

export const setDeductionRuleActive = action({
  schema: z.object({ id, active: z.boolean() }), permission: "hrm.settings",
  run: async (input, session) => { const r = await tx((t) => setRuleActiveTx(t, session, input.id, input.active)); pages(); return r; },
});

export const removeDeductionRule = action({
  schema: z.object({ id }), permission: "hrm.settings",
  run: async (input, session) => { const r = await tx((t) => removeRuleTx(t, session, input.id)); pages(); return r; },
});

export const loadDeductionPresets = action({
  schema: z.object({}), permission: "hrm.settings",
  run: async (_input, session) => { const r = await tx((t) => loadPresetsTx(t, session)); pages(); return r; },
});

export const setSalaryIs = action({
  schema: z.object({ salaryIs: z.enum(["gross", "ctc"]) }), permission: "hrm.settings",
  run: async (input, session) => { const r = await tx((t) => setSalaryIsTx(t, session, input.salaryIs)); pages(); return r; },
});

export const setDeductionOptOut = action({
  schema: z.object({ userId: id, ruleId: id, off: z.boolean(), reason: txt(200) }), permission: "hrm.pay_details",
  run: async (input, session) => { const r = await tx((t) => setOptOutTx(t, session, input)); pages(input.userId); return r; },
});

export const payGovernmentDues = action({
  schema: z.object({
    ruleId: id, month: z.string().regex(/^\d{4}-\d{2}$/), amount: amt.refine((v) => v > 0, "More than 0"),
    date: z.string({ message: "Pick a date" }).regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
    locationId: z.coerce.number({ message: "Pick a location" }).int().positive("Pick a location"),
    paymentMethodId: z.coerce.number({ message: "Pick how it was paid" }).int().positive("Pick how it was paid"), accountId: optId, referenceNo: txt(80),
  }),
  permission: "hrm.payroll.pay",
  run: async (input, session) => { const r = await tx((t) => payDuesTx(t, session, input)); pages(); revalidatePath("/money"); return { docNo: r.docNo }; },
});

/** The Detail list for one rule and month (read). */
export async function loadDuesDetail(input: { ruleId: number; month: string }) {
  const session = await requirePermission("hrm.pay_details");
  if (!Number.isInteger(input.ruleId) || !/^\d{4}-\d{2}$/.test(input.month)) return null;
  return duesDetail(session, input.ruleId, input.month);
}
