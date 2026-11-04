import { requireSuperAdmin } from "@/lib/auth/session";
import { listBusinessesAdmin } from "@/lib/services/platform-overview";

/** Super admin › Businesses › Export list: every business as a CSV (opens in Excel). */
export const dynamic = "force-dynamic";
const cell = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export async function GET() {
  try { await requireSuperAdmin(); } catch { return new Response("not found", { status: 404 }); }
  const rows = await listBusinessesAdmin();
  const head = ["Id", "Business", "Owner", "Plan", "Price", "Period", "Status", "Switched off", "Paid until", "Data", "Database host", "Subdomain", "Users", "Shops", "PCs", "Last sale", "Created"];
  const body = rows.map((r) => [r.id, r.name, r.owner, r.plan, r.price, r.period, r.sub.state, r.is_active ? "" : "yes", r.sub.periodEnd?.slice(0, 10), r.data_kind ?? "main", r.data_host, r.subdomain, r.users, r.locations, r.pcs, r.last_sale ? String(r.last_sale).slice(0, 10) : "", new Date(r.created_at).toISOString().slice(0, 10)].map(cell).join(","));
  const csv = "﻿" + [head.join(","), ...body].join("\r\n");
  return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="businesses-${new Date().toISOString().slice(0, 10)}.csv"`, "Cache-Control": "no-store" } });
}
