import QRCode from "qrcode";
import { eq } from "drizzle-orm";
import { pageSession } from "@/lib/auth/page-session";
import { getDb, schema as s } from "@/lib/db/client";
import { linkOrigin } from "@/lib/link-origin";
import { num, type SPRec } from "@/lib/list-params";
import { qrMenuSettings, readableOn } from "@/lib/qr-menu/rules";
import { listTables } from "@/lib/services/qr-menu";
import { ReceiptAutoPrint } from "@/components/print/auto-print";

export const metadata = { title: "Table codes" };

/** docs/41 §4 — table cards to cut out: six on an A4 page, or one (`?id=`). `?loc=` prints one shop's. */
export default async function CodesPrint({ searchParams }: { searchParams: Promise<SPRec> }) {
  const session = await pageSession("qr_menu.view");
  const sp = await searchParams, id = num(sp, "id"), loc = num(sp, "loc");
  const [all, [b], origin] = await Promise.all([listTables(session), (await getDb()).select({ name: s.businesses.name, settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, session.business!.id)), linkOrigin(session.business!.id)]);
  const st = qrMenuSettings(b!.settings as Record<string, unknown> | null), shop = st.shopName || b!.name;
  const tables = all.filter((t) => t.token && (id ? t.id === id : t.kind !== "link" && (!loc || t.locationId === loc)));
  if (!tables.length) return <div className="mx-auto max-w-md rounded bg-white p-6 text-center text-[14px]">No codes to print. Add tables in QR menu › Tables & codes.</div>;
  // black on white with a quiet border: phones read it in dim light, whatever the menu's colours are
  const cards = await Promise.all(tables.map(async (t) => ({ t, svg: await QRCode.toString(`${origin}/m/${t.token}`, { type: "svg", margin: 2, errorCorrectionLevel: "M" }) })));
  return <>
    <style>{`@page{size:A4;margin:10mm}.qc{width:190mm;margin:0 auto;display:grid;grid-template-columns:1fr 1fr;gap:0;background:#fff}.qc>div{height:90mm;break-inside:avoid;border:1px dashed #b9c2cf;display:flex;flex-direction:column;align-items:center;text-align:center;color:#111;overflow:hidden;padding-bottom:4mm}.qc header{width:100%;padding:3.5mm 4mm;font-size:15pt;font-weight:600;line-height:1.15;-webkit-print-color-adjust:exact;print-color-adjust:exact}.qc svg{width:50mm;height:50mm;margin-top:1mm}.qc b{font-size:17pt;line-height:1.15}.qc p{font-size:10.5pt;margin:0}@media print{body>div,.min-h-screen{background:#fff!important;padding:0!important}}`}</style>
    <div className="qc">{cards.map(({ t, svg }) => (
      <div key={t.id}><header style={{ background: st.colors.header, color: readableOn(st.colors.header) }}>{shop}</header><span dangerouslySetInnerHTML={{ __html: svg }} />{t.kind !== "link" && <b>{t.name}</b>}<p>Scan to see the menu</p></div>))}</div>
    <ReceiptAutoPrint kind="document" />
  </>;
}
