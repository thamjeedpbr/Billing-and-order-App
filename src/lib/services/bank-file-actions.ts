"use server";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import { BANK_FILE_FORMATS, type BankFileFormat, type HrBankSettings } from "@/lib/db/schema";
import { bankFileCheck, saveBankSettingsTx } from "./bank-file";

/** docs/32 H4 — the Bank file box on a payroll run: save the employer's details once, check who goes in. */

const opt = z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), z.string().trim().max(40).optional());
const optId = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().positive().nullable());
const settingsSchema = z.object({
  format: z.enum(BANK_FILE_FORMATS),
  employerId: opt.refine((v) => !v || /^\d{6,15}$/.test(v), "Digits only"),
  routingCode: opt.refine((v) => !v || /^\d{9}$/.test(v), "9 digits"),
  debitAccount: opt, labourPaperTypeId: optId, idPaperTypeId: optId,
});

export const saveBankSettings = action({
  schema: settingsSchema, permission: "hrm.payroll.pay",
  run: async (input, session) => (await getDb()).transaction((t) => saveBankSettingsTx(t, session, input)),
});

/** Who would be in the file with these settings (not saved). */
export async function checkBankFile(runId: number, format: BankFileFormat, settings: HrBankSettings) {
  const s = await requirePermission("hrm.payroll.pay");
  const p = settingsSchema.safeParse({ ...settings, format });
  if (!p.success) return null;
  return bankFileCheck(s, Number(runId), p.data.format, p.data);
}
