"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { settleContact, ensurePublicToken } from "@/lib/services/ledger";
import type { LedgerRow } from "@/lib/services/ledger";
import { Badge, Button, Field, Input, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { fmt, nowLocal } from "@/components/documents/money";
import { Modal } from "@/components/ui/Modal";
import { fmtDate } from "@/lib/format";

type Opt = { id: number; name: string };
const HREF: Record<string, string> = { sale: "/sales/", sale_return: "/sales/", purchase: "/purchases/", purchase_return: "/purchases/" };
const LABEL: Record<string, string> = { sale: "Invoice", sale_return: "Credit note", purchase: "Bill", purchase_return: "Debit note", payment: "Payment", refund: "Refund" };

export function LedgerTable({ rows, opening, sym, kind }: { rows: LedgerRow[]; opening: string; sym: string; kind: "customer" | "supplier" }) {
  return (
    <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
      <table className="dt">
        <thead><tr><th>Date</th><th>Type</th><th>Reference</th><th>Details</th><th className="num">{kind === "customer" ? "Billed" : "Bill"}</th><th className="num">{kind === "customer" ? "Received" : "Paid"}</th><th className="num">Balance</th></tr></thead>
        <tbody>
          <tr><td colSpan={6} className="font-medium text-ink-soft">Opening balance</td><td className="num font-semibold">{fmt(opening, sym)}</td></tr>
          {rows.map((r, i) => (
            <tr key={i}>
              <td className="tabular-nums">{fmtDate(r.at)}</td>
              <td><Badge tone={r.kind === "payment" ? "green" : r.kind.endsWith("_return") || r.kind === "refund" ? "amber" : "neutral"}>{LABEL[r.kind] ?? r.kind}</Badge></td>
              <td>{r.docId && HREF[r.kind] ? <Link prefetch={false} href={`${HREF[r.kind]}${r.docId}`} className="font-mono text-brand hover:underline">{r.ref}</Link> : <span className="font-mono">{r.ref ?? "—"}</span>}</td>
              <td className="text-ink-soft">{r.method ?? r.note ?? ""}</td>
              <td className="num">{r.debit && fmt(r.debit, sym)}</td><td className="num text-green-700">{r.credit && fmt(r.credit, sym)}</td>
              <td className={`num font-semibold ${Number(r.balance) > 0 ? "text-amber-700" : ""}`}>{fmt(r.balance, sym)}</td>
            </tr>))}
          {rows.length === 0 && <tr><td colSpan={7} className="py-6 text-center text-ink-soft">No transactions in this period.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

export function SettleForm({ contactId, kind, due, methods, accounts, sym, openDocs }: { contactId: number; kind: "customer" | "supplier"; due: number; methods: Opt[]; accounts: Opt[]; sym: string; openDocs: Array<{ id: number; docNo: string | null; docDate: Date; grandTotal: string; paidTotal: string }> }) {
  const [open, setOpen] = useState(false); const [pending, start] = useTransition(); const router = useRouter(); const [now] = useState(nowLocal);
  const [amount, setAmount] = useState(due > 0 ? due.toFixed(2) : "");
  const amt = Number(amount || 0);
  const { preview, left } = openDocs.reduce((acc, d) => { const dueD = Number(d.grandTotal) - Number(d.paidTotal); const a = Math.max(0, Math.min(dueD, acc.left)); acc.preview.push({ ...d, dueD, a }); return { preview: acc.preview, left: acc.left - a }; }, { preview: [] as Array<(typeof openDocs)[number] & { dueD: number; a: number }>, left: amt });
  return (<>
    <Button variant="money" onClick={() => setOpen(true)} hotkey="F8" data-settle-open>{kind === "customer" ? "Receive payment" : "Pay supplier"}</Button>
    {open && <Modal title={kind === "customer" ? "Receive payment" : "Pay supplier"} onClose={() => setOpen(false)}>
    <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); start(async () => { const r = await settleContact({ contactId, direction: kind === "customer" ? "in" : "out", amount: fd.get("amount"), paymentMethodId: fd.get("paymentMethodId"), accountId: fd.get("accountId") || null, paidAt: fd.get("paidAt"), referenceNo: fd.get("referenceNo") || null, note: fd.get("note") || null, allocations: null }); if (r.ok) { toast(`${kind === "customer" ? "Received" : "Paid"} ${fmt(amt, sym)}${Number(r.data.unallocated) > 0 ? ` (${fmt(r.data.unallocated, sym)} kept as advance)` : ""}`); setOpen(false); router.refresh(); } else toast(r.error.message, "error"); }); }}>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Amount" required><Input name="amount" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="text-right text-[15px] font-semibold tabular-nums" autoFocus onFocus={(e) => e.target.select()} /></Field>
        <Field label="Date" required><Input type="datetime-local" name="paidAt" defaultValue={now} /></Field>
        <Field label="Method" required><Select name="paymentMethodId" required>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
        <Field label={kind === "customer" ? "Into account" : "From account"}><Select name="accountId"><option value="">—</option>{accounts.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
        <Field label="Reference"><Input name="referenceNo" /></Field><Field label="Note"><Input name="note" /></Field>
      </div>
      {openDocs.length > 0 && <div className="rounded-md border border-line bg-white p-2 text-[12px]"><div className="mb-1 font-semibold text-ink-soft">Will settle (oldest first)</div>{preview.filter((p) => p.a > 0).map((p) => <div key={p.id} className="flex justify-between"><span className="font-mono">{p.docNo}</span><span className="tabular-nums">{fmt(p.a, sym)} of {fmt(p.dueD, sym)}</span></div>)}{left > 0.005 && <div className="mt-1 text-amber-700">{fmt(left, sym)} stays as advance on account</div>}</div>}
      <div className="flex justify-end gap-1.5"><Button type="button" variant="secondary" onClick={() => setOpen(false)} hotkey="Esc">Cancel</Button><Button type="submit" variant="money" disabled={pending || amt <= 0} hotkey="Enter">{pending ? "Saving…" : "Record"}</Button></div>
    </form>
    </Modal>}
  </>);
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
