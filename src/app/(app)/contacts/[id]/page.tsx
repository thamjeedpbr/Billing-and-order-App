import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getContact } from "@/lib/services/contacts";
import { Badge, Card, LinkButton, RecordHeader } from "@/components/ui";

export default async function ContactDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("contact.customer.view_all");
  const c = await getContact(session, Number(id));
  if (!c) notFound();
  const money = (v: string | number | null) => v == null ? "—" : `${session.business!.currencySymbol}${Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`;
  return (
    <div>
      <RecordHeader backHref={c.kind === "supplier" ? "/contacts/suppliers" : "/contacts/customers"} title={c.displayName} code={c.code ?? undefined} meta={<>{c.kind}{c.mobile ? ` · ${c.mobile}` : ""}</>}
        pills={<>{c.isDefault && <Badge tone="blue">walk-in</Badge>}{c.isActive ? <Badge tone="green">active</Badge> : <Badge tone="red">inactive</Badge>}<Badge>{c.gstType}</Badge></>}
        actions={<><LinkButton href={`/contacts/${c.id}/edit`} variant="primary" hotkey="F2" data-hotkey="new">Edit</LinkButton><LinkButton variant="ghost" href="#" aria-disabled title="Phase 3">Statement</LinkButton><LinkButton variant="ghost" href="#" aria-disabled title="Phase 3">Receive payment</LinkButton></>} />
      <div className="grid gap-3 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <h2 className="mb-3 font-bold">Details</h2>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
            <dt className="text-ink-soft">Mobile</dt><dd className="tabular-nums">{c.mobile}{c.alternateNumber ? ` · ${c.alternateNumber}` : ""}</dd>
            <dt className="text-ink-soft">Email</dt><dd>{c.email ?? "—"}</dd>
            <dt className="text-ink-soft">GSTIN</dt><dd className="font-mono">{c.taxNumber ?? "—"} <Badge>{c.gstType}</Badge></dd>
            <dt className="text-ink-soft">Pay terms</dt><dd>{c.payTermNumber ? `${c.payTermNumber} ${c.payTermUnit}` : "—"}</dd>
            <dt className="text-ink-soft">Credit limit</dt><dd>{money(c.creditLimit)}</dd>
            <dt className="text-ink-soft">Opening balance</dt><dd>{money(c.openingBalance)} {Number(c.openingBalance) ? (c.openingBalanceType === "payable" ? "(we owe)" : "(they owe)") : ""}</dd>
            <dt className="text-ink-soft">Status</dt><dd>{c.isActive ? <Badge tone="green">active</Badge> : <Badge tone="red">inactive</Badge>}</dd>
            <dt className="text-ink-soft">Notes</dt><dd>{c.notes ?? "—"}</dd>
          </dl>
          <h2 className="mb-2 mt-5 font-bold">Addresses</h2>
          {c.addresses.length === 0 ? <p className="text-[12px] text-ink-soft">No address saved.</p> : c.addresses.map((a) => (
            <div key={a.id} className="mb-2 rounded-[3px] border border-line-soft bg-zebra p-2 text-[12.5px]"><span className="font-semibold">{a.label}</span> · {[a.line1, a.line2, a.city, a.state, a.zipCode].filter(Boolean).join(", ") || "—"}{a.stateCode ? ` · state ${a.stateCode}` : ""}</div>
          ))}
        </Card>
        <Card>
          <h2 className="mb-3 font-bold">Balance</h2>
          <p className="text-3xl font-bold tabular-nums">{money(c.openingBalance)}</p>
          <p className="text-[12px] text-ink-soft">Ledger, statement sharing and wallet arrive with Sales/Payments (Phase 3).</p>
        </Card>
      </div>
    </div>
  );
}
