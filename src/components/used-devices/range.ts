import { localDay } from "@/lib/dates";
import { str, type SPRec } from "@/lib/list-params";

/** The buy register's date range from the URL (`from` / `to`, YYYY-MM-DD); default = this month so far, on the shop's clock. */
export function registerRange(sp: SPRec, tz: string | null | undefined) {
  const today = localDay(new Date(), tz);
  const ok = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
  return { from: ok(str(sp, "from")) || `${today.slice(0, 8)}01`, to: ok(str(sp, "to")) || today };
}
