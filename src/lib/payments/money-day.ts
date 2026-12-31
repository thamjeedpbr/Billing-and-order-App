import Decimal from "decimal.js";
import { fmt } from "@/components/documents/money";

/** Daily money report (docs/modules/payments.md §3f): the pure parts, shared by the screens and the server. */
export type DayStatus = "open" | "closed" | "verified";
export const DAY_STATUS: Record<DayStatus, string> = { open: "Open", closed: "Closed, to verify", verified: "Verified" };

/** One line of the closing check, kept on the day as it was then: names, not ids. */
export type DayCheck = { name: string; kind: string; cash: boolean; expected: string; counted: string };
/** What the closing screen asks for, before anything is counted. */
export type DayExpect = Omit<DayCheck, "counted">;

export const checkHint = (kind: string, cash: boolean) =>
  cash ? "Count the drawer" : kind === "upi" ? "Today's total in the UPI app" : kind === "card" ? "Today's total on the card machine" : kind === "bank" || kind === "bank_transfer" ? "Today's credits in the bank app" : "Today's total received";

/** + extra, - short */
export const checkDiff = (c: Pick<DayCheck, "expected" | "counted">) => new Decimal(c.counted || 0).minus(c.expected || 0).toDecimalPlaces(2);
export const totalDiff = (checks: DayCheck[]) => checks.reduce((a, c) => a.plus(checkDiff(c)), new Decimal(0));

/** What a payment was for the day's columns. */
export type DayKind = "in" | "out" | "share" | "move" | "diff";
export const DAY_KINDS: DayKind[] = ["in", "out", "share", "move", "diff"];
/** Signed sums by kind: money paid out is negative. */
export type DaySums = Record<DayKind, string>;
export type DayLine = { id: number | null; name: string; opening: string | null; sums: DaySums; /** closing balance; for a master account what this branch put in (or took out) */ end: string };

export function dayLine(id: number | null, name: string, opening: string | null, parts: Array<{ kind: DayKind; amount: string }>): DayLine {
  const sums = Object.fromEntries(DAY_KINDS.map((k) => [k, parts.filter((p) => p.kind === k).reduce((a, p) => a.plus(p.amount), new Decimal(0)).toFixed(2)])) as DaySums;
  return { id, name, opening, sums, end: DAY_KINDS.reduce((a, k) => a.plus(sums[k]), new Decimal(opening ?? 0)).toFixed(2) };
}
export const sumOf = (lines: DayLine[], pick: (l: DayLine) => string | null) => lines.reduce((a, l) => a.plus(pick(l) ?? 0), new Decimal(0)).toFixed(2);

/** An amount as read on paper: "−₹20.00", not "₹-20.00". */
export const signed = (v: string, sym: string) => (v.startsWith("-") ? `−${fmt(v.slice(1), sym)}` : fmt(v, sym));
