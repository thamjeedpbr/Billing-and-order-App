"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { action } from "@/lib/actions";
import { getDb } from "@/lib/db/client";
import { closeDaySchema, closeDayTx, dayEntries, startDaySchema, startDayTx, verifyDaySchema, verifyDayTx } from "@/lib/services/money-days";

const fresh = () => { revalidatePath("/reports/daily-money"); revalidatePath("/money", "layout"); revalidatePath("/payments", "layout"); revalidatePath("/accounts", "layout"); };

export const startDay = action({ schema: startDaySchema, permission: "account.day_count",
  run: async (input, session) => { const r = await (await getDb()).transaction((tx) => startDayTx(tx, session, input)); fresh(); return r; } });
export const closeDay = action({ schema: closeDaySchema, permission: "account.day_count",
  run: async (input, session) => { const r = await (await getDb()).transaction((tx) => closeDayTx(tx, session, input)); fresh(); return r; } });
export const verifyDay = action({ schema: verifyDaySchema, permission: "account.day_verify",
  run: async (input, session) => { const r = await (await getDb()).transaction((tx) => verifyDayTx(tx, session, input)); fresh(); return r; } });
export const dayAccount = action({ schema: z.object({ branchId: z.coerce.number().int().positive(), accountId: z.number().int().positive().nullable(), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), permission: "account.day_view",
  run: (input, session) => dayEntries(session, input) });
