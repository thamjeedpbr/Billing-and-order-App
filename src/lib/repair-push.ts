import { PRIORITY_LABEL, type RepairPriority } from "@/lib/services/repair-settings";
import type { PushMessage } from "@/lib/qr-menu/push";

/** modules/repair.md §Phone alerts — the words on a technician's phone. Pure. */
export type RepairNews = { kind: "given" | "ready"; id: number; jobNo: string; brand: string | null; model: string | null; problems: string[] | null; priority: string | null; warranty: boolean; resolved: boolean | null };

/** One message for everything that is new: no customer's name, no prices, as it shows on a locked screen. */
export function repairWords(kind: RepairNews["kind"], jobs: RepairNews[]): PushMessage {
  const one = jobs[0]!, given = kind === "given";
  if (jobs.length > 1) return {
    title: given ? `${jobs.length} repair jobs for you` : `${jobs.length} repairs are ready`,
    body: jobs.slice(0, 5).map((j) => j.jobNo).join(", ") + (jobs.length > 5 ? ` and ${jobs.length - 5} more` : ""), url: "/repairs", tag: `repairs-${kind}-${one.id}`, kind: "repair",
  };
  const item = [one.brand, one.model].filter(Boolean).join(" "), rush = one.priority && one.priority !== "normal" ? PRIORITY_LABEL[one.priority as RepairPriority] : null;
  const body = [one.jobNo, item, ...(given ? [(one.problems ?? []).slice(0, 3).join(", "), one.warranty ? "Warranty" : null, rush] : [one.resolved === false ? "Not fixed" : null])].filter(Boolean).join(" · ");
  return { title: given ? "Repair job for you" : "Repair is ready", body: body.slice(0, 180), url: `/repairs/${one.id}`, tag: `repair-${one.id}`, kind: "repair" };
}
