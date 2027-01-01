import { atLocalDate, localDay } from "@/lib/dates";

/**
 * When signed bills go to ZATCA / the UAE ASP (docs/36 §7, docs/37 §12.8): straight away, or at set times of the day on
 * the business clock. Only the sending waits — the bill is signed, printed and synced as usual. Pure, so the settings
 * card can show "a bill made now goes at …" with the same rule the server uses.
 */
export type SendSchedule = {
  /** ZATCA: B2C (simplified) bills; UAE: every e-invoice. */
  mode: "instant" | "scheduled"; times: string[];
  /** ZATCA only — B2B (standard) invoices: straight away (the default), or at the same set times. */
  b2b?: "instant" | "scheduled";
};
export type ScheduleKey = "zatca" | "uae";

export const SEND_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const MAX_SEND_TIMES = 6;
/**
 * A scheduled bill still goes at most this many hours after it was made: inside ZATCA's 24-hour limit for a B2C bill,
 * with 4 hours left for retries when the line is down at that moment.
 */
export const LATEST_SEND_HOURS = 20;

const DAY = 86_400_000;

export function cleanTimes(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.filter((t): t is string => typeof t === "string" && SEND_TIME_RE.test(t)))].sort().slice(0, MAX_SEND_TIMES);
}

/** The schedule kept in `businesses.settings[key].sendSchedule`; anything missing or broken = straight away. */
export function sendScheduleOf(settings: unknown, key: ScheduleKey): SendSchedule {
  const own = (settings as Record<string, unknown> | null)?.[key] as Record<string, unknown> | undefined;
  const raw = (own?.sendSchedule ?? {}) as Record<string, unknown>;
  const times = cleanTimes(raw.times);
  const mode = raw.mode === "scheduled" && times.length ? "scheduled" : "instant";
  if (key !== "zatca") return { mode, times };
  return { mode, times, b2b: raw.b2b === "scheduled" && times.length ? "scheduled" : "instant" };
}

/** The schedule one kind of ZATCA bill follows: B2B invoices their own choice, B2C bills the main one. */
export function scheduleOfKind(sch: SendSchedule, kind: "standard" | "simplified"): SendSchedule {
  return { mode: kind === "standard" ? sch.b2b ?? "instant" : sch.mode, times: sch.times };
}

/** When a bill made at `madeAt` goes: null = straight away; else the next set time, but never past the latest. */
export function sendAt(sch: SendSchedule, tz: string | null | undefined, madeAt: Date = new Date()): Date | null {
  if (sch.mode !== "scheduled" || !sch.times.length) return null;
  const today = localDay(madeAt, tz);
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const tomorrow = new Date(Date.UTC(y, m - 1, d) + DAY).toISOString().slice(0, 10);
  let next: Date | null = null;
  for (const day of [today, tomorrow]) {
    for (const t of sch.times) {
      const at = atLocalDate(`${day}T${t}`, tz);
      if (at.getTime() > madeAt.getTime() && (!next || at.getTime() < next.getTime())) next = at;
    }
  }
  const latest = new Date(madeAt.getTime() + LATEST_SEND_HOURS * 3_600_000);
  return next && next.getTime() < latest.getTime() ? next : latest;
}

/** "Straight away" / "At 13:00" / "At 13:00 and 23:00" / "At 09:00, 13:00 and 23:00". */
export function scheduleWords(sch: SendSchedule): string {
  if (sch.mode !== "scheduled" || !sch.times.length) return "Straight away";
  const t = sch.times;
  return `At ${t.length === 1 ? t[0] : `${t.slice(0, -1).join(", ")} and ${t[t.length - 1]}`}`;
}
