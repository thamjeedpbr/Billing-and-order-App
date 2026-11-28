"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action, AppError } from "@/lib/actions";
import { can } from "@/lib/auth/session";
import { PAY_BASES, PAY_CYCLES, DAY_RULES } from "@/lib/db/schema";
import {
  savePayTx, removePayTx, savePayItemTx, removePayItemTx, saveBenefitTx, removeBenefitTx, useBenefitTx,
  createRunTx, updateLineTx, removeLineTx, refreshRunTx, approveRunTx, payRunTx, cancelRunTx, paySalaryDueTx, salaryDue,
} from "./payroll";
import { requirePermission } from "@/lib/auth/session";

/** docs/32 H2 — pay, benefits and payroll actions: Zod parse → permission → service in one transaction. */

const txt = z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(500).nullable().default(null));
const name = z.string().trim().min(1, "Give it a name").max(80);
const day = z.preprocess((v) => (v === "" || v == null ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date").nullable().default(null));
const needDay = z.string({ message: "Pick a date" }).regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date");
const id = z.coerce.number().int().positive();
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable().default(null));
const money = z.coerce.number({ message: "Enter an amount" }).min(0, "0 or more").max(1e12);
const optMoney = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number({ message: "Enter an amount" }).min(0, "0 or more").max(1e12).nullable().default(null));
const bool = z.preprocess((v) => v === true || v === "on" || v === "true" || v === "1", z.boolean()).default(true);

const pages = (userId?: number | null, runId?: number | null) => {
  revalidatePath("/staff/payroll"); revalidatePath("/staff/reminders"); revalidatePath("/dashboard");
  if (userId) revalidatePath(`/staff/${userId}`);
  if (runId) revalidatePath(`/staff/payroll/${runId}`);
};

// ───────── pay rows, extras, benefits (hrm.pay_details) ─────────

export const saveStaffPay = action({
  schema: z.object({
    userId: id, effectiveFrom: needDay, basis: z.enum(PAY_BASES), rate: money, payCycle: z.enum(PAY_CYCLES).default("monthly"),
    hoursPerDay: z.coerce.number().min(1, "At least 1").max(24, "At most 24").default(8), dayRule: z.enum(DAY_RULES).default("calendar"),
    overtimeRate: optMoney, advanceRecovery: optMoney, salaryCategoryId: optInt, notes: txt,
  }),
  permission: "hrm.pay_details",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => savePayTx(t, session, input)); pages(input.userId); return r; },
});
export const removeStaffPay = action({
  schema: z.object({ id }), permission: "hrm.pay_details",
  run: async ({ id }, session) => { const r = await (await getDb()).transaction((t) => removePayTx(t, session, id)); pages(r.userId); return r; },
});

export const saveStaffPayItem = action({
  schema: z.object({ id: optInt, userId: id, kind: z.enum(["earning", "deduction"]), name, amount: money, startsOn: day, endsOn: day, active: bool }),
  permission: "hrm.pay_details",
  run: async ({ id, ...input }, session) => { const r = await (await getDb()).transaction((t) => savePayItemTx(t, session, id, input)); pages(input.userId); return r; },
});
export const removeStaffPayItem = action({
  schema: z.object({ id }), permission: "hrm.pay_details",
  run: async ({ id }, session) => { const r = await (await getDb()).transaction((t) => removePayItemTx(t, session, id)); pages(r.userId); return r; },
});

export const saveStaffBenefit = action({
  schema: z.object({
    id: optInt, userId: id, benefitTypeId: z.coerce.number({ message: "Pick the benefit" }).int().positive(), amount: optMoney,
    provider: txt, policyNo: txt, coverAmount: optMoney, startsOn: day, endsOn: day, nextDueOn: day, active: bool, notes: txt,
  }),
  permission: "hrm.pay_details",
  run: async ({ id, ...input }, session) => { const r = await (await getDb()).transaction((t) => saveBenefitTx(t, session, id, input)); pages(input.userId); return r; },
});
export const removeStaffBenefit = action({
  schema: z.object({ id }), permission: "hrm.pay_details",
  run: async ({ id }, session) => { const r = await (await getDb()).transaction((t) => removeBenefitTx(t, session, id)); pages(r.userId); return r; },
});

export const useStaffBenefit = action({
  schema: z.object({
    staffBenefitId: id, userId: id, usedOn: needDay, amount: optMoney, notes: txt,
    pay: z.object({ paymentMethodId: z.coerce.number({ message: "Pick how it was paid" }).int().positive(), accountId: optInt, locationId: optInt }).nullable().default(null),
    renew: z.object({ startsOn: day, endsOn: needDay }).nullable().default(null),
  }),
  permission: "hrm.pay_details",
  run: async ({ userId, ...input }, session) => {
    if (input.pay && !can(session, "expense.pay")) throw new AppError("You need permission: expense.pay (to record what was paid)");
    const r = await (await getDb()).transaction((t) => useBenefitTx(t, session, input));
    pages(userId); if (r.expenseDocumentId) revalidatePath("/expenses");
    return r;
  },
});

// ───────── payroll runs ─────────

export const createPayrollRun = action({
  schema: z.object({ cycle: z.enum(PAY_CYCLES), periodFrom: needDay, periodTo: needDay, payDate: needDay, locationId: optInt, notes: txt }),
  permission: "hrm.payroll.create",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => createRunTx(t, session, input)); pages(null, r.id); return r; },
});

export const updatePayrollLine = action({
  schema: z.object({
    lineId: id, units: optMoney, unpaidDays: z.coerce.number().min(0, "0 or more").max(366).default(0),
    overtimeHours: z.coerce.number().min(0, "0 or more").max(2000).default(0), advance: optMoney, notes: txt,
    useAttendance: z.preprocess((v) => v === true || v === "true", z.boolean()).default(false),
  }),
  permission: "hrm.payroll.create",
  run: async ({ lineId, ...input }, session) => { const r = await (await getDb()).transaction((t) => updateLineTx(t, session, lineId, input)); pages(null, r.runId); return r; },
});
export const removePayrollLine = action({
  schema: z.object({ lineId: id }), permission: "hrm.payroll.create",
  run: async ({ lineId }, session) => { const r = await (await getDb()).transaction((t) => removeLineTx(t, session, lineId)); pages(null, r.runId); return r; },
});
export const refreshPayrollRun = action({
  schema: z.object({ runId: id }), permission: "hrm.payroll.create",
  run: async ({ runId }, session) => { const r = await (await getDb()).transaction((t) => refreshRunTx(t, session, runId)); pages(null, runId); return r; },
});

export const approvePayrollRun = action({
  schema: z.object({ runId: id }), permission: "hrm.payroll.approve",
  run: async ({ runId }, session) => {
    const r = await (await getDb()).transaction((t) => approveRunTx(t, session, runId));
    pages(null, runId); revalidatePath("/expenses"); revalidatePath("/accounts");
    return r;
  },
});

export const payPayrollRun = action({
  schema: z.object({
    runId: id, lineIds: z.array(id).nullable().default(null), paymentMethodId: z.coerce.number({ message: "Pick how it was paid" }).int().positive(),
    accountId: optInt, paidOn: needDay, referenceNo: txt,
  }),
  permission: "hrm.payroll.pay",
  run: async (input, session) => {
    if (!can(session, "expense.pay")) throw new AppError("You need permission: expense.pay");
    const r = await (await getDb()).transaction((t) => payRunTx(t, session, input));
    pages(null, input.runId); revalidatePath("/expenses"); revalidatePath("/accounts");
    return r;
  },
});

export const cancelPayrollRun = action({
  schema: z.object({ runId: id }), permission: "hrm.payroll.approve",
  run: async ({ runId }, session) => {
    const r = await (await getDb()).transaction((t) => cancelRunTx(t, session, runId));
    pages(null, runId); revalidatePath("/expenses"); revalidatePath("/accounts");
    return r;
  },
});

// ───────────────────────────── Salary due (Expenses) ─────────────────────────────

/** The Salary due list (read). */
export async function salaryDueList() {
  const session = await requirePermission("hrm.payroll.pay");
  return salaryDue(session);
}

export const paySalaryDue = action({
  schema: z.object({
    userId: id, periodFrom: needDay, periodTo: needDay, units: optMoney, advance: optMoney,
    paymentMethodId: z.coerce.number({ message: "Pick how it was paid" }).int().positive(), accountId: optInt, paidOn: needDay, locationId: optInt, referenceNo: txt,
  }),
  permission: "hrm.payroll.pay",
  run: async (input, session) => {
    if (!can(session, "expense.pay")) throw new AppError("You need permission: expense.pay");
    if (!can(session, "expense.create")) throw new AppError("You need permission: expense.create");
    const r = await (await getDb()).transaction((t) => paySalaryDueTx(t, session, input));
    pages(input.userId, r.runId); revalidatePath("/expenses"); revalidatePath("/accounts");
    return r;
  },
});
