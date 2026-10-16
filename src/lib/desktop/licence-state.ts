import "server-only";
import { readFile, stat } from "node:fs/promises";
import { licenceState, verifyLicence } from "@/lib/licence/licence";
import type { SubInfo } from "@/lib/platform/subscription";

/**
 * The desktop app's plan standing comes from its licence (docs/19 §6), not from a subscriptions table: Electron hands the
 * local server the licence file, the public key and this PC's id. A licence that is missing, not ours, or for another
 * PC means read-only. Re-read when the file changes (background renewals). No file configured = development bypass.
 */
let cache: { mtime: number; info: SubInfo } | null = null;
const READ_ONLY = (state: SubInfo["state"], planName: string | null): SubInfo => ({ state, readOnly: true, planName, periodEnd: null, graceUntil: null, daysLeft: 0, features: {}, source: "licence" });

export async function desktopLicenceSub(): Promise<SubInfo | null> {
  const file = process.env.DESKTOP_LICENCE_FILE;
  if (!file) return null;
  let mtime = 0;
  try { mtime = (await stat(file)).mtimeMs; } catch { return READ_ONLY("expired", null); }
  if (cache && cache.mtime === mtime) return refresh(cache.info);
  const p = await verifyLicence(await readFile(file, "utf8").catch(() => null), process.env.LICENCE_PUBLIC_KEY);
  const info: SubInfo = !p || p.machine !== process.env.DESKTOP_MACHINE_HASH
    ? READ_ONLY("expired", null)
    : { state: "active", readOnly: false, planName: p.plan, periodEnd: p.renewBy, graceUntil: p.graceUntil, daysLeft: null, features: p.features ?? {}, source: "licence", licenceStatus: p.status };
  cache = { mtime, info };
  return refresh(info);
}

/** Dates move on even when the file doesn't: work out today's state from the cached licence. */
function refresh(info: SubInfo): SubInfo {
  if (!info.periodEnd || !info.graceUntil) return info;
  const st = licenceState({ status: info.licenceStatus ?? "active", renewBy: info.periodEnd, graceUntil: info.graceUntil } as never);
  if (st.state === "valid") return { ...info, state: "active", readOnly: false, daysLeft: st.daysLeft };
  if (st.state === "grace") return { ...info, state: "past_due", readOnly: false, daysLeft: st.daysLeft };
  return { ...info, state: info.licenceStatus === "revoked" || info.licenceStatus === "suspended" ? "suspended" : "expired", readOnly: true, daysLeft: 0 };
}
