import { requirePermission } from "@/lib/auth/session";
import { Alert, Card, PageHeader } from "@/components/ui";
import { BusinessBackups } from "@/components/files/BackupPanels";
import { isDesktop } from "@/lib/runtime";
import { businessBackupView } from "@/lib/services/backup-admin";
import { PcBackups } from "./PcBackups";

export const dynamic = "force-dynamic";

/**
 * Settings › Backups. Website (docs/12 §6c): nightly copies of the business's data, how long they're kept, download.
 * Desktop app on its own data (setups A–C, docs/38): this PC's backups, the set times, and the places off this PC.
 */
export default async function BackupsPage() {
  const session = await requirePermission("settings.backup");
  if (isDesktop()) {
    if (process.env.DESKTOP_SETUP === "direct") return <div><PageHeader title="Backups" /><Alert tone="info">This PC works on your business&apos;s own database: its provider keeps the backups.</Alert></div>;
    const { backupView } = await import("@/lib/services/pc-backup");
    const view = await backupView(session.business!.id);
    return (
      <div className="flex flex-col gap-3">
        <PageHeader title="Backups" subtitle="A copy of all this shop's data, every day — on this PC and in the places you choose" />
        <PcBackups view={view} canEdit={!session.sub?.readOnly} />
      </div>
    );
  }
  const v = await businessBackupView();
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Backups" subtitle="A copy of all this business's data, every day" />
      <Card className="max-w-[860px] p-4"><BusinessBackups policy={v.policy} store={v.store} runs={v.runs} locked={v.locked} destinations={v.destinations} drive={v.drive} /></Card>
    </div>
  );
}
