import "../src/lib/env/load";
import { afterAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";

/**
 * docs/31 §A5 — the main database's own backup: dumped, encrypted, saved to two stores (in-memory S3 behind `fetch`),
 * read back, and restored into a second empty database with the same rows in every table.
 */
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), requireSuperAdmin: async () => ({ user: { id: 1 }, business: null }) }));
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

const s3 = new Map<string, Uint8Array>();
let broken = "";
async function fake(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const req = input instanceof Request ? input : new Request(input, init);
  const u = new URL(req.url);
  const k = u.host + u.pathname;
  if (broken && u.host.startsWith(broken)) return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
  if (req.method === "PUT") { s3.set(k, new Uint8Array(await req.arrayBuffer())); return new Response(""); }
  if (req.method === "DELETE") { s3.delete(k); return new Response(null, { status: 204 }); }
  const f = s3.get(k);
  return f ? new Response(f as BodyInit) : new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
}

run("platform backup", () => {
  const made: string[] = [];
  afterAll(async () => {
    vi.unstubAllGlobals();
    const sql = postgres(url!, { max: 1, onnotice: () => {} });
    await sql`delete from backup_targets where business_id = 0`;
    await sql`delete from backup_runs where business_id = 0`;
    for (const name of made) await sql.unsafe(`drop database if exists "${name}" with (force)`);
    await sql.end();
  });

  it("saves an encrypted copy to every place and restores it into an empty database", async () => {
    process.env.DB_CRED_KEY ??= Buffer.alloc(32, 7).toString("base64");
    vi.stubGlobal("fetch", fake);
    const admin = await import("../src/lib/services/platform-backup-admin");
    const { backupPlatform, platformBackupFile, platformRuns } = await import("../src/lib/services/platform-backup");

    expect((await backupPlatform()).ok).toBe(false); // nowhere to save it
    for (const host of ["one", "two"]) {
      const r = await admin.addPlatformStore({ preset: "other", endpoint: `https://${host}.example.com`, region: "us-east-1", bucket: "platform", accessKeyId: "key", secret: "secret", pathStyle: true });
      expect(r).toMatchObject({ ok: true });
    }
    expect(await backupPlatform()).toMatchObject({ ok: false, error: "Set a passphrase first" });
    await admin.savePlatformPassphrase({ passphrase: "a long enough passphrase" });

    expect(await backupPlatform({ manual: true })).toMatchObject({ ok: true, copies: 2 });
    const runs = (await platformRuns()).filter((r) => r.status === "ok");
    expect(runs).toHaveLength(2);
    expect(runs.every((r) => r.encrypted && r.checkOk)).toBe(true);

    // one place refusing: the other still gets its copy
    broken = "two";
    expect(await backupPlatform({ manual: true })).toMatchObject({ ok: false, copies: 1 });
    broken = "";

    const file = (await platformBackupFile(runs[0]!.id))!;
    const { decryptBackup, readBackup } = await import("../src/lib/files/backup-format");
    const gz = await decryptBackup(file.body, "a long enough passphrase");
    const counts = (await readBackup(gz)).counts;
    expect(counts.businesses).toBeGreaterThan(0);

    const name = `restore_${Date.now()}`;
    made.push(name);
    const sql = postgres(url!, { max: 1, onnotice: () => {} });
    await sql.unsafe(`create database "${name}"`);
    await sql.end();
    const { restoreDatabase } = await import("../src/lib/files/platform-dump");
    const res = await restoreDatabase(gz, dbUrl(name));
    expect(res.rows).toBeGreaterThan(0);

    const back = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    for (const [table, n] of Object.entries(counts)) {
      const [c] = await back.unsafe<{ n: number }[]>(`select count(*)::int as n from "${table}"`);
      expect([table, c!.n]).toEqual([table, n]);
    }
    // new rows continue after the copied ids
    const [b] = await back.unsafe<{ next: string; top: string }[]>(`select nextval(pg_get_serial_sequence('businesses', 'id')) as next, (select max(id) from businesses) as top`);
    expect(Number(b!.next)).toBeGreaterThan(Number(b!.top));
    await back.end();

    await expect(restoreDatabase(gz, dbUrl(name))).rejects.toThrow(/isn't empty/);
  }, 180_000);
});
