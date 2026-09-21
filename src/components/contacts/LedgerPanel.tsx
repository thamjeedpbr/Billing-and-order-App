"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { settleContactSplit, ensurePublicToken } from "@/lib/services/ledger";
import { CollectPaymentModal, type PaymentAccountOption, type PaymentMethodOption } from "@/components/payments/CollectPaymentModal";
import type { LedgerRow } from "@/lib/services/ledger";
import { Badge, Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";

const HREF: Record<string, string> = { sale: "/sales/", sale_return: "/sales/", purchase: "/purchases/", purchase_return: "/purchases/" };
const LABEL: Record<string, string> = { sale: "Invoice", sale_return: "Credit note", purchase: "Bill", purchase_return: "Debit note", payment: "Payment", refund: "Refund" };

export function LedgerTable({ rows, opening, sym, kind }: { rows: LedgerRow[]; opening: string; sym: string; kind: "customer" | "supplier" }) {
  return (
    <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
      <table className="dt">
        <thead><tr><th>Date</th><th>Type</th><th>Reference</th><th>Details</th><th className="num">{kind === "customer" ? "Billed" : "Bill"}</th><th className="num">{kind === "customer" ? "Received" : "Paid"}</th><th className="num">Balance</th></tr></thead>
        <tbody>
          {/* newest first; each balance is the balance right after that entry, so the latest one is the closing balance */}
          {rows.length > 0 && <tr><td colSpan={6} className="font-semibold">Closing balance</td><td className={`num font-semibold ${Number(rows.at(-1)!.balance) > 0 ? "text-amber-700" : ""}`}>{fmt(rows.at(-1)!.balance, sym)}</td></tr>}
          {[...rows].reverse().map((r, i) => (
            <tr key={i}>
              <td className="tabular-nums">{fmtDate(r.at)}</td>
              <td><Badge tone={r.kind === "payment" ? "green" : r.kind.endsWith("_return") || r.kind === "refund" ? "amber" : "neutral"}>{LABEL[r.kind] ?? r.kind}</Badge></td>
              <td>{r.docId && HREF[r.kind] ? <Link prefetch={false} href={`${HREF[r.kind]}${r.docId}`} className="font-mono text-brand hover:underline">{r.ref}</Link> : <span className="font-mono">{r.ref ?? "—"}</span>}</td>
              <td className="text-ink-soft">{r.method ?? r.note ?? ""}</td>
              <td className="num">{r.debit && fmt(r.debit, sym)}</td><td className="num text-green-700">{r.credit && fmt(r.credit, sym)}</td>
              <td className={`num font-semibold ${Number(r.balance) > 0 ? "text-amber-700" : ""}`}>{fmt(r.balance, sym)}</td>
            </tr>))}
          {rows.length === 0 && <tr><td colSpan={7} className="py-6 text-center text-ink-soft">No transactions in this period.</td></tr>}
          <tr><td colSpan={6} className="font-medium text-ink-soft">Opening balance</td><td className="num font-semibold">{fmt(opening, sym)}</td></tr>
        </tbody>
      </table>
    </div>
  );
}

export function SettleForm({ contactId, name, kind, due, methods, accounts, sym }: { contactId: number; name: string; kind: "customer" | "supplier"; due: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string }) {
  const [open, setOpen] = useState(false); const router = useRouter();
  return (<>
    <Button variant="money" onClick={() => setOpen(true)} hotkey="F8" data-settle-open>{kind === "customer" ? "Receive payment" : "Pay supplier"}</Button>
    {open && <ContactPaySheet contactId={contactId} name={name} kind={kind} due={due} methods={methods} accounts={accounts} sym={sym} onClose={() => setOpen(false)} onDone={() => { setOpen(false); router.refresh(); }} />}
  </>);
}

/**
 * Receive from a customer / pay a supplier with the payment sheet (cash / UPI / card, split, part payment, date).
 * Allocated oldest-first on the server; anything beyond the open invoices / bills stays as an advance.
 */
export function ContactPaySheet({ contactId, name, kind, due, methods, accounts, sym, onClose, onDone }: { contactId: number; name: string; kind: "customer" | "supplier"; due: number; methods: PaymentMethodOption[]; accounts: PaymentAccountOption[]; sym: string; onClose: () => void; onDone: () => void }) {
  const [pending, start] = useTransition(); const customer = kind === "customer";
  const owed = Math.max(due, 0);
  return (
    <CollectPaymentModal
      title={`${customer ? "Collect payment" : "Pay supplier"} — ${name}`}
      subtitle={owed > 0 ? `Settles the oldest open ${customer ? "invoices" : "bills"} first` : `Nothing due — this will be kept as an advance`}
      total={owed.toFixed(2)} sym={sym} methods={methods} accounts={accounts}
      customer={{ id: contactId, name, due: String(due) }}
      mode={customer ? "collect" : "pay"} dated canCredit={false} allowPartial allowAdvance busy={pending}
      confirmLabel={customer ? "Record payment" : "Pay supplier"}
      onClose={onClose}
      onConfirm={(pays, { paidAt }) => start(async () => {
        const r = await settleContactSplit({ contactId, direction: customer ? "in" : "out", paidAt,
          lines: pays.map((p) => ({ paymentMethodId: p.paymentMethodId, accountId: p.accountId, amount: p.amount, referenceNo: p.referenceNo || null })) });
        if (!r.ok) { toast(r.error.message, "error"); return; }
        toast(`${customer ? `Received ${fmt(r.data.total, sym)} from` : `Paid ${fmt(r.data.total, sym)} to`} ${name}${Number(r.data.unallocated) > 0.005 ? ` (${fmt(r.data.unallocated, sym)} kept as advance)` : ""}`);
        onDone();
      })}
    />
  );
}

export function ShareStatement({ contactId, name, mobile, token, due, sym, businessName }: { contactId: number; name: string; mobile: string | null; token: string | null; due: string; sym: string; businessName: string }) {
  const [pending, start] = useTransition(); const [t, setT] = useState(token); const router = useRouter();
  const url = t ? `${typeof window !== "undefined" ? window.location.origin : ""}/s/${t}` : null;
  const get = (rotate = false) => new Promise<string>((res) => start(async () => { const r = await ensurePublicToken({ contactId, rotate }); if (r.ok) { setT(r.data.token); res(`${window.location.origin}/s/${r.data.token}`); router.refresh(); } else { toast(r.error.message, "error"); res(""); } }));
  const text = (u: string) => encodeURIComponent(`Dear ${name}, your statement from ${businessName}${Number(due) > 0 ? ` — balance due ${sym}${Number(due).toFixed(2)}` : ""}: ${u}`);
  return (
    <div className="flex flex-wrap gap-1.5">
      <Button variant="secondary" disabled={pending} onClick={async () => { const u = url ?? (await get()); if (u) { await navigator.clipboard.writeText(u); toast("Statement link copied"); } }}>Copy statement link</Button>
      <Button variant="secondary" disabled={pending} onClick={async () => { const u = url ?? (await get()); if (u) window.open(`https://wa.me/${(mobile ?? "").replace(/\D/g, "").replace(/^0+/, "").replace(/^(\d{10})$/, "91$1")}?text=${text(u)}`, "_blank"); }}>WhatsApp</Button>
      {t && <Button variant="ghost" disabled={pending} onClick={() => void get(true)} title="Old links stop working">Rotate link</Button>}
    </div>
  );
}
