import { requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { BusinessForm } from "./BusinessForm";
import { SetupCard, type SetupMode } from "@/components/settings/SetupCard";
import { SyncCard, type SyncConflict } from "@/components/settings/SyncCard";
import { getDb } from "@/lib/db/client";
import { isDesktop } from "@/lib/runtime";
import { nodeOf } from "@/lib/sync/node";
import { syncStatus } from "@/lib/sync/client";
import { OfflineHostsCard } from "@/components/settings/OfflineHostsCard";
import { offlineHosts } from "@/lib/offline-hosts";
import { lanUrls } from "@/lib/desktop/lan";

export default async function BusinessSettings() {
  const s = await requirePermission("settings.business");
  const b = s.business!;
  const settings = (b.settings ?? {}) as { setup?: SetupMode };
  // a PC: its sync node and, once it has synced with the website, the sync status (docs/18 §B3)
  const pc = isDesktop() ? await (async () => {
    const sql = (await getDb()).$client;
    const st = await syncStatus(sql);
    const conflicts = st.conflicts ? await sql<SyncConflict[]>`select id::text, tbl, error, at::text from sync_conflicts where resolved_at is null order by id desc limit 20` : [];
    return { node: await nodeOf(sql), ...st, conflicts };
  })() : null;
  const syncing = !!pc?.last;
  const setup: SetupMode = settings.setup ?? (pc ? (syncing ? "hub_sync" : "offline_hub") : "cloud");
  // the shop PC counters fall back to (docs/18 §7d): the business's global id lets a counter check it reached the right PC
  const [uid] = await (await getDb()).$client<{ uid: string }[]>`select uid::text as uid from businesses where id = ${b.id}`;
  // the business's own module switches (the session's are already cut down by the plan) and the plan's ceiling
  const [own] = await (await getDb()).$client<{ m: Record<string, boolean> | null; t: string }[]>`select enabled_modules as m, shop_type as t from businesses where id = ${b.id}`;
  const planList = s.sub?.features.modules ?? null;
  const thisPc = (await lanUrls()).map((u) => new URL(u)).map((u) => ({ address: u.hostname, port: Number(u.port) }));
  return (
    <div>
      <PageHeader title="Business profile" />
      <BusinessForm b={{ ...b, enabledModules: own?.m ?? b.enabledModules ?? {}, shopType: own?.t ?? "general" }} planModules={planList} planName={s.sub?.planName ?? null} />
      <SetupCard current={setup} nodeCode={pc?.node && pc.node !== "L" ? pc.node : null} />
      <OfflineHostsCard initial={offlineHosts(b.settings)} business={uid?.uid ?? null} thisPc={thisPc} />
      {pc && syncing && <SyncCard node={pc.node} last={pc.last} downloaded={pc.downloaded} conflicts={pc.conflicts} />}
    </div>
  );
}
