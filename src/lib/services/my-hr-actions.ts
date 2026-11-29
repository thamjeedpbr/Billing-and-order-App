"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import { askLeaveTx, cancelMyLeaveTx } from "./my-hr";
import { leavePreview } from "./attendance";

/** docs/32 H4 — My HR: ask for leave and take a waiting request back. Always the signed-in person's own. */

const txt = z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(500).nullable().default(null));
const needDay = z.string({ message: "Pick a date" }).regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date");
const bool = z.preprocess((v) => (v == null ? false : v === true || v === "on" || v === "true" || v === "1"), z.boolean());
const askSchema = z.object({
  leaveTypeId: z.coerce.number({ message: "Pick the leave" }).int().positive("Pick the leave"),
  fromDay: needDay, toDay: needDay, halfDay: bool, reason: txt,
});
const pages = () => { revalidatePath("/my-hr"); revalidatePath("/staff/leave"); };

export const askLeave = action({
  schema: askSchema, permission: "hrm.self",
  run: async (input, session) => { const r = await (await getDb()).transaction((t) => askLeaveTx(t, session, input)); pages(); return r; },
});
export const cancelMyLeave = action({
  schema: z.object({ id: z.coerce.number().int().positive() }), permission: "hrm.self",
  run: async ({ id }, session) => { const r = await (await getDb()).transaction((t) => cancelMyLeaveTx(t, session, id)); pages(); return { id: r.id }; },
});
/** Days and balance before / after, for the Ask for leave box. */
export async function previewMyLeave(input: { leaveTypeId: number; fromDay: string; toDay: string; halfDay: boolean }) {
  const s = await requirePermission("hrm.self");
  const p = askSchema.pick({ leaveTypeId: true, fromDay: true, toDay: true, halfDay: true }).safeParse(input);
  return p.success ? leavePreview(s, { ...p.data, userId: s.user.id }) : null;
}
