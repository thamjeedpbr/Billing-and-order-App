"use server";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { AppError, superAction } from "@/lib/actions";
import { requireSuperAdmin } from "@/lib/auth/session";
import { getControlDb, getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { withBusiness } from "@/lib/db/tenant";
import { allowedSetups } from "@/lib/platform/constants";
import { offlineChecks, pcRows, type CheckPc, type OfflineFacts } from "@/lib/platform/offline-check";
import { syncingPcs } from "@/lib/platform/running-setup";
import { notifySync } from "@/lib/sync/notify";
import { closingState, offlineMoveOf } from "./offline-move-state";

/**
 * Super admin › business › Plan › Setup › Move to offline, the checks (docs/40 §3). Reads what stands in the way of moving
 * the company to one shop PC working alone, before the website closes and again before the move is finished
 * (services/offline-move.ts). The only thing written here is "this PC was asked to count its records".
 */
export async function offlineCheckOf(businessId: number, chosenId: number | null) {
  await requireSuperAdmin();
  const db = await getControlDb();
  const [[b], [tenant], [sub], pcs, [wa], [ai], [key], [einv], last] = await Promise.all([
    db.select({ id: s.businesses.id, name: s.businesses.name }).from(s.businesses).where(eq(s.businesses.id, businessId)),
    db.select({ kind: s.tenantDatabases.kind, deviceHost: s.tenantDatabases.deviceHost }).from(s.tenantDatabases).where(eq(s.tenantDatabases.businessId, businessId)),
    db.select({ setups: s.plans.setups, days: s.plans.offlineLicenceDays, overrides: s.subscriptions.moduleOverrides }).from(s.subscriptions).innerJoin(s.plans, eq(s.plans.id, s.subscriptions.planId)).where(eq(s.subscriptions.businessId, businessId)),
    db.select({ id: s.devices.id, name: s.devices.name, nodeCode: s.devices.nodeCode, revokedAt: s.devices.revokedAt, appVersion: s.devices.appVersion, syncAt: s.devices.syncAt, syncPending: s.devices.syncPending,
      syncReportAt: s.devices.syncReportAt, isHub: s.devices.isHub, syncDetail: s.devices.syncDetail, checkWantedAt: s.devices.checkWantedAt,
      lastSeenAt: s.devices.lastSeenAt, workAs: s.devices.workAs, workAsAt: s.devices.workAsAt, counterOf: s.devices.counterOf, counterAt: s.devices.counterAt }).from(s.devices).where(and(eq(s.devices.businessId, businessId), isNull(s.devices.revokedAt))),
    db.select({ n: sql<number>`count(*)::int` }).from(s.waChannels).where(and(eq(s.waChannels.businessId, businessId), ne(s.waChannels.status, "disconnected"))),
    db.select({ n: sql<number>`count(*)::int` }).from(s.aiConnections).where(and(eq(s.aiConnections.businessId, businessId), isNull(s.aiConnections.revokedAt))),
    db.select({ n: sql<number>`count(*)::int` }).from(s.storeApiKeys).where(and(eq(s.storeApiKeys.businessId, businessId), isNull(s.storeApiKeys.revokedAt))),
    db.select({ mode: s.einvAssignments.mode }).from(s.einvAssignments).where(eq(s.einvAssignments.businessId, businessId)),
    offlineMoveOf(businessId),
  ]);
  if (!b) return null;
  if (tenant?.kind === "offline") return { business: b, offline: true as const }; // moved here with the button: services/offline-return.ts
  const move = last?.state === "closing" ? last : null;
  const own = !!tenant;
  const node = move ? pcs.find((d) => d.id === move.deviceId)?.nodeCode : null;

  type Data = { shops: number; users: OfflineFacts["users"] | null; zatca: boolean; zatcaWaiting: number; files: number; webHeld: number; webRefused: number; payOn: boolean; payOpen: number; closing: { settled: boolean; unread: boolean } | null };
  let data: Data;
  try {
    data = await withBusiness(own ? businessId : null, async () => {
      const bdb = await getDb();
      const [r] = await bdb.execute<Omit<Data, "closing">>(sql`select
        (select count(*)::int from locations where business_id = ${businessId} and deleted_at is null and is_active) as shops,
        (select json_agg(json_build_object('uid', u.uid, 'name', trim(u.first_name || ' ' || coalesce(u.last_name, ''))) order by u.id) from users u
          where u.business_id = ${businessId} and u.deleted_at is null and u.is_active and u.allow_login and u.auth_user_id is not null and not u.is_super_admin) as users,
        exists (select 1 from zatca_units where business_id = ${businessId} and status = 'active') as zatca,
        (select count(*)::int from zatca_documents where business_id = ${businessId} and status in ('pending', 'error')) as "zatcaWaiting",
        (select count(*)::int from attachments where business_id = ${businessId} and deleted_at is null)
          + (select count(*)::int from product_images i join products p on p.id = i.product_id where p.business_id = ${businessId}) as files,
        (select count(*)::int from sync_inbox where business_id = ${businessId}) as "webHeld",
        (select count(*)::int from sync_conflicts c where c.resolved_at is null and c.kind = 'rejected'
          and (c.row->>'business_id' = (select uid::text from businesses where id = ${businessId}) or not exists (select 1 from businesses where id <> ${businessId}))) as "webRefused",
        exists (select 1 from ecom_payment_accounts where business_id = ${businessId} and mode = 'live' and (on_checkout or on_bills)) as "payOn",
        (select count(*)::int from ecom_online_payments where business_id = ${businessId} and status = 'created' and created_at > now() - interval '30 minutes')
          + (select count(*)::int from jobs where business_id = ${businessId} and kind = 'razorpay_refund' and status in ('queued', 'running')) as "payOpen"`);
      return { ...r!, closing: move ? await closingState(bdb.$client, businessId, node ?? "", move.closedXid) : null };
    }, { moving: true });
  } catch (e) {
    console.error("offline check", businessId, e);
    return { business: b, offline: false as const, unreadable: true as const, move };
  }
  const setups = sub ? allowedSetups(sub.setups, sub.overrides) : [];
  const facts: OfflineFacts = {
    pcs: pcs as CheckPc[], chosenId: move?.deviceId ?? chosenId, shops: data.shops, users: data.users ?? [],
    direct: setups.includes("direct") && !!tenant?.deviceHost,
    zatca: { on: data.zatca, waiting: data.zatcaWaiting }, uaeEinvoicing: !!einv && einv.mode !== "off",
    online: { store: (key?.n ?? 0) > 0, whatsapp: (wa?.n ?? 0) > 0, ai: ai?.n ?? 0 },
    payments: { on: data.payOn, open: data.payOpen },
    closing: move && data.closing ? { at: move.closedAt, backupBefore: move.backupBefore, ...data.closing } : null,
    files: data.files, web: { held: data.webHeld, refused: data.webRefused }, offlineDays: sub?.days ?? 365,
  };
  const checked = offlineChecks(facts);
  return { business: b, offline: false as const, unreadable: false as const, move, own, direct: facts.direct, rows: pcRows(facts.pcs, checked.pc, facts.direct), others: facts.pcs.filter((d) => d.id !== move?.deviceId), syncing: syncingPcs(facts.pcs), ...checked };
}

/** Ask the PC to count its records; it does so in its next sync run (at once when it is online and listening). */
export const askOfflineCheck = superAction({
  schema: z.object({ businessId: z.coerce.number().int().positive(), deviceId: z.coerce.number().int().positive() }),
  run: async ({ businessId, deviceId }) => {
    const db = await getControlDb();
    const [d] = await db.update(s.devices).set({ checkWantedAt: new Date() }).where(and(eq(s.devices.id, deviceId), eq(s.devices.businessId, businessId), isNull(s.devices.revokedAt))).returning({ id: s.devices.id });
    if (!d) throw new AppError("PC not found");
    await notifySync(businessId);
    return { asked: true };
  },
});
