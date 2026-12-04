/** docs/36 M2 — ZATCA's 24-hour limit for reporting a simplified (B2C) bill; shared by the server and the Bills list. */
export const REPORT_LIMIT_HOURS = 24;
/** The Monitor counts waiting B2C bills with fewer than this many hours left. */
export const DUE_SOON_HOURS = 6;

/** Hours left to report a waiting B2C bill (negative = late); null for anything else. */
export function hoursLeft(r: { kind: string | null; status: string; signed_at: string | Date | null }, now = Date.now()) {
  if (r.kind !== "simplified" || !["pending", "error"].includes(r.status) || !r.signed_at) return null;
  return REPORT_LIMIT_HOURS - (now - new Date(r.signed_at).getTime()) / 3_600_000;
}

/** "21 h left" / "40 min left" / "3 h late". */
export function leftWords(h: number) {
  const a = Math.abs(h);
  const t = a < 1 ? `${Math.max(1, Math.round(a * 60))} min` : `${Math.floor(a)} h`;
  return h >= 0 ? `${t} left` : `${t} late`;
}
