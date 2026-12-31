import { Suspense } from "react";
import { can, type Session } from "@/lib/auth/session";
import { linker, PAGE_SIZE, str, type SPRec } from "@/lib/list-params";
import { guestsPage } from "@/lib/services/list-actions";
import { listGuests } from "@/lib/services/push";
import { Alert, EmptyState, PageHeader, SearchBox, Segmented, TableSkeleton, Toolbar } from "@/components/ui";
import { GuestsTable } from "@/components/qr-menu/GuestsTable";
import { qrGate } from "../gate";

export const dynamic = "force-dynamic";

/** docs/41 §8 — phones that ordered from a table's code: who, how much, and whether they get messages. */
export default async function QrGuestsPage({ searchParams }: { searchParams: Promise<SPRec> }) {
  const g = await qrGate("Guests");
  if (!g.ok) return g.block;
  if (!can(g.session, "qr_menu.guests")) return <div className="flex flex-col gap-3"><PageHeader title="Guests" /><Alert tone="info">Your role can&apos;t see guests. An admin can allow it in Settings › Roles (QR menu).</Alert></div>;
  const sp = await searchParams, q = str(sp, "q").slice(0, 60), messages = ["on", "offers"].find((x) => x === str(sp, "messages")) ?? "";
  const href = linker("/qr-menu/guests", { q, messages });
  return (
    <div>
      <PageHeader title="Guests" subtitle="Phones that ordered from the QR menu" />
      <Toolbar>
        <SearchBox defaultValue={q} placeholder="Name or phone" hidden={{ messages: messages || undefined }} />
        <Segmented label="Messages" value={messages} href={(v) => href({ messages: v })} options={[{ value: "", label: "All" }, { value: "on", label: "Messages on" }, { value: "offers", label: "Agreed to offers" }]} />
      </Toolbar>
      <Suspense key={`${q}|${messages}`} fallback={<TableSkeleton cols={8} />}><Grid session={g.session} q={q} messages={messages} /></Suspense>
    </div>
  );
}

async function Grid({ session, q, messages }: { session: Session; q: string; messages: string }) {
  const list = await listGuests(session, { q, messages, page: 1, pageSize: PAGE_SIZE });
  const empty = q || messages ? <EmptyState title="No guests match" /> : <EmptyState title="No guests yet" hint="A guest appears here with their first order from a table's code." />;
  return <GuestsTable initial={list} loadMore={guestsPage.bind(null, { q, messages })} sym={session.business!.currencySymbol} contacts={can(session, "contact.customer.view_all")} empty={empty} />;
}
