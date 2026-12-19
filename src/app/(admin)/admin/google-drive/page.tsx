import { headers } from "next/headers";
import { AdminHeader } from "@/components/admin/ui";
import { GdriveSetup } from "@/components/admin/GdriveSetup";
import { platformSettingsView } from "@/lib/services/platform-settings-admin";

export const metadata = { title: "Google Drive backups" };
export const dynamic = "force-dynamic";

/** Super admin › Google Drive backups (docs/38 §14): our one Google client, the steps to make it, and the shop's steps. */
export default async function GoogleDrivePage() {
  const rows = (await platformSettingsView()).filter((r) => r.group === "gdrive");
  const h = await headers();
  const origin = (process.env.APP_URL ?? "").replace(/\/+$/, "") || `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  return (
    <div>
      <AdminHeader title="Google Drive backups" subtitle="Set up once here. Then every shop connects its own Google Drive with one sign-in." />
      <GdriveSetup rows={rows} site={origin} />
    </div>
  );
}
