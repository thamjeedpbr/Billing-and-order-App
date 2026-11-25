/**
 * A0 spike, step 3: the Postgres features the app leans on, one by one, through the app's own driver (postgres.js).
 * The test suites already cover most of these in passing; this names them so a miss is easy to read.
 *
 *   SPIKE_DB=postgres://…@127.0.0.1:<port>/<db> \
 *     pnpm exec tsx --tsconfig tsconfig.probe.json spikes/android-offline/03-features.ts      (from the repo root)
 */
import postgres from "postgres";

const url = process.env.SPIKE_DB;
if (!url || !/@127\.0\.0\.1:/.test(url)) throw new Error("SPIKE_DB must be a throwaway database on 127.0.0.1");

const within = <T>(ms: number, p: Promise<T>): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`no answer in ${ms} ms`)), ms))]);

async function main(url: string) {
  const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {}, connect_timeout: 5 });
  const results: Array<{ feature: string; ok: boolean; note: string }> = [];
  const check = async (feature: string, fn: () => Promise<string | void>) => {
    try { results.push({ feature, ok: true, note: (await within(8000, fn())) ?? "" }); }
    catch (e) { results.push({ feature, ok: false, note: String((e as Error).message).slice(0, 140) }); }
  };

  await sql`create table if not exists spike_t (id bigint generated always as identity primary key, n numeric(18,4) not null, j jsonb, total numeric(18,4) generated always as (n * 2) stored, at timestamptz default now())`;
  await sql`truncate spike_t restart identity`;

  await check("numeric(18,4) arithmetic stays exact", async () => {
    const [r] = await sql`select (0.1::numeric(18,4) + 0.2::numeric(18,4))::text as s, (1234567890.1234::numeric(18,4) * 3)::text as m`;
    if (r!.s !== "0.3000" || r!.m !== "3703703670.3702") throw new Error(`got ${r!.s} / ${r!.m}`);
  });
  await check("identity + generated column + jsonb", async () => {
    const [r] = await sql`insert into spike_t (n, j) values (2.5, ${sql.json({ a: [1, 2], b: { c: "x" } })}) returning id::int, total::text, j->'b'->>'c' as c`;
    if (r!.id !== 1 || r!.total !== "5.0000" || r!.c !== "x") throw new Error(JSON.stringify(r));
  });
  await check("plpgsql function + trigger that refuses a row", async () => {
    await sql.unsafe(`create or replace function spike_guard() returns trigger language plpgsql as $$ begin if new.n < 0 then raise exception 'negative not allowed' using errcode = 'P0001'; end if; return new; end $$;
      drop trigger if exists spike_guard_t on spike_t; create trigger spike_guard_t before insert or update on spike_t for each row execute function spike_guard();`);
    const err = await sql`insert into spike_t (n) values (-1)`.then(() => null, (e) => e as { code?: string });
    if (err?.code !== "P0001") throw new Error(`expected P0001, got ${err?.code}`);
  });
  await check("transaction rolls back as a whole", async () => {
    await sql.begin(async (tx) => { await tx`insert into spike_t (n) values (9)`; throw new Error("x"); }).catch(() => {});
    const [r] = await sql`select count(*)::int as c from spike_t where n = 9`;
    if (r!.c !== 0) throw new Error("row survived the rollback");
  });
  await check("select … for update / skip locked (bill numbers, job queue)", async () => {
    await sql.begin(async (tx) => { await tx`select id from spike_t order by id for update`; await tx`select id from spike_t order by id limit 1 for update skip locked`; });
  });
  await check("advisory locks (pg_advisory_xact_lock / pg_advisory_lock)", async () => {
    await sql.begin(async (tx) => { await tx`select pg_advisory_xact_lock(7344, 2)`; });
    await sql`select pg_advisory_lock(7344, 3)`; await sql`select pg_advisory_unlock(7344, 3)`;
  });
  await check("sync cursor: pg_current_xact_id / pg_current_snapshot / xid8", async () => {
    const [r] = await sql`select pg_current_xact_id()::text as x, pg_snapshot_xmin(pg_current_snapshot())::text as xmin, '42'::xid8::text as c`;
    if (!/^\d+$/.test(r!.x) || !/^\d+$/.test(r!.xmin) || r!.c !== "42") throw new Error(JSON.stringify(r));
    return `xid ${r!.x}`;
  });
  await check("set_config per transaction + session_replication_role (sync apply)", async () => {
    await sql.begin(async (tx) => {
      await tx`select set_config('app.sync_origin', 'S1', true)`;
      const [r] = await tx`select current_setting('app.sync_origin', true) as o`;
      if (r!.o !== "S1") throw new Error(`got ${r!.o}`);
      await tx.unsafe("set local session_replication_role = replica");
      await tx`insert into spike_t (n) values (-5)`; // the guard trigger is off while loading
      await tx`delete from spike_t where n = -5`;
    });
  });
  await check("gen_random_uuid + pg_trgm search", async () => {
    await sql`create extension if not exists pg_trgm`; // migration 0000 does this
    const [r] = await sql`select gen_random_uuid()::text as u, similarity('chicken curry cut', 'chiken cury') as s`;
    if (r!.u.length !== 36 || !(Number(r!.s) > 0.2)) throw new Error(JSON.stringify(r));
  });
  await check("row security policy with a restricted role", async () => {
    await sql.unsafe(`do $$ begin if not exists (select 1 from pg_roles where rolname = 'spike_reader') then create role spike_reader; end if; end $$;
      grant select on spike_t to spike_reader; alter table spike_t enable row level security;
      drop policy if exists spike_p on spike_t; create policy spike_p on spike_t for select to spike_reader using (n > 100);`);
    const n = await sql.begin(async (tx) => { await tx.unsafe("set local role spike_reader"); return (await tx`select count(*)::int as c from spike_t`)[0]!.c as number; });
    if (n !== 0) throw new Error(`policy let ${n} rows through`);
  });
  await check("LISTEN / NOTIFY (live updates in setup D)", async () => {
    const l = postgres(url, { prepare: false, max: 1, onnotice: () => {}, connect_timeout: 5 });
    try {
      let heard: (p: string) => void = () => {};
      const got = new Promise<string>((res) => { heard = res; });
      await within(3000, l.listen("spike_ch", (p) => heard(p))); // LISTEN itself must succeed first
      await sql`select pg_notify('spike_ch', 'hello')`;
      const p = await within(3000, got);
      if (p !== "hello") throw new Error(`got ${p}`);
    } finally { await l.end({ timeout: 1 }); }
  });
  await check("COPY … TO STDOUT streaming (the PC's backup format)", async () => {
    const stream = await sql.unsafe("copy spike_t (id, n) to stdout").readable();
    let bytes = 0;
    for await (const c of stream) bytes += (c as Buffer).length;
    if (!bytes) throw new Error("no rows streamed");
    return `${bytes} bytes`;
  });
  await check("a second connection can read while a transaction is open on the first", async () => {
    const b = postgres(url, { prepare: false, max: 1, onnotice: () => {}, connect_timeout: 3 });
    try {
      await within(3000, b`select 1 as one`); // control: the second connection works when no transaction is open
      await sql.begin(async (tx) => {
        await tx`insert into spike_t (n) values (77)`;
        await within(2000, b`select 1 as one`); // real Postgres answers at once; one-session PGlite makes it wait
      });
    } finally { await b.end({ timeout: 1 }).catch(() => {}); }
  });

  await sql.unsafe("drop table if exists spike_t cascade; drop function if exists spike_guard() cascade; drop role if exists spike_reader").catch(() => {});
  const [v] = await sql`select version() as v`;
  console.log(String(v!.v).split(" on ")[0]);
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.feature}${r.note ? `  — ${r.note}` : ""}`);
  console.log(`${results.filter((r) => r.ok).length} of ${results.length} pass`);
  await sql.end({ timeout: 2 });
}
main(url).then(() => process.exit(0), (e) => { console.error("FAILED:", e); process.exit(1); });
