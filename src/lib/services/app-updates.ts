"use server";
import { open, readFile, readdir, rename, stat, writeFile, access, constants } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { AppError, superAction } from "@/lib/actions";
import { requireSuperAdmin, type Session } from "@/lib/auth/session";
import { getControlDb, schema as s } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import { logPlatform } from "@/lib/db/log";

/**
 * Super admin › Updates (deploy/vps/UPDATES.md, mock-up docs/mockups/super-admin-updates.html). The VPS updates itself
 * from GitHub: this screen only READS what billing-update.service writes (status.json, remote.json, history.jsonl,
 * logs/) and DROPS a request into inbox/ — it never runs a command. Elsewhere (Cloudflare, `pnpm dev`, desktop) there
 * is no spool folder and the screen says so.
 */
const SPOOL = () => process.env.BILLING_UPDATE_DIR || "/var/lib/billing-update";
/** the release folder this server runs from (systemd's WorkingDirectory=/var/www/billing/current, resolved at start) */
const RELEASE_DIR = () => process.env.BILLING_RELEASE_DIR || process.cwd();

export type StepState = "pending" | "running" | "done" | "failed";
export type UpdateRun = {
  id: string; action: "check" | "update" | "rollback"; state: "running" | "ok" | "failed"; by: string;
  ref: string | null; release: string | null; from: string | null; fromRelease: string | null; to: string | null; toSubject?: string | null;
  startedAt: string; endedAt: string | null; step: string | null; error: string | null;
  steps: Array<{ key: string; label: string; state: StepState; startedAt: string | null; endedAt: string | null }>;
  log: string;
};
export type Commit = { sha: string; date: string; author: string; subject: string };
export type RemoteInfo = {
  checkedAt: string; branch: string; head: Commit; running: string | null; runningKnown: boolean; runningCommit?: Commit | null;
  newCount: number | null; commits: Commit[]; migrations: string[]; tags: string[];
};
export type UpdatesView = {
  available: boolean;
  running: { sha: string | null; release: string | null; releasedAt: string | null };
  previous: string | null;
  status: UpdateRun | null;
  remote: RemoteInfo | null;
  history: UpdateRun[];
  log: string[];
  waiting: boolean;
};

async function json<T>(file: string): Promise<T | null> {
  try { return JSON.parse(await readFile(file, "utf8")) as T; } catch { return null; }
}
async function exists(p: string) { try { await access(p); return true; } catch { return false; } }

/** The spool is there and the app may drop a request (the VPS, after setup.sh). */
async function available() {
  try { await access(path.join(SPOOL(), "inbox"), constants.W_OK); return true; } catch { return false; }
}

/** releases/20261118161200-c3d73b0 → 2026-11-18 16:12:00 (server time) */
function releasedAt(name: string | null) {
  const m = name && /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)-[0-9a-f]{7}$/.exec(name);
  return m ? new Date(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!).toISOString() : null;
}

/** The last lines of a run's log (at most 64 KB read). */
async function logTail(run: UpdateRun | null, lines = 60): Promise<string[]> {
  if (!run || !/^logs\/[\w-]+\.log$/.test(run.log)) return [];
  try {
    // a runtime path (the VPS spool): without the comment the build copies the whole project into the server bundle
    const file = path.join(/*turbopackIgnore: true*/ SPOOL(), run.log);
    const f = await open(/*turbopackIgnore: true*/ file, "r");
    try {
      const { size } = await f.stat();
      const len = Math.min(size, 64 * 1024);
      const buf = Buffer.alloc(len);
      await f.read(buf, 0, len, size - len);
      // progress bars rewrite their line with \r: keep the last version of each
      return buf.toString("utf8").split("\n").map((l: string) => l.split("\r").filter(Boolean).pop() ?? "").slice(-lines);
    } finally { await f.close(); }
  } catch { return []; }
}

async function view(): Promise<UpdatesView> {
  const dir = RELEASE_DIR();
  const release = path.basename(dir);
  const sha = (await readFile(path.join(dir, "REVISION"), "utf8").catch(() => "")).trim() || null;
  const running = { sha, release: releasedAt(release) ? release : null, releasedAt: releasedAt(release) };
  if (!(await available())) return { available: false, running, previous: null, status: null, remote: null, history: [], log: [], waiting: false };

  const spool = SPOOL();
  const status = await json<UpdateRun>(path.join(spool, "status.json"));
  const remote = await json<RemoteInfo>(path.join(spool, "remote.json"));
  const history = (await readFile(path.join(spool, "history.jsonl"), "utf8").catch(() => ""))
    .split("\n").filter(Boolean).slice(-40).reverse()
    .flatMap((l) => { try { return [JSON.parse(l) as UpdateRun]; } catch { return []; } })
    .filter((r) => r.action !== "check");
  // the release before this one (what Roll back goes to): the newest other folder in releases/
  let previous: string | null = null;
  if (running.release) {
    const all = await readdir(path.dirname(dir)).catch(() => [] as string[]);
    previous = all.filter((n) => n !== running.release && releasedAt(n)).sort().pop() ?? null;
  }
  return { available: true, running, previous, status, remote, history: history.slice(0, 20), log: await logTail(status), waiting: await exists(path.join(spool, "inbox", "request.json")) };
}

export async function updatesView(): Promise<UpdatesView> {
  await requireSuperAdmin();
  return view();
}

/** What the screen polls while a run is going: the run, its log, and (when it ends) the rest. */
export const updateProgress = superAction({
  schema: z.object({}),
  run: async () => view(),
});

/** Leave a request for billing-update.service (written whole, then renamed, so it never reads half a file). */
async function request(session: Session, body: { action: "check" | "update" | "rollback"; ref?: string | null; release?: string | null }) {
  if (!(await available())) throw new AppError("Updates from GitHub work on the VPS only (deploy/vps/UPDATES.md).");
  const spool = SPOOL();
  const inbox = path.join(spool, "inbox");
  const cur = await json<UpdateRun>(path.join(spool, "status.json"));
  if (cur?.state === "running") throw new AppError(cur.action === "check" ? "Still checking GitHub — a moment." : "An update is running. Wait for it to finish.");
  if (await exists(path.join(inbox, "request.json"))) throw new AppError("A request is already waiting for the update service.");
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const id = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}-web`;
  const by = `${session.user.firstName ?? ""} ${session.user.lastName ?? ""}`.trim() || session.user.email || "Super admin";
  const tmp = path.join(inbox, `.request-${crypto.randomUUID().slice(0, 8)}.tmp`);
  await writeFile(tmp, JSON.stringify({ ...body, id, by }), { mode: 0o640 });
  await rename(tmp, path.join(inbox, "request.json"));
  if (body.action !== "check") {
    await withBusiness(null, async () => {
      const db = await getControlDb();
      await logPlatform(db, { businessId: 0, userId: session.user.id, entity: "app_update", entityId: 0, action: body.action === "update" ? "update_started" : "rollback_started", changes: { id, ref: body.ref ?? null, release: body.release ?? null } });
    });
  }
  return { id };
}

export const checkForUpdates = superAction({
  schema: z.object({}),
  run: async (_input, session) => request(session, { action: "check" }),
});

export const startUpdate = superAction({
  schema: z.object({ ref: z.string().trim().max(100).regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, "A branch, tag or commit").nullable() }),
  run: async ({ ref }, session) => request(session, { action: "update", ref }),
});

export const rollBack = superAction({
  schema: z.object({ release: z.string().regex(/^\d{14}-[0-9a-f]{7}$/).nullable() }),
  run: async ({ release }, session) => {
    if (release) {
      const dir = path.join(path.dirname(RELEASE_DIR()), release);
      if (!(await stat(dir).then((x) => x.isDirectory(), () => false))) throw new AppError("That release isn't on the server any more.");
    }
    return request(session, { action: "rollback", release });
  },
});

/** One run's whole log (the last 400 lines), for Past updates › Log. */
export const updateLog = superAction({
  schema: z.object({ id: z.string().regex(/^\d{8}-\d{6}(-[a-z0-9]{1,8})?$/) }),
  run: async ({ id }) => ({ lines: await logTail({ log: `logs/${id}.log` } as UpdateRun, 400) }),
});
