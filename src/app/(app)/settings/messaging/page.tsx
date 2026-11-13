import { requirePermission } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { whatsappSettingsView } from "@/lib/services/whatsapp";
import { MessagingSettingsForm } from "@/components/settings/MessagingSettingsForm";

/** Settings › Messaging: WhatsApp Cloud API auto-messages for repair jobs and rentals (docs/25). */
export default async function MessagingSettingsPage() {
  const session = await requirePermission("settings.whatsapp_api");
  return (
    <div>
      <PageHeader title="Messaging" subtitle="Send WhatsApp messages to customers automatically — repair jobs and rentals." />
      <MessagingSettingsForm initial={whatsappSettingsView(session.business!.settings)} appUrl={process.env.APP_URL ?? ""} hasKey={!!process.env.DB_CRED_KEY} />
    </div>
  );
}
