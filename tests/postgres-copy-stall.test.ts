import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { createGzip } from "node:zlib";
import { Writable } from "node:stream";

/**
 * patches/postgres@3.4.9.patch: a `copy … to stdout` stream read more slowly than the database sends it pauses the
 * connection; when the pause lands on the last chunk the stream ends paused, nothing resumes it, and the next query on
 * that connection waits for ever. That froze the desktop backup part-way (the next table's COPY never answered) and can
 * do the same to tenant moves and log archives. Uses one temporary table.
 */
const url = process.env.DATABASE_URL ?? ""; // tests/setup-db.ts: the test database, or "" (skipped)
const run = url ? describe : describe.skip;

run("COPY TO stream read slowly", () => {
  it("leaves the connection usable for the next query in the same transaction", async () => {
    const sql = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await sql`create temp table copy_stall as select g as id, md5(g::text) || repeat('x', 200) as v from generate_series(1, 300000) g`;
      const n = await sql.begin("isolation level repeatable read read only", async (tx) => {
        for (let round = 0; round < 8; round++) {
          const stream = await tx.unsafe(`copy copy_stall (id, v) to stdout`).readable();
          // read as desktop-boot.ts backup() does: into gzip, waiting whenever it is full
          const gz = createGzip();
          gz.pipe(new Writable({ write: (_c, _e, done) => done() }));
          for await (const chunk of stream) if (!gz.write(chunk)) await new Promise((r) => gz.once("drain", r));
          gz.end();
        }
        const [r] = await tx<{ n: number }[]>`select 1::int as n`;
        return r!.n;
      });
      expect(n).toBe(1);
    } finally {
      await sql.end({ timeout: 5 });
    }
  }, 30_000); // unpatched it hangs here
});
