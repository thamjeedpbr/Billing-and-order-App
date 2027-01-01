"use server";
import { z } from "zod";
import { sessionAction } from "@/lib/actions";
import { can, ForbiddenError, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { endPushHere, keepPushHere } from "@/lib/push-here";
import { subscriptionSchema } from "@/lib/qr-menu/push";
import { repairScope } from "@/lib/services/repair";
import { staffPushHere, staffPushLess, staffPushMoveTx, staffPushTx, type StaffPushKind } from "@/lib/services/push";

/**
 * Messages on this device with the app closed: on, off, and whether it is on for the person signed in. New orders
 * (docs/41 §7) for who sees orders; repair jobs (modules/repair.md §Phone alerts) for who sees any repair job.
 */
const kind = z.enum(["orders", "repairs"]).default("orders");
function allow(session: Session, k: StaffPushKind) {
  if (k === "orders" ? !can(session, "sales_order.view_all") : repairScope(session) === "none") throw new ForbiddenError(k === "orders" ? "sales_order.view_all" : "repair.view_own");
}
export const staffPushOnAction = sessionAction({
  schema: subscriptionSchema.extend({ kind }),
  run: async ({ kind: k, ...sub }, session) => { allow(session, k); await keepPushHere(await (await getDb()).transaction((tx) => staffPushTx(tx, session, sub, k))); return {}; },
});
const address = z.string().regex(/^fcm:[\w:.-]{20,1000}$/);
/** The Android app: its Firebase address, and (moved) a new one Firebase gave it. */
export const appPushOnAction = sessionAction({
  schema: z.object({ address, kind }),
  run: async (input, session) => { allow(session, input.kind); await keepPushHere(await (await getDb()).transaction((tx) => staffPushTx(tx, session, { endpoint: input.address, p256dh: "", auth: "" }, input.kind))); return {}; },
});
/** Only the person's own row moves, so no permission of its own. */
export const appPushMovedAction = sessionAction({
  schema: z.object({ from: address, to: address }),
  run: async (input, session) => ({ moved: await (await getDb()).transaction((tx) => staffPushMoveTx(tx, session, input.from, input.to)) }),
});
const endpoint = z.object({ endpoint: z.string().max(1000), kind });
/** `left`: this device still hears of the other kind, so its address stays. */
export const staffPushOffAction = sessionAction({ schema: endpoint, run: async (input, session) => { const r = await staffPushLess(session, input.endpoint, input.kind); if (!r.left) await endPushHere(); return r; } });
export const staffPushHereAction = sessionAction({ schema: endpoint, run: async (input, session) => ({ on: await staffPushHere(session, input.endpoint, input.kind) }) });
