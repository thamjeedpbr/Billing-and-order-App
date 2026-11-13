import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { fmt } from "@/components/documents/money";
import { getDevice } from "@/lib/services/used-devices";
import { gradeLabel, usedDeviceSettings } from "@/lib/services/used-devices-config";
import { ReceiptAutoPrint } from "@/app/(print)/print/sales/[id]/print";

/** Price tag / sticker for a used phone (modules/used-devices.md §3): model, storage, grade, asking price and the IMEI to scan on the POS. */
export default async function PriceTag({ params }: { params: Promise<{ serialId: string }> }) {
  const session = await requirePermission("used_devices.view");
  const id = Number((await params).serialId);
  const d = Number.isInteger(id) && id > 0 ? await getDevice(await getDb(), session, id) : null;
  if (!d) notFound();
  const b = session.business!;
  const settings = usedDeviceSettings(b.settings);
  return (
    <div className="mx-auto bg-white p-3 font-sans text-black" style={{ width: "58mm" }}>
      <style>{`@media print { @page { size: 58mm auto; margin: 2mm; } body { background: #fff; } .no-print { display: none } }`}</style>
      <div style={{ textAlign: "center", fontSize: 11 }}>{b.name}</div>
      <div style={{ textAlign: "center", fontSize: 15, fontWeight: 700, lineHeight: 1.2 }}>{[d.brand, d.model].filter(Boolean).join(" ") || d.productName}</div>
      <div style={{ textAlign: "center", fontSize: 12 }}>{[d.storage, d.ram ? `${d.ram} RAM` : null, d.colour].filter(Boolean).join(" · ")}</div>
      {d.grade && <div style={{ textAlign: "center", fontSize: 12, marginTop: 2 }}>Grade {d.grade} · {gradeLabel(settings.grades, d.grade)}{d.batteryHealth != null ? ` · Battery ${d.batteryHealth}%` : ""}</div>}
      <div style={{ textAlign: "center", fontSize: 22, fontWeight: 800, margin: "4px 0" }}>{d.askingPrice != null ? fmt(d.askingPrice, b.currencySymbol) : "—"}</div>
      <div style={{ textAlign: "center", fontFamily: "monospace", fontSize: 12, letterSpacing: 1 }}>{d.imei}</div>
      {settings.warrantyDays > 0 && <div style={{ textAlign: "center", fontSize: 10, marginTop: 2 }}>{settings.warrantyDays} days checking warranty</div>}
      <ReceiptAutoPrint kind="receipt" />
    </div>
  );
}
