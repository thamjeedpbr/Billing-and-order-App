import Link from "next/link";
import { can, type Session } from "@/lib/auth/session";
import { Badge, Card } from "@/components/ui";
import { productSerialCounts, productSerialList } from "@/lib/services/serials";
import { inventoryOptions } from "@/lib/services/inventory";
import { fmtDate } from "@/lib/format";
import { SERIAL_STATUS } from "@/components/inventory/serial-status";
import { AddSerialsButton } from "@/components/inventory/AddSerialsButton";

/**
 * Product page › Serials (docs/25 M0 polish; Quikpair product_serials_sheet): how many units are in stock / sold /
 * damaged…, the latest units, a link to the full list (Stock › IMEI / serials, this product) and "Add serials to stock"
 * for units on hand that have none. Only for serial-tracked products, with `product.serials.view`.
 */
export async function ProductSerials({ session, productId, variations }: { session: Session; productId: number; variations: Array<{ id: number; name: string; ownStock: boolean; baseVariationId: number | null }> }) {
  if (!can(session, "product.serials.view")) return null;
  const tz = session.business!.timeZone;
  const [counts, rows, opts] = await Promise.all([productSerialCounts(session, productId), productSerialList(session, productId), inventoryOptions(session)]);
  const shown = rows.slice(0, 15);
  const order = ["in_stock", "sold", "damaged", "lost", "in_transit", "in_repair", "held", "rented", "returned", "scrapped"];
  const stockVars = variations.filter((v) => !v.baseVariationId || v.ownStock).map((v) => ({ id: v.id, name: v.name === "DEFAULT" ? "Main item" : v.name }));
  return (
    <Card className="lg:col-span-2">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="font-bold">Serials / IMEIs</h2>
        {order.filter((k) => counts[k]).map((k) => (
          <Link key={k} href={`/inventory/serials?product=${productId}&status=${k}`}><Badge tone={SERIAL_STATUS[k]?.tone ?? "neutral"}>{SERIAL_STATUS[k]?.label ?? k} {counts[k]}</Badge></Link>
        ))}
        <span className="flex-1" />
        {can(session, "product.serials.manage") && <AddSerialsButton variations={stockVars} locations={opts.locations} defaultLocationId={opts.defaultLocationId} />}
        {can(session, "product.print_labels") && shown.some((r) => r.status === "in_stock") && <Link href={`/products/labels?serials=${shown.filter((r) => r.status === "in_stock").map((r) => r.id).join(",")}`} className="text-[13px] font-semibold text-accent hover:underline" title="One barcode label per unit in stock shown here">Print IMEI labels</Link>}
        <Link href={`/inventory/serials?product=${productId}`} className="text-[13px] font-semibold text-accent hover:underline">All units</Link>
      </div>
      {!shown.length ? <p className="text-[12.5px] text-ink-soft">No serial numbers yet. They are saved when stock is received — or add them for units already on hand.</p> : (
        <table className="dt">
          <thead><tr><th className="py-1">IMEI / serial</th>{stockVars.length > 1 && <th className="py-1">Variant</th>}<th className="py-1">Shop</th><th className="py-1">Status</th><th className="py-1">Warranty to</th></tr></thead>
          <tbody>{shown.map((r) => (
            <tr key={r.id} className="border-t border-line-soft">
              <td className="py-1.5"><Link href={`/inventory/serials?q=${encodeURIComponent(r.serialNumber)}`} className="font-mono text-[13px] hover:underline">{r.serialNumber}</Link>{r.serial2 ? <span className="font-mono text-[12px] text-ink-soft"> / {r.serial2}</span> : null}</td>
              {stockVars.length > 1 && <td>{r.variationName === "DEFAULT" ? "Main item" : r.variationName}</td>}
              <td>{r.locationName ?? "—"}</td>
              <td><Badge tone={SERIAL_STATUS[r.status]?.tone ?? "neutral"}>{SERIAL_STATUS[r.status]?.label ?? r.status}</Badge>{r.status === "sold" && r.customerName ? <span className="ml-1 text-[12px] text-ink-soft">{r.customerName}</span> : null}</td>
              <td className="text-ink-soft">{r.warrantyUntil ? fmtDate(r.warrantyUntil, tz) : "—"}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {rows.length > shown.length && <p className="mt-2 text-[12px] text-ink-soft">Showing {shown.length} of {rows.length}{rows.length >= 500 ? "+" : ""} — <Link href={`/inventory/serials?product=${productId}`} className="text-accent hover:underline">see all</Link></p>}
    </Card>
  );
}
