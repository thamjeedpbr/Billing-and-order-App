"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { logEvent } from "@/lib/db/log";
import { action } from "@/lib/actions";
import type { Session } from "@/lib/auth/session";
import { sql } from "drizzle-orm";
import { AppError } from "@/lib/errors";
import { dismissDuplicate, dismissSyncIssue, mergeCustomersTx, mergeProductsTx, retrySyncIssue } from "./duplicates";
import { closeReview, decideEdit, requestBill, requestedBill, takeOverBill } from "./reviews";
import { cancelSaleTx } from "./sale-post";

/** Settings › Conflicts (docs/18 §9): merge duplicates, "not duplicates", and rows sync couldn't apply. */
const ctx = (session: Session) => ({ businessId: session.business!.id, userId: session.user.id, fyStartMonth: session.business!.fyStartMonth ?? 4 });
const pair = z.object({ intoId: z.coerce.number().int().positive(), fromId: z.coerce.number().int().positive() });
const one = z.object({ id: z.coerce.number().int().positive() });
const done = <T>(r: T) => { revalidatePath("/settings/conflicts"); return r; };
const who = (session: Session) => [session.user.firstName, session.user.lastName].filter(Boolean).join(" ") || session.user.username || `user ${session.user.id}`;
const client = async () => (await getDb()).$client;

/** `purge`: "Merge and delete" — history moves to the kept product too and the other one is deleted for good. */
export const mergeProducts = action({
  schema: pair.extend({ purge: z.boolean().default(false) }), permission: "product.merge",
  run: async (i, session) => done(await (await getDb()).transaction((tx) => mergeProductsTx(tx, ctx(session), i.intoId, i.fromId, { purge: i.purge }))),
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

// ---------- decisions (sync_reviews, services/reviews.ts) ----------

/** An edit made on two nodes apart: `take` = the fields to take from the other version. */
export const decideEditReview = action({
  schema: z.object({ id: z.coerce.number().int().positive(), take: z.array(z.string().max(64)).max(200).default([]) }), permission: "settings.conflicts",
  run: async (i, session) => done(await decideEdit(await client(), session.business!.id, i.id, i.take, who(session))),
});

const billRequest = z.object({ docId: z.coerce.number().int().positive(), note: z.string().trim().max(500).nullable().default(null), money: z.enum(["refund", "advance", "apply"]).default("refund") });
/** Ask the PC that made a bill to cancel it (only it may). */
export const requestBillCancel = action({
  schema: billRequest, permission: "sale.cancel",
  run: async (i, session) => { await requestBill(await client(), session.business!.id, i.docId, "cancel", i.note, i.money, who(session)); revalidatePath(`/sales/${i.docId}`); return done({ ok: true }); },
});
/** Ask the PC that made a bill to change something on it (the note says what). */
export const requestBillChange = action({
  schema: billRequest, permission: "sale.update",
  run: async (i, session) => { await requestBill(await client(), session.business!.id, i.docId, "change", i.note, null, who(session)); revalidatePath(`/sales/${i.docId}`); return done({ ok: true }); },
});

/** On the PC that made the bill: do what was asked — cancel it (as asked: reason, money), or confirm the change was made. */
export const approveBillRequest = action({
  schema: one, permission: "sale.cancel",
  run: async (i, session) => {
    const bid = session.business!.id;
    const req = await requestedBill(await client(), bid, i.id);
    await (await getDb()).transaction(async (tx) => {
      if (req.kind === "cancel") await cancelSaleTx(tx, session, req.docId, req.note ? `${req.note} (asked from another PC)` : "Asked from another PC", req.money);
      const r = await tx.execute(sql`update sync_reviews set status = 'done', resolution = ${req.kind === "cancel" ? "cancelled" : "changed"}, resolved_by = ${who(session)}, resolved_at = now()
        where id = ${i.id} and business_id = ${bid} and status = 'open' returning id`);
      if (!r.length) throw new AppError("Already decided — refresh the list");
    });
    revalidatePath(`/sales/${req.docId}`); revalidatePath("/sales");
    return done({ ok: true });
  },
});

export const rejectReview = action({
  schema: z.object({ id: z.coerce.number().int().positive(), note: z.string().trim().max(500).nullable().default(null) }), permission: "settings.conflicts",
  run: async (i, session) => done(await (await client()).begin((tx) => closeReview(tx, session.business!.id, i.id, "rejected", i.note || "not done", who(session)))),
});

/** The bill's PC is lost or switched off: take the bill over to this node, then change / cancel it here. */
export const takeOverSale = action({
  schema: z.object({ docId: z.coerce.number().int().positive() }), permission: "sale.take_over",
  run: async (i, session) => {
    const r = await takeOverBill(await client(), session.business!.id, i.docId, who(session));
    if (r.taken) await logEvent(await getDb(), { businessId: session.business!.id, userId: session.user.id, entity: "sale", entityId: i.docId, action: "taken_over", changes: { from: r.from, to: r.to, by: r.by } });
    revalidatePath(`/sales/${i.docId}`);
    return done({ taken: r.taken });
  },
});
