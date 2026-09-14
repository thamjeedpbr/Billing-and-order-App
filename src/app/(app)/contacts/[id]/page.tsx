import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getContact } from "@/lib/services/contacts";
import { Badge, Card, LinkButton, PageHeader } from "@/components/ui";

export default async function ContactDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requirePermission("contact.customer.view_all");
  const c = await getContact(session, Number(id));
  if (!c) notFound();
  const money = (v: string | number | null) => v == null ? "—" : `${session.business!.currencySymbol}${Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`;
  return (
    <div>
      <PageHeader title={c.displayName} subtitle={`${c.code ?? ""} · ${c.kind}`} actions={<><LinkButton href={`/contacts/${c.id}/edit`} variant="primary">Edit</LinkButton><LinkButton href={c.kind === "supplier" ? "/contacts/suppliers" : "/contacts/customers"}>Back</LinkButton></>} />
      <div className="grid gap-5 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <h2 className="mb-3 font-bold">Details</h2>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
            <dt className="text-stone-500">Mobile</dt><dd className="tabular-nums">{c.mobile}{c.alternateNumber ? ` · ${c.alternateNumber}` : ""}</dd>
            <dt className="text-stone-500">Email</dt><dd>{c.email ?? "—"}</dd>
            <dt className="text-stone-500">GSTIN</dt><dd className="font-mono">{c.taxNumber ?? "—"} <Badge>{c.gstType}</Badge></dd>
            <dt className="text-stone-500">Pay terms</dt><dd>{c.payTermNumber ? `${c.payTermNumber} ${c.payTermUnit}` : "—"}</dd>
            <dt className="text-stone-500">Credit limit</dt><dd>{money(c.creditLimit)}</dd>
            <dt className="text-stone-500">Opening balance</dt><dd>{money(c.openingBalance)} {Number(c.openingBalance) ? (c.openingBalanceType === "payable" ? "(we owe)" : "(they owe)") : ""}</dd>
            <dt className="text-stone-500">Status</dt><dd>{c.isActive ? <Badge tone="green">active</Badge> : <Badge tone="red">inactive</Badge>}</dd>
            <dt className="text-stone-500">Notes</dt><dd>{c.notes ?? "—"}</dd>
          </dl>
          <h2 className="mb-2 mt-5 font-bold">Addresses</h2>
          {c.addresses.length === 0 ? <p className="text-sm text-stone-500">No address saved.</p> : c.addresses.map((a) => (
            <div key={a.id} className="mb-2 rounded-lg bg-stone-50 p-3 text-sm"><span className="font-semibold">{a.label}</span> · {[a.line1, a.line2, a.city, a.state, a.zipCode].filter(Boolean).join(", ") || "—"}{a.stateCode ? ` · state ${a.stateCode}` : ""}</div>
          ))}
        </Card>
        <Card>
          <h2 className="mb-3 font-bold">Balance</h2>
          <p className="text-3xl font-bold tabular-nums">{money(c.openingBalance)}</p>
          <p className="text-sm text-stone-500">Ledger, statement sharing and wallet arrive with Sales/Payments (Phase 3).</p>
        </Card>
      </div>
    </div>
  );
}
