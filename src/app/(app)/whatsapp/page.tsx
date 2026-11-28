import { can, requirePermission } from "@/lib/auth/session";
import { chatSide, connectionOf, inboxCounts, INBOX_FILTERS, listChats, readChat, type InboxFilter } from "@/lib/services/whatsapp-inbox";
import { liveTopic } from "@/lib/live";
import { Inbox } from "@/components/whatsapp/Inbox";
import type { SP } from "@/components/crud/SimpleCrudPage";

export const dynamic = "force-dynamic";

/** docs/31 §B4 — the WhatsApp inbox: chats · the open chat · the customer beside it (mock-up docs/mockups/whatsapp-inbox.html 1–2). */
export default async function WhatsappPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("whatsapp.inbox.view");
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const filter = (INBOX_FILTERS as readonly string[]).includes(one(sp.f)) ? (one(sp.f) as InboxFilter) : "all";
  const q = one(sp.q).slice(0, 80);
  const sel = Number(one(sp.c)) || null;
  const [list, counts, conn, topic, chat] = await Promise.all([
    listChats(session, { filter, q }),
    inboxCounts(session),
    connectionOf(session.business!.id),
    liveTopic(0, "whatsapp"),
    sel ? readChat(session, sel).catch(() => null) : Promise.resolve(null),
  ]);
  const side = chat ? await chatSide(session, chat.conversation.id) : null;
  return (
    <Inbox
      initial={{ filter, q, rows: list.rows, next: list.next, counts }}
      chat={chat} side={side} topic={topic}
      connection={conn}
      me={session.user.id}
      sym={session.business!.currencySymbol ?? "₹"}
      can={{ reply: can(session, "whatsapp.reply"), template: can(session, "whatsapp.send_template"), assign: can(session, "whatsapp.assign"),
        addCustomer: can(session, "contact.customer.create"), openContact: can(session, "contact.customer.view_all") || can(session, "contact.supplier.view_all") }}
    />
  );
}
