import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { can, type Session } from "@/lib/auth/session";
import { liveTopic, notifyLocation, type LiveChannel } from "@/lib/live";

/**
 * Live repair board / list (docs/25 "Technician board with Realtime"): after a job changes, a data-free "changed" ping
 * goes to the job's location on the `repairs-…` topic (lib/live.ts — Supabase Realtime online, the local SSE stream on
 * the desktop app). Screens then refetch through their own authorised action / page; the ping carries nothing.
 */

/** The repair topics this user's screens listen to: one per location they can see. Empty when no live channel is set up. */
export async function repairChannels(session: Session): Promise<LiveChannel[]> {
  const bid = session.business!.id;
  let ids = session.locationIds;
  if (can(session, "location.access_all")) {
    const db = await getDb();
    ids = (await db.select({ id: s.locations.id }).from(s.locations).where(and(eq(s.locations.businessId, bid), isNull(s.locations.deletedAt)))).map((r) => Number(r.id));
  }
  const out = await Promise.all(ids.slice(0, 40).map((id) => liveTopic(id, "repairs")));
  return out.filter((c) => c.url && c.key);
}

/** Ping the locations of these jobs. Call after the transaction commits; never fails the caller. */
export async function pingRepairJobs(businessId: number | null | undefined, ids: Array<number | null | undefined>) {
  const list = ids.filter((x): x is number => Number.isFinite(x) && Number(x) > 0).map(Number);
  if (!businessId || !list.length) return;
  try {
    const db = await getDb();
    const rows = await db.selectDistinct({ loc: s.repairJobs.locationId }).from(s.repairJobs).where(and(eq(s.repairJobs.businessId, businessId), inArray(s.repairJobs.id, list)));
    for (const r of rows) await notifyLocation(Number(r.loc), "repairs");
  } catch (e) { console.error("repair live ping", e); }
}

/** Jobs that moved: the lists of the branches they left. Their new branch is pinged as usual. */
export async function pingRepairBranches(locationIds: number[]) {
  try { for (const id of locationIds) await notifyLocation(id, "repairs"); } catch (e) { console.error("repair live ping", e); }
}

/** The customer approved on the tracking link (no session): ping that job's location. */
export async function pingRepairToken(token: string) {
  try {
    const db = await getDb();
    const [j] = await db.select({ loc: s.repairJobs.locationId }).from(s.repairJobs).where(eq(s.repairJobs.publicToken, token));
    if (j) await notifyLocation(Number(j.loc), "repairs");
  } catch (e) { console.error("repair live ping", e); }
}
