import Link from "next/link";
import { AdminHeader, Box, Empty, Pill, Segments, Sub } from "@/components/admin/ui";
import { StorageForm } from "@/components/files/StorageForm";
import { platformStorageView } from "@/lib/services/storage-admin";
import { platformBackupView } from "@/lib/services/backup-admin";
import { storageBackupOverview, type StorageOverviewRow } from "@/lib/services/storage-backup-admin";
import { PlatformBackupForm } from "@/components/files/BackupPanels";
import { PlatformDbBackup } from "@/components/admin/PlatformDbBackup";
import { platformDbBackupView } from "@/lib/services/platform-backup-admin";
import { fmtBytes } from "@/lib/format-bytes";

export const dynamic = "force-dynamic";

type SP = Promise<Record<string, string | string[] | undefined>>;
const FILTERS = [
  { key: "all", label: "All", test: () => true },
  { key: "own", label: "Own store", test: (r: StorageOverviewRow) => r.filesOwn },
  { key: "separate", label: "Separate backups", test: (r: StorageOverviewRow) => r.backups !== "Same as files" },
  { key: "failed", label: "Failed lately", test: (r: StorageOverviewRow) => r.last.primary === "failed" || r.last.secondary === "failed" },
] as const;

const lastPill = (s: string | null, second = false) =>
  s === "ok" ? <Pill tone="blue">{second ? "2nd OK" : "OK"}</Pill> : s === "failed" ? <Pill tone="redsoft">{second ? "2nd failed" : "Failed"}</Pill> : s === "running" ? <Pill tone="soft">Running</Pill> : null;

/**
 * Super admin › Storage (docs/12 §6b, docs/31 §A2): the default store and backup defaults, and every business's files
 * and backups in one table, so a failed copy stands out. A business's own are set on its Storage & backup tab.
 */
export default async function StoragePage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const f = FILTERS.find((x) => x.key === sp.show) ?? FILTERS[0];
  const [{ view }, backup, rows, dbBackup] = await Promise.all([platformStorageView(), platformBackupView(), storageBackupOverview(), platformDbBackupView()]);
  const shown = rows.filter(f.test);
  return (
    <div className="flex flex-col gap-3.5">
      <AdminHeader title="Storage & backups" subtitle="Product pictures, attachments, exports, statements and daily backups. A business's own store and backup destination are set on its Storage & backup tab; the rest use the default store." />
      <div className="grid gap-3.5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Box title="Default store" pad>
          <StorageForm mode="platform" view={view} defaultLabel="" />
        </Box>
        <Box title="Daily backups (defaults)" pad>
          <PlatformBackupForm policy={backup.policy} summary={backup.summary} />
        </Box>
      </div>
      <PlatformDbBackup v={dbBackup} />
      <Box title={<>Every business<span className="ml-auto"><Segments active={f.key} href={(k) => (k === "all" ? "/admin/storage" : `/admin/storage?show=${k}`)}
        items={FILTERS.map((x) => ({ key: x.key, label: x.label, count: rows.filter(x.test).length }))} /></span></>}>
        {shown.length === 0 ? <Empty>No business here.</Empty> : (
          <div className="overflow-x-auto">
            <table className="dt">
              <thead><tr><th>Business</th><th>Files</th><th>Backups go to</th><th>Last day</th><th className="num">Last size</th><th>Kept</th><th>Managed</th></tr></thead>
              <tbody>{shown.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/admin/businesses/${r.id}?tab=storage`} className="font-semibold text-brand hover:underline">{r.name}</Link><Sub>#{r.id}</Sub></td>
                  {r.offline ? <td colSpan={5} className="text-ink-soft">On its PCs — the desktop app backs it up</td> : <>
                    <td className={r.filesOwn ? "" : "text-ink-soft"}>{r.files}{r.copying && <> <Pill tone="soft">Copying</Pill></>}</td>
                    <td className={r.backups === "Same as files" ? "text-ink-soft" : ""}>{r.backups}{r.encrypted && <Sub>🔒 encrypted</Sub>}</td>
                    <td className="whitespace-nowrap">{lastPill(r.last.primary) ?? <span className="text-ink-soft">—</span>} {lastPill(r.last.secondary, true)}</td>
                    <td className="num">{fmtBytes(r.bytes)}</td>
                    <td>{r.keep}</td>
                  </>}
                  <td className={r.locked ? "" : "text-ink-soft"}>{r.offline ? "—" : r.locked ? "By you" : "By the business"}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Box>
    </div>
  );
}
