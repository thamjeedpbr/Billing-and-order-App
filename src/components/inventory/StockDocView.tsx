import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth/session";
import { getStockDoc } from "@/lib/services/inventory";
import { Badge, Card, LinkButton, RecordHeader } from "@/components/ui";
import { StockDocActions } from "./DocActions";
import { fmt } from "@/components/documents/money";
import { fmtDate, fmtDateTime, qty } from "@/lib/format";

const TONE: Record<string, "neutral" | "green" | "amber" | "red" | "blue"> = { final: "green", received: "green", in_transit: "blue", partially_received: "amber", draft: "neutral", cancelled: "red" };

export async function StockDocView({ id, kind }: { id: number; kind: "adjustment" | "transfer" }) {
  const session = await requirePermission(kind === "adjustment" ? "stock.adjust.view" : "stock.transfer.view");
  const d = await getStockDoc(session, id);
  // the URL says which kind: an adjustment id under /transfers (or opening stock without its key) doesn't open
  if (!d || (kind === "transfer") !== (d.type === "stock_transfer") || (d.type === "opening_stock" && !can(session, "stock.opening.create") && !can(session, "stock.opening.edit"))) notFound();
  const history = can(session, "stock.history");
  const sym = session.business!.currencySymbol; const isTr = d.type === "stock_transfer"; const base = isTr ? "/inventory/transfers" : "/inventory/adjustments";
  const disc = (d.meta.discrepancies as Array<{ lineId: number; sent: string; received: number; reason: string | null }> | undefined) ?? [];
  const title = d.type === "opening_stock" ? `Opening stock ${d.docNo}` : isTr ? `Transfer ${d.docNo}` : `Adjustment ${d.docNo}`;
  return (
    <div>
      <RecordHeader backHref={base} title={title} meta={<>{isTr ? `${d.location?.name} → ${d.toLocation?.name}` : d.location?.name}{d.reason && ` · ${d.reason.name}`} · {fmtDate(d.docDate)}</>}
        pills={<><Badge tone={TONE[d.status] ?? "neutral"}>{d.status.replace("_", " ")}</Badge>{d.reason && <Badge tone={d.reason.category === "normal" ? "amber" : "blue"}>{d.reason.category}</Badge>}</>}
        actions={<>
          {isTr && d.status === "in_transit" && can(session, "stock.transfer.receive") && <LinkButton href={`${base}/${d.id}/receive`} variant="money" hotkey="F2" data-hotkey="new">Receive at {d.toLocation?.name}</LinkButton>}
          {(d.type === "opening_stock" || (d.type === "stock_adjustment" && d.lines.some((r) => Number(r.l.quantity) > 0))) && d.status !== "cancelled" && can(session, "product.print_labels") && <LinkButton variant="ghost" href={`/products/labels?doc=${d.id}`} title="Barcode labels for the stock this brought in">Print labels</LinkButton>}
          <StockDocActions id={d.id} type={d.type} status={d.status} can={{ cancel: can(session, isTr ? "stock.transfer.cancel" : "stock.adjust.cancel"), send: can(session, "stock.transfer.send") }} />
        </>} />
      <div className="grid gap-3 lg:grid-cols-[1fr_320px]">
        <div className="overflow-auto rounded-md border border-line bg-white shadow-[var(--shadow)]">
          <table className="dt">
            <thead><tr><th className="w-8 num">#</th><th>Item</th><th className="num">Qty</th>{isTr && <th className="num">Received</th>}{d.showValue && <><th className="num">Unit cost</th><th className="num">Value</th></>}<th>Batch</th><th>Expiry</th><th>Note</th></tr></thead>
            <tbody>{d.lines.map((r) => { const q = Number(r.l.quantity); return (
              <tr key={r.l.id}>
                <td className="num text-ink-soft">{r.l.lineNo}</td>
                <td>{history ? <Link href={`/inventory/history?variation=${r.l.variationId}&loc=${d.locationId}`} className="font-medium text-brand hover:underline">{r.name}</Link> : <span className="font-medium">{r.name}</span>}{r.variation !== "DEFAULT" && ` - ${r.variation}`}<div className="font-mono text-[11px] text-ink-soft">{r.sku}</div></td>
                <td className={`num font-semibold ${q < 0 ? "text-red-700" : "text-accent"}`}>{q > 0 && !isTr ? "+" : ""}{qty(q)} {r.unit}</td>
                {isTr && <td className={`num ${r.l.quantityReceived != null && Number(r.l.quantityReceived) < q ? "text-accent-2" : ""}`}>{r.l.quantityReceived != null ? Number(r.l.quantityReceived) : "—"}</td>}
                {d.showValue && <><td className="num">{fmt(r.l.unitPriceExc, sym)}</td><td className="num">{fmt(r.l.lineTotal, sym)}</td></>}
                <td className="font-mono text-[12px]">{r.l.lotNumber ?? "—"}</td><td className="tabular-nums">{r.l.expiryDate ? fmtDate(r.l.expiryDate) : "—"}</td><td className="text-ink-soft">{r.l.note ?? ""}</td>
              </tr>); })}</tbody>
          </table>
        </div>
        <div className="flex flex-col gap-3">
          <Card><h2>Summary</h2><dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
            {d.showValue && <><dt className="text-ink-soft">Value</dt><dd className="font-semibold tabular-nums">{fmt(d.grandTotal, sym)}</dd></>}
            {d.meta.amountRecovered != null && Number(d.meta.amountRecovered) > 0 && <><dt className="text-ink-soft">Recovered</dt><dd className="tabular-nums">{fmt(String(d.meta.amountRecovered), sym)}</dd></>}
            {isTr && Number(d.shippingCharges) > 0 && <><dt className="text-ink-soft">Transport</dt><dd className="tabular-nums">{fmt(d.shippingCharges, sym)}</dd></>}
            <dt className="text-ink-soft">Reference</dt><dd>{d.referenceNo ?? "—"}</dd><dt className="text-ink-soft">By</dt><dd>{d.createdByName}</dd><dt className="text-ink-soft">Created</dt><dd>{fmtDateTime(d.createdAt)}</dd>
            {isTr && d.meta.sentAt != null && <><dt className="text-ink-soft">Sent</dt><dd>{fmtDateTime(String(d.meta.sentAt))}</dd></>}
            {isTr && d.meta.receivedAt != null && <><dt className="text-ink-soft">Received</dt><dd>{fmtDateTime(String(d.meta.receivedAt))}</dd></>}
          </dl></Card>
          {disc.length > 0 && <Card><h2>Discrepancies</h2><ul className="text-[12.5px]">{disc.map((x) => { const l = d.lines.find((y) => y.l.id === x.lineId); return <li key={x.lineId} className="py-1"><b>{l?.name}</b>: sent {Number(x.sent)}, received {x.received}{x.reason ? ` — ${x.reason}` : ""}</li>; })}</ul><p className="mt-1 text-[11.5px] text-ink-soft">Short quantities stayed out of stock (loss at source).</p></Card>}
          {d.notes && <Card><h2>Notes</h2><p className="whitespace-pre-wrap text-[13px]">{d.notes}</p></Card>}
        </div>
      </div>
    </div>
  );
}
