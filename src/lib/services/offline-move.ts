"use server";
import { and, eq, isNull, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AppError, superAction } from "@/lib/actions";
import { getControlDb, getDb } from "@/lib/db/client";
import { logPlatform } from "@/lib/db/log";
import * as s from "@/lib/db/schema";
import { withBusiness } from "@/lib/db/tenant";
import { isDesktop } from "@/lib/runtime";
import { notifySync } from "@/lib/sync/notify";
import { offlineCheckOf } from "./offline-check";
import { closeData, lastBeforeClosing, offlineOnlySetups, openData, refuseWhileMoving, setTenantOffline } from "./offline-move-state";

/**
 * Super admin › business › Plan › Setup › Move to offline (docs/40 phase M2): close the website for the business, let
 * the shop PC take the rest, then make that PC the only place its data lives. Until Finish it can be cancelled, and
 * nothing is ever deleted: the cloud copy stays as it was when the website closed.
 */
const ID = z.coerce.number().int().positive();
/** The business's data, wherever the website keeps it — also while it is closed. */
const inData = async <T>(own: boolean, businessId: number, fn: (sql: Awaited<ReturnType<typeof getDb>>["$client"]) => Promise<T>) =>
  withBusiness(own ? businessId : null, async () => fn((await getDb()).$client), { moving: true });
const done = () => { try { revalidatePath("/admin", "layout"); } catch { /* not in a request (tests) */ } };
const uniqueClash = (e: unknown) => [e, (e as { cause?: unknown })?.cause].some((x) => (x as { code?: string })?.code === "23505");

/** Step 2: staff can't open the website from here on; the PCs keep billing and syncing. */
export const startOfflineMove = superAction({
  schema: z.object({ businessId: ID, deviceId: ID }),
  run: async ({ businessId, deviceId }, session) => {
    if (isDesktop()) throw new AppError("Runs on the website");
    const c = await offlineCheckOf(businessId, deviceId);
    if (!c) throw new AppError("Business not found");
    if (c.offline || c.unreadable) throw new AppError("This business can't be moved now");
    if (c.move) throw new AppError("This business is already moving");
    await refuseWhileMoving(businessId);
    if (!c.ready || c.pc?.id !== deviceId) throw new AppError("Something still has to be put right first. Look at the list again.");
    const db = await getControlDb();
    const [sub] = await db.select({ o: s.subscriptions.moduleOverrides }).from(s.subscriptions).where(eq(s.subscriptions.businessId, businessId));
    if (!sub) throw new AppError("Put the company on a plan first");
    let id: number;
    try {
      const [m] = await db.insert(s.offlineMoves).values({ businessId, deviceId, state: "closing", fromKind: c.own ? "cloud" : "shared", setupsBefore: { setupsAdd: sub.o?.setupsAdd, setupsRemove: sub.o?.setupsRemove },
        backupBefore: c.pc.syncDetail?.lastBackupAt ?? null, startedBy: session.user.id }).returning({ id: s.offlineMoves.id });
      id = m!.id;
    } catch (e) { if (uniqueClash(e)) throw new AppError("This business is already moving"); throw e; }
    try {
      const closedXid = await inData(c.own, businessId, (sql) => closeData(sql, businessId));
      const closedAt = new Date();
      await db.update(s.offlineMoves).set({ closedXid, closedAt, updatedAt: closedAt }).where(eq(s.offlineMoves.id, id));
      await db.update(s.devices).set({ checkWantedAt: closedAt }).where(eq(s.devices.id, deviceId));
    } catch (e) {
      // the website opens again, as it was
      await inData(c.own, businessId, (sql) => openData(sql, businessId)).catch(() => {});
      await db.update(s.offlineMoves).set({ state: "cancelled", updatedAt: new Date() }).where(eq(s.offlineMoves.id, id));
      throw e;
    }
    await logPlatform(db, { businessId, userId: session.user.id, entity: "offline_move", entityId: id, action: "started", changes: { deviceId } });
    await notifySync(businessId);
    done();
    return { closing: true };
  },
});

/** Steps 2 and 3 undone: the website opens again with everything the PCs sent meanwhile. */
export const cancelOfflineMove = superAction({
  schema: z.object({ businessId: ID }),
  run: async ({ businessId }, session) => {
    const db = await getControlDb();
    await db.transaction(async (tx) => {
      const [m] = await tx.select().from(s.offlineMoves).where(and(eq(s.offlineMoves.businessId, businessId), eq(s.offlineMoves.state, "closing"))).for("update");
      if (!m) throw new AppError("There is no open move. It may have been finished or cancelled already.");
      await inData(m.fromKind === "cloud", businessId, (sql) => openData(sql, businessId));
      await tx.update(s.offlineMoves).set({ state: "cancelled", endedBy: session.user.id, updatedAt: new Date() }).where(eq(s.offlineMoves.id, m.id));
      await logPlatform(tx, { businessId, userId: session.user.id, entity: "offline_move", entityId: m.id, action: "cancelled" });
    });
    await notifySync(businessId);
    done();
    return { cancelled: true };
  },
});

/** Step 4: the PC's copy is now the only live one. Checked again here; done once, however many press it. */
export const finishOfflineMove = superAction({
  schema: z.object({ businessId: ID, name: z.string().trim() }),
  run: async ({ businessId, name }, session) => {
    const db = await getControlDb();
    const c = await offlineCheckOf(businessId, null);
    if (!c || c.offline || c.unreadable || !c.move) throw new AppError("There is no open move. It may have been finished or cancelled already.");
    if (name !== c.business.name.trim()) throw new AppError("Type the business name exactly as it is shown", "name");
    if (!c.ready) throw new AppError("The PC is not ready yet. Look at the list again.");
    const { id, deviceId } = c.move;
    const readAt = await inData(c.own, businessId, (sql) => lastBeforeClosing(sql, c.move!.closedXid));
    const removed = await db.transaction(async (tx) => {
      const [m] = await tx.select().from(s.offlineMoves).where(eq(s.offlineMoves.id, id)).for("update");
      if (m?.state !== "closing") throw new AppError("There is no open move. It may have been finished or cancelled already.");
      const [row] = await tx.select({ sub: s.subscriptions, setups: s.plans.setups }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.businessId, businessId)).for("update", { of: s.subscriptions });
      if (!row) throw new AppError("Put the company on a plan first");
      await setTenantOffline(tx, businessId);
      // its plan and price stay; this company may from now on only run on its shop PC
      await tx.update(s.subscriptions).set({ moduleOverrides: offlineOnlySetups(row.setups, row.sub.moduleOverrides), updatedAt: new Date() }).where(eq(s.subscriptions.id, row.sub.id));
      // any other PC would carry on with an old copy of its own
      const gone = await tx.update(s.devices).set({ revokedAt: new Date(), updatedAt: new Date() }).where(and(eq(s.devices.businessId, businessId), ne(s.devices.id, deviceId), isNull(s.devices.revokedAt))).returning({ id: s.devices.id });
      await tx.update(s.offlineMoves).set({ state: "finished", readAt, finishedAt: new Date(), endedBy: session.user.id, updatedAt: new Date() }).where(eq(s.offlineMoves.id, id));
      await logPlatform(tx, { businessId, userId: session.user.id, entity: "offline_move", entityId: id, action: "finished", changes: { deviceId, removedPcs: gone.map((d) => d.id) } });
      return gone.length;
    });
    done();
    return { removed };
  },
});
