"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { Icon } from "@/components/shell/icons";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { WhatsAppSendModal, type SendTo } from "@/components/phone/WhatsAppSend";
import { fillTemplate, SHARE_DEFAULTS } from "@/lib/share-templates";
import { reverseUsedReturn, setSellerIdVerified, usedShareTemplates } from "@/app/(app)/used-devices/actions";
import { usePublicOrigin } from "@/components/phone/CountryContext";

/** "Reverse" on a return in the phone's Returns panel: cancels the credit / debit note (asks for a reason). */
export function ReverseReturnButton({ serialId, returnId, docNo, kind }: { serialId: number; returnId: number; docNo: string | null; kind: "buyer" | "seller" }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  const go = () => start(async () => {
    const r = await reverseUsedReturn({ serialId, returnId, reason: reason || null });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast(`${docNo ?? "Return"} reversed`); setOpen(false); router.refresh();
  });
  return (<>
    <Button type="button" variant="ghost" className="!h-7 !px-2 !text-[12.5px] !text-stop" onClick={() => setOpen(true)}>Reverse</Button>
    {open && (
      <Modal title={`Reverse ${docNo ?? "the return"}`} onClose={() => setOpen(false)} width="w-[440px]">
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); go(); }}>
          <p className="text-[13px] text-ink-soft">{kind === "buyer"
            ? "The device goes back to the buyer as sold on the bill, the money handed back is undone and the bill is as it was. Money put in their wallet is taken back."
            : "The device comes back into stock (not listed), the money the seller gave back is undone and the buy is owed as before."}</p>
          <Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="Entered by mistake" /></Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setOpen(false)}>Keep it</Button><Button type="submit" variant="danger" disabled={pending}>{pending ? "Reversing…" : "Reverse"}</Button></div>
        </form>
      </Modal>
    )}
  </>);
}

/** The seller's "ID verified" tick (kept on their contact, with who and when). */
export function IdVerifiedToggle({ serialId, verified, canEdit }: { serialId: number; verified: boolean; canEdit: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const flip = () => start(async () => {
    const r = await setSellerIdVerified({ serialId, verified: !verified });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    toast(verified ? "ID marked not verified" : "ID verified"); router.refresh();
  });
  if (!canEdit) return null;
  return <Button type="button" variant={verified ? "ghost" : "secondary"} className="!h-7 !px-2 !text-[12.5px]" disabled={pending} onClick={flip}>{verified ? "Undo verified" : "Mark ID verified"}</Button>;
}

/** One "Print" menu: buy slip (seller copy), the bill (buyer copy, when sold), price tag (with how many copies). */
export function PrintMenu({ serialId, saleDocId, canSlip }: { serialId: number; saleDocId: number | null; canSlip: boolean }) {
  const [open, setOpen] = useState(false);
  const [qty, setQty] = useState("1");
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const click = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", click);
    return () => document.removeEventListener("mousedown", click);
  }, [open]);
  const go = (href: string) => { window.open(href, "_blank", "noopener"); setOpen(false); };
  const item = "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13.5px] whitespace-nowrap text-ink hover:bg-brand-soft hover:text-accent-2";
  const n = Math.min(Math.max(Math.floor(Number(qty) || 1), 1), 50);
  return (
    <span ref={ref} className="relative inline-flex">
      <Button type="button" variant="ghost" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}><Icon name="print" className="h-4 w-4" />Print</Button>
      {open && (
        <div role="menu" className="menu menu-right !min-w-56 !rounded-lg">
          {canSlip && <button type="button" role="menuitem" className={item} onClick={() => go(`/used-devices/print/slip/${serialId}`)}><Icon name="doc" className="h-4 w-4 text-ink-soft" />Buy slip (seller copy)</button>}
          {saleDocId && <button type="button" role="menuitem" className={item} onClick={() => go(`/print/doc/sale/${saleDocId}`)}><Icon name="receipt" className="h-4 w-4 text-ink-soft" />Bill (buyer copy)</button>}
          <div className="flex items-center gap-1 px-1">
            <button type="button" role="menuitem" className={`${item} flex-1`} onClick={() => go(`/used-devices/print/tag/${serialId}${n > 1 ? `?qty=${n}` : ""}`)}><Icon name="tag" className="h-4 w-4 text-ink-soft" />Price tag</button>
            <input type="number" min={1} max={50} value={qty} onChange={(e) => setQty(e.target.value)} aria-label="How many price tags" title="How many" className="h-7 w-14 rounded border border-line px-1.5 text-[13px]" />
          </div>
        </div>
      )}
    </span>
  );
}

export type ShareInfo = {
  title: string; imei: string; grade: string | null; battery: number | null; included: string[]; askingPrice: string | null; inStock: boolean; origin?: string;
  /** the seller's copy of the buy slip: only for staff who may see the seller / buy */
  seller: { name: string | null; to: SendTo[]; docNo: string | null; publicId: string; total: string; paid: string } | null;
  /** the buyer's bill, once sold */
  buyer: { name: string | null; to: SendTo[]; docNo: string | null; publicId: string; total: string; paid: string } | null;
  shop: string;
};
type Who = "buyer" | "seller" | "customer";

/**
 * "Send" on WhatsApp / SMS through the shared send dialog (pick mobile / alternate / other number, edit the text):
 * the phone's details and price to anyone (in stock), the bill link to the buyer, the buy slip link to the seller.
 * The texts start from Settings › Share messages.
 */
export function SendMenu({ info, sym }: { info: ShareInfo; sym: string }) {
  const [who, setWho] = useState<Who | null>(null); const origin = usePublicOrigin();
  const [menu, setMenu] = useState(false);
  const [tpl, setTpl] = useState<{ usedBought: string; usedSold: string }>({ usedBought: SHARE_DEFAULTS.usedBought, usedSold: SHARE_DEFAULTS.usedSold });
  useEffect(() => { void usedShareTemplates({}).then((r) => { if (r.ok) setTpl(r.data); }); }, []);
  const link = (id: string) => `${origin}/i/${id}`;
  const choices: Array<{ who: Who; label: string }> = [
    ...(info.buyer ? [{ who: "buyer" as const, label: "To the buyer (bill link)" }] : []),
    ...(info.seller ? [{ who: "seller" as const, label: "To the seller (buy slip link)" }] : []),
    ...(info.inStock && info.askingPrice ? [{ who: "customer" as const, label: "Phone details to a customer" }] : []),
  ];
  if (!choices.length) return null;
  const message = (w: Who): string => {
    const due = (p: { total: string; paid: string }) => Math.max(Number(p.total) - Number(p.paid), 0);
    if (w === "buyer" && info.buyer) return fillTemplate(tpl.usedSold, { customer: info.buyer.name ?? "Customer", docNo: info.buyer.docNo ?? "", device: info.title, imei: info.imei, amount: fmt(info.buyer.total, sym), paid: fmt(info.buyer.paid, sym), due: fmt(due(info.buyer), sym), dueAmount: due(info.buyer), link: link(info.buyer.publicId), shop: info.shop });
    if (w === "seller" && info.seller) return fillTemplate(tpl.usedBought, { customer: info.seller.name ?? "", docNo: info.seller.docNo ?? "", device: info.title, imei: info.imei, amount: fmt(info.seller.total, sym), paid: fmt(info.seller.paid, sym), due: fmt(due(info.seller), sym), dueAmount: due(info.seller), link: link(info.seller.publicId), shop: info.shop });
    return [`*${info.title}*`, info.grade ? `Grade ${info.grade}` : null, info.battery != null ? `Battery ${info.battery}%` : null, info.included.length ? `With ${info.included.join(", ")}` : null, info.askingPrice ? `Price ${fmt(info.askingPrice, sym)}` : null, `— ${info.shop}`].filter(Boolean).join("\n");
  };
  const pick = (w: Who) => { setMenu(false); setWho(w); };
  return (
    <span className="relative inline-flex">
      <Button type="button" variant="ghost" onClick={() => (choices.length === 1 ? pick(choices[0]!.who) : setMenu((m) => !m))}><Icon name="whatsapp" className="h-4 w-4" />Send</Button>
      {menu && (
        <div role="menu" className="menu menu-right !min-w-60 !rounded-lg">
          {choices.map((c) => <button key={c.who} type="button" role="menuitem" onClick={() => pick(c.who)} className="flex w-full items-center rounded-md px-2.5 py-2 text-left text-[13.5px] text-ink hover:bg-brand-soft hover:text-accent-2">{c.label}</button>)}
        </div>
      )}
      {who && (
        <WhatsAppSendModal key={who} title={who === "buyer" ? "Send the bill to the buyer" : who === "seller" ? "Send the buy slip to the seller" : "Send the device's details"}
          to={who === "buyer" ? info.buyer!.to : who === "seller" ? info.seller!.to : []} message={message(who)} onClose={() => setWho(null)} />
      )}
    </span>
  );
}
