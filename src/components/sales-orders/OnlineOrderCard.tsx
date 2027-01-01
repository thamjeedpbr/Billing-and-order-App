"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Field, Input } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { fmt } from "@/components/documents/money";
import { fmtDateTime } from "@/lib/format";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { PhoneText } from "@/components/phone/PhoneText";
import { blockOrderNumberAction, refundOnlineAction, saveOrderAddressAction } from "@/app/(app)/store/actions";
import { useTimeZone } from "@/components/phone/CountryContext";

/**
 * docs/27 §7b — an order from the shop front, as staff see it (mock-up docs/mockups/guest-checkout.html): signed in
 * or a guest (not verified by a code), the name the guest gave, the address from this order with Save to customer,
 * the pin, and Block this number. Paid online (docs/27 §7d): what Razorpay took, the refunds, and Refund.
 */

export type OnlinePaymentRow = {
  id: number; status: "created" | "paid" | "failed"; amount: string; method: string | null; reference: string | null; at: string; error: string | null; test: boolean;
  refunds: Array<{ paymentId: number; amount: string; status: "pending" | "sent" | "failed"; rzpRefundId?: string; error?: string; at: string; processed?: boolean }>;
  refundable: string;
};

type Online = { guest?: boolean; phone?: string; name?: string; email?: string | null; channel?: string; payment?: string; paymentStatus?: string; test?: boolean };
type Addr = { line1?: string; line2?: string; landmark?: string; city?: string; pincode?: string; lat?: number; lng?: number; phone?: string; contactName?: string } | null;

const PAYMENT: Record<string, string> = { cod: "Cash on delivery", pay_at_pickup: "Pay at pickup", online: "Pay online", later: "Pays later", cash: "Cash at the table" };

export function OnlineOrderCard({ orderId, meta, address, customerName, canBlock, canSaveAddress, payments = [], canRefund = false, sym = "₹" }: {
  orderId: number; meta: Record<string, unknown>; address: Addr; customerName: string | null; canBlock: boolean; canSaveAddress: boolean;
  payments?: OnlinePaymentRow[]; canRefund?: boolean; sym?: string;
}) {
  const tz = useTimeZone();
  const [refund, setRefund] = useState<{ amount: string; reason: string; error: string | null } | null>(null);
  const paid = payments.filter((p) => p.status === "paid");
  const refundable = paid.reduce((a, p) => a + Number(p.refundable), 0);
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const o = (meta.online ?? {}) as Online;
  const qr = o.channel === "qr";
  const paidElsewhere = !payments.length && o.paymentStatus === "paid"; // a shop PC: the payment itself is on the website
  const saved = typeof meta.addressSaved === "number";
  const line = address ? [address.line1, address.line2, address.landmark, [address.city, address.pincode].filter(Boolean).join(" ")].filter(Boolean).join(", ") : "";
  const pin = address?.lat != null && address?.lng != null ? `https://www.google.com/maps?q=${address.lat},${address.lng}` : null;

  const go = async (fn: () => Promise<{ ok: boolean; error?: { message: string } }>, done: string) => {
    setBusy(true);
    const r = await fn();
    setBusy(false);
    if (r.ok) { toast(done); router.refresh(); } else toast(r.error?.message ?? "Something went wrong", "error");
  };
  const block = async () => {
    if (await ask({ title: "Block this number?", message: "The shop front and the QR menu stop taking orders from it. The customer stays as they are. Unblock in Online store › Store settings › Checkout.", confirmLabel: "Block" })) {
      await go(() => blockOrderNumberAction({ orderId }), "Number blocked");
    }
  };

  return (
    <Card className="p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-soft">{qr ? "Ordered from the table" : "Online order"}</span>
        {qr ? null : o.guest ? <Badge tone="amber">Guest · not verified by a code</Badge> : <Badge tone="blue">Signed in with a code</Badge>}
        {o.test && <Badge tone="neutral">Test</Badge>}
        {o.payment === "online" ? (paid.length || paidElsewhere ? <Badge tone="blue">Paid online</Badge> : payments.some((p) => p.status === "failed") ? <Badge tone="red">Payment not done</Badge> : <Badge tone="amber">Payment pending</Badge>)
          : o.payment && <span className="text-[12.5px] text-ink-soft">{PAYMENT[o.payment] ?? o.payment}</span>}
      </div>
      <div className="mt-2 grid gap-x-4 gap-y-1.5 text-[13.5px] sm:grid-cols-[130px_1fr]">
        {o.phone && <><span className="text-ink-soft">Number</span><span><PhoneText value={o.phone} /></span></>}
        {o.guest && o.name && o.name !== customerName && <><span className="text-ink-soft">Name given</span><span>{o.name} <span className="text-[12px] text-ink-soft">{qr && !o.phone ? "(no phone number, so it is on the walk-in customer)" : `(the customer is saved as ${customerName ?? "—"})`}</span></span></>}
        {o.guest && o.email && <><span className="text-ink-soft">Email given</span><span>{o.email}</span></>}
        {address && <>
          <span className="text-ink-soft">Deliver to</span>
          <span>
            {line || "—"}
            {pin && <> · <a href={pin} target="_blank" rel="noreferrer" className="font-medium text-accent">📍 Open the pin</a></>}
            <span className="block text-[12px] text-ink-soft">
              {saved ? "Saved to the customer" : o.guest ? "From this order · not on the customer" : "One of the customer's addresses"}
              {o.guest && !saved && canSaveAddress && <> · <button type="button" disabled={busy} onClick={() => go(() => saveOrderAddressAction({ orderId }), "Address saved to the customer")} className="font-medium text-accent">Save to customer</button></>}
            </span>
          </span>
        </>}
      </div>
      {o.payment === "online" && (
        <div className="mt-2 grid gap-x-4 gap-y-1.5 border-t border-line-soft pt-2 text-[13.5px] sm:grid-cols-[130px_1fr]">
          {paid.map((p) => (
            <PaidRow key={p.id} p={p} sym={sym} tz={tz} />
          ))}
          {!paid.length && !paidElsewhere && <><span className="text-ink-soft">To pay online</span><span>{payments.length ? (payments.some((p) => p.status === "failed") ? `Not paid · ${payments.find((p) => p.status === "failed")?.error ?? "the bank declined it"}` : "Not paid yet") : "Not started"}
            <span className="block text-[12px] text-ink-soft">{qr ? "It rings when the money is in, and is dropped if that takes over 30 minutes. You can also accept it now and take the money at the table." : "The customer can try again from the order link. Confirming it now and collecting on delivery is fine too."}</span></span></>}
        </div>
      )}
      {(canRefund && refundable > 0.004) && (
        <div className="mt-2 flex justify-end"><Button type="button" variant="secondary" disabled={busy} className="!h-8" onClick={() => setRefund({ amount: refundable.toFixed(2), reason: "", error: null })}>Refund…</Button></div>
      )}
      {refund && (
        <Modal title="Refund to the customer" onClose={() => setRefund(null)} width="w-[440px]">
          <form className="flex flex-col gap-3 p-4 text-[13.5px]" onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            const r = await refundOnlineAction({ orderId, amount: refund.amount, reason: refund.reason });
            setBusy(false);
            if (!r.ok) { setRefund({ ...refund, error: r.error.fieldErrors?.amount?.[0] ?? r.error.fieldErrors?.reason?.[0] ?? r.error.message }); return; }
            const failed = (r.data.results as Array<{ error?: string } | undefined>).find((x) => x && "error" in x && x.error);
            toast(failed ? `Razorpay refused the refund: ${failed.error}` : `Refunded ${fmt(r.data.refunded, sym)}`, failed ? "error" : undefined);
            setRefund(null); router.refresh();
          }}>
            <p>Goes back to the same UPI / card / bank through Razorpay: UPI in minutes, cards in 5–7 days.</p>
            <Field label={`Amount (of ${fmt(refundable, sym)})`}><Input type="number" step="0.01" min="0.01" max={refundable.toFixed(2)} value={refund.amount} onChange={(e) => setRefund({ ...refund, amount: e.target.value })} /></Field>
            <Field label="Reason" hint="For the shop's records; the customer doesn't see it"><Input value={refund.reason} onChange={(e) => setRefund({ ...refund, reason: e.target.value })} placeholder="e.g. Out of stock" maxLength={200} autoFocus /></Field>
            {refund.error && <div className="rounded-md bg-stop-soft px-2.5 py-2 text-stop">{refund.error}</div>}
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setRefund(null)}>Back</Button><Button type="submit" disabled={busy || !refund.reason.trim()} className="!bg-stop">{busy ? "Refunding…" : `Refund ${fmt(Number(refund.amount) || 0, sym)}`}</Button></div>
          </form>
        </Modal>
      )}
      {canBlock && o.phone && (
        <div className="mt-2 flex justify-end"><Button type="button" variant="secondary" disabled={busy} onClick={block} className="!h-8 text-stop">Block this number</Button></div>
      )}
      {confirmDialog}
    </Card>
  );
}

const REFUND_STATE = { pending: "asking Razorpay…", sent: "sent to Razorpay", failed: "refused by Razorpay" } as const;

function PaidRow({ p, sym, tz }: { p: OnlinePaymentRow; sym: string; tz: string }) {
  return (
    <>
      <span className="text-ink-soft">Paid online</span>
      <span>
        <b className="font-semibold">{fmt(p.amount, sym)}</b>{p.method && ` · ${p.method.toUpperCase()}`} · {fmtDateTime(p.at, tz)}{p.test && " · test"}
        {p.reference && <span className="block font-mono text-[12px] text-ink-soft">Razorpay {p.reference}</span>}
        {p.refunds.map((r) => (
          <span key={r.paymentId} className={`block text-[12.5px] ${r.status === "failed" ? "text-stop" : "text-ink-soft"}`}>
            Refund {fmt(r.amount, sym)} · {r.processed ? "done" : REFUND_STATE[r.status]}{r.rzpRefundId && ` · ${r.rzpRefundId}`}{r.error && ` · ${r.error}`}
          </span>
        ))}
      </span>
    </>
  );
}
