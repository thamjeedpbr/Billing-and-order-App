import { requirePermission } from "@/lib/auth/session";
import { LinkButton, PageHeader } from "@/components/ui";
import { editedMessages, messagesFor } from "@/lib/message-templates";
import { MessageTemplatesForm } from "@/components/settings/MessageTemplatesForm";

/** Settings › Message templates: the words WhatsApp opens with, for every message staff send (docs/modules/settings.md). */
export default async function MessageTemplatesPage() {
  const session = await requirePermission("settings.messages");
  const b = session.business!;
  return (
    <div>
      <PageHeader title="Message templates" subtitle="The words WhatsApp opens with. Staff can still change a message before sending it."
        actions={<LinkButton href="/settings" variant="secondary" hotkey="Esc" data-hotkey="cancel">Back</LinkButton>} />
      <MessageTemplatesForm keys={messagesFor(b.enabledModules)} initial={editedMessages(b.settings)} shop={b.name} sym={b.currencySymbol} />
    </div>
  );
}
