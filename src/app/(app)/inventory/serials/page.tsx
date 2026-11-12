import Link from "next/link";
import { requirePermission } from "@/lib/auth/session";
import { Badge, Button, Card, EmptyState, PageHeader, SearchBox, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { findSerial, serialHistory } from "@/lib/services/serials";
import { displayTimeZone } from "@/lib/format";

/** "Where is this IMEI?" (docs/mockups/serials-and-shop-types.html §3): F3, scan or type → status, shop, warranty, history. */
const STATUS: Record<string, { label: string; tone: "neutral" | "green" | "amber" | "red" | "blue" }> = {
  in_stock: { label: "In stock", tone: "blue" }, sold: { label: "Sold", tone: "green" }, held: { label: "Kept for a customer", tone: "amber" },
  returned: { label: "Returned to supplier", tone: "neutral" }, in_transit: { label: "In transit", tone: "amber" }, rented: { label: "On rent", tone: "amber" },
  in_repair: { label: "In repair", tone: "amber" }, damaged: { label: "Damaged", tone: "red" }, lost: { label: "Lost", tone: "red" },
  under_maintenance: { label: "Under maintenance", tone: "amber" }, scrapped: { label: "Written off", tone: "neutral" }, void: { label: "Cancelled", tone: "neutral" },
};
const EVENT: Record<string, string> = { received: "Received", sold: "Sold", returned: "Returned to supplier", restored: "Back in stock", transferred: "Arrived from another shop", adjusted: "Stock adjustment", void: "Cancelled" };
const eventLabel = (e: { event: string; toStatus: string | null }) => (e.event === "transferred" && e.toStatus === "in_transit" ? "Sent to another shop" : EVENT[e.event] ?? e.event);
const HREF: Record<string, string> = { sale: "/sales/", sale_return: "/sales/", purchase: "/purchases/", purchase_return: "/purchases/", stock_transfer: "/inventory/transfers/", stock_adjustment: "/inventory/adjustments/" };

const day = (v: string | null) => (v ? new Date(v).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: displayTimeZone() }) : "—");
const when = (v: string) => new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() });

export default async function SerialsPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("product.serials.view");
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const r = q ? await findSerial(session, q) : null;
  const history = r ? await serialHistory(session, r.id) : [];
  const sym = session.business!.currencySymbol;
  const st = r ? STATUS[r.status] ?? { label: r.status, tone: "neutral" as const } : null;
  return (
    <div>
      <PageHeader title="IMEI / serials" subtitle="Scan or type an IMEI to see where the phone is" />
      <Toolbar>
        <form className="flex gap-1.5"><SearchBox defaultValue={q} placeholder="IMEI 1, IMEI 2 or serial no." className="w-80" /><Button type="submit" variant="secondary">Find</Button></form>
      </Toolbar>
      {!q && <EmptyState title="Find a phone by its IMEI" hint="Press F3, scan the box or the phone (*#06#) and press Enter. IMEIs are saved when stock is received with Serial numbers switched on in the product." />}
      {q && !r && <EmptyState title={`No phone with IMEI ${q}`} hint="Check the number, or receive it on a purchase first." />}
      {r && st && (
        <div className="flex flex-col gap-3">
          <Card className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-mono text-[17px] font-semibold">{r.serialNumber}</h2>
              <Badge tone={st.tone}>{st.label}</Badge>
              <span className="flex-1" />
              {r.saleDocId && <Link href={`/sales/${r.saleDocId}`} className="text-[13px] font-semibold text-accent hover:underline">Open bill {r.saleDocNo ?? ""}</Link>}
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
    </div>
  );
}

function Fact({ k, v }: { k: string; v: string }) {
  return <div><div className="text-[12px] text-ink-soft">{k}</div><div className="text-[14.5px] font-semibold">{v}</div></div>;
}
