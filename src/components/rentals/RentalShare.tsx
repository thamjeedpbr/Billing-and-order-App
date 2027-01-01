"use client";
import { useState } from "react";
import { useMessages } from "@/components/messages/MessageTemplates";
import { Button, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { MSG_LABEL, rentalMessage, type RentalMsgData, type RentalMsgKind } from "./messages";
import { WhatsAppSendModal } from "@/components/phone/WhatsAppSend";
import { usePublicOrigin } from "@/components/phone/CountryContext";

/** Share the quote / agreement link and send a WhatsApp click-to-chat message (the right one for the status). */
export function RentalShare({ token, mobile, altMobile, data, status, overdue }: { token: string; mobile: string | null; altMobile?: string | null; data: Omit<RentalMsgData, "link">; status: string; overdue: boolean }) {
  const kinds: RentalMsgKind[] = status === "draft" ? ["quote"] : status === "confirmed" ? ["confirmed", "pickup"] : status === "out" ? (overdue ? ["overdue", "due_today", "due_tomorrow"] : ["due_tomorrow", "due_today", "overdue"]) : status === "closed" || status === "returned" ? ["closed"] : [];
  const [kind, setKind] = useState<RentalMsgKind>(kinds[0] ?? "quote");
  const [send, setSend] = useState(false);
  const origin = usePublicOrigin(), { fill } = useMessages();
  const link = () => `${origin}/r/${token}`;
  if (status === "cancelled") return null;
  return (
    <div className="flex flex-col gap-2">
      {kinds.length > 1 && <Select value={kind} onChange={(e) => setKind(e.target.value as RentalMsgKind)} aria-label="Message">{kinds.map((k) => <option key={k} value={k}>{MSG_LABEL[k]}</option>)}</Select>}
      <div className="flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={() => setSend(true)}>WhatsApp{kinds.length === 1 ? ` — ${MSG_LABEL[kind]}` : ""}</Button>
        <Button variant="secondary" onClick={async () => { await navigator.clipboard.writeText(link()); toast("Link copied"); }}>Copy link</Button>
        <Button variant="ghost" onClick={() => window.open(link(), "_blank", "noopener")}>Open</Button>
      </div>
      {send && <WhatsAppSendModal title={`${MSG_LABEL[kind]} — ${data.customer}`} to={[{ label: "Mobile", value: mobile }, { label: "Alternate", value: altMobile }]} message={rentalMessage(kind, { ...data, link: link() }, fill)} onClose={() => setSend(false)} />}
    </div>
  );
}
