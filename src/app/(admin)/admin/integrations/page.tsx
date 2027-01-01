import { headers } from "next/headers";
import { AdminHeader } from "@/components/admin/ui";
import { IntegrationsForm } from "@/components/admin/IntegrationsForm";
import { platformSettings } from "@/lib/platform-settings";
import { platformSettingsView } from "@/lib/services/platform-settings-admin";

export const dynamic = "force-dynamic";

/** Super admin › Integrations (docs/27 §7e, mock-up docs/mockups/razorpay-and-permissions.html screen J). */
export default async function IntegrationsPage() {
  const rows = await platformSettingsView(); // Super admin only: it throws for anyone else
  const yt = await platformSettings(["youtube.refresh_token", "youtube.channel_id"]);
  const h = await headers();
  const origin = (process.env.APP_URL ?? "").replace(/\/+$/, "") || `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  return (
    <div className="flex flex-col gap-3.5">
      <AdminHeader title="Integrations" subtitle="Platform-wide connections. A value set here wins; otherwise the server's own setting is used." />
      <IntegrationsForm rows={rows} webhookUrl={`${origin}/api/store/whatsapp/webhook`} youtubeChannel={yt["youtube.refresh_token"] ? yt["youtube.channel_id"] ?? "" : null} />
    </div>
  );
}
