import Link from "next/link";
import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { Button, EmptyState, Input, LinkButton, PageHeader, Toolbar } from "@/components/ui";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { registerRange } from "@/components/used-devices/range";
import { buyRegister } from "@/lib/services/used-devices";

/** Police / KYC buy register (modules/used-devices.md §7): phones bought in a date range with the seller's ID; print monthly. */
export default async function BuyRegisterPage({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("used_devices.kyc_register");
  const { from, to } = registerRange(await searchParams, session.business!.timeZone);
  const rows = await buyRegister(await getDb(), session, from, to);
  const sym = session.business!.currencySymbol;
  return (
    <div>
      <PageHeader title="Buy register" subtitle="Phones bought, with the seller's ID — for the police / KYC record"
        actions={<LinkButton href={`/used-devices/print/register?from=${from}&to=${to}`} target="_blank" variant="primary">Print</LinkButton>} />
      <Toolbar>
        <form className="flex flex-wrap items-center gap-2">
          <Input type="date" name="from" defaultValue={from} aria-label="From date" className="!w-40" />
          <span className="text-[13px] text-ink-soft">to</span>
          <Input type="date" name="to" defaultValue={to} aria-label="To date" className="!w-40" />
          <Button type="submit" variant="secondary">Show</Button>
        </form>
        <span className="ml-auto text-[13px] text-ink-soft">{rows.length} device{rows.length === 1 ? "" : "s"}</span>
      </Toolbar>
      {rows.length === 0 ? <EmptyState title="No devices bought in these dates" /> : (
        <div className="overflow-x-auto rounded-[10px] border border-line bg-white">
          <table className="dt">
            <thead><tr><th>Date</th><th>UD no.</th><th>Seller</th><th>ID proof</th><th>IMEI</th><th>Phone</th><th className="text-right">Price</th><th>Sold to</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.purchaseId} className={r.status === "cancelled" ? "text-ink-soft line-through" : undefined}>
                  <td>{fmtDate(r.boughtAt)}</td>
                  <td><Link href={`/purchases/${r.purchaseId}`} className="text-accent hover:underline">{r.docNo ?? `#${r.purchaseId}`}</Link></td>
                  <td>{r.sellerName}<div className="text-[12px] text-ink-soft">{[r.sellerMobile, r.sellerAddress].filter(Boolean).join(" · ")}</div></td>
                  <td>{[r.idProofType, r.idProofNumber].filter(Boolean).join(" · ") || "—"}</td>
                  <td className="font-mono text-[13px]">{r.imei}{r.imei2 ? <div>{r.imei2}</div> : null}</td>
                  <td>{[r.brand, r.model].filter(Boolean).join(" ")}</td>
                  <td className="text-right">{fmt(r.price, sym)}</td>
                  <td>{r.soldTo ? <>{r.soldTo}<div className="text-[12px] text-ink-soft">{r.saleDocNo} · {fmtDate(r.soldAt)}</div></> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
