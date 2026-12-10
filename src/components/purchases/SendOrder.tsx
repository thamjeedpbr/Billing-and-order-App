"use client";
import { useState } from "react";
import { Button } from "@/components/ui";
import { WhatsAppSendModal } from "@/components/phone/WhatsAppSend";

/** Send the purchase order to the supplier as a WhatsApp / SMS message (no prices; staff can change the words first). */
export function SendOrderButton({ docNo, supplier, shop, mobile, altMobile, items }: { docNo: string | null; supplier: string; shop: string; mobile: string | null; altMobile: string | null; items: Array<{ name: string; qty: string }> }) {
  const [open, setOpen] = useState(false);
  const message = [`Hello ${supplier},`, "", `Please send us these items${docNo ? ` (order ${docNo})` : ""}:`, ...items.map((x, i) => `${i + 1}. ${x.name} — ${x.qty}`), "", "Please confirm the price and the delivery date.", "", shop].join("\n");
  return <>
    <Button type="button" variant="ghost" onClick={() => setOpen(true)}>Send to supplier</Button>
    {open && <WhatsAppSendModal title={`Send order${docNo ? ` ${docNo}` : ""}`} to={[{ label: "Mobile", value: mobile }, { label: "Alternate", value: altMobile }]} message={message} onClose={() => setOpen(false)} />}
  </>;
}
