import "server-only";
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { licenceState, verifyLicence } from "@/lib/licence/licence";
import type { SubInfo } from "@/lib/platform/subscription";

/**
 * The desktop app's plan standing comes from its licence (docs/19 §6), not from a subscriptions table: Electron hands the
 * local server the licence file, the public key and this PC's id. A licence that is missing, not ours, or for another
 * PC means read-only. Re-read when the file changes (background renewals). No file configured = development bypass.
 */
let cache: { mtime: number; info: SubInfo; issuedAt: number } | null = null;
const READ_ONLY = (state: SubInfo["state"], planName: string | null): SubInfo => ({ state, readOnly: true, planName, periodEnd: null, graceUntil: null, daysLeft: 0, features: {}, source: "licence" });

export async function desktopLicenceSub(): Promise<SubInfo | null> {
  const file = process.env.DESKTOP_LICENCE_FILE;
  if (!file) return null;
  let mtime = 0;
  try { mtime = (await stat(file)).mtimeMs; } catch { return (await clockTurnedBack()) ? clockBack() : READ_ONLY("expired", null); }
  if (!cache || cache.mtime !== mtime) {
    const p = await verifyLicence(await readFile(file, "utf8").catch(() => null), process.env.LICENCE_PUBLIC_KEY);
    const ours = !!p && p.machine === process.env.DESKTOP_MACHINE_HASH;
    const info: SubInfo = !p || !ours
      ? READ_ONLY("expired", null)
      : { state: "active", readOnly: false, planName: p.plan, periodEnd: p.renewBy, graceUntil: p.graceUntil, daysLeft: null, features: p.features ?? {}, source: "licence", licenceStatus: p.status };
    cache = { mtime, info, issuedAt: p ? new Date(p.issuedAt).getTime() : 0 };
    if (ours) await licenceSeen(cache.issuedAt);
    // docs/39 §12.6 (V2): a newer copy of the company's registered details → into this PC's business (once per file change)
    if (ours && p.company) await import("./company-details").then((m) => m.applyCompanyDetails(p.company!)).catch((e) => console.error("company details", e));
  }
  if (await clockTurnedBack()) return clockBack();
  // a licence issued "tomorrow" means this PC's clock is behind
  return cache.issuedAt > Date.now() + DAY ? clockBack() : refresh(cache.info);
}

const clockBack = (): SubInfo => ({ ...READ_ONLY("suspended", null), licenceStatus: "clock" });

/** Dates move on even when the file doesn't: work out today's state from the cached licence. */
function refresh(info: SubInfo): SubInfo {
  if (!info.periodEnd || !info.graceUntil) return info;
  const st = licenceState({ status: info.licenceStatus ?? "active", renewBy: info.periodEnd, graceUntil: info.graceUntil } as never);
  if (st.state === "valid") return { ...info, state: "active", readOnly: false, daysLeft: st.daysLeft };
  if (st.state === "grace") return { ...info, state: "past_due", readOnly: false, daysLeft: st.daysLeft };
  return { ...info, state: info.licenceStatus === "revoked" || info.licenceStatus === "suspended" ? "suspended" : "expired", readOnly: true, daysLeft: 0 };
}

/**
 * Clock trick check (docs/19 §5): the latest time this PC has shown is kept next to the licence (clock.json). A clock
 * more than a day behind it — set back to stretch a licence — counts as read-only until the clock is right again.
 */
const DAY = 86400_000;
let latest: number | null = null;
/** when the newest licence this PC has seen was issued (the website's clock) */
let issued = 0;
let savedAt = 0;
const clockFile = () => path.join(process.env.DESKTOP_DATA_DIR ?? path.dirname(process.env.DESKTOP_LICENCE_FILE!), "clock.json");
async function loadClock() {
  if (latest != null) return;
  const saved = await readFile(clockFile(), "utf8").then((t) => JSON.parse(t) as { latest?: number; issued?: number }).catch(() => ({} as { latest?: number; issued?: number }));
  latest = Number(saved.latest) || 0; issued = Number(saved.issued) || 0;
}
const saveClock = (now: number) => { savedAt = now; return writeFile(clockFile(), JSON.stringify({ latest, issued })).catch(() => {}); };

async function clockTurnedBack(now = Date.now()): Promise<boolean> {
  await loadClock();
  if (now < latest! - DAY) return true;
  if (now > latest!) {
    latest = now;
    if (now - savedAt > 10 * 60_000) await saveClock(now);
  }
  return false;
}

/**
 * A licence newer than any seen before (a renewal) carries the website's own time. If the "latest time seen" lies
 * after this PC's clock, the clock had been set ahead and is right again: without this the PC stayed read-only
 * ("date and time are behind") until clock.json was deleted by hand. Only a newer licence does it, once — nobody can
 * make one, and the old licence can't be shown again to move the mark back.
 */
async function licenceSeen(issuedAt: number, now = Date.now()) {
  await loadClock();
  if (!issuedAt || issuedAt <= issued) return;
  issued = issuedAt;
  if (latest! > now) latest = Math.max(issuedAt, now);
  await saveClock(now);
}

/** This PC's own verified licence, or null (no file, not ours, development). For the first-run guard (setup page). */
export async function desktopLicencePayload() {
  const file = process.env.DESKTOP_LICENCE_FILE;
  if (!file) return null;
  const p = await verifyLicence(await readFile(file, "utf8").catch(() => null), process.env.LICENCE_PUBLIC_KEY);
  return p && p.machine === process.env.DESKTOP_MACHINE_HASH ? p : null;
}
