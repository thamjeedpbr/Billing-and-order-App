import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adoptWebBusiness, webBusinessOf } from "@/lib/sync/link-business";
import { linkBusiness } from "@/lib/db/tenant";

// A shop PC numbers its business itself (usually 1); its customer links must carry the website's number (docs/20 §2).
describe("linkBusiness", () => {
  const q = (v: string | null) => ({ execute: async () => (v == null ? [] : [{ v }]) });
  it("is the business's own number on the website", async () => {
    vi.stubEnv("APP_RUNTIME", "");
    expect(await linkBusiness(q("5"), 1)).toBe(1);
    vi.unstubAllEnvs();
  });
  it("is the website's number on a shop PC once sync told it, else its own", async () => {
    vi.stubEnv("APP_RUNTIME", "desktop");
    expect(await linkBusiness(q("5"), 1)).toBe(5);
    expect(await linkBusiness(q(null), 1)).toBe(1);
    vi.unstubAllEnvs();
  });
});

// tests/setup-db.ts sets these to TEST_DATABASE_URL (or "" — the suite skips)
const url = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || "";
const schema = `link_business_${process.pid}`;
describe.skipIf(!url)("customer links made on a shop PC take the website's number", () => {
  let sql: postgres.Sql;
  beforeAll(async () => {
    const admin = postgres(url, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create schema ${schema}`); await admin.end();
    sql = postgres(url, { max: 1, onnotice: () => {}, connection: { search_path: schema } });
    await sql.unsafe(`
      create table sync_meta (key text primary key, value text not null);
      create table documents (id int, business_id bigint, public_id text, type text, sub_type text, source text);
      create table contacts (id int, business_id bigint, public_token text);
      create table repair_jobs (id int, business_id bigint, public_token text);
      create table rental_orders (id int, business_id bigint, public_token text);
      create table feedback (id int, business_id bigint, token text);
      create table investors (id int, business_id bigint, public_token text);`);
    await sql.unsafe(`
      insert into documents values (1, 1, '1-aaa', 'sale', null, 'pos'), (2, 1, 'bbb', 'sale', null, null), (3, 1, '1-ccc', 'sale', null, 'web'),
        (4, 1, '1-ddd', 'purchase', 'used_buy', null), (5, 1, '1-eee', 'expense', null, null), (6, 1, '5-fff', 'sale', null, null);
      insert into contacts values (1, 1, '1-c1'), (2, 1, 'c2'), (3, 1, null);
      insert into repair_jobs values (1, 1, '1-r1'); insert into rental_orders values (1, 1, '1-o1');
      insert into feedback values (1, 1, '1-f1'); insert into investors values (1, 1, null), (2, 1, '1-i2');`);
  });
  afterAll(async () => { await sql?.unsafe(`drop schema ${schema} cascade`); await sql?.end(); });

  it("rewrites the links made so far, once, and keeps web-store orders", async () => {
    expect(await webBusinessOf(sql)).toBeNull();
    expect(await adoptWebBusiness(sql, 5)).toBe(true);
    expect(await webBusinessOf(sql)).toBe(5);
    const docs = await sql<{ id: number; p: string }[]>`select id, public_id as p from documents order by id`;
    expect(docs.map((d) => d.p)).toEqual(["5-aaa", "5-bbb", "1-ccc", "5-ddd", "1-eee", "5-fff"]);
    expect((await sql<{ t: string | null }[]>`select public_token as t from contacts order by id`).map((r) => r.t)).toEqual(["5-c1", "5-c2", null]);
    expect((await sql<{ t: string }[]>`select public_token as t from repair_jobs`)[0]!.t).toBe("5-r1");
    expect((await sql<{ t: string }[]>`select public_token as t from rental_orders`)[0]!.t).toBe("5-o1");
    expect((await sql<{ t: string }[]>`select token as t from feedback`)[0]!.t).toBe("5-f1");
    expect((await sql<{ t: string | null }[]>`select public_token as t from investors order by id`).map((r) => r.t)).toEqual([null, "5-i2"]);
    expect(await adoptWebBusiness(sql, 5)).toBe(false); // already known: nothing to do
    expect(await adoptWebBusiness(sql, undefined)).toBe(false); // an older website sends no number
  });

  it("the website's own fix-up adds the business to links saved without it", async () => {
    const { prefixPublicLinks } = await import("@/lib/services/tenants");
    await sql.unsafe(`truncate documents, rental_orders, investors;
      insert into documents values (1, 7, 'raw1', 'sale', null, null), (2, 7, 'raw2', 'sales_order', null, 'web'), (3, 7, '7-ok', 'sale', null, null);
      insert into rental_orders values (1, 7, 'r1'); insert into investors values (1, 7, null), (2, 7, 'i2');`);
    await prefixPublicLinks(sql);
    expect((await sql<{ p: string }[]>`select public_id as p from documents order by id`).map((r) => r.p)).toEqual(["7-raw1", "raw2", "7-ok"]);
    expect((await sql<{ t: string }[]>`select public_token as t from rental_orders`)[0]!.t).toBe("7-r1");
    expect((await sql<{ t: string | null }[]>`select public_token as t from investors order by id`).map((r) => r.t)).toEqual([null, "7-i2"]);
  });
});
