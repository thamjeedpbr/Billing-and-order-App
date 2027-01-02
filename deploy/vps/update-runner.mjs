#!/usr/bin/env node
// /usr/local/lib/billing/update-runner.mjs — the VPS self-update (Super admin › Updates, or `billing-update` on the
// command line). Started by billing-update.path whenever a request lands in /var/lib/billing-update/inbox; runs as
// root inside billing-update.service (low priority, memory-capped) and does ONE request:
//   check     git fetch, then what is new on GitHub since the running version → remote.json
//   update    get the code → install → build → update the databases → restart (release.sh) → done
//   rollback  rollback.sh (the release before, or a named one)
// The website never runs a command: it only drops request.json (and reads status.json / logs / history.jsonl).
// Everything from the repository (git, pnpm, next build, migrations) runs as the unprivileged `billing-build` user;
// only release.sh / rollback.sh (systemctl restart) run as root. No shell is ever given request text.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// BILLING_UPDATE_TEST_ROOT: a dry run of the paths under a scratch folder, as the current user (never set on the server)
const T = process.env.BILLING_UPDATE_TEST_ROOT ?? "";
const SPOOL = `${T}/var/lib/billing-update`;
const INBOX = `${SPOOL}/inbox`;
const LOGS = `${SPOOL}/logs`;
const STATUS = `${SPOOL}/status.json`;
const REMOTE = `${SPOOL}/remote.json`;
const HISTORY = `${SPOOL}/history.jsonl`;
const APP = `${T}/var/www/billing`;
const BUILD_USER = T ? execFileSync("id", ["-un"]).toString().trim() : "billing-build";
const HOME = `${T}/var/lib/billing-build`;
const SRC = `${HOME}/src`;
const NODE_BIN = T ? path.dirname(process.execPath) : "/opt/billing-node/bin";
const ETC = `${T}/etc/billing`;
const KEEP_LOGS = 30;
const KEEP_HISTORY = 200;

const STEPS = {
  update: [["fetch", "Get the code"], ["install", "Install"], ["build", "Build"], ["migrate", "Update databases"], ["restart", "Restart"]],
  check: [["fetch", "Check GitHub"]],
  rollback: [["restart", "Roll back"]],
};

/** KEY=value lines (systemd EnvironmentFile style); comments and blanks skipped, optional quotes removed. */
function readEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
  }
  return out;
}

const conf = { BILLING_REPO: "", BILLING_BRANCH: "main", BUILD_HEAP_MB: "3072", ...readEnvFile(`${ETC}/update.env`) };
const appEnv = readEnvFile(`${ETC}/billing.env`);

function writeText(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o644 });
  fs.renameSync(tmp, file);
}
const writeJson = (file, value) => writeText(file, JSON.stringify(value, null, 2));
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}
const now = () => new Date().toISOString();
const running = () => { try { return fs.readFileSync(`${APP}/current/REVISION`, "utf8").trim() || null; } catch { return null; } };
const releaseName = () => { try { return path.basename(fs.realpathSync(`${APP}/current`)); } catch { return null; } };

// ---- the request ------------------------------------------------------------------------------------------------
/** Read and remove inbox/request.json. Only a small regular file (never a link) — and its text never reaches the status. */
function takeRequest() {
  const file = `${INBOX}/request.json`;
  let st;
  try { st = fs.lstatSync(file); } catch { return null; }
  let text = null;
  if (st.isFile() && st.size <= 4096) {
    try {
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try { text = fs.readFileSync(fd, "utf8"); } finally { fs.closeSync(fd); }
    } catch { text = null; }
  }
  fs.rmSync(file, { force: true });
  let raw;
  try { raw = JSON.parse(text ?? ""); } catch { return { bad: "The request couldn't be read." }; }
  if (!raw || typeof raw !== "object") return { bad: "The request couldn't be read." };
  const action = ["check", "update", "rollback"].includes(raw.action) ? raw.action : null;
  if (!action) return { bad: "Unknown request." };
  const ref = raw.ref == null || raw.ref === "" ? null : String(raw.ref);
  if (ref && !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(ref)) return { bad: "That branch or tag name isn't allowed." };
  const release = raw.release == null || raw.release === "" ? null : String(raw.release);
  if (release && !/^\d{14}-[0-9a-f]{7}$/.test(release)) return { bad: "That release name isn't allowed." };
  const id = typeof raw.id === "string" && /^\d{8}-\d{6}(-[a-z0-9]{1,8})?$/.test(raw.id) ? raw.id : new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const by = String(raw.by ?? "").replace(/[^\p{L}\p{N} .@'()_-]/gu, "").slice(0, 80) || "Unknown";
  return { action, ref, release, id, by };
}

// ---- running things ---------------------------------------------------------------------------------------------
let log = null;
const say = (line) => { log?.write(`${line}\n`); process.stdout.write(`${line}\n`); };

let buildIds = null;
function buildUser() {
  buildIds ??= { uid: Number(execFileSync("id", ["-u", BUILD_USER]).toString().trim()), gid: Number(execFileSync("id", ["-g", BUILD_USER]).toString().trim()) };
  return buildIds;
}
const buildEnv = (extra = {}) => ({
  PATH: `${NODE_BIN}:/usr/local/bin:/usr/bin:/bin`,
  HOME,
  LANG: "C.UTF-8",
  CI: "1", // pnpm: never prompt
  COREPACK_HOME: `${HOME}/.cache/corepack`,
  COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
  GIT_TERMINAL_PROMPT: "0",
  GIT_SSH_COMMAND: `ssh -i ${HOME}/.ssh/id_ed25519 -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=${HOME}/.ssh/known_hosts`,
  ...extra,
});

/**
 * Run a program (no shell). `as: "build"` → as billing-build with its clean environment; "root" → as this runner.
 * Output goes to the log; `capture` also returns stdout. Rejects with { code, signal, tail } on failure.
 */
function run(cmd, args, { as = "build", cwd = SRC, env = {}, capture = false, quiet = false } = {}) {
  return new Promise((resolve, reject) => {
    const opts = { cwd, stdio: ["ignore", "pipe", "pipe"] };
    if (as === "build") Object.assign(opts, buildUser(), { env: buildEnv(env) });
    else opts.env = { ...process.env, PATH: `${NODE_BIN}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, ...env };
    const child = spawn(cmd, args, opts);
    let out = "";
    let tail = "";
    const onData = (chunk, keep) => {
      const s = chunk.toString();
      if (keep) out += s;
      tail = (tail + s).slice(-4000);
      if (!quiet) { log?.write(s); process.stdout.write(s); }
    };
    child.stdout.on("data", (c) => onData(c, capture));
    child.stderr.on("data", (c) => onData(c, false));
    child.on("error", (e) => reject({ code: -1, signal: null, tail: String(e.message) }));
    child.on("close", (code, signal) => (code === 0 ? resolve(out) : reject({ code, signal, tail })));
  });
}
const git = (args, o = {}) => run("git", args, { ...o, capture: true, quiet: o.quiet ?? true }).then((s) => s.trim());
const pnpm = (args, env = {}) => run(`${NODE_BIN}/corepack`, ["pnpm", ...args], { env });

// ---- the status the screen shows --------------------------------------------------------------------------------
let status = null;
function save() { writeJson(STATUS, status); }
function begin(req) {
  status = {
    id: req.id, action: req.action, state: "running", by: req.by, ref: req.ref, release: req.release,
    from: running(), fromRelease: releaseName(), to: null, toSubject: null, startedAt: now(), endedAt: null, step: null, error: null,
    steps: STEPS[req.action].map(([key, label]) => ({ key, label, state: "pending", startedAt: null, endedAt: null })),
    log: `logs/${req.id}.log`,
  };
  save();
}
async function step(key, fn) {
  const s = status.steps.find((x) => x.key === key);
  s.state = "running"; s.startedAt = now(); status.step = key; save();
  say(`==> ${s.label}`);
  try {
    const r = await fn();
    s.state = "done"; s.endedAt = now(); save();
    return r;
  } catch (e) {
    s.state = "failed"; s.endedAt = now();
    e.step = key;
    throw e;
  }
}
function finish(state, error = null) {
  status.state = state; status.error = error; status.endedAt = now(); status.step = null;
  save();
  fs.appendFileSync(HISTORY, `${JSON.stringify(status)}\n`, { mode: 0o644 });
  // the screen shows the last 40 runs: keep KEEP_HISTORY lines, not every run since setup
  const lines = fs.readFileSync(HISTORY, "utf8").split("\n").filter(Boolean);
  if (lines.length > KEEP_HISTORY) writeText(HISTORY, `${lines.slice(-KEEP_HISTORY).join("\n")}\n`);
  // keep the last KEEP_LOGS logs
  const old = fs.readdirSync(LOGS).filter((f) => f.endsWith(".log")).sort().slice(0, -KEEP_LOGS);
  for (const f of old) fs.rmSync(`${LOGS}/${f}`, { force: true });
}

/** A failure in plain words for the screen; the log has the details. */
function explain(e) {
  const t = e?.tail ?? String(e?.message ?? e ?? "");
  if (e?.friendly) return e.friendly;
  if (e?.signal === "SIGKILL" || /JavaScript heap out of memory|Killed/.test(t)) return "The build ran out of memory. Close other work on the server or raise the limit (deploy/vps/UPDATES.md), then try again.";
  if (/Permission denied \(publickey\)|Repository not found|could not read Username/.test(t)) return "GitHub refused the server. Add the server's deploy key to the repository (Settings › Deploy keys), then try again.";
  if (/Could not resolve host|Network is unreachable|Connection timed out/.test(t)) return "The server couldn't reach GitHub or the database. Check its internet connection and try again.";
  if (/ERR_PNPM_OUTDATED_LOCKFILE|frozen-lockfile/.test(t)) return "pnpm-lock.yaml doesn't match package.json. Run pnpm install, commit the lock file and push.";
  if (/Type error:|Failed to compile/.test(t)) return "The code doesn't build. Fix it locally (pnpm build:next), push, then update again.";
  const last = t.trim().split("\n").filter(Boolean).pop() ?? "";
  return last.slice(0, 300) || "It stopped with an error — see the log.";
}

// ---- the work ---------------------------------------------------------------------------------------------------
async function fetchCode() {
  if (!conf.BILLING_REPO) throw { friendly: "No repository set. Put BILLING_REPO in /etc/billing/update.env (see deploy/vps/UPDATES.md)." };
  if (!fs.existsSync(`${SRC}/.git`)) {
    say(`    first run: cloning ${conf.BILLING_REPO}`);
    await run("git", ["clone", "--no-checkout", conf.BILLING_REPO, SRC], { cwd: HOME });
  }
  await run("git", ["fetch", "--prune", "--tags", "--force", "origin"]);
}

/** A branch, tag or commit → the commit, only if it's on GitHub (a branch or tag there contains it). */
async function resolveRef(ref) {
  const r = ref || conf.BILLING_BRANCH;
  for (const candidate of [`refs/remotes/origin/${r}^{commit}`, `refs/tags/${r}^{commit}`]) {
    const sha = await git(["rev-parse", "--verify", "--quiet", candidate]).catch(() => "");
    if (sha) return sha;
  }
  if (/^[0-9a-f]{7,40}$/.test(r)) {
    const sha = await git(["rev-parse", "--verify", "--quiet", `${r}^{commit}`]).catch(() => "");
    if (sha && (await git(["branch", "-r", "--contains", sha]).catch(() => "")) ) return sha;
  }
  throw { friendly: `"${r}" isn't a branch, tag or commit on GitHub.` };
}

/** What is new on GitHub since the running version → remote.json (the screen's "On GitHub" card). */
async function writeRemote() {
  const branch = conf.BILLING_BRANCH;
  const head = await resolveRef(branch);
  const cur = running();
  const known = cur ? await git(["cat-file", "-e", `${cur}^{commit}`]).then(() => true, () => false) : false;
  const range = known ? [`${cur}..${head}`] : ["-n", "10", head];
  const fmt = "--format=%H%x1f%cI%x1f%an%x1f%s";
  const parse = (s) => s.split("\n").filter(Boolean).map((l) => { const [sha, date, author, subject] = l.split("\x1f"); return { sha, date, author, subject }; });
  const commits = parse(await git(["log", fmt, "-n", "50", ...range]));
  const newCount = known ? Number(await git(["rev-list", "--count", `${cur}..${head}`])) : null;
  const migrations = known ? (await git(["diff", "--name-only", cur, head, "--", "drizzle"])).split("\n").filter((f) => /^drizzle\/\d{4}_.*\.sql$/.test(f)).map((f) => path.basename(f)) : [];
  const tags = (await git(["tag", "--sort=-creatordate"])).split("\n").filter(Boolean).slice(0, 10);
  const [headInfo] = parse(await git(["log", fmt, "-n", "1", head]));
  const [runningCommit] = known ? parse(await git(["log", fmt, "-n", "1", cur])) : [null];
  writeJson(REMOTE, { checkedAt: now(), branch, head: headInfo, running: cur, runningKnown: known, runningCommit, newCount, commits, migrations, tags });
  say(`    ${branch} is at ${head.slice(0, 7)}; running ${cur ? cur.slice(0, 7) : "unknown"}${newCount != null ? ` — ${newCount} new` : ""}`);
}

async function doCheck() {
  await step("fetch", async () => { await fetchCode(); await writeRemote(); });
}

async function doUpdate(req) {
  const sha = await step("fetch", async () => {
    await fetchCode();
    const sha = await resolveRef(req.ref);
    status.to = sha; status.toSubject = await git(["log", "-1", "--format=%s", sha]).catch(() => null); save();
    say(`    ${req.ref || conf.BILLING_BRANCH} → ${sha.slice(0, 7)} (running ${status.from ? status.from.slice(0, 7) : "unknown"})`);
    await run("git", ["checkout", "--force", "--detach", sha]);
    await run("git", ["clean", "-ffdx", "-e", "node_modules", "-e", ".next/cache"]);
    return sha;
  });
  await step("install", () => pnpm(["install", "--frozen-lockfile"]));
  await step("build", async () => {
    const pub = { NEXT_PUBLIC_SUPABASE_URL: appEnv.NEXT_PUBLIC_SUPABASE_URL ?? "", NEXT_PUBLIC_SUPABASE_ANON_KEY: appEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "" };
    if (!pub.NEXT_PUBLIC_SUPABASE_URL) throw { friendly: "NEXT_PUBLIC_SUPABASE_URL is missing from /etc/billing/billing.env." };
    // the same key for every release keeps server action ids stable (UPDATES.md); empty = Next makes its own
    const actionsKey = appEnv.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY ?? "";
    await pnpm(["exec", "next", "build"], { ...pub, NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: actionsKey, BUILD_TARGET: "node", SKIP_TYPECHECK: "1", NEXT_TELEMETRY_DISABLED: "1", NODE_OPTIONS: `--max-old-space-size=${Number(conf.BUILD_HEAP_MB) || 3072}` });
    await run("bash", ["deploy/vps/pack.sh"]);
  });
  await step("migrate", async () => {
    // migrations need a direct (session) connection; the app's DATABASE_URL may be the transaction pooler
    const direct = appEnv.DATABASE_DIRECT_URL || appEnv.DATABASE_URL;
    if (!direct) throw { friendly: "DATABASE_URL is missing from /etc/billing/billing.env." };
    const env = { DATABASE_URL: direct, DATABASE_DIRECT_URL: direct, DB_CRED_KEY: appEnv.DB_CRED_KEY ?? "" };
    for (const s of ["db:migrate", "db:custom", "db:migrate:tenants", "db:permissions"]) {
      say(`    pnpm ${s}`);
      await pnpm([s], env);
    }
  });
  await step("restart", async () => {
    await run("bash", [`${SRC}/deploy/vps/release.sh`, `${SRC}/dist/billing.tgz`, sha], { as: "root", cwd: "/" });
  });
  await cleanBuild().catch((e) => say(`    clean-up skipped: ${e?.message ?? e?.tail ?? e}`));
  // the next run uses this version's runner and command (units change only with setup.sh)
  for (const [from, to] of [["deploy/vps/update-runner.mjs", "/usr/local/lib/billing/update-runner.mjs"], ["deploy/vps/billing-update", "/usr/local/bin/billing-update"]]) {
    const src = `${SRC}/${from}`;
    if (fs.existsSync(src) && (!fs.existsSync(to) || !fs.readFileSync(src).equals(fs.readFileSync(to)))) {
      fs.copyFileSync(src, `${to}.new`); fs.chmodSync(`${to}.new`, 0o755); fs.renameSync(`${to}.new`, to);
      say(`    updated ${to}`);
    }
  }
  await writeRemote().catch(() => {});
}

/** Free space this machine reports on the build folder's disk, in MB. */
function freeMb(dir) {
  try { const s = fs.statfsSync(dir); return Math.round((s.bavail * s.bsize) / 1048576); } catch { return null; }
}
/** Size of a folder in MB (du), or 0 when it isn't there. */
async function sizeMb(dir) {
  if (!fs.existsSync(dir)) return 0;
  const out = await run("du", ["-sm", dir], { as: "root", cwd: "/", capture: true, quiet: true }).catch(() => "0");
  return Number(out.split(/\s/)[0]) || 0;
}

/**
 * After a successful release (release.sh already keeps only the live release and the one before it): the build
 * folder's leftovers go too. The bundle and its unpacked copy (dist/), Next's build output (.next/ except its cache,
 * which makes the next build several minutes faster on one core) — release.sh unpacked all of it into releases/.
 * The build cache is dropped once it passes BUILD_CACHE_MAX_MB, and pnpm's store loses packages nothing uses now.
 */
async function cleanBuild() {
  say("==> Clean up the build folder");
  const before = freeMb(HOME);
  fs.rmSync(`${SRC}/dist`, { recursive: true, force: true });
  if (fs.existsSync(`${SRC}/.next`)) {
    for (const f of fs.readdirSync(`${SRC}/.next`)) if (f !== "cache") fs.rmSync(`${SRC}/.next/${f}`, { recursive: true, force: true });
  }
  const cacheMb = await sizeMb(`${SRC}/.next/cache`);
  const maxMb = Number(conf.BUILD_CACHE_MAX_MB) || 2048;
  if (cacheMb > maxMb) {
    say(`    build cache ${cacheMb} MB is over ${maxMb} MB — removed (the next build is slower once)`);
    fs.rmSync(`${SRC}/.next/cache`, { recursive: true, force: true });
  }
  await pnpm(["store", "prune"]).catch(() => say("    pnpm store prune failed — skipped"));
  const after = freeMb(HOME);
  if (before != null && after != null) say(`    ${after - before >= 0 ? `freed ${after - before} MB` : "done"}; ${after} MB free on this disk`);
}

async function doRollback(req) {
  await step("restart", async () => {
    const script = `${APP}/current/deploy/vps/rollback.sh`;
    if (!fs.existsSync(script)) throw { friendly: "There is no release to roll back from." };
    if (req.release && !fs.existsSync(`${APP}/releases/${req.release}`)) throw { friendly: `Release ${req.release} isn't on the server any more.` };
    await run("bash", [script, ...(req.release ? [req.release] : [])], { as: "root", cwd: "/" });
    status.to = running(); save();
  });
}

// ---- main -------------------------------------------------------------------------------------------------------
async function main() {
  fs.mkdirSync(LOGS, { recursive: true });
  // a run cut off by a reboot or a stop: record it as stopped, so the screen doesn't show it running forever
  const last = readJson(STATUS);
  if (last?.state === "running") {
    status = last;
    for (const s of status.steps) if (s.state === "running") s.state = "failed";
    finish("failed", "It was stopped part-way (the server restarted or the update service was stopped). Check the version running, then try again.");
  }
  const req = takeRequest();
  if (!req) return;
  if (req.bad) {
    const id = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    begin({ action: "check", id, by: "Unknown", ref: null, release: null });
    status.steps[0].state = "failed";
    return finish("failed", req.bad);
  }
  log = fs.createWriteStream(`${LOGS}/${req.id}.log`, { flags: "a", mode: 0o644 });
  begin(req);
  say(`${req.action} requested by ${req.by} at ${status.startedAt}`);
  try {
    if (req.action === "check") await doCheck();
    else if (req.action === "update") await doUpdate(req);
    else await doRollback(req);
    say(`==> Done${status.to ? `: ${status.to.slice(0, 7)} is live` : ""}`);
    finish("ok");
  } catch (e) {
    const why = explain(e);
    say(`!! ${why}`);
    const where = status.steps.find((s) => s.key === e?.step)?.label;
    const changed = e?.step === "migrate" ? " The live app is unchanged, but some database updates may have run." : e?.step === "restart" ? " release.sh put the previous version back." : " Nothing changed on the live app.";
    finish("failed", `${where ? `Stopped at ${where}. ` : ""}${why}${req.action === "update" ? changed : ""}`);
  } finally {
    await new Promise((r) => (log ? log.end(r) : r()));
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
