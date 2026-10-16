import { requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { BusinessForm } from "./BusinessForm";
import { SetupCard, type SetupMode } from "@/components/settings/SetupCard";
import { SyncCard, type SyncConflict } from "@/components/settings/SyncCard";
import { getDb } from "@/lib/db/client";
import { isDesktop } from "@/lib/runtime";
import { nodeOf } from "@/lib/sync/node";
import { syncStatus } from "@/lib/sync/client";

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
  return (
    <div>
      <PageHeader title="Business profile" />
      <BusinessForm b={{ ...b, enabledModules: b.enabledModules ?? {} }} />
      <SetupCard current={setup} nodeCode={pc?.node && pc.node !== "L" ? pc.node : null} />
      {pc && syncing && <SyncCard node={pc.node} last={pc.last} downloaded={pc.downloaded} conflicts={pc.conflicts} />}
    </div>
  );
}
