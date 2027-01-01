import { describe, it, expect, beforeAll, afterAll } from "vitest";
import postgres from "postgres";
import { bootSchema, bootDirect } from "../scripts/desktop-boot";
import { checkDeviceLogin } from "../src/lib/services/tenants";

/**
 * Setup D (docs/24 §2): PCs work straight on a business's own database with a restricted login. On a throwaway
 * database of its own (created on the TEST_DATABASE_URL server): the super admin's check of the PCs' login, and the
 * PC's start-up schema check (same version → go; database older → update once; newer → "update this app").
 */
// tests/setup-db.ts has already set DATABASE_URL to TEST_DATABASE_URL (or "" — then this skips)
const server = process.env.DATABASE_URL ?? "";
const run = server ? describe : describe.skip;

run("setup D — PCs straight on the business database", () => {
  const name = `bo_setup_d_${Date.now()}`;
  const role = `bo_pcs_${Date.now()}`;
  let ownerUrl = "", pcsUrl = "", bareUrl = "", rlsUrl = "", ownUrl = "";
  let admin: postgres.Sql, owner: postgres.Sql;
  let businessId = 0;
  const withDb = (u: string, db: string, user?: string, pw?: string) => { const x = new URL(u); x.pathname = `/${db}`; if (user) { x.username = user; x.password = pw ?? ""; } return x.toString(); };

  beforeAll(async () => {
    admin = postgres(server, { prepare: false, max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    ownerUrl = withDb(server, name);
    await bootSchema(ownerUrl, undefined, "");
    owner = postgres(ownerUrl, { prepare: false, max: 1, onnotice: () => {} });
    const [b] = await owner`insert into businesses (name, settings) values ('T-SetupD', '{"setup":"direct"}'::jsonb) returning id`;
    businessId = Number(b!.id);
    // the guide's restricted login (DirectDatabaseLogin ROLE_SQL), and one with no grants at all
    await admin.unsafe(`create role ${role} login bypassrls password 'pcs-secret'`);
    await admin.unsafe(`create role ${role}_bare login bypassrls password 'bare-secret'`);
    await admin.unsafe(`create role ${role}_rls login password 'rls-secret'`);
    // like Supabase's postgres: no superuser, but creates roles and owns the tables
    await admin.unsafe(`create role ${role}_own login createrole bypassrls password 'own-secret'`);
    await owner.unsafe(`grant usage on schema public, drizzle to ${role};
      grant select, insert, update, delete on all tables in schema public to ${role};
      grant usage, select on all sequences in schema public to ${role};
      grant execute on all functions in schema public to ${role};
      grant select on all tables in schema drizzle to ${role};
      grant usage on schema drizzle to ${role}_bare; grant select on all tables in schema drizzle to ${role}_bare;
      grant select on businesses to ${role}_bare;
      grant usage on schema public, drizzle to ${role}_rls;
      grant select, insert, update, delete on all tables in schema public to ${role}_rls;
      grant usage on schema public, drizzle to ${role}_own;
      grant select, insert, update, delete on all tables in schema public to ${role}_own;`);
    pcsUrl = withDb(server, name, role, "pcs-secret");
    bareUrl = withDb(server, name, `${role}_bare`, "bare-secret");
    rlsUrl = withDb(server, name, `${role}_rls`, "rls-secret");
    ownUrl = withDb(server, name, `${role}_own`, "own-secret");
  }, 120_000);

  afterAll(async () => {
    await owner?.end();
    await admin?.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
    await admin?.unsafe(`drop role if exists ${role}`).catch(() => {});
    await admin?.unsafe(`drop role if exists ${role}_bare`).catch(() => {});
    await admin?.unsafe(`drop role if exists ${role}_rls`).catch(() => {});
    await admin?.unsafe(`drop role if exists ${role}_own`).catch(() => {});
    await admin?.end();
  });

  it("accepts only a restricted login that reaches this business and can write", async () => {
    expect(await checkDeviceLogin(pcsUrl, businessId)).toMatchObject({ ok: true });
    // the owner on a test server is a superuser — never handed to PCs
    expect(await checkDeviceLogin(ownerUrl, businessId)).toMatchObject({ ok: false, error: expect.stringMatching(/superuser/) });
    // Supabase-style owner login (not a superuser): refused too
    expect(await checkDeviceLogin(ownUrl, businessId)).toMatchObject({ ok: false, error: expect.stringMatching(/owner's login/) });
    expect(await checkDeviceLogin(bareUrl, businessId)).toMatchObject({ ok: false, error: expect.stringMatching(/can't write/) });
    // can write but is held back by the tablets' row security (would see no business at all)
    expect(await checkDeviceLogin(rlsUrl, businessId)).toMatchObject({ ok: false, error: expect.stringMatching(/row security/) });
    // another business id: refused before anything else
    expect(await checkDeviceLogin(pcsUrl, businessId + 999)).toMatchObject({ ok: false, error: expect.stringMatching(/doesn't hold this business/) });
  });

  it("the PCs' login saves, until the business moves to its shop PC (docs/40)", async () => {
    const pcs = postgres(pcsUrl, { prepare: false, max: 1, onnotice: () => {} });
    const add = () => pcs`insert into contacts (business_id, kind, display_name, mobile) values (${businessId}, 'customer', 'D', '9999999999')`;
    try {
      await add();
      await owner`insert into sync_closed (business_id) values (${businessId})`;
      await expect(add()).rejects.toThrow("BUSINESS_CLOSED");
    } finally { await owner`delete from sync_closed`; await pcs.end(); }
  });

  it("a PC starts on a database at its own version without changing it", async () => {
    process.exitCode = 0;
    const before = (await owner`select count(*)::int n from drizzle.__drizzle_migrations`)[0]!.n;
    await bootDirect(pcsUrl);
    expect(process.exitCode).toBe(0);
    expect((await owner`select count(*)::int n from drizzle.__drizzle_migrations`)[0]!.n).toBe(before);
  });

  it("a database newer than the app stops the PC with 'update this app'", async () => {
    const [m] = await owner`insert into drizzle.__drizzle_migrations (hash, created_at) values ('future', 99999999999999) returning id`;
    try {
      process.exitCode = 0;
      await bootDirect(pcsUrl);
      expect(process.exitCode).toBe(3);
    } finally {
      await owner`delete from drizzle.__drizzle_migrations where id = ${m!.id}`;
      process.exitCode = 0;
    }
  });

  it("an older database: the restricted login can't update it (4); the owner's can", async () => {
    const [last] = await owner`select id, hash, created_at from drizzle.__drizzle_migrations order by created_at desc limit 1`;
    await owner`delete from drizzle.__drizzle_migrations where id = ${last!.id}`;
    try {
      process.exitCode = 0;
      await bootDirect(pcsUrl);
      // the newest migration is re-run by the PCs' login, which owns no table: it fails and the PC says so (4)
      expect(process.exitCode).toBe(4);
    } finally {
      process.exitCode = 0;
      // put the bookkeeping back as it was (the schema itself never changed)
      if (!(await owner`select 1 from drizzle.__drizzle_migrations where hash = ${last!.hash}`).length) await owner`insert into drizzle.__drizzle_migrations (hash, created_at) values (${last!.hash}, ${last!.created_at})`;
    }
  });
});
