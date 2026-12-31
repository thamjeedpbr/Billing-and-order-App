"use client";
import Link from "next/link";
import { Badge, Button } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { useConfirm } from "@/components/ui/useConfirm";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { PhoneText } from "@/components/phone/PhoneText";
import { useRun } from "@/components/store/StoreUI";
import { deleteGuestAction } from "@/app/(app)/qr-menu/actions";
import type { guestsPage } from "@/lib/services/list-actions";

type Row = Awaited<ReturnType<typeof guestsPage>>["rows"][number];

export function GuestsTable({ initial, loadMore, sym, contacts, empty }: { initial: Page<Row>; loadMore: (page: number) => Promise<{ rows: Row[]; total: number }>; sym: string; /** may open the customer */ contacts: boolean; empty: React.ReactNode }) {
  const tz = useTimeZone(), { run, busy } = useRun(), { ask, confirmDialog } = useConfirm();
  const remove = async (g: Row) => {
    if (await ask({ title: `Delete ${g.name ?? "this guest"}?`, message: "Their phone is forgotten and gets no more messages. Their orders and the customer stay.", confirmLabel: "Delete" })) await run(() => deleteGuestAction({ id: g.id }), "Guest deleted");
  };
  const cols: Col<Row>[] = [
    { key: "name", label: "Name", mobile: "title", render: (g) => (g.contactId && contacts ? <Link prefetch={false} href={`/contacts/${g.contactId}`} className="font-medium text-brand hover:underline">{g.name ?? "Guest"}</Link> : g.name ?? <span className="text-ink-soft">No name</span>) },
    { key: "phone", label: "Phone", mobile: "sub", className: "whitespace-nowrap", render: (g) => (g.phone ? <PhoneText value={g.phone} /> : <span className="text-ink-soft">No number</span>) },
    { key: "device", label: "Device", mobile: "sub", className: "whitespace-nowrap text-ink-soft", render: (g) => [g.platform, g.browser].filter(Boolean).join(" · ") || "Unknown" },
    { key: "last", label: "Last order", mobile: "sub", className: "whitespace-nowrap tabular-nums", render: (g) => fmtDateTime(g.lastOrderAt, tz) },
    { key: "orders", label: "Orders", align: "right", mobile: "hide", render: (g) => g.orders },
    { key: "spent", label: "Billed", align: "right", mobile: "value", render: (g) => fmt(g.spent, sym) },
    { key: "messages", label: "Messages", mobile: "badge", render: (g) => <Badge tone={g.messages ? "blue" : "neutral"}>{g.messages ? "Messages on" : "No messages"}</Badge> },
    { key: "offers", label: "Offers", mobile: "hide", render: (g) => (g.offers ? "Agreed" : <span className="text-ink-soft">No</span>) },
    { key: "act", label: "", mobile: "actions", render: (g) => <Button type="button" variant="ghost" disabled={busy} onClick={() => void remove(g)}>Delete</Button> },
  ];
  return <>{confirmDialog}<InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(g) => g.id} empty={empty} /></>;
}
