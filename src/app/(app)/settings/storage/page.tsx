import { requirePermission } from "@/lib/auth/session";
import { Alert, Card, PageHeader } from "@/components/ui";
import { StorageForm } from "@/components/files/StorageForm";
import { isDesktop } from "@/lib/runtime";
import { fmtDateTime } from "@/lib/format";
import { businessStorageView } from "@/lib/services/storage-admin";
import { businessBackupView } from "@/lib/services/backup-admin";
import { presetLabel } from "@/lib/files/backup-store";

export const dynamic = "force-dynamic";

/** Settings › Storage (docs/12 §6b): keep this business's pictures, attachments and exports in its own bucket. Website only. */
export default async function BusinessStoragePage() {
  await requirePermission("settings.storage");
  if (isDesktop()) return <div><PageHeader title="Storage" /><Alert tone="info">This PC keeps its files in its own data folder. Connect your own store from the website: Settings › Storage.</Alert></div>;
  const view = await businessStorageView();
  if (view.locked) return <Managed files={view.provider === "s3" ? `${presetLabel(view.preset)} · ${view.bucket}` : "Kept and backed up by your provider"} />;
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Storage" subtitle="Where this business's product pictures, attachments and exports are kept" />
      <Card className="max-w-[860px] p-4">
        <StorageForm mode="business" view={view} defaultLabel="kept and backed up by Quikpair, nothing to set up" />
      </Card>
      <p className="max-w-[860px] text-[12px] text-ink-soft">
        With your own store, files go to your bucket under a folder named after this business. Keep the bucket private: the app hands out short-lived links.
        Switching back to Quikpair&apos;s storage copies your files back.
      </p>
    </div>
  );
}

/** docs/31 §A2 — Super admin manages this business's storage: what it is, read only, no keys. */
async function Managed({ files }: { files: string }) {
  const b = await businessBackupView().catch(() => null);
  const last = b?.runs.find((r) => r.status === "ok" && r.target === "primary");
  const keep = b ? `kept ${b.policy.keepDays} days${b.policy.keepMonthly ? ` + ${b.policy.keepMonthly} monthly copies` : ""}` : "";
  return (
    <div className="flex flex-col gap-3">
      <PageHeader title="Storage" subtitle="Where this business's files and backups are kept" />
      <Card className="max-w-[760px] p-4">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-brand-soft text-[18px]" aria-hidden>🔒</span>
          <div className="min-w-0">
            <b className="text-[14.5px]">Managed by your provider</b>
            <p className="mt-0.5 text-[13px] text-ink-soft">Your provider has set up storage and backups for you. Ask them to make a change.</p>
            <dl className="mt-3 grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-[13.5px]">
              <dt className="text-ink-soft">Files</dt><dd>{files}</dd>
              {b && <><dt className="text-ink-soft">Backups</dt><dd>{b.policy.enabled ? `Daily at ${b.policy.runAt}` : "Off"}{b.destinations.length > 1 ? ` to ${b.destinations.length} places` : ""}{b.destinations.some((d) => d.encrypted) ? ", encrypted" : ""} · {keep}</dd>
                <dt className="text-ink-soft">Last backup</dt><dd>{last ? <>{fmtDateTime(last.at)} <span className="text-accent">✓</span></> : "None yet"}</dd></>}
            </dl>
          </div>
        </div>
      </Card>
    </div>
  );
}
