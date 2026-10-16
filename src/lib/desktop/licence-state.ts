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
  if (await clockTurnedBack()) return clockBack();
  let mtime = 0;
  try { mtime = (await stat(file)).mtimeMs; } catch { return READ_ONLY("expired", null); }
  if (cache && cache.mtime === mtime) return cache.issuedAt > Date.now() + DAY ? clockBack() : refresh(cache.info);
  const p = await verifyLicence(await readFile(file, "utf8").catch(() => null), process.env.LICENCE_PUBLIC_KEY);
  const info: SubInfo = !p || p.machine !== process.env.DESKTOP_MACHINE_HASH
    ? READ_ONLY("expired", null)
    : { state: "active", readOnly: false, planName: p.plan, periodEnd: p.renewBy, graceUntil: p.graceUntil, daysLeft: null, features: p.features ?? {}, source: "licence", licenceStatus: p.status };
  cache = { mtime, info, issuedAt: p ? new Date(p.issuedAt).getTime() : 0 };
  // a licence issued "tomorrow" means this PC's clock is behind
  return cache.issuedAt > Date.now() + DAY ? clockBack() : refresh(info);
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
let savedAt = 0;
async function clockTurnedBack(now = Date.now()): Promise<boolean> {
  const f = path.join(process.env.DESKTOP_DATA_DIR ?? path.dirname(process.env.DESKTOP_LICENCE_FILE!), "clock.json");
  if (latest == null) latest = await readFile(f, "utf8").then((t) => Number(JSON.parse(t).latest) || 0).catch(() => 0);
  if (now < latest - DAY) return true;
  if (now > latest) {
    latest = now;
    if (now - savedAt > 10 * 60_000) { savedAt = now; await writeFile(f, JSON.stringify({ latest: now })).catch(() => {}); }
  }
  return false;
}
