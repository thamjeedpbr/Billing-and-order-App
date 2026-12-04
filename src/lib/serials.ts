import { z } from "zod";

/**
 * Serial / IMEI helpers with no I/O (modules/products.md §Serial numbers). Shared by the stock engine, the services and
 * the screens, so a number typed on the POS and one pasted on a purchase compare the same way.
 */
export type SerialInput = { number: string; number2?: string | null };

/** Trim and drop spaces / dashes a scanner or a chat app adds; keep letters as typed but upper-case them. */
export function normaliseSerial(v: string): string {
  return v.replace(/[\s-]+/g, "").toUpperCase();
}

/** One serial per line, or separated by commas — as pasted from a supplier's list or scanned one after another. */
export function parseSerialList(text: string): string[] {
  return text.split(/[\n,;\t]+/).map(normaliseSerial).filter(Boolean);
}

/** A 15-digit IMEI passes the Luhn check digit. Other serials (laptops, cameras) are not checked. */
export function isValidImei(v: string): boolean {
  const s = normaliseSerial(v);
  if (!/^\d{15}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    let d = Number(s[14 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

/** The same number twice in one list (two scans of one box) — returns the repeated numbers. */
export function duplicateSerials(list: string[]): string[] {
  const seen = new Set<string>(), dup = new Set<string>();
  for (const s of list.map(normaliseSerial)) (seen.has(s) ? dup : seen).add(s);
  return [...dup];
}

/** What a serial becomes when its unit leaves stock on a movement of this type. */
export const SERIAL_OUT_STATUS = {
  sale: "sold",
  purchase_return: "returned",
  adjustment_out: "scrapped",
  transfer_out: "in_transit",
  production_out: "scrapped",
  refurbish_out: "scrapped",
} as const;
export const SERIAL_OUT_EVENT = {
  sale: "sold",
  purchase_return: "returned",
  adjustment_out: "adjusted",
  transfer_out: "transferred",
  production_out: "adjusted",
  refurbish_out: "adjusted",
} as const;
/** Statuses a serial can come back into stock from (a return, a cancel, a transfer arriving, buying it again). */
export const SERIAL_GONE = ["sold", "returned", "in_transit", "scrapped", "lost", "void"] as const;

/** A line's serial numbers / IMEIs as sent by a screen (optional; qty must match when given). */
export const serialsField = z.array(z.string().trim().min(1)).max(1000).optional();

/**
 * The line under an item on a printed bill / purchase (warranty needs it): "IMEI 3569…, 4901…" when every number looks
 * like an IMEI (15 digits), else "S/N …". null for a line without serials.
 */
export function serialNote(list: readonly string[] | null | undefined): string | null {
  const l = (list ?? []).filter(Boolean);
  if (!l.length) return null;
  return `${l.every((n) => /^\d{15}$/.test(n)) ? "IMEI" : "S/N"} ${l.join(", ")}`;
}
