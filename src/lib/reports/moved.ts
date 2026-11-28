import { reportRange } from "@/components/used-devices/range";
import type { SPRec } from "@/lib/list-params";

/**
 * Reports that once had their own pages (repairs, rentals, used devices) now run on `/reports/<slug>`; the old
 * addresses redirect here so bookmarks and shared links keep working. Query strings carry over, with the used-device
 * period presets turned into the shared range or explicit dates.
 */
export function movedReportUrl(path: string, sp: SPRec | URLSearchParams, tz?: string | null) {
  const src = sp instanceof URLSearchParams ? Object.fromEntries(sp.entries()) : Object.fromEntries(Object.entries(sp).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(src)) if (v && k !== "period") u.set(k, String(v));
  if (src.period) {
    u.delete("from"); u.delete("to");
    if (src.period === "all") u.set("range", "all");
    else if (src.period === "this_month") u.set("range", "this_month");
    else { const r = reportRange(src as SPRec, tz); if (r.from) u.set("from", r.from); if (r.to) u.set("to", r.to); }
  }
  if (u.get("view") === "phones") u.delete("view");
  const q = u.toString();
  return `${path}${q ? `?${q}` : ""}`;
}
