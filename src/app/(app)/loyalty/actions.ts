"use server";
import { revalidatePath } from "next/cache";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { logEvent } from "@/lib/db/log";
import * as L from "@/lib/services/loyalty";

/** Loyalty points (modules/loyalty.md): Zod → permission → one transaction in services/loyalty.ts. */

export const saveLoyaltySettingsAction = action({
  schema: L.loyaltySettingsSchema, permission: "loyalty.settings",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((t) => L.saveLoyaltySettings(t, session, input));
    revalidatePath("/settings/loyalty");
    return { startedAt: r.startedAt };
  },
});

export const saveLoyaltyRuleAction = action({
  schema: L.loyaltyRuleSchema, permission: "loyalty.settings",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((t) => L.saveLoyaltyRule(t, session, input)); revalidatePath("/settings/loyalty"); return r; },
});

export const stopLoyaltyRuleAction = action({
  schema: z.object({ id: z.coerce.number().int().positive() }), permission: "loyalty.settings",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((t) => L.stopLoyaltyRule(t, session, input.id)); revalidatePath("/settings/loyalty"); return r; },
});

export const adjustLoyaltyAction = action({
  schema: L.adjustSchema, permission: "loyalty.adjust",
  run: async (input, session) => { const db = await getDb(); const r = await db.transaction((t) => L.adjustLoyaltyPoints(t, session, input)); revalidatePath(`/contacts/${input.contactId}`); return r; },
});

/** "Members only" programmes: enrol / remove a customer. */
export const setLoyaltyMemberAction = action({
  schema: z.object({ contactId: z.coerce.number().int().positive(), member: z.boolean() }), permission: "loyalty.adjust",
  run: async (input, session) => {
    const bid = session.business!.id;
    const db = await getDb();
    await db.transaction(async (tx) => {
      const [c] = await tx.update(s.contacts).set({ loyaltyMember: input.member, updatedAt: new Date() })
        .where(and(eq(s.contacts.id, input.contactId), eq(s.contacts.businessId, bid), eq(s.contacts.isDefault, false), sql`${s.contacts.deletedAt} is null`)).returning({ id: s.contacts.id });
      if (!c) throw new AppError("Pick a customer", "contactId");
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "contact", entityId: c.id, action: input.member ? "loyalty_enrolled" : "loyalty_removed", changes: {} });
    });
    revalidatePath(`/contacts/${input.contactId}`);
    return { ok: true };
  },
});
