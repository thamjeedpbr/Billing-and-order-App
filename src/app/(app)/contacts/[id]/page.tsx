import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth/session";
import { getContact } from "@/lib/services/contacts";
import { contactLedger, openDocsFor } from "@/lib/services/ledger";
import { purchaseFormOptions } from "@/lib/services/purchase-options";
import { getDb } from "@/lib/db/client";
import { Badge, Card, Input, Button, LinkButton, RecordHeader, Segmented, Stat } from "@/components/ui";
import { LedgerTable, SettleForm, ShareStatement } from "@/components/contacts/LedgerPanel";
import { fmt } from "@/components/documents/money";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { linker, str } from "@/lib/list-params";
import { fmtDate } from "@/lib/format";

export default async function ContactDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params; const sp = await searchParams;
  const session = await requirePermission("contact.customer.view_all");
  const c = await getContact(session, Number(id));
  if (!c) notFound();
  const side = (str(sp, "as") || (c.kind === "supplier" ? "supplier" : "customer")) as "customer" | "supplier";
  const from = str(sp, "from"), to = str(sp, "to");
  const db = await getDb();
  const [ledger, o, open] = await Promise.all([can(session, "contact.view_ledger") ? contactLedger(db, c.id, side, { from, to }) : null, purchaseFormOptions(session), openDocsFor(session, c.id, side === "customer" ? "sale" : "purchase")]);
  const sym = o.sym; const closing = ledger ? Number(ledger.closing) : 0;
  const link = linker(`/contacts/${c.id}`, { as: side, from, to }, { as: c.kind === "supplier" ? "supplier" : "customer" });
  const money = (v: string | number | null) => v == null ? "—" : fmt(v, sym);
  return (
    <div>
      <RecordHeader backHref={c.kind === "supplier" ? "/contacts/suppliers" : "/contacts/customers"} title={c.displayName} code={c.code ?? undefined} meta={<>{c.kind}{c.mobile ? ` · ${c.mobile}` : ""}</>}
        pills={<>{c.isDefault && <Badge tone="blue">walk-in</Badge>}{c.isActive ? <Badge tone="green">active</Badge> : <Badge tone="red">inactive</Badge>}<Badge>{c.gstType}</Badge></>}
        actions={<>
          <LinkButton href={`/contacts/${c.id}/edit`} variant="primary" hotkey="F2" data-hotkey="new">Edit</LinkButton>
          {side === "customer" && can(session, "pos.access") && !c.isDefault && <LinkButton href={`/pos?customer=${c.id}`} variant="money">New sale</LinkButton>}
          {side === "supplier" && can(session, "purchase.create") && <LinkButton href={`/purchases/new?supplier=${c.id}`}>New purchase</LinkButton>}
          {can(session, "payment.pay_contact_due") && !c.isDefault && <SettleForm contactId={c.id} kind={side} due={closing} methods={o.methods} accounts={o.accounts} sym={sym} openDocs={open} />}
        </>} />
      {ledger && <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={side === "customer" ? "Balance due from customer" : "Balance we owe"} value={fmt(closing, sym)} tone={closing > 0 ? "amber" : "green"} hint={closing < 0 ? `${fmt(-closing, sym)} advance on account` : undefined} />
        <Stat label="Open documents" value={open.length} hint={open.length ? `oldest ${fmtDate(open[0]!.docDate)}` : "all settled"} />
        <Stat label="Credit limit" value={c.creditLimit ? fmt(c.creditLimit, sym) : "—"} hint={c.creditLimit && closing > 0 ? `${fmt(Number(c.creditLimit) - closing, sym)} left` : undefined} />
        <Stat label="Pay terms" value={c.payTermNumber ? `${c.payTermNumber} ${c.payTermUnit}` : "—"} />
      </div>}
      <div className="grid gap-3 lg:grid-cols-[1fr_320px]">
        <div className="flex flex-col gap-3">
          {ledger ? (<>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[13px] font-semibold uppercase tracking-wider text-ink-soft">Statement</h2>
              {c.kind === "both" && <Segmented value={side} href={(v) => link({ as: v })} options={[{ value: "customer", label: "As customer" }, { value: "supplier", label: "As supplier" }]} />}
              <form className="ml-auto flex gap-1.5"><input type="hidden" name="as" value={side} /><Input type="date" name="from" defaultValue={from} className="!w-36" /><Input type="date" name="to" defaultValue={to} className="!w-36" /><Button type="submit" variant="secondary">Apply</Button>{(from || to) && <LinkButton href={link({ from: "", to: "" })} variant="ghost">All time</LinkButton>}</form>
            </div>
            <LedgerTable rows={ledger.rows} opening={ledger.opening} sym={sym} kind={side} />
          </>) : <Card><p className="text-[12.5px] text-ink-soft">You do not have permission to view the ledger.</p></Card>}
        </div>
        <div className="flex flex-col gap-3">
          {can(session, "contact.share_statement") && !c.isDefault && <Card><h2>Share statement</h2><p className="mb-2 text-[12px] text-ink-soft">A read-only link the {side} can open any time — no login needed. Shows their statement and current balance.</p><ShareStatement contactId={c.id} name={c.displayName} mobile={c.mobile} token={c.publicToken} due={String(closing)} sym={sym} businessName={session.business!.name} /></Card>}
          <Card><h2>Details</h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
              <dt className="text-ink-soft">Mobile</dt><dd className="tabular-nums">{c.mobile}{c.alternateNumber ? ` · ${c.alternateNumber}` : ""}</dd>
              <dt className="text-ink-soft">Email</dt><dd>{c.email ?? "—"}</dd>
              <dt className="text-ink-soft">GSTIN</dt><dd className="font-mono">{c.taxNumber ?? "—"}</dd>
              <dt className="text-ink-soft">Opening</dt><dd>{money(c.openingBalance)} {Number(c.openingBalance) ? (c.openingBalanceType === "payable" ? "(we owe)" : "(they owe)") : ""}</dd>
              <dt className="text-ink-soft">Notes</dt><dd>{c.notes ?? "—"}</dd>
            </dl>
          </Card>
          <Card><h2>Addresses</h2>{c.addresses.length === 0 ? <p className="text-[12px] text-ink-soft">No address saved.</p> : c.addresses.map((a) => <div key={a.id} className="mb-2 rounded-md border border-line-soft bg-zebra p-2 text-[12.5px]"><span className="font-semibold">{a.label}</span> · {[a.line1, a.line2, a.city, a.state, a.zipCode].filter(Boolean).join(", ") || "—"}{a.stateCode && <span className="text-ink-soft"> · state {a.stateCode}</span>}</div>)}</Card>
          <Card><h2>Recent</h2><p className="text-[12px] text-ink-soft"><Link href={`/sales?q=${encodeURIComponent(c.mobile ?? c.displayName)}`} className="text-brand hover:underline">Sales</Link> · <Link href={`/purchases?q=${encodeURIComponent(c.displayName)}`} className="text-brand hover:underline">Purchases</Link></p></Card>
        </div>
      </div>
    </div>
  );
}
