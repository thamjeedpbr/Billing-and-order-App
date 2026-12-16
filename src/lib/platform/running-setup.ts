/**
 * docs/18 §0 "Changing setup": what a company runs, worked out from its registered PCs rather than typed in, and whether
 * a PC has sent the website everything (before cloud sync is taken away). Pure — shared by the super admin page, the
 * Business profile and the setup service.
 */
export type SyncPc = {
  id: number; name: string | null; nodeCode: string | null; revokedAt: Date | null;
  syncAt: Date | null; syncPending: boolean | null; syncReportAt: Date | null; isHub: boolean | null;
  lastSeenAt?: Date | null; counterAt?: Date | null;
};
export type RunningSetup = "cloud" | "offline_hub" | "hub_sync" | "per_pc";

/** It became a counter of the shop PC (docs/40 §5). Heard from again since = someone set it up to work by itself again. */
export const isCounter = (d: Pick<SyncPc, "lastSeenAt" | "syncAt" | "counterAt">): boolean =>
  !!d.counterAt && [d.lastSeenAt, d.syncAt].every((t) => !t || new Date(t) <= new Date(d.counterAt!));

/** A PC that has synced with the website in the last 30 days and isn't blocked: it holds a copy of the business. */
const SYNC_WINDOW = 30 * 86400_000;
export const syncingPcs = <T extends SyncPc>(pcs: T[], now = Date.now()): T[] =>
  pcs.filter((d) => !d.revokedAt && !isCounter(d) && d.syncAt && now - new Date(d.syncAt).getTime() < SYNC_WINDOW);

/**
 * Cloud: no PC syncs (an offline-only business: A). B: the syncing PCs are shop PCs (hubs). C: some syncing PC isn't a
 * hub. A PC on an older app doesn't say whether it is a hub: one such PC alone reads as B, several as C.
 */
export function runningSetup(pcs: SyncPc[], offlineOnly: boolean): RunningSetup {
  if (offlineOnly) return "offline_hub";
  const on = syncingPcs(pcs);
  if (!on.length) return "cloud";
  if (on.some((d) => d.isHub === false)) return "per_pc";
  const unknown = on.filter((d) => d.isHub == null).length;
  return unknown > 1 || (unknown === 1 && on.length > 1 && !on.some((d) => d.isHub)) ? "per_pc" : "hub_sync";
}

/**
 * Has this PC sent everything? "sent" only when its last report says nothing was waiting and came after it last
 * synced (a PC billing offline since then may hold more); "waiting" when it said so; "unknown" when it never said
 * (older app) or its word is old.
 */
export type SendState = "sent" | "waiting" | "unknown";
export function sendState(d: SyncPc): SendState {
  if (d.syncPending === true) return "waiting";
  if (d.syncPending === false && d.syncReportAt && d.syncAt && new Date(d.syncReportAt).getTime() >= new Date(d.syncAt).getTime() - 60_000) return "sent";
  return "unknown";
}
