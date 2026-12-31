"use client";
import { useState } from "react";
import { useMessages } from "@/components/messages/MessageTemplates";
import { Button } from "@/components/ui";
import { WhatsAppSendModal } from "@/components/phone/WhatsAppSend";

/** Send the purchase order to the supplier as a WhatsApp / SMS message (no prices; staff can change the words first). */
export function SendOrderButton({ docNo, supplier, shop, mobile, altMobile, items }: { docNo: string | null; supplier: string; shop: string; mobile: string | null; altMobile: string | null; items: Array<{ name: string; qty: string }> }) {
  const [open, setOpen] = useState(false), { fill } = useMessages();
  const message = fill("purchase.order", { supplier, shop, order_line: docNo ? ` (order ${docNo})` : "", items: items.map((x, i) => `${i + 1}. ${x.name} — ${x.qty}`).join("\n") });
  return <>
    <Button type="button" variant="ghost" onClick={() => setOpen(true)}>Send to supplier</Button>
    {open && <WhatsAppSendModal title={`Send order${docNo ? ` ${docNo}` : ""}`} to={[{ label: "Mobile", value: mobile }, { label: "Alternate", value: altMobile }]} message={message} onClose={() => setOpen(false)} />}
  </>;
}
