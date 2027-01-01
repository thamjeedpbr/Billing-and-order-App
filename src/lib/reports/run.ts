import "server-only";
import { can, ForbiddenError, type Session } from "@/lib/auth/session";
import { seesAllBranches } from "@/lib/auth/locations";
import { taxSystemOf, taxWords } from "@/lib/tax-system";
import { str, num, type SPRec } from "@/lib/list-params";
import { resolveRange } from "./range";
import { dayStartOf } from "@/lib/dates";
import type { ReportDef, ReportFilters, ReportResult, ParamDef } from "./types";
import { sortRows, sumRows } from "./format";
import { redactReport } from "@/lib/mcp/redact";
export { sortRows };

/** May this user open the report at all (permission + module)? */
export function canSee(session: Session, r: ReportDef) {
  if (r.module && !session.business?.enabledModules?.[r.module]) return false;
  if (r.taxSystems && !r.taxSystems.includes(taxSystemOf(session.business))) return false;
  if (r.countries && !r.countries.includes(taxWords(session.business).country)) return false;
  if (r.everyBranch && !seesAllBranches(session)) return false;
  if (r.viewsFor && !r.viewsFor(session).length) return false;
  return r.perm.split("|").some((k) => can(session, k));
}

/** The report as this user gets it: only their tabs. */
export const reportFor = (session: Session, r: ReportDef): ReportDef => (r.viewsFor ? { ...r, views: r.viewsFor(session) } : r);

/** Does the report (and the chosen tab) take a date range? */
export function isDated(r: ReportDef, view: string) {
  return r.dated !== false && !r.views?.find((v) => v.value === view)?.undated;
}

/** Counted by the calendar whatever hour the shop's day starts: tax returns, and the two that must agree with the account books. */
export const keepsCalendar = (r: ReportDef) => r.group === "tax" || r.group === "investments" || r.slug === "account-book";

/** URL → filters. Unknown params are dropped; a location outside the user's scope is ignored. */
export function readFilters(session: Session, r: ReportDef, sp: SPRec, params: ParamDef[]): ReportFilters {
  const b = session.business!;
  const tz = b.timeZone ?? "Asia/Kolkata";
  const loc = num(sp, "locationId");
  const allLoc = seesAllBranches(session);
  const p: Record<string, string> = {};
  const views = reportFor(session, r).views ?? [];
  const view = views.find((v) => v.value === str(sp, "view"))?.value ?? views[0]?.value ?? "";
  const dayStart = keepsCalendar(r) ? 0 : dayStartOf(b);
  const range = !isDated(r, view) ? { from: "", to: "", range: "all" as const } : resolveRange(sp, tz, b.fyStartMonth ?? 4, r.defaultRange ?? "month", dayStart);
  const q = views.find((v) => v.value === view)?.search ? str(sp, "q").trim().slice(0, 100) : "";
  for (const d of params) {
    if (d.views && !d.views.includes(view)) continue;
    const v = str(sp, d.key);
    if (v && d.options.some((o) => o.value === v)) p[d.key] = v; else if (d.default && !v) p[d.key] = d.default;
  }
  return { ...range, view, q, locationId: loc && (allLoc || session.locationIds.includes(loc)) ? loc : null, params: p, tz, dayStart, sort: str(sp, "sort") };
}

export async function runReport(session: Session, r: ReportDef, f: ReportFilters): Promise<ReportResult> {
  if (!canSee(session, r)) throw new ForbiddenError(r.perm.split("|")[0]!);
  if (!r.run) throw new Error(`Report ${r.slug} has no runner`);
  // cost / profit / stock value / commission columns go only to users allowed to see them (the website, prints,
  // exports and MCP all come through here)
  const raw = await r.run(session, f);
  // capped (sql.ts capRows): the totals row and the count cover every row of the window, not only the rows shown
  const { whole, ...out } = raw;
  const full = whole ? { ...out, totals: out.totals === undefined ? sumRows(out.columns, whole) : out.totals, count: whole.length } : out;
  const res = redactReport(session, r, full);
  const sections = res.sections?.map((x) => redactReport(session, r, x));
  return { ...res, ...(sections ? { sections } : {}), rows: res.fixed ? res.rows : sortRows(res.columns, res.rows, f.sort) };
}
