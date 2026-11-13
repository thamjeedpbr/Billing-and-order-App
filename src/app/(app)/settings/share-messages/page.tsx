import { requirePermission } from "@/lib/auth/session";
import { LinkButton, PageHeader } from "@/components/ui";
import { shareTemplatesOf } from "@/lib/share-templates";
import { ShareTemplatesForm } from "@/components/settings/ShareTemplatesForm";

/** Settings › Share messages: the WhatsApp text of a bill / quotation / payment receipt share, with placeholders. */
export default async function ShareMessagesPage() {
  const session = await requirePermission("settings.messages");
  return (
    <div>
      <PageHeader title="Share messages" subtitle="What WhatsApp opens with when staff share a bill, a quotation or a payment receipt. Staff can still edit it before sending."
        actions={<LinkButton href="/settings" variant="secondary" hotkey="Esc" data-hotkey="cancel">Back</LinkButton>} />
      <ShareTemplatesForm initial={shareTemplatesOf(session.business!.settings)} shop={session.business!.name} sym={session.business!.currencySymbol} />
    </div>
  );
}
