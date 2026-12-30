import { headers } from "next/headers";
import { AdminHeader } from "@/components/admin/ui";
import { GdriveSetup } from "@/components/admin/GdriveSetup";
import { GdriveWebSetup } from "@/components/admin/GdriveWebSetup";
import { gdriveRedirectUri } from "@/lib/files/gdrive-web";
import { platformSettingsView } from "@/lib/services/platform-settings-admin";

export const metadata = { title: "Google Drive backups" };
export const dynamic = "force-dynamic";

/** Super admin › Google Drive backups (docs/38 §14): our one Google client, the steps to make it, and the shop's steps. */
export default async function GoogleDrivePage() {
  const all = await platformSettingsView();
  const rows = all.filter((r) => r.group === "gdrive");
  const h = await headers();
  const origin = (process.env.APP_URL ?? "").replace(/\/+$/, "") || `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  return (
    <div>
      <AdminHeader title="Google Drive backups" subtitle="Set up once here. Then every company or shop connects its own Google Drive with one sign-in." />
      <GdriveWebSetup rows={all.filter((r) => r.group === "gdrive_web")} redirectUri={gdriveRedirectUri(origin)} />
      <h2 className="mb-2 mt-5 text-[15px] font-semibold">Shop PCs (desktop app keeping its own data)</h2>
      <GdriveSetup rows={rows} site={origin} />
    </div>
  );
}
