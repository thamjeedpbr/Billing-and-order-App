import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { fmt } from "@/components/documents/money";
import { getDevice } from "@/lib/services/used-devices";
import { gradeLabel, usedDeviceSettings } from "@/lib/services/used-devices-config";
import { ReceiptAutoPrint } from "@/app/(print)/print/sales/[id]/print";
import QRCode from "qrcode";
import { code128Svg } from "@/lib/barcode/code128";

/**
 * Price tag / sticker for a used phone (modules/used-devices.md §3): model, storage, grade, asking price and the IMEI as a
 * Code128 barcode to scan on the POS; `?qr=1` adds a QR of the IMEI too; `?qty=N` prints N copies (1–50), one per label.
 */
export default async function PriceTag({ params, searchParams }: { params: Promise<{ serialId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("used_devices.view");
  const id = Number((await params).serialId);
  const d = Number.isInteger(id) && id > 0 ? await getDevice(await getDb(), session, id) : null;
  if (!d) notFound();
  const b = session.business!;
  const settings = usedDeviceSettings(b.settings);
  const q = await searchParams;
  const withQr = q.qr === "1";
  const qty = Math.min(Math.max(Math.floor(Number(q.qty) || 1), 1), 50);
  const keep = (over: Record<string, string | null>) => { const u = new URLSearchParams(); const v = { qr: withQr ? "1" : null, qty: qty > 1 ? String(qty) : null, ...over }; for (const [k, x] of Object.entries(v)) if (x) u.set(k, x); const s = u.toString(); return s ? `?${s}` : "?"; };
  const bars = code128Svg(d.imei, { width: 50, height: 11 });
  const qr = withQr ? await QRCode.toString(d.imei, { type: "svg", margin: 0, errorCorrectionLevel: "M" }) : null;
  return (
    <div className="mx-auto bg-white p-3 font-sans text-black" style={{ width: "58mm" }}>
      <style>{`@media print { @page { size: 58mm auto; margin: 2mm; } body { background: #fff; } .no-print { display: none } .tag-copy + .tag-copy { break-before: page; } } .tag-copy + .tag-copy { margin-top: 6mm; } .tag-qr svg { width: 18mm; height: 18mm; }`}</style>
      {Array.from({ length: qty }, (_, i) => <div key={i} className="tag-copy">
      <div style={{ textAlign: "center", fontSize: 11 }}>{b.name}</div>
      <div style={{ textAlign: "center", fontSize: 15, fontWeight: 700, lineHeight: 1.2 }}>{[d.brand, d.model].filter(Boolean).join(" ") || d.productName}</div>
      <div style={{ textAlign: "center", fontSize: 12 }}>{[d.storage, d.ram ? `${d.ram} RAM` : null, d.colour].filter(Boolean).join(" · ")}</div>
      {d.grade && <div style={{ textAlign: "center", fontSize: 12, marginTop: 2 }}>Grade {d.grade} · {gradeLabel(settings.grades, d.grade)}{d.batteryHealth != null ? ` · Battery ${d.batteryHealth}%` : ""}</div>}
      <div style={{ textAlign: "center", fontSize: 22, fontWeight: 800, margin: "4px 0" }}>{d.askingPrice != null ? fmt(d.askingPrice, b.currencySymbol) : "—"}</div>
      <div style={{ display: "flex", justifyContent: "center" }} dangerouslySetInnerHTML={{ __html: bars }} />
      <div style={{ textAlign: "center", fontFamily: "monospace", fontSize: 12, letterSpacing: 1 }}>{d.imei}</div>
      {qr && <div className="tag-qr" style={{ display: "flex", justifyContent: "center", marginTop: 3 }} dangerouslySetInnerHTML={{ __html: qr }} />}
      {settings.warrantyDays > 0 && <div style={{ textAlign: "center", fontSize: 10, marginTop: 2 }}>{settings.warrantyDays} days checking warranty</div>}
      </div>)}
      <div className="no-print" style={{ textAlign: "center", fontSize: 11, marginTop: 6 }}>
        <a href={keep({ qr: withQr ? null : "1" })} style={{ color: "#1d4ed8", textDecoration: "underline" }}>{withQr ? "Without QR code" : "Add a QR code"}</a>
        {" · "}<a href={keep({ qty: String(Math.min(qty + 1, 50)) })} style={{ color: "#1d4ed8", textDecoration: "underline" }}>{qty} cop{qty === 1 ? "y" : "ies"} — add one</a>
        {qty > 1 && <>{" · "}<a href={keep({ qty: qty - 1 > 1 ? String(qty - 1) : null })} style={{ color: "#1d4ed8", textDecoration: "underline" }}>one less</a></>}
      </div>
      <ReceiptAutoPrint kind="receipt" />
    </div>
  );
}
