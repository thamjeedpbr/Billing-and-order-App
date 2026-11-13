import Link from "next/link";
import { Suspense } from "react";
import { requirePermission, can, type Session } from "@/lib/auth/session";
import { Badge, Button, Card, EmptyState, LinkButton, PageHeader, Select, TableSkeleton, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { cleanSerialFilter, findSerial, serialHistory, serialList, type SerialListFilter } from "@/lib/services/serials";
import { serialsPage } from "@/lib/services/serial-actions";
import { inventoryOptions } from "@/lib/services/inventory";
import { displayTimeZone } from "@/lib/format";
import { linker, num, str } from "@/lib/list-params";
import { SerialTable } from "@/components/inventory/SerialTable";
import { SerialActions } from "@/components/inventory/SerialActions";
import { SERIAL_FILTERS, SERIAL_STATUS } from "@/components/inventory/serial-status";

/**
 * Stock › IMEI / serials (docs/mockups/serials-and-shop-types.html §3; docs/25 M0 polish): every unit, filtered by
 * status / shop / product and a partial IMEI search (URL: q · status · loc · product). A search that is one unit's full
 * number opens that unit: status, shop, warranty, history and the hand edits (fix the number, set status).
 */
const STATUS = SERIAL_STATUS;
const EVENT: Record<string, string> = { received: "Received", sold: "Sold", returned: "Returned to supplier", restored: "Back in stock", transferred: "Arrived from another shop", adjusted: "Stock adjustment", void: "Cancelled",
  renamed: "Number corrected", status_changed: "Status set by hand", tagged: "Serial added to stock on hand", returned_damaged: "Returned damaged (not back in stock)", return_cancelled: "Credit note cancelled", cost_added: "Cost added" };
const eventLabel = (e: { event: string; toStatus: string | null }) => (e.event === "transferred" && e.toStatus === "in_transit" ? "Sent to another shop" : EVENT[e.event] ?? e.event);
const HREF: Record<string, string> = { sale: "/sales/", sale_return: "/sales/", purchase: "/purchases/", purchase_return: "/purchases/", stock_transfer: "/inventory/transfers/", stock_adjustment: "/inventory/adjustments/" };

const day = (v: string | null) => (v ? new Date(v).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: displayTimeZone() }) : "—");
const when = (v: string) => new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() });

export default async function SerialsPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("product.serials.view");
  const sp = await searchParams;
  const q = str(sp, "q").trim().slice(0, 40);
  const f = cleanSerialFilter({ q, status: str(sp, "status"), locationId: num(sp, "loc"), productId: num(sp, "product") });
  const link = linker("/inventory/serials", { q, status: f.status ?? "", loc: f.locationId ?? "", product: f.productId ?? "" });
  const [r, opts] = await Promise.all([q ? findSerial(session, q) : null, inventoryOptions(session)]);
  const history = r ? await serialHistory(session, r.id) : [];
  const sym = session.business!.currencySymbol;
  const st = r ? STATUS[r.status] ?? { label: r.status, tone: "neutral" as const } : null;
  return (
    <div>
      <PageHeader title="IMEI / serials" subtitle="Every unit with a serial number: where it is, who bought it, its warranty" />
      <Toolbar>
        <form className="flex flex-wrap items-center gap-1.5">
          <input name="q" defaultValue={q} placeholder="IMEI 1, IMEI 2 or part of it" className="h-[30px] w-72 rounded border border-line bg-white px-2 font-mono text-[13px] focus:border-brand focus:outline-none" data-hotkey="search" autoComplete="off" />
          <Select name="status" defaultValue={f.status ?? ""} className="!h-[30px] !w-auto"><option value="">Any status</option>{SERIAL_FILTERS.map((x) => <option key={x} value={x}>{STATUS[x]?.label ?? x}</option>)}</Select>
          <Select name="loc" defaultValue={f.locationId ?? ""} className="!h-[30px] !w-auto"><option value="">All shops</option>{opts.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select>
          {f.productId && <input type="hidden" name="product" value={f.productId} />}
          <Button type="submit" variant="secondary">Find</Button>
        </form>
        {f.productId && <LinkButton href={link({ product: "" })} variant="ghost" title="Show every product">One product only ✕</LinkButton>}
        {(q || f.status || f.locationId || f.productId) && <LinkButton href="/inventory/serials" variant="ghost">Clear</LinkButton>}
      </Toolbar>
      {r && st && (
        <div className="flex flex-col gap-3">
          <Card className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-mono text-[17px] font-semibold">{r.serialNumber}</h2>
              <Badge tone={st.tone}>{st.label}</Badge>
              <span className="flex-1" />
              {r.saleDocId && <Link href={`/sales/${r.saleDocId}`} className="text-[13px] font-semibold text-accent hover:underline">Open bill {r.saleDocNo ?? ""}</Link>}
              {can(session, "product.print_labels") && <LinkButton variant="ghost" href={`/products/labels?serials=${r.id}`} title="A barcode label of this IMEI / serial">Print IMEI label</LinkButton>}
              <SerialActions serial={{ id: r.id, serialNumber: r.serialNumber, serial2: r.serial2, status: r.status, inShop: r.locationId != null }}
                can={{ rename: can(session, "serial.edit"), status: can(session, "product.serials.manage"), writeOff: can(session, "stock.adjust.create") }} />
            </div>
            <div className="text-[13px] text-ink-soft">
              <Link href={`/products/${r.productId}`} className="font-semibold text-ink hover:underline">{r.productName}{r.variationName !== "DEFAULT" ? ` · ${r.variationName}` : ""}</Link>
              {" · "}{r.sku}{r.serial2 ? <> · IMEI 2 <span className="font-mono">{r.serial2}</span></> : null}
            </div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Fact k={r.status === "sold" ? "Sold to" : "Shop"} v={r.status === "sold" ? [r.customerName, r.customerMobile].filter(Boolean).join(" · ") || "Walk-in" : r.locationName ?? "—"} />
              <Fact k="Warranty until" v={day(r.warrantyUntil)} />
              {r.unitCost != null && <Fact k="Cost" v={`${sym}${Number(r.unitCost).toLocaleString("en-IN")}`} />}
              <Fact k={r.status === "sold" ? "Sold on" : "Received on"} v={day(r.status === "sold" ? r.soldAt : r.receivedAt)} />
            </div>
          </Card>
          <div className="overflow-hidden rounded-[10px] border border-line bg-white">
            <table className="dt">
              <thead><tr><th className="w-40">When</th><th>What happened</th><th className="w-40">Shop</th><th className="w-36">Status</th></tr></thead>
              <tbody>
                {history.map((e) => (
                  <tr key={e.id}>
                    <td className="text-ink-soft">{when(e.at)}</td>
                    <td>
                      {eventLabel(e)}
                      {e.documentId && <> on {HREF[e.docType ?? ""] ? <Link href={`${HREF[e.docType!]}${e.documentId}`} className="font-semibold text-accent hover:underline">{e.docNo ?? `#${e.documentId}`}</Link> : <span>{e.docNo ?? `#${e.documentId}`}</span>}</>}
                      {e.userName ? <span className="text-ink-soft"> · {e.userName}</span> : null}
                      {e.note ? <div className="text-[12px] text-ink-soft">{e.note}</div> : null}
                    </td>
                    <td>{e.locationName ?? "—"}</td>
                    <td>{e.toStatus ? <Badge tone={STATUS[e.toStatus]?.tone ?? "neutral"}>{STATUS[e.toStatus]?.label ?? e.toStatus}</Badge> : null}</td>
                  </tr>
                ))}
                {!history.length && <tr><td colSpan={4} className="text-ink-soft">No history yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <div className={r ? "mt-4" : undefined}>
        {r && <h2 className="mb-2 text-[13px] font-semibold text-ink-soft">All units</h2>}
        <Suspense key={JSON.stringify(f)} fallback={<TableSkeleton cols={7} />}>
          <Grid session={session} f={r ? { ...f, q: "" } : f} />
        </Suspense>
      </div>
    </div>
  );
}

async function Grid({ session, f }: { session: Session; f: SerialListFilter }) {
  const list = await serialList(session, f);
  const filtered = !!(f.q || f.status || f.locationId || f.productId);
  return <SerialTable initial={list} loadMore={serialsPage.bind(null, f)}
    empty={<EmptyState title={filtered ? "Nothing matches" : "No serial numbers yet"} hint={filtered ? "Check the number or clear the filters." : "IMEIs are saved when stock is received with Serial numbers switched on in the product."} />} />;
}

function Fact({ k, v }: { k: string; v: string }) {
  return <div><div className="text-[12px] text-ink-soft">{k}</div><div className="text-[14.5px] font-semibold">{v}</div></div>;
}
