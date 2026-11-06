"use client";
import { useState } from "react";
import { Button, Input, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { invoicePdfData } from "@/lib/services/sales";

/** Indian mobile → wa.me number: strip punctuation, drop a leading 0, assume +91 for a bare 10-digit number. */
const waNumber = (m: string) => m.replace(/\D/g, "").replace(/^0+/, "").replace(/^(\d{10})$/, "91$1");

export type ShareInvoiceInfo = { publicId: string; docNo: string | null; customer: string | null; mobile: string | null; total: string | number; due: number };

/**
 * Share an invoice: the public link `/i/[publicId]` (no login) over WhatsApp, the phone's share sheet or the clipboard.
 * The message is editable; nothing is sent by the server — WhatsApp opens with the text for the cashier to send.
 */
export function ShareInvoiceModal({ inv, sym, businessName, onClose }: { inv: ShareInvoiceInfo; sym: string; businessName: string; onClose: () => void }) {
  const url = `${typeof window !== "undefined" ? window.location.origin : ""}/i/${inv.publicId}`;
  const walkIn = !inv.mobile || /^0+$/.test(inv.mobile);
  const [phone, setPhone] = useState(walkIn ? "" : inv.mobile ?? "");
  const [text, setText] = useState(
    `Dear ${inv.customer && !walkIn ? inv.customer : "Customer"}, here is your invoice ${inv.docNo ?? ""} from ${businessName} for ${fmt(inv.total, sym)}${inv.due > 0.005 ? ` — balance due ${fmt(inv.due, sym)}` : ""}.\n${url}\nThank you!`,
  );
  const whatsapp = () => window.open(`https://wa.me/${phone ? waNumber(phone) : ""}?text=${encodeURIComponent(text)}`, "_blank", "noopener");
  const copy = async () => { await navigator.clipboard.writeText(url); toast("Invoice link copied"); };
  const [making, setMaking] = useState(false);
  /** Build the PDF here; phones get the share sheet with the file attached (pick WhatsApp), desktops download it. */
  const sharePdf = async () => {
    setMaking(true);
    try {
      const data = await invoicePdfData(inv.publicId);
      if (!data) { toast("Could not load this invoice", "error"); return; }
      const { invoicePdf } = await import("@/lib/pdf/invoice-pdf");
      const blob = await invoicePdf(data);
      const file = new File([blob], `${(inv.docNo ?? "invoice").replace(/[^\w-]+/g, "-")}.pdf`, { type: "application/pdf" });
      if (navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file], title: `Invoice ${inv.docNo ?? ""}`, text }); } catch { /* closed the sheet */ }
      } else {
        const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = file.name; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
        toast("PDF downloaded — attach it in WhatsApp");
      }
    } catch { toast("Could not create the PDF", "error"); } finally { setMaking(false); }
  };
  const share = async () => {
    if (!navigator.share) return void copy();
    try { await navigator.share({ title: `Invoice ${inv.docNo ?? ""}`, text, url }); } catch { /* closed the sheet */ }
  };
  return (
    <Modal title={`Share invoice ${inv.docNo ?? ""}`} onClose={onClose}>
      <div className="flex flex-col gap-3">
        <label className="text-[12px] font-medium text-ink-soft">WhatsApp number
          <Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="Customer's mobile — or leave empty to pick in WhatsApp" className="mt-1 tabular-nums" />
        </label>
        <label className="text-[12px] font-medium text-ink-soft">Message
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} className="mt-1 text-[13px]" />
        </label>
        <div className="flex items-center gap-2 rounded-md border border-line bg-zebra px-2.5 py-1.5 text-[12px]">
          <span className="min-w-0 flex-1 truncate font-mono text-ink-soft">{url}</span>
          <a href={url} target="_blank" rel="noopener noreferrer" className="shrink-0 font-semibold text-brand hover:underline">Open</a>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Button type="button" onClick={whatsapp} className="!h-10 !bg-[#25d366] !text-white hover:!brightness-95">WhatsApp link</Button>
          <Button type="button" variant="secondary" onClick={() => void sharePdf()} disabled={making} className="!h-10">{making ? "Making PDF…" : "Share PDF"}</Button>
          <Button type="button" variant="secondary" onClick={() => void copy()} className="!h-10">Copy link</Button>
          <Button type="button" variant="secondary" onClick={() => void share()} className="!h-10">Share…</Button>
        </div>
        <p className="text-[11.5px] text-ink-soft">The link shows this invoice, what is paid and due, and a Pay via UPI button — no login needed. Share PDF sends the invoice as a file (on a computer it downloads, to attach in WhatsApp).</p>
      </div>
    </Modal>
  );
}

/** Invoice page button: opens the share modal. */
export function ShareInvoiceButton({ inv, sym, businessName, className }: { inv: ShareInvoiceInfo; sym: string; businessName: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (<>
    <Button variant="secondary" onClick={() => setOpen(true)} className={className}>Share</Button>
    {open && <ShareInvoiceModal inv={inv} sym={sym} businessName={businessName} onClose={() => setOpen(false)} />}
  </>);
}
