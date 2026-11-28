/** docs/32 — words for the HR screens, safe for client components (no server imports). */
import type { EmploymentType, StaffStatus } from "@/lib/db/schema/hrm";

export const EMPLOYMENT_LABELS: Record<EmploymentType, string> = {
  permanent: "Permanent", temporary: "Temporary", contract: "Contract", probation: "On probation", part_time: "Part-time",
};
export const STATUS_LABELS: Record<StaffStatus, string> = {
  active: "Working", on_leave: "On leave", resigned: "Resigned", terminated: "Terminated", absconded: "Absconded",
};
export const STATUS_TONE: Record<StaffStatus, "green" | "blue" | "neutral" | "red"> = {
  active: "green", on_leave: "blue", resigned: "neutral", terminated: "neutral", absconded: "red",
};

export type AlertLike = { kind: "document" | "missing" | "contract" | "probation" | "reminder"; daysLeft: number | null; severity: "expired" | "missing" | "due" | "upcoming" };

/** Plain words for an alert's date: "expired 3 days ago", "expires today", "in 12 days", "missing". */
export function dueWords(a: Pick<AlertLike, "kind" | "daysLeft">) {
  if (a.kind === "missing") return "missing";
  const d = a.daysLeft ?? 0, verb = a.kind === "document" ? "expires" : a.kind === "reminder" ? "due" : "ends";
  const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
  if (d < 0) return a.kind === "document" ? `expired ${days(-d)} ago` : a.kind === "reminder" ? `overdue by ${days(-d)}` : `ended ${days(-d)} ago`;
  if (d === 0) return `${verb} today`;
  return `${verb} in ${days(d)}`;
}
export const SEVERITY_TONE: Record<AlertLike["severity"], "red" | "amber" | "neutral" | "blue"> = { expired: "red", missing: "amber", due: "amber", upcoming: "neutral" };
