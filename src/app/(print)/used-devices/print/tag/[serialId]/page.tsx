import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/auth/session";
import { fmt } from "@/components/documents/money";
import { gradeLabel, type UsedDeviceSettings } from "@/lib/services/used-devices-config";
import type { Device } from "@/lib/services/used-devices";
import { usedTagLabels } from "@/lib/services/label-uses";
import { labelPrinterOption, labelPrinters } from "@/lib/services/labels";
import { LabelSheet } from "@/components/products/LabelSheet";
import { UseLabelTools } from "@/components/print/UseLabelTools";
import { ReceiptAutoPrint } from "@/app/(print)/print/sales/[id]/print";
import QRCode from "qrcode";
import { code128Svg } from "@/lib/barcode/code128";

/**
 * Price tag / sticker for a used phone (modules/used-devices.md §3; products.md §Labels › Other labels). It prints on
 * the shop's label template chosen in Settings › Labels (model, storage / colour, grade, asking price, the IMEI as a
 * Code 128 barcode to scan on the POS, UD no.), and can go straight to a TSPL / ZPL label printer. A shop with no
 * templates (or "Built-in layout") gets the fixed 58 mm tag, where `?qr=1` adds a QR of the IMEI. `?qty=N` prints N
 * copies (1–50); `?t=<template id>` or `?t=builtin` picks the layout for this print.
 */
export default async function PriceTag({ params, searchParams }: { params: Promise<{ serialId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requirePermission("used_devices.view");
  const id = Number((await params).serialId);
  const q = await searchParams;
  const t = typeof q.t === "string" ? q.t.slice(0, 20) : null;
  const r = await usedTagLabels(session, id, Number(q.qty) || 1, t);
  if (!r) notFound();
  const b = session.business!;
  const { device: d, settings, qty } = r.data;
  const keep = { qty: qty > 1 ? String(qty) : null, t, qr: q.qr === "1" ? "1" : null };
  if (!r.template) return <BuiltinTag d={d} settings={settings} qty={qty} withQr={q.qr === "1"} shop={b.name} sym={b.currencySymbol} keep={keep} templates={r.templates.map((x) => ({ id: x.id, name: x.name }))} />;
  const printers = (await labelPrinters(session)).map(labelPrinterOption);
  return (<>
    <LabelSheet items={r.items} t={r.template} ctx={{ shop: b.name, sym: b.currencySymbol }} />
    <UseLabelTools use="usedTag" id={d.serialId} qty={qty} one={false} t={t} templates={r.templates.map((x) => ({ id: x.id, name: x.name, media: x.media }))} current={r.template.id}
      keep={keep} printers={printers} els={r.items.flatMap((i) => i.els)} warnings={r.warnings} copies autoPrint={!(r.template.media === "roll" && printers.length > 0)} />
  </>);
}

/** The fixed 58 mm tag from before label templates. */
async function BuiltinTag({ d, settings, qty, withQr, shop, sym, keep, templates }: {
  d: Device; settings: UsedDeviceSettings; qty: number; withQr: boolean; shop: string; sym: string; keep: Record<string, string | null>; templates: Array<{ id: number; name: string }>;
}) {
  const link = (over: Record<string, string | null>) => { const u = new URLSearchParams(); for (const [k, x] of Object.entries({ ...keep, ...over })) if (x) u.set(k, x); const s = u.toString(); return s ? `?${s}` : "?"; };
  const bars = code128Svg(d.imei, { width: 50, height: 11 });
  const qr = withQr ? await QRCode.toString(d.imei, { type: "svg", margin: 0, errorCorrectionLevel: "M" }) : null;
  const a = { color: "#1d4ed8", textDecoration: "underline" } as const;
  return (
    <div className="mx-auto bg-white p-3 font-sans text-black" style={{ width: "58mm" }}>
      <style>{`@media print { @page { size: 58mm auto; margin: 2mm; } body { background: #fff; } .no-print { display: none } .tag-copy + .tag-copy { break-before: page; } } .tag-copy + .tag-copy { margin-top: 6mm; } .tag-qr svg { width: 18mm; height: 18mm; }`}</style>
      {Array.from({ length: qty }, (_, i) => <div key={i} className="tag-copy">
      <div style={{ textAlign: "center", fontSize: 11 }}>{shop}</div>
      <div style={{ textAlign: "center", fontSize: 15, fontWeight: 700, lineHeight: 1.2 }}>{[d.brand, d.model].filter(Boolean).join(" ") || d.productName}</div>
      <div style={{ textAlign: "center", fontSize: 12 }}>{[d.storage, d.ram ? `${d.ram} RAM` : null, d.colour].filter(Boolean).join(" · ")}</div>
      {d.grade && <div style={{ textAlign: "center", fontSize: 12, marginTop: 2 }}>Grade {d.grade} · {gradeLabel(settings.grades, d.grade)}{d.batteryHealth != null ? ` · Battery ${d.batteryHealth}%` : ""}</div>}
      <div style={{ textAlign: "center", fontSize: 22, fontWeight: 800, margin: "4px 0" }}>{d.askingPrice != null ? fmt(d.askingPrice, sym) : "—"}</div>
      <div style={{ display: "flex", justifyContent: "center" }} dangerouslySetInnerHTML={{ __html: bars }} />
      <div style={{ textAlign: "center", fontFamily: "monospace", fontSize: 12, letterSpacing: 1 }}>{d.imei}</div>
      {qr && <div className="tag-qr" style={{ display: "flex", justifyContent: "center", marginTop: 3 }} dangerouslySetInnerHTML={{ __html: qr }} />}
      {settings.warrantyDays > 0 && <div style={{ textAlign: "center", fontSize: 10, marginTop: 2 }}>{settings.warrantyDays} days checking warranty</div>}
      </div>)}
      <div className="no-print" style={{ textAlign: "center", fontSize: 11, marginTop: 6 }}>
        <a href={link({ qr: withQr ? null : "1" })} style={a}>{withQr ? "Without QR code" : "Add a QR code"}</a>
        {" · "}<a href={link({ qty: String(Math.min(qty + 1, 50)) })} style={a}>{qty} cop{qty === 1 ? "y" : "ies"} — add one</a>
        {qty > 1 && <>{" · "}<a href={link({ qty: qty - 1 > 1 ? String(qty - 1) : null })} style={a}>one less</a></>}
        {templates.length > 0 && <div style={{ marginTop: 4 }}>On a label template: {templates.map((x, i) => <span key={x.id}>{i ? " · " : ""}<a href={link({ t: String(x.id), qr: null })} style={a}>{x.name}</a></span>)}</div>}
      </div>
      <ReceiptAutoPrint kind="receipt" />
    </div>
  );
}
