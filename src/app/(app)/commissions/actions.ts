"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import * as C from "@/lib/services/commissions";

/** Staff commissions (modules/commissions.md): Zod → permission → one transaction in services/commissions.ts. */
const done = () => { revalidatePath("/commissions", "layout"); };

export const saveCommissionRuleAction = action({
  schema: C.ruleSchema, permission: "commissions.rules.manage",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((t) => C.saveRule(t, session, input)); done(); return r; },
});

export const stopCommissionRuleAction = action({
  schema: z.object({ id: z.coerce.number().int() }), permission: "commissions.rules.manage",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((t) => C.stopRule(t, session, input.id)); done(); return r; },
});

export const payCommissionAction = action({
  schema: C.payoutSchema, permission: "commissions.payout",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((t) => C.payCommission(t, session, input)); done(); revalidatePath("/expenses"); return r; },
});

export const recalculateCommissionsAction = action({
  schema: C.recalcSchema, permission: "commissions.recalculate",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((t) => C.recalculateCommissions(t, session, input)); done(); return r; },
});

export const saveAgentModeAction = action({
  schema: C.agentModeSchema, permission: "commissions.rules.manage",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((t) => C.saveAgentMode(t, session, input)); done(); revalidatePath("/pos"); return r; },
});
