import "../src/lib/env/load";
import Module from "node:module";
import path from "node:path";
import postgres from "postgres";

/**
 * pnpm branch:report — who is left without a branch by the "every branch is the Admin's only" rule
 * (modules/permissions-roles.md §Branch access, migration 0114). Reads only: every query runs in a READ ONLY
 * transaction. Works before and after the migration: before it, the three ready-made roles are read as if they had
 * already lost their all-branch permissions. Lists, for the shared database and every business with its own:
 *  1. people who sign in, aren't Admin and have no shop ticked (they would see almost nothing);
 *  2. people who go from every branch to the ticked ones;
 *  3. roles a business made itself that still open every branch (left alone — the owner's choice).
 */
// the services carry Next's "server-only" marker (as in migrate-tenants.ts)
const resolve = (Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string })._resolveFilename;
(Module as unknown as { _resolveFilename: typeof resolve })._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? path.join(__dirname, "stubs", "server-only.ts") : resolve.call(this, req, ...rest);
};

type Person = { bid: number; business: string; uid: number; name: string; username: string | null; roles: string | null; shops: number; ticked: string | null; ticked_n: number; had_all: boolean; keeps_all: boolean; one_shop_tick: boolean };
type OwnRole = { bid: number; business: string; role: string; people: number };

async function read(url: string, ssl: "require" | undefined, only: number | null, skip: number[]) {
  const client = postgres(url, { prepare: false, max: 1, connect_timeout: 15, onnotice: () => {}, ssl });
  try {
    return await client.begin("read only", async (sql) => {
      const biz = only != null ? sql`b.id = ${only}` : skip.length ? sql`b.id not in ${sql(skip)}` : sql`true`;
      const people = await sql<Person[]>`
        with p as (
          select b.id::int as bid, b.name as business, u.id::int as uid, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name, u.username,
            (select string_agg(r.name, ', ' order by r.name) from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id) as roles,
            (select count(*)::int from locations l where l.business_id = b.id and l.deleted_at is null) as shops,
            (select string_agg(l.name, ', ' order by l.name) from user_locations ul join locations l on l.id = ul.location_id where ul.user_id = u.id and l.deleted_at is null) as ticked,
            (select count(*)::int from user_locations ul join locations l on l.id = ul.location_id where ul.user_id = u.id and l.deleted_at is null) as ticked_n,
            array(select distinct rp.permission_key from user_roles ur join role_permissions rp on rp.role_id = ur.role_id where ur.user_id = u.id) as now_keys,
            array(select distinct rp.permission_key from user_roles ur join roles r on r.id = ur.role_id join role_permissions rp on rp.role_id = r.id where ur.user_id = u.id and r.name not in ('Manager', 'Accountant', 'Viewer')) as later_keys,
            array(select o.permission_key from user_permission_overrides o where o.user_id = u.id and o.effect = 'allow') as allowed,
            array(select o.permission_key from user_permission_overrides o where o.user_id = u.id and o.effect = 'deny') as denied
          from users u join businesses b on b.id = u.business_id
          where ${biz} and u.deleted_at is null and u.is_active and u.allow_login and not u.is_super_admin
            and not exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id and r.is_system)),
        k as (select p.*,
            exists (select 1 from unnest(now_keys || allowed) x where x in ('location.access_all', 'report.view_all_locations') and x <> all (denied)) as had_all,
            exists (select 1 from unnest(later_keys || allowed) x where x in ('location.access_all', 'report.view_all_locations') and x <> all (denied)) as keeps_all,
            ('location.access_all' = any (later_keys || allowed) and 'location.access_all' <> all (denied)) as works_everywhere,
            exists (select 1 from unnest(now_keys) x where x in ('location.access_all', 'report.view_all_locations')) as role_all from p)
        select bid, business, uid, name, username, roles, shops, ticked, ticked_n, had_all, keeps_all, (shops = 1 and ticked_n = 0 and role_all) as one_shop_tick
        from k where not works_everywhere and (ticked_n = 0 or (had_all and not keeps_all and ticked_n < shops)) order by bid, name`;
      const own = await sql<OwnRole[]>`
        select b.id::int as bid, b.name as business, r.name as role, (select count(*)::int from user_roles ur join users u on u.id = ur.user_id and u.deleted_at is null and u.is_active where ur.role_id = r.id) as people
        from roles r join businesses b on b.id = r.business_id
        where ${biz} and r.deleted_at is null and not r.is_system and r.name not in ('Manager', 'Accountant', 'Viewer')
          and exists (select 1 from role_permissions rp where rp.role_id = r.id and rp.permission_key in ('location.access_all', 'location.overview', 'report.view_all_locations')) order by 1, 3`;
      const [n] = await sql<{ n: number }[]>`select count(*)::int as n from businesses b where ${biz}`;
      return { people: [...people], own: [...own], businesses: n!.n };
    });
  } finally { await client.end({ timeout: 5 }); }
}

async function main() {
  const { open } = await import("../src/lib/db/secret-box");
  const { tlsFor } = await import("../src/lib/services/tenants");
  const control = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL!;
  const c = postgres(control, { prepare: false, max: 1, connect_timeout: 15, onnotice: () => {} });
  const tenants = await c<{ business_id: string; kind: string; url: string | null }[]>`select business_id, kind, coalesce(direct_url_sealed, url_sealed) as url from tenant_databases order by business_id`;
  await c.end({ timeout: 5 });
  // a business with its own database is read there; one that works offline only has its users on its shop PC
  const results = await Promise.all([
    read(control, undefined, null, tenants.map((t) => Number(t.business_id))).then((r) => ({ where: "shared database", r })),
    ...tenants.map(async (t) => {
      const where = `business ${t.business_id}'s own database`;
      if (t.kind !== "cloud" || !t.url) return { where, error: "offline only: its users are on its shop PC" };
      try { const url = await open(t.url); return { where, r: await read(url, tlsFor(url), Number(t.business_id), []) }; }
      catch (e) { return { where, error: `NOT CHECKED — ${e instanceof Error ? e.message || e.name : String(e)}` }; }
    }),
  ]);
  for (const x of results) console.log(`${x.where}: ${"error" in x ? x.error : `${x.r!.businesses} business(es) read`}`);
  const people = results.flatMap((x) => ("r" in x && x.r ? x.r.people : [])), own = results.flatMap((x) => ("r" in x && x.r ? x.r.own : []));
  const line = (p: Person) => `  [${p.bid}] ${p.business} · ${p.name}${p.username ? ` (${p.username})` : ""} · ${p.roles ?? "no role"} · ${p.ticked ?? "nothing ticked"} (${p.ticked_n} of ${p.shops})`;
  const show = (title: string, list: string[]) => { console.log(`\n${title}: ${list.length || "none"}`); for (const l of list) console.log(l); };
  show("No branch ticked — tick their branches (Settings › Users)", people.filter((p) => p.ticked_n === 0 && !p.one_shop_tick).map(line));
  show("No branch ticked, one-shop business — the update ticks that shop", people.filter((p) => p.one_shop_tick).map(line));
  show("From every branch to the ticked ones", people.filter((p) => p.ticked_n > 0).map(line));
  show("Roles the business made itself that still open every branch (not changed)", own.map((r) => `  [${r.bid}] ${r.business} · ${r.role} · ${r.people} people`));
  if (results.some((x) => "error" in x && x.error!.startsWith("NOT CHECKED"))) process.exitCode = 1;
}
main().catch((e) => { console.error(e); process.exit(1); });
