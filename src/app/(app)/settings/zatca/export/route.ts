import { requirePermission } from "@/lib/auth/session";
import { taxWords } from "@/lib/tax-system";
import { fmtDateTime } from "@/lib/format";
import { cleanBillFilter, listZatcaBills } from "@/lib/services/zatca-monitor";
import { pcLabel } from "@/lib/zatca/labels";

/** GET /settings/zatca/export?<the Bills tab's filters> — the bills as CSV for the accountant or an audit (up to 10,000). */
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  const session = await requirePermission("settings.business");
  if (!taxWords(session.business!).zatca) return new Response("not found", { status: 404 });
  const tz = session.business!.timeZone || "Asia/Riyadh";
  const f = cleanBillFilter(Object.fromEntries(new URL(req.url).searchParams));
  const r = await listZatcaBills(session.business!.id, tz, f, 1, 10_000);
  const cell = (v: unknown) => { const t = String(v ?? ""); return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const head = ["Date", "Bill", "Customer", "Shop", "Device", "Counter (ICV)", "Kind", "Document", "Amount", "VAT", "ZATCA status", "Tries", "HTTP", "Signed", "Sent", "ZATCA says"];
  const lines = r.rows.map((x) => [
    fmtDateTime(x.doc_date, tz), x.doc_no ?? x.document_id, x.customer ?? "Walk-in", x.shop ?? "", [x.unit, pcLabel(x.node, x.node_name)].filter(Boolean).join(" · "), x.icv ?? "",
    x.kind === "standard" ? "B2B (standard)" : x.kind === "simplified" ? "B2C (simplified)" : "", (({ credit: "Credit note", debit: "Debit note", advance: "Advance invoice" }) as Record<string, string>)[x.doc_type ?? ""] ?? "Invoice",
    Number(x.grand_total).toFixed(2), Number(x.tax_amount).toFixed(2), x.status, x.attempts, x.http ?? "", x.signed_at ? fmtDateTime(x.signed_at, tz) : "", x.submitted_at ? fmtDateTime(x.submitted_at, tz) : "",
    [...(x.errors ?? []), ...(x.warnings ?? [])].join(" | "),
  ].map(cell).join(","));
  return new Response(`﻿${[head.join(","), ...lines].join("\r\n")}`, { headers: {
    "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="zatca-bills-${f.status}.csv"`, "Cache-Control": "no-store",
  } });
}
