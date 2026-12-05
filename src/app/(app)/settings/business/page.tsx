import { requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { BusinessForm } from "./BusinessForm";
import { SetupCard, type SetupMode } from "@/components/settings/SetupCard";
import { SyncCard, type SyncConflict } from "@/components/settings/SyncCard";
import { getDb, isDirectDesktop } from "@/lib/db/client";
import { isDesktop } from "@/lib/runtime";
import { nodeOf } from "@/lib/sync/node";
import { syncStatus } from "@/lib/sync/client";
import { OfflineHostsCard } from "@/components/settings/OfflineHostsCard";
import { offlineHosts } from "@/lib/offline-hosts";
import { lanUrls } from "@/lib/desktop/lan";
import { runningSetup } from "@/lib/platform/running-setup";

export default async function BusinessSettings() {
  const s = await requirePermission("settings.business");
  const b = s.business!;
  // a PC: its sync node and, once it has synced with the website, the sync status (docs/18 §B3)
  const pc = isDesktop() ? await (async () => {
    const sql = (await getDb()).$client;
    const st = await syncStatus(sql);
    const conflicts = st.conflicts ? await sql<SyncConflict[]>`select id::text, tbl, error, at::text from sync_conflicts where resolved_at is null order by id desc limit 20` : [];
    return { node: await nodeOf(sql), ...st, conflicts };
  })() : null;
  const syncing = !!pc?.last;
  // docs/18 §0: what the business runs follows from its PCs. On the website: the PCs that sync with it (control
  // database). On a PC: setup D works on the business's own database; syncing → B (shared on the Wi-Fi) or C; not
  // syncing → A.
  const setup: SetupMode = isDirectDesktop() ? "direct" : pc
    ? (syncing ? (process.env.HOSTNAME === "0.0.0.0" ? "hub_sync" : "per_pc") : "offline_hub")
    : runningSetup(await (await import("@/lib/services/licensing")).devicesOf(b.id).catch(() => []), false);
  // the shop PC counters fall back to (docs/18 §7d): the business's global id lets a counter check it reached the right PC
  const [uid] = await (await getDb()).$client<{ uid: string }[]>`select uid::text as uid from businesses where id = ${b.id}`;
  const thisPc = (await lanUrls()).map((u) => new URL(u)).map((u) => ({ address: u.hostname, port: Number(u.port) }));
  return (
    <div>
      <PageHeader title="Business profile" />
      <BusinessForm b={b} />
      <SetupCard current={setup} nodeCode={pc?.node && pc.node !== "L" ? pc.node : null} />
      <OfflineHostsCard initial={offlineHosts(b.settings)} business={uid?.uid ?? null} thisPc={thisPc} />
      {pc && syncing && <SyncCard node={pc.node} last={pc.last} downloaded={pc.downloaded} conflicts={pc.conflicts} />}
    </div>
  );
}
