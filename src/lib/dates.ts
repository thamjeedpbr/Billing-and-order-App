/**
 * Calendar dates on the business clock. Servers (Cloudflare Workers) run in UTC, so `new Date("2026-10-06")` plus
 * `setHours(now)` stores the wrong day for anything entered between local midnight and the UTC midnight
 * (00:00–05:30 in India). Every "date picked on a form" goes through `atLocalDate` instead.
 */
function zoned(at: Date, tz: string) {
  let parts: Intl.DateTimeFormatPart[];
  const opts: Intl.DateTimeFormatOptions = { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" };
  try { parts = new Intl.DateTimeFormat("en-CA", { ...opts, timeZone: tz }).formatToParts(at); }
  catch { parts = new Intl.DateTimeFormat("en-CA", { ...opts, timeZone: "UTC" }).formatToParts(at); }
  const g = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return { y: g("year"), m: g("month"), d: g("day"), h: g("hour") % 24, mi: g("minute"), s: g("second") };
}
/** Offset of `tz` from UTC at that instant, in ms (+5:30 → 19 800 000). */
function offsetMs(at: Date, tz: string) {
  const z = zoned(at, tz);
  return Date.UTC(z.y, z.m - 1, z.d, z.h, z.mi, z.s) - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * A date picked on a form (`YYYY-MM-DD`) as the instant on that local calendar day at the local time of day of
 * `keepTimeOf` (now by default) — so same-day entries keep their order. A full date-time value is taken as is.
 */
export function atLocalDate(v: string, tz: string | null | undefined = "Asia/Kolkata", keepTimeOf: Date = new Date()): Date {
  // a `datetime-local` value ("2026-10-06T09:30") has no zone: it is wall time on the business clock, not the server's
  const naive = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(v);
  if (v.length > 10 && !naive) return new Date(v);
  const zone = tz || "Asia/Kolkata";
  const [y, m, d] = v.slice(0, 10).split("-").map(Number) as [number, number, number];
  const t = naive ? { h: Number(naive[4]), mi: Number(naive[5]), s: Number(naive[6] ?? 0) } : zoned(keepTimeOf, zone);
  const guess = Date.UTC(y, m - 1, d, t.h, t.mi, t.s);
  let at = guess - offsetMs(new Date(guess), zone);
  const again = guess - offsetMs(new Date(at), zone); // across a DST change the offset at the real instant can differ
  if (again !== at) at = again;
  return new Date(at);
}

/** The local calendar date (`YYYY-MM-DD`) of an instant on the business clock. */
export function localDay(at: Date, tz: string | null | undefined = "Asia/Kolkata") {
  const z = zoned(at, tz || "Asia/Kolkata");
  return `${z.y}-${String(z.m).padStart(2, "0")}-${String(z.d).padStart(2, "0")}`;
}

/**
 * Dates for a list's quick range (yesterday / today / week / month) on the business clock; null = not a preset, so the
 * dates the user picked are used as given.
 */
export function presetRange(range: string, tz: string | null | undefined): { from: string; to: string } | null {
  const today = localDay(new Date(), tz);
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const day = Date.UTC(y, m - 1, d), DAY = 86_400_000;
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  switch (range) {
    case "today": return { from: today, to: today };
    case "yesterday": { const x = iso(day - DAY); return { from: x, to: x }; }
    case "week": { const sinceMonday = (new Date(day).getUTCDay() + 6) % 7; return { from: iso(day - sinceMonday * DAY), to: today }; }
    case "month": return { from: `${today.slice(0, 8)}01`, to: today };
    default: return null;
  }
}
