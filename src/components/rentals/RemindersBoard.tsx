"use client";
import Link from "next/link";
import { useMessages } from "@/components/messages/MessageTemplates";
import { useState } from "react";
import { Card } from "@/components/ui";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone, usePublicOrigin } from "@/components/phone/CountryContext";
import { rentalMessage, type RentalMsgKind } from "./messages";
import { WhatsAppSendModal } from "@/components/phone/WhatsAppSend";
import type { ReminderRow } from "@/lib/services/rental-reports";
import { PhoneText } from "@/components/phone/PhoneText";

/** Reminder lists with a WhatsApp button per rental; a sent one is ticked (in this browser only, for the session). */
export function RemindersBoard({ groups, shop, sym, timeZone }: { groups: Array<{ kind: RentalMsgKind; title: string; rows: ReminderRow[] }>; shop: string; sym: string; timeZone: string }) {
  const tz = useTimeZone(); const origin = usePublicOrigin(), { fill } = useMessages();
  const [sent, setSent] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<{ key: string; kind: RentalMsgKind; title: string; r: ReminderRow } | null>(null);
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {groups.map((g) => (
        <Card key={g.title}><h2>{g.title} <span className="text-ink-soft">({g.rows.length})</span></h2>
          {!g.rows.length ? <p className="text-[13px] text-ink-soft">Nobody.</p> : <ul className="divide-y divide-line-soft text-[13px]">{g.rows.map((r) => {
            const key = `${g.kind}:${r.id}`;
            const send = () => setOpen({ key, kind: g.kind, title: g.title, r });
            return (
              <li key={r.id} className="flex items-center gap-2 py-1.5">
                <span className="flex-1"><Link href={`/rentals/${r.id}`} className="font-medium text-brand hover:underline">{r.rentNo}</Link> · {r.customer}<span className="block text-[11.5px] text-ink-soft"><PhoneText value={r.mobile} fallback="no mobile" /> · {fmtDateTime(r.at, tz)} · {r.items} item{r.items === 1 ? "" : "s"}
                  {g.kind === "pickup" && r.deliveryAt && <> · we deliver {fmtDateTime(r.deliveryAt, tz)}</>}{g.kind !== "pickup" && r.pickupAt && <> · we pick up {fmtDateTime(r.pickupAt, tz)}</>}</span></span>
                <button type="button" onClick={send} className={`rounded-md border px-2.5 py-1 text-[12.5px] font-semibold ${sent.has(key) ? "border-line text-ink-soft" : "border-brand text-brand hover:bg-brand/5"} disabled:opacity-40`}>{sent.has(key) ? "Sent ✓" : "WhatsApp"}</button>
              </li>
            );
          })}</ul>}
        </Card>
      ))}
      {open && <WhatsAppSendModal title={`${open.title} — ${open.r.customer}`} to={[{ label: "Mobile", value: open.r.mobile }, { label: "Alternate", value: open.r.altMobile }]}
        message={rentalMessage(open.kind, { rentNo: open.r.rentNo, customer: open.r.customer, shop, startAt: open.r.at, endAt: open.r.at, total: fmt(open.r.total, sym), link: `${origin}/r/${open.r.token}`, timeZone }, fill)}
        onSent={() => setSent((x) => new Set(x).add(open.key))} onClose={() => setOpen(null)} />}
    </div>
  );
}
