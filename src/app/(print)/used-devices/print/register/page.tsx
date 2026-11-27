import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import type { SP } from "@/components/crud/SimpleCrudPage";
import { registerRange } from "@/components/used-devices/range";
import { buyRegister } from "@/lib/services/used-devices";
import { ReceiptAutoPrint } from "@/app/(print)/print/sales/[id]/print";

/** The buy register (KYC) on A4 landscape, for the monthly police record. */
export default async function BuyRegisterPrint({ searchParams }: { searchParams: SP }) {
  const session = await requirePermission("used_devices.kyc_register");
  const { from, to } = registerRange(await searchParams, session.business!.timeZone);
  const rows = (await buyRegister(await getDb(), session, from, to)).filter((r) => r.status !== "cancelled");
  const b = session.business!;
  return (
    <div className="mx-auto bg-white p-6 text-[11px] text-black" style={{ width: "287mm" }}>
      <style>{`@media print { @page { size: A4 landscape; margin: 8mm; } body { background: #fff; } .no-print { display: none } } .reg table { width: 100%; border-collapse: collapse } .reg th, .reg td { border: 1px solid #999; padding: 3px 4px; text-align: left; vertical-align: top } .reg th { background: #eee }`}</style>
      <div className="reg">
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
          <div><div style={{ fontSize: 16, fontWeight: 700 }}>{b.name}</div></div>
          <div style={{ textAlign: "right" }}><div style={{ fontSize: 14, fontWeight: 700 }}>Second-hand devices bought — register</div><div>{fmtDate(from)} to {fmtDate(to)}</div></div>
        </div>
        <table>
          <thead><tr><th>#</th><th>Date</th><th>UD no.</th><th>Seller name</th><th>Address</th><th>Mobile</th><th>ID type</th><th>ID number</th><th>IMEI 1</th><th>IMEI 2</th><th>Phone</th><th>Price</th><th>Sold to / date</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.purchaseId}>
                <td>{i + 1}</td><td>{fmtDate(r.boughtAt)}</td><td>{r.docNo}</td><td>{r.sellerName}</td><td>{r.sellerAddress}</td><td>{r.sellerMobile}</td>
                <td>{r.idProofType}</td><td>{r.idProofNumber}</td><td>{r.imei}</td><td>{r.imei2}</td><td>{[r.brand, r.model].filter(Boolean).join(" ")}</td>
                <td>{fmt(r.price, b.currencySymbol)}</td><td>{r.soldTo ? `${r.soldTo} · ${fmtDate(r.soldAt)}` : ""}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={13}>No devices bought in these dates.</td></tr>}
          </tbody>
        </table>
      </div>
      <ReceiptAutoPrint kind="document" />
    </div>
  );
}
