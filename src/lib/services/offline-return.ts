"use server";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AppError, superAction } from "@/lib/actions";
import { requireSuperAdmin } from "@/lib/auth/session";
import { getControlDb, getDb } from "@/lib/db/client";
import { logPlatform } from "@/lib/db/log";
import * as s from "@/lib/db/schema";
import { withBusiness } from "@/lib/db/tenant";
import { allowedSetups } from "@/lib/platform/constants";
import { returnChecks, returnPc, type ReturnFacts, type ReturnPc } from "@/lib/platform/offline-return";
import { subscriptionState } from "@/lib/platform/subscription";
import { isDesktop } from "@/lib/runtime";
import { notifySync } from "@/lib/sync/notify";
import { closeData, offlineMoveOf, offlineOnlySetups, openData, returnPosition, setTenantOffline, type OfflineMove } from "./offline-move-state";
import { migrateTenant } from "./tenants";

/**
 * Super admin › business › Plan › Setup › Go back online (docs/40 §6, phase M3). The old cloud copy stayed as it was when
 * the website closed; the shop PC kept a list of everything it changed since. The website stays closed while the PC sends
 * that, both sides are compared, then it opens. Until then it can be cancelled: the company stays offline, the PC's
 * data is never touched.
 */
const ID = z.coerce.number().int().positive();
const inData = async <T>(m: OfflineMove, fn: (sql: Awaited<ReturnType<typeof getDb>>["$client"]) => Promise<T>) =>
  withBusiness(m.fromKind === "cloud" ? m.businessId : null, async () => fn((await getDb()).$client), { moving: true });
const done = () => { try { revalidatePath("/admin", "layout"); } catch { /* not in a request (tests) */ } };
const GONE = "This business is not on its way back online. It may have been opened or cancelled already.";

/** null = this company did not move to its PC with the button, or it is online. */
export async function offlineReturnOf(businessId: number, chosenId: number | null) {
  await requireSuperAdmin();
  const move = await offlineMoveOf(businessId);
  if (move?.state !== "finished" && move?.state !== "returning") return null;
  const db = await getControlDb();
  const [[b], pcs, [sub]] = await Promise.all([
    db.select({ id: s.businesses.id, name: s.businesses.name }).from(s.businesses).where(eq(s.businesses.id, businessId)),
    db.select({ id: s.devices.id, name: s.devices.name, nodeCode: s.devices.nodeCode, revokedAt: s.devices.revokedAt, appVersion: s.devices.appVersion, syncAt: s.devices.syncAt, syncPending: s.devices.syncPending,
      syncReportAt: s.devices.syncReportAt, isHub: s.devices.isHub, syncDetail: s.devices.syncDetail, checkWantedAt: s.devices.checkWantedAt, lastSeenAt: s.devices.lastSeenAt })
      .from(s.devices).where(and(eq(s.devices.businessId, businessId), isNull(s.devices.revokedAt))),
    db.select({ sub: s.subscriptions, plan: s.plans }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.businessId, businessId)),
  ]);
  if (!b) return null;
  const st = sub ? subscriptionState(sub.sub, sub.plan) : null;
  const base = { pcs: pcs as ReturnPc[], canWrite: !!st && !st.readOnly && st.state !== "suspended" && st.state !== "cancelled", finishedAt: move.finishedAt,
    direct: !!sub && allowedSetups(sub.plan.setups, { ...(sub.sub.moduleOverrides ?? {}), setupsAdd: move.setupsBefore?.setupsAdd ?? [], setupsRemove: move.setupsBefore?.setupsRemove ?? [] }).includes("direct") };
  const is = { business: b, move, returning: move.state === "returning", oldCopy: move.fromKind };
  // before the start its database is not opened (it may be on an older version)
  if (move.state === "finished") {
    const chosen = returnPc(base.pcs, chosenId ?? move.deviceId);
    return { ...is, unreadable: false as const, pcs: base.pcs, ...returnChecks({ ...base, chosenId: chosen?.id ?? null, started: null }) };
  }
  const node = base.pcs.find((d) => d.id === move.returnDeviceId)?.nodeCode ?? "";
  const started = move.returnAt ?? new Date(0), preparing = !move.returnFrom;
  let web: Omit<NonNullable<ReturnFacts["started"]>, "at" | "preparing"> = { held: 0, refused: 0, newestBill: null, noLogin: [], files: 0 };
  if (!preparing) {
    try {
      web = await inData(move, async (q) => {
        const [r] = await q<{ held: number; refused: number; newest: Date | null; nologin: string[] | null; files: number }[]>`select
          (select count(*)::int from sync_inbox where business_id = ${businessId}) as held,
          (select count(*)::int from sync_conflicts c where c.resolved_at is null and c.kind = 'rejected' and c.from_node = ${node} and c.at > ${started.toISOString()}::timestamptz
            and (c.row->>'business_id' = (select uid::text from businesses where id = ${businessId}) or not exists (select 1 from businesses where id <> ${businessId}))) as refused,
          (select max(created_at) from documents where business_id = ${businessId}) as newest,
          (select array_agg(trim(first_name || ' ' || coalesce(last_name, '')) order by id) from users
            where business_id = ${businessId} and deleted_at is null and is_active and allow_login and auth_user_id is null) as nologin,
          (select count(*)::int from attachments where business_id = ${businessId} and deleted_at is null and created_at > ${(move.closedAt ?? started).toISOString()}::timestamptz) as files`;
        return { held: r!.held, refused: r!.refused, newestBill: r!.newest ? new Date(r!.newest) : null, noLogin: r!.nologin ?? [], files: r!.files };
      });
    } catch (e) {
      console.error("offline return", businessId, e);
      return { ...is, unreadable: true as const };
    }
  }
  return { ...is, unreadable: false as const, pcs: base.pcs, ...returnChecks({ ...base, chosenId: move.returnDeviceId, started: { at: started, preparing, ...web } }) };
}

/** Back to offline, as Finish left it. Used by Cancel, and when the start itself fails. */
async function stayOffline(businessId: number, by: number, action: "return_cancelled" | "return_failed") {
  const db = await getControlDb();
  await db.transaction(async (tx) => {
    const [m] = await tx.select().from(s.offlineMoves).where(and(eq(s.offlineMoves.businessId, businessId), eq(s.offlineMoves.state, "returning"))).for("update");
    if (!m) throw new AppError(GONE);
    const [row] = await tx.select({ sub: s.subscriptions, setups: s.plans.setups }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.businessId, businessId)).for("update", { of: s.subscriptions });
    await setTenantOffline(tx, businessId);
    if (row) await tx.update(s.subscriptions).set({ moduleOverrides: offlineOnlySetups(row.setups, row.sub.moduleOverrides), updatedAt: new Date() }).where(eq(s.subscriptions.id, row.sub.id));
    await tx.update(s.offlineMoves).set({ state: "finished", returnDeviceId: null, returnAt: null, returnFrom: null, updatedAt: new Date() }).where(eq(s.offlineMoves.id, m.id));
    await logPlatform(tx, { businessId, userId: by, entity: "offline_move", entityId: m.id, action });
  });
}

/** Step 1: the PC may sync again and sends what it made. The website stays closed for everybody else. */
export const startOfflineReturn = superAction({
  schema: z.object({ businessId: ID, deviceId: ID }),
  run: async ({ businessId, deviceId }, session) => {
    if (isDesktop()) throw new AppError("Runs on the website");
    const c = await offlineReturnOf(businessId, deviceId);
    if (!c || c.unreadable || c.returning) throw new AppError("This business can't go back online now. Look at the page again.");
    if (!c.ready || c.pc?.id !== deviceId) throw new AppError("Something still has to be put right first. Look at the list again.");
    const db = await getControlDb();
    const startedAt = new Date();
    await db.transaction(async (tx) => {
      const [m] = await tx.select().from(s.offlineMoves).where(eq(s.offlineMoves.id, c.move.id)).for("update");
      if (m?.state !== "finished") throw new AppError("This business can't go back online now. Look at the page again.");
      const [row] = await tx.select({ sub: s.subscriptions, setups: s.plans.setups }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.businessId, businessId)).for("update", { of: s.subscriptions });
      if (!row) throw new AppError("Put the company on a plan first");
      // the setups it had before; the plan may have changed since, and without Hub + cloud sync the PC couldn't send
      const o = { ...(row.sub.moduleOverrides ?? {}), setupsAdd: m.setupsBefore?.setupsAdd ?? [], setupsRemove: m.setupsBefore?.setupsRemove ?? [] };
      for (const k of ["cloud", "hub_sync"]) if (!allowedSetups(row.setups, o).includes(k)) {
        o.setupsRemove = o.setupsRemove.filter((x) => x !== k);
        if (!row.setups.includes(k) && !o.setupsAdd.includes(k)) o.setupsAdd = [...o.setupsAdd, k];
      }
      await tx.update(s.subscriptions).set({ moduleOverrides: o, updatedAt: new Date() }).where(eq(s.subscriptions.id, row.sub.id));
      // in one step with `returning`, which keeps the website closed: it is never open with the old copy
      await tx.update(s.offlineMoves).set({ state: "returning", returnDeviceId: deviceId, returnAt: startedAt, returnFrom: null, updatedAt: startedAt }).where(eq(s.offlineMoves.id, m.id));
      if (m.fromKind === "cloud") await tx.update(s.tenantDatabases).set({ kind: "cloud", status: "ready", updatedAt: startedAt }).where(eq(s.tenantDatabases.businessId, businessId));
      else await tx.delete(s.tenantDatabases).where(and(eq(s.tenantDatabases.businessId, businessId), isNull(s.tenantDatabases.urlSealed)));
      await logPlatform(tx, { businessId, userId: session.user.id, entity: "offline_move", entityId: m.id, action: "return_started", changes: { deviceId } });
    });
    try {
      // its own database was left out of every update while the company was offline
      if (c.move.fromKind === "cloud") {
        const r = await migrateTenant(businessId);
        if (!r.ok) { console.error("offline return: update failed", businessId, r.error); throw new AppError("Its database could not be reached or updated, so the company stays offline. Check the database, then try again."); }
      }
      const returnFrom = await inData(c.move, async (q) => { await closeData(q, businessId); return returnPosition(q); });
      await db.update(s.offlineMoves).set({ returnFrom, updatedAt: new Date() }).where(and(eq(s.offlineMoves.id, c.move.id), eq(s.offlineMoves.state, "returning")));
      await db.update(s.devices).set({ checkWantedAt: new Date() }).where(eq(s.devices.id, deviceId));
    } catch (e) {
      await stayOffline(businessId, session.user.id, "return_failed").catch((x) => console.error("offline return: undo failed", businessId, x));
      done();
      throw e;
    }
    await notifySync(businessId);
    done();
    return { returning: true };
  },
});

export const cancelOfflineReturn = superAction({
  schema: z.object({ businessId: ID }),
  run: async ({ businessId }, session) => {
    await stayOffline(businessId, session.user.id, "return_cancelled");
    done();
    return { cancelled: true };
  },
});

/** Step 2: the website holds everything: open it. Checked again here; done once, however many press it. */
export const finishOfflineReturn = superAction({
  schema: z.object({ businessId: ID }),
  run: async ({ businessId }, session) => {
    const c = await offlineReturnOf(businessId, null);
    if (!c?.returning) throw new AppError(GONE);
    if (c.unreadable || !c.ready || !c.pc) throw new AppError("The website does not hold everything yet. Look at the list again.");
    const pcId = c.pc.id;
    const db = await getControlDb();
    const removed = await db.transaction(async (tx) => {
      const [m] = await tx.select().from(s.offlineMoves).where(eq(s.offlineMoves.id, c.move.id)).for("update");
      if (m?.state !== "returning") throw new AppError(GONE);
      await inData(m, async (q) => {
        // reminders and messages queued before it closed are long out of date; what is due is queued again
        await q`delete from jobs where business_id = ${businessId} and status = 'queued'`;
        await openData(q, businessId);
      });
      // an old shop PC switched on again would send its own older copy
      const gone = await tx.update(s.devices).set({ revokedAt: new Date(), updatedAt: new Date() }).where(and(eq(s.devices.businessId, businessId), ne(s.devices.id, pcId), isNull(s.devices.revokedAt))).returning({ id: s.devices.id });
      await tx.update(s.offlineMoves).set({ state: "returned", returnedAt: new Date(), returnedBy: session.user.id, updatedAt: sql`now()` }).where(eq(s.offlineMoves.id, m.id));
      await logPlatform(tx, { businessId, userId: session.user.id, entity: "offline_move", entityId: m.id, action: "returned", changes: { deviceId: pcId, removedPcs: gone.map((d) => d.id) } });
      return gone.length;
    });
    await notifySync(businessId);
    done();
    return { removed };
  },
});
