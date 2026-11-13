"use client";
import { useEffect, useState } from "react";
import { Button, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { invoicePdfData } from "@/lib/services/sales";
import { useBusinessCountry } from "@/components/phone/CountryContext";
import { firstNumber, openWhatsApp, RecipientField } from "@/components/phone/WhatsAppSend";
import { SHARE_DEFAULTS, fillTemplate, type ShareKind, type ShareTemplates } from "@/lib/share-templates";
import { shareTemplatesAction } from "@/app/(app)/settings/share-messages/actions";

/** Templates read once per page load (they change rarely; a reload picks up an edit). */
let cachedTemplates: ShareTemplates | null = null;

/** `kind`: which share-message template to start from (Settings › Share messages); default bill. `date`: bill date, printed if the template asks. */
export type ShareInvoiceInfo = { publicId: string; docNo: string | null; customer: string | null; mobile: string | null; altMobile?: string | null; total: string | number; due: number; kind?: "bill" | "quote"; date?: string | null };

/**
 * Share an invoice: the public link `/i/[publicId]` (no login) over WhatsApp, the phone's share sheet or the clipboard.
 * The message is editable; nothing is sent by the server — WhatsApp opens with the text for the cashier to send.
 */
export function ShareInvoiceModal({ inv, sym, businessName, onClose }: { inv: ShareInvoiceInfo; sym: string; businessName: string; onClose: () => void }) {
  const url = `${typeof window !== "undefined" ? window.location.origin : ""}/i/${inv.publicId}`;
  const country = useBusinessCountry();
  const to = [{ label: "Mobile", value: inv.mobile }, { label: "Alternate", value: inv.altMobile }];
  const walkIn = !firstNumber(to);
  const [phone, setPhone] = useState(() => firstNumber(to));
  // the shop's own words (Settings › Share messages); the default template until they load
  const paid = Math.max(0, Number(inv.total) - inv.due);
  const [kind, setKind] = useState<ShareKind>(inv.kind ?? "bill");
  const [templates, setTemplates] = useState<ShareTemplates>(cachedTemplates ?? SHARE_DEFAULTS);
  const fill = (k: ShareKind, tpls: ShareTemplates) => fillTemplate(tpls[k], {
    customer: inv.customer && !walkIn ? inv.customer : "Customer", docNo: inv.docNo ?? "", amount: fmt(k === "receipt" ? paid : inv.total, sym), paid: fmt(paid, sym),
    due: fmt(inv.due, sym), dueAmount: inv.due, link: url, shop: businessName, date: inv.date ?? "",
  });
  const [text, setText] = useState(() => fill(kind, templates));
  const [edited, setEdited] = useState(false);
  useEffect(() => {
    if (cachedTemplates) return;
    let live = true;
    void shareTemplatesAction({}).then((r) => { if (!live || !r.ok) return; cachedTemplates = r.data; setTemplates(r.data); if (!edited) setText(fill(kind, r.data)); });
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per open; later edits are the cashier's
  }, []);
  const pickKind = (k: ShareKind) => { setKind(k); setText(fill(k, templates)); setEdited(false); };
  const whatsapp = () => openWhatsApp(phone, country, text);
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
        <RecipientField to={to} value={phone} onChange={setPhone} label="WhatsApp number" />
        {inv.kind !== "quote" && paid > 0.005 && (
          <div className="flex gap-1 text-[12px]">{(["bill", "receipt"] as const).map((k) => <button key={k} type="button" onClick={() => pickKind(k)} className={`rounded-md px-2 py-0.5 ${kind === k ? "bg-brand text-white" : "text-ink-soft hover:bg-sel"}`}>{k === "bill" ? "Bill" : "Payment receipt"}</button>)}</div>
        )}
        <label className="text-[12px] font-medium text-ink-soft">Message
          <Textarea value={text} onChange={(e) => { setText(e.target.value); setEdited(true); }} rows={5} className="mt-1 text-[13px]" />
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
