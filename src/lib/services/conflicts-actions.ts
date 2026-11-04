"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import type { Session } from "@/lib/auth/session";
import { dismissDuplicate, dismissSyncIssue, mergeCustomersTx, mergeProductsTx, retrySyncIssue } from "./duplicates";

/** Settings › Conflicts (docs/18 §9): merge duplicates, "not duplicates", and rows sync couldn't apply. */
const ctx = (session: Session) => ({ businessId: session.business!.id, userId: session.user.id, fyStartMonth: session.business!.fyStartMonth ?? 4 });
const pair = z.object({ intoId: z.coerce.number().int().positive(), fromId: z.coerce.number().int().positive() });
const one = z.object({ id: z.coerce.number().int().positive() });
const done = <T>(r: T) => { revalidatePath("/settings/conflicts"); return r; };

export const mergeProducts = action({
  schema: pair, permission: "product.merge",
  run: async (i, session) => done(await (await getDb()).transaction((tx) => mergeProductsTx(tx, ctx(session), i.intoId, i.fromId))),
});

export const mergeCustomers = action({
  schema: pair, permission: "contact.customer.merge",
  run: async (i, session) => done(await (await getDb()).transaction((tx) => mergeCustomersTx(tx, ctx(session), i.intoId, i.fromId))),
});

export const notDuplicates = action({
  schema: z.object({ key: z.string().min(3).max(4000) }), permission: "settings.conflicts",
  run: async (i, session) => done(await (await getDb()).transaction((tx) => dismissDuplicate(tx, session.business!.id, i.key))),
});

export const retrySyncRow = action({
  schema: one, permission: "settings.conflicts",
  run: async (i, session) => done(await (await getDb()).transaction((tx) => retrySyncIssue(tx, session.business!.id, i.id))),
});

export const dismissSyncRow = action({
  schema: one, permission: "settings.conflicts",
  run: async (i, session) => done(await (await getDb()).transaction((tx) => dismissSyncIssue(tx, session.business!.id, i.id))),
});
