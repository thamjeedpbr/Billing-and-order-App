import Link from "next/link";
import { AdminHeader, Box } from "@/components/admin/ui";
import { StorageForm } from "@/components/files/StorageForm";
import { STORAGE_PRESETS } from "@/lib/files/presets";
import { platformStorageView } from "@/lib/services/storage-admin";
import { platformBackupView } from "@/lib/services/backup-admin";
import { PlatformBackupForm } from "@/components/files/BackupPanels";

export const dynamic = "force-dynamic";

/** Super admin › Storage (docs/12 §6b): where every business's files go unless it has a store of its own. */
export default async function StoragePage() {
  const [{ view, own }, backup] = await Promise.all([platformStorageView(), platformBackupView()]);
  const label = (k: string | null) => STORAGE_PRESETS.find((p) => p.key === k)?.label ?? "S3-compatible";
  return (
    <div className="flex flex-col gap-3.5">
      <AdminHeader title="Storage" subtitle="Product pictures, attachments, exports, statements and nightly backups. A business can connect a store of its own in Settings › Storage; the rest use this one." />
      <div className="grid gap-3.5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Box title="Default store" pad>
          <StorageForm mode="platform" view={view} defaultLabel="" />
        </Box>
        <div className="flex flex-col gap-3.5">
        <Box title="Daily backups" pad>
          <PlatformBackupForm policy={backup.policy} summary={backup.summary} />
        </Box>
        <Box title={`Businesses with their own store (${own.length})`} pad>
          {own.length === 0 ? <p className="text-[12.5px] text-ink-soft">None — every business uses the default store.</p> : (
            <ul className="flex flex-col gap-1.5 text-[12.5px]">
              {own.map((b) => (
                <li key={b.id} className="flex items-center gap-2">
                  <Link href={`/admin/businesses/${b.id}`} className="font-medium text-accent">{b.name}</Link>
                  <span className="text-ink-soft">{label(b.preset)} · <span className="font-mono">{b.bucket}</span></span>
                  {b.copying && <span className="ml-auto rounded bg-brand-soft px-1.5 text-[11px] font-semibold text-brand">{b.copyStatus === "failed" ? "Copy failed" : "Copying"}</span>}
                </li>
              ))}
            </ul>
          )}
        </Box>
        </div>
      </div>
    </div>
  );
}
