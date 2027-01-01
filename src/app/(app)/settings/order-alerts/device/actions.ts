"use server";
import { z } from "zod";
import { action } from "@/lib/actions";
import { getDb } from "@/lib/db/client";
import { endPushHere, keepPushHere } from "@/lib/push-here";
import { subscriptionSchema } from "@/lib/qr-menu/push";
import { staffPushHere, staffPushMoveTx, staffPushOff, staffPushTx } from "@/lib/services/push";

/** docs/41 §7 — new orders on this device with the app closed: on, off, and whether it is on for the person signed in. */
export const staffPushOnAction = action({
  schema: subscriptionSchema, permission: "sales_order.view_all",
  run: async (input, session) => { await keepPushHere(await (await getDb()).transaction((tx) => staffPushTx(tx, session, input))); return {}; },
});
const address = z.string().regex(/^fcm:[\w:.-]{20,1000}$/);
/** The Android app: its Firebase address, and (moved) a new one Firebase gave it. */
export const appPushOnAction = action({
  schema: z.object({ address }), permission: "sales_order.view_all",
  run: async (input, session) => { await keepPushHere(await (await getDb()).transaction((tx) => staffPushTx(tx, session, { endpoint: input.address, p256dh: "", auth: "" }))); return {}; },
});
export const appPushMovedAction = action({
  schema: z.object({ from: address, to: address }), permission: "sales_order.view_all",
  run: async (input, session) => ({ moved: await (await getDb()).transaction((tx) => staffPushMoveTx(tx, session, input.from, input.to)) }),
});
const endpoint = z.object({ endpoint: z.string().max(1000) });
export const staffPushOffAction = action({ schema: endpoint, permission: "sales_order.view_all", run: async (input, session) => { await staffPushOff(session, input); await endPushHere(); return {}; } });
export const staffPushHereAction = action({ schema: endpoint, permission: "sales_order.view_all", run: async (input, session) => ({ on: await staffPushHere(session, input.endpoint) }) });
