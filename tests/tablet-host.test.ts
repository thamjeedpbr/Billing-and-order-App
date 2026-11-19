import { afterAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

/**
 * The tablet's back end as it ships (docs/24 §3): android/offline/payload/host.cjs — database, bridge, schema step and
 * app server in one Node process — started here the way the Android app starts it. Needs `pnpm build:android` to have
 * run; skipped otherwise (it is a build of the whole app).
 */
const payload = path.join(process.cwd(), "android", "offline", "payload");
const built = fs.existsSync(path.join(payload, "host.cjs")) && fs.existsSync(path.join(payload, "app", "server.js"));
const run = built ? describe : describe.skip;

const freePort = () => new Promise<number>((res, rej) => {
  const s = net.createServer();
  s.once("error", rej);
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
});

type Host = { child: ChildProcess; lines: string[]; ready: Promise<Record<string, unknown>>; exit: Promise<number | null> };
function start(data: string, port: number): Host {
  // only what the Android app passes — nothing of this computer's environment (no DATABASE_URL, no .env)
  const child = spawn(process.execPath, ["host.cjs"], { cwd: payload, stdio: ["pipe", "pipe", "pipe"],
    env: { PATH: process.env.PATH ?? "", HOME: data, TMPDIR: os.tmpdir(), TABLET_DATA_DIR: data, TABLET_SERVER_DIR: payload, PORT: String(port), HOSTNAME: "127.0.0.1", TABLET_PARENT_PIPE: "1" } as unknown as NodeJS.ProcessEnv }); // Next types NODE_ENV as required
  const lines: string[] = [];
  let buf = "";
  const ready = new Promise<Record<string, unknown>>((res, rej) => {
    const take = (d: Buffer) => {
      buf += d.toString();
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        lines.push(line);
        if (line.startsWith('{"ready"')) res(JSON.parse(line) as Record<string, unknown>);
      }
    };
    child.stdout!.on("data", take); child.stderr!.on("data", take);
    child.once("exit", (code) => rej(new Error(`the host stopped (code ${code}) before it was ready:\n${lines.slice(-8).join("\n")}`)));
  });
  ready.catch(() => {});
  const exit = new Promise<number | null>((res) => child.once("exit", (code) => res(code)));
  return { child, lines, ready, exit };
}

run("tablet host", () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "tablet-host-"));
  const hosts: Host[] = [];
  afterAll(async () => {
    for (const h of hosts) if (h.child.exitCode == null) { h.child.kill("SIGKILL"); await h.exit; }
    fs.rmSync(data, { recursive: true, force: true });
  });

  it("builds the database, serves the app, refuses a second copy, survives a kill and stops when the app closes", async () => {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;

    // first start on an empty tablet: the whole schema is built
    const a = start(data, port); hosts.push(a);
    const first = await a.ready;
    expect(first).toMatchObject({ ready: true, port, updated: true });
    expect(Number(first.flushes)).toBeGreaterThan(0); // commits reach storage
    expect(await (await fetch(`${base}/api/health`)).json()).toMatchObject({ ok: true, db: "up" });
    // a new install has no users: the first screen is the set-up page
    const home = await fetch(`${base}/`, { redirect: "manual" });
    expect(home.status).toBe(307);
    expect(new URL(home.headers.get("location")!, base).pathname).toBe("/login");
    const setup = await fetch(`${base}/setup`);
    expect(setup.status).toBe(200);
    expect(await setup.text()).toContain("Set up");
    // the database is not on a network port: only a socket file in the data folder, and only for this user
    const sock = path.join(data, "run", "pg.sock");
    expect(fs.statSync(sock).isSocket()).toBe(true);
    expect(fs.statSync(sock).mode & 0o077).toBe(0);
    expect(fs.statSync(path.join(data, "secret")).mode & 0o077).toBe(0);

    // two hosts on one data folder would destroy it: the second leaves at once
    const dup = start(data, await freePort()); hosts.push(dup);
    expect(await dup.exit).toBe(5);

    // Android kills it without warning; the next start finds the data whole and has no schema work to do
    a.child.kill("SIGKILL");
    await a.exit;
    const b = start(data, port); hosts.push(b);
    const second = await b.ready;
    expect(second).toMatchObject({ ready: true, updated: false, migrations: first.migrations });
    expect(await (await fetch(`${base}/api/health`)).json()).toMatchObject({ ok: true, db: "up" });

    // the app closing closes the host's stdin: it shuts the database down and leaves cleanly
    b.child.stdin!.end();
    expect(await b.exit).toBe(0);
    expect(b.lines.some((l) => l.includes("stopping (the app closed)"))).toBe(true);
    expect(fs.existsSync(path.join(data, "run", "host.pid"))).toBe(false);
  }, 180_000);
});
