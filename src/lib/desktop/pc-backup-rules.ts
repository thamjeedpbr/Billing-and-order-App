/**
 * docs/38 — the rules of a shop PC's backups, without a database: when one is due, when a copy is tried again, whether a
 * failure means "no internet" (wait) or "the place said no" (show it), and which copies a place keeps. Pure, so they are
 * tested on their own (tests/pc-backup-rules.test.ts).
 */

export const RUN_AT_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
/** No time set: once a day, whenever the app is open (the behaviour before docs/38). */
const DAILY_MS = 20 * 3_600_000;
/** On closing the app: at most once an hour. */
export const ON_QUIT_GAP_MS = 3_600_000;
export const KEEP_DAYS_CHOICES = [7, 14, 30, 60, 90, 180, 365] as const;
export const KEEP_MONTHLY_CHOICES = [0, 3, 6, 12, 24, 36] as const;

/** Local wall-clock minus UTC at `at`, in ms. */
function offsetMs(at: Date, timeZone: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(at).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(at.getTime() / 1000) * 1000;
}

function zonedInstant(date: string, hhmm: string, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const [hh, mm] = hhmm.split(":").map(Number) as [number, number];
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let t = wall - offsetMs(new Date(wall), timeZone);
  const again = wall - offsetMs(new Date(t), timeZone);
  if (again !== t) t = again;
  return new Date(t);
}

/** The latest time `hhmm` happened at or before `now` in that time zone (today's, or yesterday's). */
export function lastTimeAt(now: Date, hhmm: string, timeZone: string): Date {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone }).format(now);
  const at = zonedInstant(today, hhmm, timeZone);
  if (at.getTime() <= now.getTime()) return at;
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  return zonedInstant(new Date(Date.UTC(y, m - 1, d) - 86_400_000).toISOString().slice(0, 10), hhmm, timeZone);
}

/** The next time one of `times` comes after `now`. */
export function nextTimeAt(now: Date, times: string[], timeZone: string): Date | null {
  if (!times.length) return null;
  return new Date(Math.min(...times.map((t) => lastTimeAt(now, t, timeZone).getTime() + 86_400_000)));
}

/**
 * Is a backup due? With set times: one of them has passed since the last backup (a PC that was off at the time backs up
 * when it starts again). Without: the last one is 20 h old.
 */
export function backupDue(v: { times: string[]; timeZone: string; last: Date | null; now: Date }): boolean {
  if (!v.last) return true;
  if (!v.times.length) return v.now.getTime() - v.last.getTime() >= DAILY_MS;
  return v.times.some((t) => lastTimeAt(v.now, t, v.timeZone).getTime() > v.last!.getTime());
}

/** Minutes until the next try of a copy that couldn't reach its place, by how many tries it has had. */
const OFFLINE_STEPS = [5, 15, 30, 60];
export function retryAfterMinutes(attempts: number, offline: boolean): number {
  if (!offline) return 60; // the place answered with an error: hourly, someone has to fix it
  return OFFLINE_STEPS[Math.min(Math.max(attempts - 1, 0), OFFLINE_STEPS.length - 1)]!;
}
/** A copy refused by its place this many times stops trying by itself (Try again starts it over). */
export const MAX_FAILED_TRIES = 24;

/** Could the place not be reached at all (no internet, DNS, timeout, a USB drive unplugged)? Then the copy waits. */
export function isOffline(e: unknown): boolean {
  const err = e as { name?: string; code?: string; cause?: { code?: string; name?: string }; message?: string };
  const code = err?.code ?? err?.cause?.code ?? "";
  if (["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"].includes(code)) return true;
  if (err?.name === "TimeoutError" || err?.name === "AbortError" || err?.cause?.name === "TimeoutError") return true;
  return /fetch failed|network|getaddrinfo|socket hang up/i.test(err?.message ?? "");
}

/** The name of a copy in its place: the PC file's name, with .locked when it is encrypted. */
export const copyKey = (fileName: string, encrypted: boolean) => (encrypted ? `${fileName}.locked` : fileName);

/**
 * Which good copies of one place go: older than keep-days, except the first copy of each month while keep-monthly lasts,
 * and always the newest one.
 */
export function copiesToDelete(copies: Array<{ id: number; madeAt: Date }>, keepDays: number, keepMonthly: number, timeZone: string, now = new Date()): number[] {
  if (!copies.length) return [];
  const sorted = [...copies].sort((a, b) => b.madeAt.getTime() - a.madeAt.getTime());
  const cutoff = now.getTime() - keepDays * 86_400_000;
  const monthCutoff = now.getTime() - keepMonthly * 31 * 86_400_000;
  const month = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" });
  const firstOfMonth = new Map<string, { id: number; at: number }>();
  for (const c of sorted) {
    const k = month.format(c.madeAt);
    const cur = firstOfMonth.get(k);
    if (!cur || c.madeAt.getTime() < cur.at) firstOfMonth.set(k, { id: c.id, at: c.madeAt.getTime() });
  }
  const monthly = new Set([...firstOfMonth.values()].map((v) => v.id));
  return sorted.slice(1).filter((c) => c.madeAt.getTime() < cutoff && !(keepMonthly > 0 && monthly.has(c.id) && c.madeAt.getTime() >= monthCutoff)).map((c) => c.id);
}

/** Supabase: the project's address → its Storage S3 endpoint. */
export function supabaseEndpoint(projectUrl: string): string | null {
  let u: URL;
  try { u = new URL(projectUrl.trim()); } catch { return null; }
  if (u.protocol !== "https:" || !/^[a-z0-9-]+\.supabase\.(co|in)$/i.test(u.hostname)) return null;
  return `https://${u.hostname.toLowerCase()}/storage/v1/s3`;
}
export const supabaseProjectUrl = (endpoint: string | null) => (endpoint ?? "").replace(/\/storage\/v1\/s3\/?$/, "");
