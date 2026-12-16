"use server";
import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AppError, superAction } from "@/lib/actions";
import { getControlDb } from "@/lib/db/client";
import { logPlatform } from "@/lib/db/log";
import * as s from "@/lib/db/schema";
import { allowedSetups } from "@/lib/platform/constants";
import { pcLabel } from "@/lib/platform/offline-check";
import { isCounter, syncingPcs } from "@/lib/platform/running-setup";
import { isDesktop } from "@/lib/runtime";
import { offlineMoveOf } from "./offline-move-state";

/**
 * docs/40 §5, phase M4 — before a company with several PCs can move to one shop PC: a PC that works straight on the cloud
 * database (setup D) becomes the shop PC, and the others (setups C and D) become its counters. Here a PC is only asked;
 * it hears it at its next check with us (services/licensing.ts checkLicence), and a person at that PC says yes.
 */
const INPUT = z.object({ businessId: z.coerce.number().int().positive(), deviceId: z.coerce.number().int().positive() });
const done = () => { try { revalidatePath("/admin", "layout"); } catch { /* not in a request (tests) */ } };

async function pcsOf(businessId: number) {
  if (isDesktop()) throw new AppError("Runs on the website");
  if (await offlineMoveOf(businessId)) throw new AppError("The website is closed for this business. Change its PCs before or after the move.");
  return (await getControlDb()).select().from(s.devices).where(and(eq(s.devices.businessId, businessId), isNull(s.devices.revokedAt)));
}

/** Setup D: this PC downloads the business and from then on keeps it, as a shop PC with cloud sync (B). */
export const makeShopPc = superAction({
  schema: INPUT,
  run: async ({ businessId, deviceId }, session) => {
    const pcs = await pcsOf(businessId), pc = pcs.find((d) => d.id === deviceId);
    if (!pc || isCounter(pc)) throw new AppError("PC not found");
    const has = syncingPcs(pcs)[0] ?? pcs.find((d) => d.workAs === "hub");
    if (has) throw new AppError(`${pcLabel(has)} ${has.id === deviceId ? "is the shop PC already, or was asked to be" : "has a copy already, or was asked to. Use that PC, or withdraw it first"}`);
    const db = await getControlDb();
    await db.transaction(async (tx) => {
      const [row] = await tx.select({ sub: s.subscriptions, setups: s.plans.setups }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.businessId, businessId)).for("update", { of: s.subscriptions });
      if (!row) throw new AppError("Put the company on a plan first");
      const before = allowedSetups(row.setups, row.sub.moduleOverrides);
      if (!before.includes("direct")) throw new AppError("Its PCs don't work straight on the cloud database. Turn on Hub + cloud sync in Setup instead.");
      // D stays on for the other PCs; this one needs cloud sync
      if (!before.includes("hub_sync")) {
        const o = row.sub.moduleOverrides ?? {};
        await tx.update(s.subscriptions).set({ moduleOverrides: { ...o, setupsRemove: (o.setupsRemove ?? []).filter((x) => x !== "hub_sync"), setupsAdd: row.setups.includes("hub_sync") ? o.setupsAdd : [...(o.setupsAdd ?? []), "hub_sync"] }, updatedAt: new Date() }).where(eq(s.subscriptions.id, row.sub.id));
      }
      await tx.update(s.devices).set({ workAs: "hub", workAsAt: new Date(), counterOf: null, updatedAt: new Date() }).where(eq(s.devices.id, deviceId));
      await logPlatform(tx, { businessId, userId: session.user.id, entity: "device", entityId: deviceId, action: "asked_shop_pc" });
    });
    done();
    return { asked: true };
  },
});

/** Setups C and D: this PC sends what it still has, then works on the shop PC over the Wi-Fi. */
export const makeCounter = superAction({
  schema: INPUT.extend({ hubId: z.coerce.number().int().positive() }),
  run: async ({ businessId, deviceId, hubId }, session) => {
    const pcs = await pcsOf(businessId), pc = pcs.find((d) => d.id === deviceId), hub = syncingPcs(pcs).find((d) => d.id === hubId);
    if (!pc || pc.id === hubId || isCounter(pc)) throw new AppError("PC not found");
    if (!hub?.syncReportAt) throw new AppError("The shop PC has not downloaded the business yet");
    if (hub.isHub !== true) throw new AppError(`${pcLabel(hub)} is not shared on the shop Wi-Fi. On that PC: This PC › Share on shop Wi-Fi.`);
    if (syncingPcs([pc]).length && !pc.syncDetail) throw new AppError(`Update the desktop app on ${pcLabel(pc)} first`);
    const db = await getControlDb();
    await db.update(s.devices).set({ counterOf: hubId, counterAt: null, updatedAt: new Date() }).where(eq(s.devices.id, deviceId));
    await logPlatform(db, { businessId, userId: session.user.id, entity: "device", entityId: deviceId, action: "asked_counter", changes: { hubId } });
    done();
    return { asked: true };
  },
});

/** Not after all: only while the PC has not done it yet. */
export const withdrawPcAsk = superAction({
  schema: INPUT,
  run: async ({ businessId, deviceId }, session) => {
    const pc = (await pcsOf(businessId)).find((d) => d.id === deviceId);
    if (!pc) throw new AppError("PC not found");
    const asCounter = pc.counterOf != null && !pc.counterAt;
    // once it has downloaded, the shop may have billed on it: its cloud login must not come back
    if (!asCounter && !(pc.workAs === "hub" && !(pc.syncReportAt && pc.workAsAt && pc.syncReportAt > pc.workAsAt))) throw new AppError(`${pcLabel(pc)} has changed over already`);
    const db = await getControlDb();
    await db.update(s.devices).set({ ...(asCounter ? { counterOf: null } : { workAs: null, workAsAt: null }), updatedAt: new Date() }).where(eq(s.devices.id, deviceId));
    await logPlatform(db, { businessId, userId: session.user.id, entity: "device", entityId: deviceId, action: "ask_withdrawn" });
    done();
    return { withdrawn: true };
  },
});
