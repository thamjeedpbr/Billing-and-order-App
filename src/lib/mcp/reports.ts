import "server-only";
import type { Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { REPORTS } from "@/lib/reports/registry";
import { keepsCalendar, readFilters, sortRows } from "@/lib/reports/run";
import type { ParamDef, ReportDef, ReportResult } from "@/lib/reports/types";
import { rentalReport } from "@/lib/services/rental-reports";
import { boughtSold, byBrand, marginSchemeSales, profitPerDevice, usedStock } from "@/lib/services/used-devices-reports";
import { dayStartOf, shopDay } from "@/lib/dates";
import { localDate } from "@/lib/reports/range";
import { taxSystemOf, taxWords } from "@/lib/tax-system";
import { gate, type Access } from "./catalog";
import { periodFromArgs } from "./periods";
import { redactFor, redactReport } from "./redact";

/**
 * docs/26 — `run_report`: one key per existing report, run by the report's own code with the dates normalised here
 * (named periods in the business's time zone), so every report reads "last month" the same way. Gated like the
 * reports menu: module + the report's permission. Not offered: the activity log (who did what — staff monitoring, not
 * a question for an assistant) and reports that live on their own page with no runner.
 */
export type McpReport = {
  key: string;
  title: string;
  description: string;
  module?: string;
  permission: string[];
  dated: boolean;
  views?: Array<{ value: string; label: string }>;
  def?: ReportDef;
  /** a report outside the generic engine (rental, used phones): dates in, any JSON out */
  custom?: (session: Session, f: { from: string; to: string }) => Promise<unknown>;
};

// rentals / used devices keep their older keys below (assistants already use them), so their screen reports are left out here
const EXCLUDED = new Set(["activity-log", "rentals", "used-devices"]);

const fromDef = (r: ReportDef, extraPerms: string[] = []): McpReport => ({
  key: r.slug, title: r.title, description: r.description, module: r.module, permission: [...r.perm.split("|"), ...extraPerms], dated: r.dated !== false,
  views: r.views?.map((v) => ({ value: v.value, label: v.label })), def: r,
});

export const MCP_REPORTS: McpReport[] = [
  ...REPORTS.filter((r) => r.run && !r.href && !EXCLUDED.has(r.slug)).map((r) => fromDef(r)),
  { key: "rentals", title: "Rental report", description: "Utilisation per item, rental revenue, deposits held, overdue, late fees and damage.", module: "rental", permission: ["rental.report.all", "rental.report.own"], dated: true,
    custom: (s, f) => rentalReport(s, f) },
  { key: "used-phones-stock", title: "Used devices in stock", description: "Used devices in stock now and how long each has waited.", module: "used_devices", permission: ["used_devices.report"], dated: false,
    custom: async (s) => usedStock(await getDb(), s) },
  { key: "used-phones-bought-sold", title: "Used devices bought and sold", description: "Devices bought and sold in the period.", module: "used_devices", permission: ["used_devices.report"], dated: true,
    custom: async (s, f) => boughtSold(await getDb(), s, f.from, f.to) },
  { key: "used-phones-by-brand", title: "Used devices by brand", description: "Bought, sold and in stock per brand.", module: "used_devices", permission: ["used_devices.report"], dated: true,
    custom: async (s, f) => byBrand(await getDb(), s, f.from, f.to) },
  { key: "used-phones-profit", title: "Profit per used device", description: "What each device sold in the period cost and earned.", module: "used_devices", permission: ["used_devices.report"], dated: true,
    custom: async (s, f) => (gate(s, "read", { kind: "read", permission: ["used_devices.view_buy_price"] }) ? { error: "Needs the permission used_devices.view_buy_price." } : profitPerDevice(await getDb(), s, f.from, f.to)) },
  { key: "used-phones-margin-scheme", title: "Margin-scheme sales", description: "Used devices sold under the margin scheme, with the margin taxed.", module: "used_devices", permission: ["used_devices.report"], dated: true,
    custom: async (s, f) => (gate(s, "read", { kind: "read", permission: ["used_devices.view_buy_price"] }) ? { error: "Needs the permission used_devices.view_buy_price." } : marginSchemeSales(await getDb(), s, f.from, f.to)) },
];

/** A report made for another tax system or country (GSTR-1 for a VAT business) — hidden on the Reports screen, so here too. */
const fits = (session: Session, r: McpReport) =>
  (!r.def?.taxSystems || r.def.taxSystems.includes(taxSystemOf(session.business))) && (!r.def?.countries || r.def.countries.includes(taxWords(session.business).country));

export const visibleReports = (session: Session, access: Access) => MCP_REPORTS.filter((r) => fits(session, r) && !gate(session, access, { kind: "read", module: r.module, permission: r.permission }));

export type ReportArgs = { report: string; period?: string; start_date?: string; end_date?: string; location_id?: number; view?: string; filters?: Record<string, string> };

/** Rows without the screen-only fields (`_href` links, row styles). */
const clean = (rows: ReportResult["rows"]) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith("_"))));

export async function runMcpReport(session: Session, access: Access, a: ReportArgs): Promise<Record<string, unknown>> {
  const r = MCP_REPORTS.find((x) => x.key === a.report);
  if (!r) return { error: `Unknown report "${a.report}". Pick one of the keys listed in run_report.` };
  const why = gate(session, access, { kind: "read", module: r.module, permission: r.permission });
  if (why) return { error: why };
  if (!fits(session, r)) return { error: `The report "${r.key}" is not for this business's tax system or country. Pick one of the keys listed in run_report.` };
  const b = session.business!;
  const tz = b.timeZone ?? "Asia/Kolkata";
  const period = r.dated ? periodFromArgs(a, r.def && keepsCalendar(r.def) ? localDate(tz) : shopDay(new Date(), tz, dayStartOf(b)), b.fyStartMonth ?? 4) : { from: "", to: "", label: "now (this report has no dates)" };
  if ("error" in period) return { error: period.error };

  if (r.custom) {
    const data = await r.custom(session, { from: period.from, to: period.to });
    // used phones: buy price and the seller only for roles that see them, as on the screens
    const ignored = [a.location_id ? "location_id" : "", a.view ? "view" : "", a.filters && Object.keys(a.filters).length ? "filters" : ""].filter(Boolean);
    return {
      report: r.key, title: r.title, period: period.label, currency: b.currencyCode,
      ...(ignored.length ? { note: `This report takes only dates: ${ignored.join(", ")} ${ignored.length > 1 ? "were" : "was"} ignored.` } : {}),
      data: r.module === "used_devices" ? redactFor(session, "used_device", data) : data,
    };
  }

  const def = r.def!;
  const params: ParamDef[] = def.params ? await def.params(session) : [];
  const sp: Record<string, string> = { ...(a.filters ?? {}) };
  if (r.dated) { sp.from = period.from; sp.to = period.to; }
  if (a.location_id) sp.locationId = String(a.location_id);
  if (a.view) sp.view = a.view;
  const f = readFilters(session, def, sp, params);
  // branch targets run to the end of the month, which plain dates don't say
  if (def.slug === "branches" && (a.period === "this_month" || a.period === "last_month")) f.range = a.period;
  const res = redactReport(session, def, await def.run!(session, f));
  return {
    report: r.key, title: r.title, period: period.label, currency: b.currencyCode,
    ...(f.locationId ? { location_id: f.locationId } : a.location_id ? { note_location: "That location is outside your access; figures are for all your locations." } : {}),
    ...(f.view ? { view: f.view } : {}),
    ...(params.length ? { options: params.map((p) => ({ key: p.key, label: p.label, values: p.options.map((o) => o.value), chosen: f.params[p.key] ?? null })) } : {}),
    kpis: res.kpis ?? [],
    columns: res.columns.map((c) => ({ key: c.key, label: c.label, kind: c.kind ?? "text" })),
    rows: clean(sortRows(res.columns, res.rows, f.sort)),
    totals: res.totals ? clean([res.totals])[0] : null,
    ...(res.sections?.length ? { more_tables: res.sections.map((x) => { const y = redactReport(session, def, x); return { title: y.title, columns: y.columns.map((c) => ({ key: c.key, label: c.label, kind: c.kind ?? "text" })), rows: clean(y.rows), totals: y.totals ? clean([y.totals])[0] : null, ...(y.note ? { note: y.note } : {}) }; }) } : {}),
    ...(res.note ? { note: res.note } : {}),
    ...(res.truncated ? { truncated: "The report capped its rows — narrow the period or add a filter." } : {}),
  };
}
