/**
 * The tablet and the website (docs/24 §3.3f): what the desktop shell does for a shop PC (desktop/src/main.ts startSync,
 * desktop/src/licence.ts renew), done here because on a tablet this program is the shell's other half.
 *
 * The Android app activates the tablet on the website (/api/licence/activate — the admin's sign-in or an activation
 * key, exactly as a PC) and keeps what it gets: the signed licence in <data>/licence.txt, the device token encrypted
 * with the Android Keystore. It hands this program the token, the website address, the licence's public key and the
 * tablet's id in the environment:
 *   DESKTOP_APP_URL, DESKTOP_DEVICE_TOKEN, LICENCE_PUBLIC_KEY, DESKTOP_MACHINE_HASH
 * From then on this side:
 *   - gives the database the tablet's bill series (the licence's node: S1, S2 …) before anything is billed,
 *   - on a plan with cloud sync, downloads the whole business before the app is shown (an empty tablet must never
 *     offer to set up a business of its own), then sends what the tablet makes within seconds and pulls the
 *     website's changes every minute — through the app server's /api/sync/run, the same code a PC runs,
 *   - renews the licence when it starts and every 6 hours whenever the website answers.
 * No licence file = not activated: the app runs on its own with no licence check (development builds only).
 */
import fs from "node:fs";
import path from "node:path";
import { verifyLicence, type LicencePayload } from "../src/lib/licence/licence";

export type Cloud = {
  appUrl: string | null;
  token: string | null;
  licenceFile: string;
  licence: LicencePayload | null; // verified and issued to this tablet
  /** the plan includes cloud sync and the tablet can reach it */
  syncs: boolean;
};

const SYNC_SETUPS = ["hub_sync", "per_pc"];
const TOKEN = /^[A-Za-z0-9_-]{40,60}$/;

/** What this tablet is to the website, from the licence file and the environment. Null = not activated. */
export async function readCloud(dataDir: string): Promise<Cloud | null> {
  const licenceFile = path.join(dataDir, "licence.txt");
  let text: string;
  try { text = fs.readFileSync(licenceFile, "utf8").trim(); } catch { return null; }
  const key = process.env.LICENCE_PUBLIC_KEY, machine = process.env.DESKTOP_MACHINE_HASH;
  if (!key || !machine) throw new Error("the tablet is activated but LICENCE_PUBLIC_KEY / DESKTOP_MACHINE_HASH are not set");
  const p = await verifyLicence(text, key);
  const licence = p && p.machine === machine ? p : null; // a licence for another device: the app server makes it read-only
  const token = process.env.DESKTOP_DEVICE_TOKEN && TOKEN.test(process.env.DESKTOP_DEVICE_TOKEN) ? process.env.DESKTOP_DEVICE_TOKEN : null;
  const appUrl = process.env.DESKTOP_APP_URL && /^https?:\/\//.test(process.env.DESKTOP_APP_URL) ? process.env.DESKTOP_APP_URL : null;
  return { appUrl, token, licenceFile, licence, syncs: !!(licence && token && appUrl && licence.setups?.some((x) => SYNC_SETUPS.includes(x))) };
}

/** Write the licence so the app server never reads half a file (it re-reads it when the file changes). */
export function saveLicence(file: string, licence: string) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, licence, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** A fresh licence from the website; quiet when offline (the licence's grace days cover that). */
export async function renew(cloud: Cloud, appVersion: string, log: (l: string) => void): Promise<boolean> {
  if (!cloud.appUrl || !cloud.token) return false;
  try {
    const r = await fetch(new URL("/api/licence/renew", cloud.appUrl), {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${cloud.token}` },
      body: JSON.stringify({ appVersion }), signal: AbortSignal.timeout(20_000),
    });
    const j = (await r.json().catch(() => null)) as { ok?: boolean; licence?: string; error?: string } | null;
    if (j?.ok && j.licence) { saveLicence(cloud.licenceFile, j.licence); return true; }
    if (j?.error) log(`licence renewal: ${j.error}`);
  } catch { /* offline */ }
  return false;
}

type SyncRun = { ok: boolean; phase?: "download" | "synced"; pulled?: number; pushed?: number; error?: string; busy?: boolean } | null;

/**
 * Cloud sync through the app server. `download()` resolves once the business is on the tablet (it keeps trying, and
 * reports how far it got); `start()` then keeps it in step. Same timing as a PC without the website's ping channel:
 * the tablet's own saves are looked for every 3 s and go up at once, the website's changes come down every minute.
 */
export function cloudSync(o: { base: string; jobSecret: string; appUrl: string; token: string; progress: (step: string, extra?: { ownData?: boolean }) => void; log: (l: string) => void }) {
  const once = (budgetMs?: number): Promise<SyncRun> => fetch(`${o.base}/api/sync/run`, {
    method: "POST", headers: { Authorization: `Bearer ${o.jobSecret}`, "Content-Type": "application/json" },
    body: JSON.stringify({ appUrl: o.appUrl, token: o.token, budgetMs }),
  }).then((r) => r.json() as Promise<SyncRun>).catch(() => null);

  const download = async () => {
    let got = 0;
    for (;;) {
      const r = await once(120_000);
      got += r?.pulled ?? 0;
      if (r?.ok && r.phase === "download") { o.progress(`Downloading your business… ${got.toLocaleString("en")} records`); continue; }
      if (r?.ok) return got;
      if (r?.busy) { await new Promise((ok) => setTimeout(ok, 1000)); continue; }
      // the first download can't be skipped: an empty tablet would offer to set up a business of its own
      if (/already has its own data/.test(r?.error ?? "")) {
        // set up on its own before it was activated: the app offers to clear it (never done without the shop's yes)
        o.progress("This tablet already has a business of its own, set up before it was activated. To work with the website it must start empty.", { ownData: true });
      } else o.progress(`Can't download your business yet: ${r?.error ?? "the app didn't answer"}. Trying again in 30 seconds…`);
      await new Promise((ok) => setTimeout(ok, 30_000));
    }
  };

  const timers: NodeJS.Timeout[] = [];
  let running = false, again = false, lastRun = 0, lastError = "";
  const sync = async () => {
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        const r = await once();
        lastRun = Date.now();
        const err = r && !r.ok ? r.error ?? "sync failed" : "";
        if (err && err !== lastError) o.log(`sync: ${err}`);
        lastError = err;
      } while (again);
    } finally { running = false; }
  };
  const pending = () => fetch(`${o.base}/api/sync/pending`, { headers: { Authorization: `Bearer ${o.jobSecret}` } })
    .then((r) => r.json() as Promise<{ pending?: boolean }>).then((j) => { if (j.pending) void sync(); }).catch(() => {});

  const start = () => {
    timers.push(setInterval(() => void pending(), 3_000));
    timers.push(setInterval(() => { if (Date.now() - lastRun >= 60_000) void sync(); }, 15_000));
    void sync();
  };
  const stop = () => { for (const t of timers) clearInterval(t); };
  return { download, start, stop, runNow: sync };
}
