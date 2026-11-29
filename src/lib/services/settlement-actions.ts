"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { EOS_RULES, LEAVING_REASONS } from "@/lib/db/schema";
import { startSettlementTx, updateSettlementTx, approveSettlementTx, paySettlementTx, cancelSettlementTx, saveEosRuleTx } from "./settlement";

/** docs/32 H4 — final settlement and end-of-service rule actions: Zod parse → permission → service in one transaction. */

const txt = z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(500).nullable().default(null));
const needDay = z.string({ message: "Pick a date" }).regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date");
const id = z.coerce.number().int().positive();
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable().default(null));
const amount = z.coerce.number({ message: "Enter an amount" }).min(0, "0 or more").max(1e12);
const optAmount = z.preprocess((v) => (v === "" || v == null ? null : v), amount.nullable().default(null));
const optNum = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).max(1e12).nullable().default(null));

const pages = (userId?: number | null, id?: number | null) => {
  revalidatePath("/staff/settlements"); revalidatePath("/staff/payroll"); revalidatePath("/staff");
  if (userId) revalidatePath(`/staff/${userId}`);
  if (id) revalidatePath(`/staff/settlements/${id}`);
};

export const startSettlement = action({
  schema: z.object({ userId: id, lastDay: needDay, reason: z.enum(LEAVING_REASONS), notes: txt }),
  permission: "hrm.payroll.create",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => startSettlementTx(t, session, input)); pages(input.userId, r.id); return r; },
});

export const updateSettlement = action({
  schema: z.object({
    id, lastDay: needDay.optional(), reason: z.enum(LEAVING_REASONS).optional(), notes: txt.optional(),
    set: z.object({ key: z.enum(["leave", "eos", "advance"]), amount: optAmount }).optional(),
    add: z.object({ key: z.enum(["add", "deduct"]), name: z.string().trim().min(1, "Say what it is").max(80), amount: amount.refine((v) => v > 0, "More than 0"), note: txt }).optional(),
    remove: z.coerce.number().int().min(0).optional(),
  }),
  permission: "hrm.payroll.create",
  run: async ({ id, ...input }, session) => { const r = await (await getDb()).transaction((t) => updateSettlementTx(t, session, id, input)); pages(r.userId, id); return r; },
});

export const approveSettlement = action({
  schema: z.object({ id }), permission: "hrm.payroll.approve",
  run: async ({ id }, session) => { const r = await (await getDb()).transaction((t) => approveSettlementTx(t, session, id)); pages(r.userId, id); return r; },
});

export const paySettlement = action({
  schema: z.object({ id, paymentMethodId: z.coerce.number({ message: "Pick how it was paid" }).int().positive("Pick how it was paid"), accountId: optInt, paidOn: needDay, referenceNo: txt }),
  permission: "hrm.payroll.pay",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => paySettlementTx(t, session, input)); pages(r.userId, input.id); return r; },
});

export const cancelSettlement = action({
  schema: z.object({ id }), permission: "hrm.payroll.approve",
  run: async ({ id }, session) => { const r = await (await getDb()).transaction((t) => cancelSettlementTx(t, session, id)); pages(r.userId, id); return r; },
});

const band = z.object({ from: z.coerce.number().min(0).max(100), to: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).max(100).nullable()) });
export const saveEosRule = action({
  schema: z.object({
    rule: z.enum(EOS_RULES),
    tiers: z.array(band.extend({ days: z.coerce.number().min(0).max(366) })).max(10),
    resign: z.array(band.extend({ share: z.coerce.number().min(0).max(1) })).max(10),
    minYears: z.coerce.number().min(0).max(50), dayDivisor: z.coerce.number().min(1).max(366), completedYears: z.boolean(),
    capMonths: optNum, capAmount: optNum,
    inEosTypeIds: z.array(id).max(200), encashTypeIds: z.array(id).max(200),
  }),
  permission: "hrm.settings",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => saveEosRuleTx(t, session, input)); revalidatePath("/staff/settings/eos"); revalidatePath("/staff/end-of-service"); return r; },
});
