import { notFound } from "next/navigation";
import { can, ForbiddenError, requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { fmt } from "@/components/documents/money";
import { fmtDate } from "@/lib/format";
import { getDevice } from "@/lib/services/used-devices";
import { deviceTypeOf, gradeLabel, questionsFor, specLine, usedDeviceSettings } from "@/lib/services/used-devices-config";
import { ReceiptAutoPrint } from "@/app/(print)/print/sales/[id]/print";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";

/** Buy slip (modules/used-devices.md §1): seller, ID, IMEI, condition, price, declaration and signature lines — A4, signed by the seller. */
export default async function BuySlip({ params }: { params: Promise<{ serialId: string }> }) {
  const session = await requirePermission("used_devices.view");
  if (!can(session, "used_devices.view_seller") && !can(session, "used_devices.buy")) throw new ForbiddenError("used_devices.view_seller");
  const id = Number((await params).serialId);
  const d = Number.isInteger(id) && id > 0 ? await getDevice(await getDb(), session, id) : null;
  if (!d) notFound();
  const b = session.business!;
  const settings = usedDeviceSettings(b.settings);
  const snap = d.snapshot as Record<string, string | null | undefined>;
  const dt = deviceTypeOf(settings, d.deviceType);
  const problems = questionsFor(settings, dt).filter((q) => d.condition[q.key] === true).map((q) => q.label);
  const row = (k: string, v: string | null | undefined) => <tr><td style={{ width: "34%", color: "#555" }}>{k}</td><td style={{ fontWeight: 600 }}>{v || "—"}</td></tr>;
  return (
    <div className="mx-auto bg-white p-8 text-[13px] text-black" style={{ width: "200mm", minHeight: "270mm" }}>
      <style>{`@media print { @page { size: A4; margin: 10mm; } body { background: #fff; } .no-print { display: none } } .slip table { width: 100%; border-collapse: collapse } .slip td { padding: 4px 6px; border-bottom: 1px solid #ddd; vertical-align: top } h2 { font-weight: 700; margin: 14px 0 4px; font-size: 14px }`}</style>
      <div className="slip">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
          <div><div style={{ fontSize: 20, fontWeight: 700 }}>{b.name}</div></div>
          <div style={{ textAlign: "right" }}><div style={{ fontSize: 16, fontWeight: 700 }}>{dt.key === "phone" ? "USED PHONE BUY SLIP" : "USED DEVICE BUY SLIP"}</div><div>{d.docNo ?? `#${d.purchaseId}`}</div><div>{fmtDate(d.boughtAt)}</div></div>
        </div>
        <h2>Seller</h2>
        <table><tbody>
          {row("Name", snap.sellerName ?? d.seller?.name)}
          {row("Mobile", showPhone(snap.sellerMobile ?? d.seller?.mobile, businessCountry(session.business)))}
          {row("Address", snap.sellerAddress ?? d.seller?.address)}
          {row("ID proof", [snap.idProofType, snap.idProofNumber].filter(Boolean).join(" · "))}
        </tbody></table>
        <h2>{dt.label}</h2>
        <table><tbody>
          {row("Brand / model", [d.brand, d.model, d.storage, d.ram ? `${d.ram} RAM` : null].filter(Boolean).join(" "))}
          {dt.key === "phone" ? row("Colour", d.colour) : row("Specs", specLine(dt, d, d.specs))}
          {row(dt.idLabel, d.imei)}
          {(dt.extraIdLabel || d.imei2) && row(dt.extraIdLabel ?? "Second number", d.imei2)}
          {dt.key === "phone" && row("Battery health", d.batteryHealth != null ? `${d.batteryHealth}%` : null)}
          {row("Data wiped", d.checks.wiped ? "Yes" : null)}
          {row("Came with", d.included.join(", ") || "Nothing")}
          {row("Grade", d.grade ? `${d.grade} · ${gradeLabel(settings.grades, d.grade)}` : null)}
          {row("Problems found", problems.join(", ") || "None")}
          {row("Remarks", d.remarks)}
        </tbody></table>
        <h2>Price</h2>
        <table><tbody>
          {row("Price paid", fmt(d.grandTotal, b.currencySymbol))}
          {row("Paid now", fmt(d.paidTotal, b.currencySymbol))}
          {row("Balance due to seller", fmt(Math.max(0, Number(d.grandTotal) - Number(d.paidTotal)), b.currencySymbol))}
        </tbody></table>
        <h2>Declaration</h2>
        <p style={{ border: "1px solid #999", padding: 8 }}>{(snap.declaration as string | undefined) ?? settings.declarationText}</p>
        <div style={{ display: "flex", justifyContent: "space-between", marginTop: 56 }}>
          <div style={{ borderTop: "1px solid #000", width: "40%", paddingTop: 4, textAlign: "center" }}>Seller&apos;s signature</div>
          <div style={{ borderTop: "1px solid #000", width: "40%", paddingTop: 4, textAlign: "center" }}>For {b.name}</div>
        </div>
      </div>
      <ReceiptAutoPrint kind="document" />
    </div>
  );
}
