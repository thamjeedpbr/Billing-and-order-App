import { requirePermission } from "@/lib/auth/session";
import { Alert, Card, PageHeader } from "@/components/ui";
import { BusinessBackups } from "@/components/files/BackupPanels";
import { isDesktop } from "@/lib/runtime";
import { businessBackupView } from "@/lib/services/backup-admin";

export const dynamic = "force-dynamic";

/** Settings › Backups (docs/12 §6c): nightly copies of the business's data, how long they're kept, download. Website only. */
export default async function BackupsPage() {
  await requirePermission("settings.backup");
  if (isDesktop()) return <div><PageHeader title="Backups" /><Alert tone="info">This PC backs itself up: use Backups in the desktop app&apos;s menu. Website backups are in Settings › Backups on the website.</Alert></div>;
  const v = await businessBackupView();
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Backups" subtitle="A copy of all this business's data, every day" />
      <Card className="max-w-[860px] p-4"><BusinessBackups policy={v.policy} store={v.store} runs={v.runs} locked={v.locked} destinations={v.destinations} /></Card>
    </div>
  );
}
