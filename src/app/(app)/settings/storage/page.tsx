import { requirePermission } from "@/lib/auth/session";
import { Alert, Card, PageHeader } from "@/components/ui";
import { StorageForm } from "@/components/files/StorageForm";
import { isDesktop } from "@/lib/runtime";
import { businessStorageView } from "@/lib/services/storage-admin";

export const dynamic = "force-dynamic";

/** Settings › Storage (docs/12 §6b): keep this business's pictures, attachments and exports in its own bucket. Website only. */
export default async function BusinessStoragePage() {
  await requirePermission("settings.storage");
  if (isDesktop()) return <div><PageHeader title="Storage" /><Alert tone="info">This PC keeps its files in its own data folder. Connect your own store from the website: Settings › Storage.</Alert></div>;
  const view = await businessStorageView();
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
