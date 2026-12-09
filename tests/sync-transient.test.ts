import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { isTransientDbError, retryLater } from "../src/lib/sync/transient";
import { AppError } from "../src/lib/errors";

/**
 * A change that can't be saved because the database can't save anything right now (full, read-only, timed out, the
 * connection dropped) fails the whole sync batch so it is sent again — it is never recorded as rejected and skipped
 * (docs/18 §B3a). A change that is wrong in itself still becomes a conflict.
 */
describe("temporary database errors", () => {
  const err = (code: string) => Object.assign(new Error(code), { code });
  it("knows a full / read-only / busy database and a dropped connection", () => {
    for (const c of ["53100", "53200", "53300", "25006", "57014", "57P01", "08006", "58030", "40001", "40P01", "55P03", "CONNECTION_CLOSED", "ECONNRESET"])
      expect(isTransientDbError(err(c)), c).toBe(true);
  });
  it("leaves a row's own problem alone", () => {
    for (const c of ["23505", "23503", "23514", "22P02", "42703", "P0001", "XX000"]) expect(isTransientDbError(err(c)), c).toBe(false);
    expect(isTransientDbError(new Error("no code"))).toBe(false);
    expect(isTransientDbError(null)).toBe(false);
  });
  it("looks through the error's causes", () => {
    expect(isTransientDbError(new Error("wrapped", { cause: err("53100") }))).toBe(true);
  });
  it("gives a message to show, not the generic error", () => {
    expect(retryLater(err("25006"))).toBeInstanceOf(AppError);
    expect(retryLater(err("23505"))).toBeNull();
  });
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("sync apply with a database that can't save right now", () => {
  it("fails the batch (sent again later) instead of rejecting the change; a wrong row is still a conflict", async () => {
    const name = `bo_transient_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    const web = postgres(dbUrl(name), { max: 2, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { apply } = await import("../src/lib/sync/engine");
      await migrateDatabase(web);
      const [biz] = await web<{ id: number; uid: string }[]>`insert into businesses (name) values ('Hub shop') returning id, uid::text as uid`;
      const contact = (name: string) => { const u = crypto.randomUUID(); return { t: "contacts", u, r: { uid: u, business_id: biz!.uid, kind: "customer", display_name: name, mobile: `9${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}` } }; };
      const count = async () => (await web<{ c: number; i: number; n: number }[]>`
        select (select count(*) from sync_conflicts)::int c, (select count(*) from sync_inbox)::int i, (select count(*) from contacts where business_id = ${biz!.id})::int n`)[0]!;
      const before = await count();

      // the database is "full": every new contact fails with disk_full
      await web.unsafe(`create function t_full() returns trigger language plpgsql as $$ begin raise exception 'could not extend file' using errcode = '53100'; end $$`);
      await web.unsafe(`create trigger t_full before insert on contacts for each row execute function t_full()`);
      const batch = [contact("Waiting customer")];
      await expect(apply(web, "S1", batch, biz!.id)).rejects.toThrow(/Nothing is lost/);
      expect(await count()).toEqual(before); // nothing rejected, nothing parked, nothing saved — the PC keeps it

      // space again: the same batch, sent again, lands
      await web.unsafe(`drop trigger t_full on contacts`);
      expect(await apply(web, "S1", batch, biz!.id)).toMatchObject({ applied: 1, conflicts: 0 });
      expect((await count()).n).toBe(before.n + 1);

      // a row that is wrong in itself is still a conflict, and the rest of the batch lands
      await web.unsafe(`create function t_bad() returns trigger language plpgsql as $$ begin if new.display_name = 'Bad' then raise exception 'not allowed' using errcode = '23514'; end if; return new; end $$`);
      await web.unsafe(`create trigger t_bad before insert on contacts for each row execute function t_bad()`);
      const r = await apply(web, "S1", [contact("Bad"), contact("Good")], biz!.id);
      expect(r).toMatchObject({ applied: 1, conflicts: 1 });
      expect((await count()).c).toBe(before.c + 1);
    } finally {
      await web.end();
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end();
    }
  }, 120_000);
});
