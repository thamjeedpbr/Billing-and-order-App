"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { EMPLOYMENT_TYPES, STAFF_STATUSES } from "@/lib/db/schema";
import { listStaff, saveProfileTx, saveDocumentTx, updateDocumentTx, removeDocumentTx, saveReminderTx, doneReminderTx, removeReminderTx, type StaffListQuery } from "./hrm";
import { requirePermission } from "@/lib/auth/session";
import { PAGE_SIZE } from "@/lib/list-params";
import { PL_MODULES } from "@/lib/pl-modules";

/** docs/32 — Staff & HR actions: Zod parse → permission → service in one transaction (CLAUDE.md conventions). */

const txt = z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(500).nullable().default(null));
const day = z.preprocess((v) => (v === "" || v == null ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date").nullable().default(null));
const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable().default(null));
const leadDays = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().min(0, "0 or more").max(365, "At most 365 days").nullable().default(null));

const staffPages = (userId?: number | null) => {
  revalidatePath("/staff"); revalidatePath("/staff/reminders"); revalidatePath("/dashboard");
  if (userId) revalidatePath(`/staff/${userId}`);
};

export async function staffPage(q: StaffListQuery, page: number) {
  const s = await requirePermission("hrm.view");
  const r = await listStaff(s, { ...q, page, pageSize: PAGE_SIZE });
  return { rows: r.rows, total: r.total };
}

const profileSchema = z.object({
  userId: z.coerce.number().int().positive(),
  employeeCode: txt, designation: txt, department: txt, locationId: optInt,
  employmentType: z.enum(EMPLOYMENT_TYPES).default("permanent"),
  joinedOn: day, probationEndsOn: day, contractEndsOn: day,
  status: z.enum(STAFF_STATUSES).default("active"), leftOn: day, leavingReason: txt,
  dateOfBirth: day, gender: txt, nationality: txt, address: txt, emergencyName: txt, emergencyPhone: txt, notes: txt,
  bankName: txt, bankAccountName: txt, bankAccountNo: txt, bankIban: txt, bankIfsc: txt, bankRouting: txt,
  // profit by module: "" = whole business; left out = unchanged
  plModule: z.preprocess((v) => (v === "" ? null : v), z.enum(PL_MODULES).nullable().optional()),
});
export const saveStaffProfile = action({
  schema: profileSchema, permission: "hrm.manage",
  run: async (input, session) => {
    const r = await (await getDb()).transaction((tx) => saveProfileTx(tx, session, input));
    staffPages(input.userId); revalidatePath("/settings/users");
    return r;
  },
});

const feeSchema = z.object({
  amount: z.coerce.number().min(0), categoryId: optInt, paymentMethodId: z.coerce.number({ message: "Pick how the fee was paid" }).int().positive(),
  accountId: optInt, locationId: optInt,
}).nullable().default(null);
const docFields = { number: txt, issuedOn: day, expiresOn: day, issuedBy: txt, remindDays: leadDays, notes: txt };
export const addStaffDocument = action({
  schema: z.object({ userId: z.coerce.number().int().positive(), documentTypeId: z.coerce.number({ message: "Pick the kind of paper" }).int().positive(), renewOfId: optInt, fee: feeSchema, ...docFields }),
  permission: "hrm.manage",
  run: async (input, session) => {
    const r = await (await getDb()).transaction((tx) => saveDocumentTx(tx, session, input));
    staffPages(input.userId); if (r.expenseDocumentId) revalidatePath("/expenses");
    return r;
  },
});
export const updateStaffDocument = action({
  schema: z.object({ id: z.coerce.number().int().positive(), userId: z.coerce.number().int().positive(), ...docFields }), permission: "hrm.manage",
  run: async ({ id, userId, ...input }, session) => {
    const r = await (await getDb()).transaction((tx) => updateDocumentTx(tx, session, id, input));
    staffPages(userId);
    return r;
  },
});
export const removeStaffDocument = action({
  schema: z.object({ id: z.coerce.number().int().positive() }), permission: "hrm.manage",
  run: async ({ id }, session) => {
    const r = await (await getDb()).transaction((tx) => removeDocumentTx(tx, session, id));
    staffPages(r.userId);
    return r;
  },
});

const reminderSchema = z.object({
  id: optInt, userId: optInt, title: z.string().trim().min(1, "What should we remind you of?").max(120),
  dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
  remindDays: z.preprocess((v) => (v === "" || v == null ? 7 : v), z.coerce.number().int().min(0).max(365)),
  repeatMonths: z.preprocess((v) => (v === "" || v == null || v === "0" ? null : v), z.coerce.number().int().min(1).max(120).nullable()),
  notes: txt,
});
export const saveStaffReminder = action({
  schema: reminderSchema, permission: "hrm.manage",
  run: async ({ id, ...input }, session) => {
    const r = await (await getDb()).transaction((tx) => saveReminderTx(tx, session, id, input));
    staffPages(input.userId);
    return r;
  },
});
export const doneStaffReminder = action({
  schema: z.object({ id: z.coerce.number().int().positive(), userId: optInt }), permission: "hrm.manage",
  run: async ({ id, userId }, session) => {
    const r = await (await getDb()).transaction((tx) => doneReminderTx(tx, session, id));
    staffPages(userId);
    return r;
  },
});
export const removeStaffReminder = action({
  schema: z.object({ id: z.coerce.number().int().positive() }), permission: "hrm.manage",
  run: async ({ id }, session) => {
    const r = await (await getDb()).transaction((tx) => removeReminderTx(tx, session, id));
    staffPages(r.userId);
    return r;
  },
});
