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

export type AlertLike = { kind: "document" | "missing" | "contract" | "probation" | "reminder" | "entitlement" | "cover"; daysLeft: number | null; severity: "expired" | "missing" | "due" | "upcoming" };

/** Plain words for an alert's date: "expired 3 days ago", "expires today", "in 12 days", "missing". */
export function dueWords(a: Pick<AlertLike, "kind" | "daysLeft">) {
  if (a.kind === "missing") return "missing";
  const expires = a.kind === "document" || a.kind === "cover", due = a.kind === "reminder" || a.kind === "entitlement";
  const d = a.daysLeft ?? 0, verb = expires ? "expires" : due ? "due" : "ends";
  const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
  if (d < 0) return expires ? `expired ${days(-d)} ago` : due ? `overdue by ${days(-d)}` : `ended ${days(-d)} ago`;
  if (d === 0) return `${verb} today`;
  return `${verb} in ${days(d)}`;
}
export const SEVERITY_TONE: Record<AlertLike["severity"], "red" | "amber" | "neutral" | "blue"> = { expired: "red", missing: "amber", due: "amber", upcoming: "neutral" };

// H2 — pay and payroll words
import type { PayBasis, PayCycle, PayrollStatus, BenefitKind } from "@/lib/db/schema/hrm";
export const BASIS_LABELS: Record<PayBasis, string> = { hourly: "an hour", daily: "a day", weekly: "a week", monthly: "a month", yearly: "a year" };
export const BASIS_NAMES: Record<PayBasis, string> = { hourly: "Hourly", daily: "Daily wage", weekly: "Weekly", monthly: "Monthly salary", yearly: "Yearly" };
export const CYCLE_LABELS: Record<PayCycle, string> = { weekly: "Every week", fortnightly: "Every two weeks", monthly: "Every month", yearly: "Once a year" };
export const RUN_STATUS_LABELS: Record<PayrollStatus, string> = { draft: "Draft", approved: "Approved — to pay", paid: "Paid", cancelled: "Cancelled" };
export const RUN_STATUS_TONE: Record<PayrollStatus, "neutral" | "amber" | "blue" | "red"> = { draft: "neutral", approved: "amber", paid: "blue", cancelled: "red" };
export const BENEFIT_KIND_LABELS: Record<BenefitKind, string> = { allowance: "Allowance (paid with salary)", entitlement: "Every few months (ticket, uniform)", cover: "Cover with an expiry (insurance)" };

// H4 — final settlement words
import type { LeavingReason, SettlementStatus } from "@/lib/db/schema/hrm";
export const REASON_LABELS: Record<LeavingReason, string> = { resigned: "Resigned", terminated: "Ended by us", contract_end: "Contract ended" };
export const SETTLEMENT_STATUS_LABELS: Record<SettlementStatus, string> = { draft: "Draft", approved: "Approved — to pay", paid: "Paid", cancelled: "Cancelled" };
export const SETTLEMENT_STATUS_TONE: Record<SettlementStatus, "neutral" | "amber" | "blue" | "red"> = { draft: "neutral", approved: "amber", paid: "blue", cancelled: "red" };
