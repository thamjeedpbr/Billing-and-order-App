import "../src/lib/env/load";
import { describe, it, expect, vi, afterAll, beforeAll } from "vitest";
import postgres, { type Sql } from "postgres";

vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/**
 * Links to other rows that have no foreign key (docs/18 §B3b, lib/sync/links.ts): a photo's repair job, where a stock
 * transfer goes, a reopened job … Every node numbers its rows itself, so each test compares what the links MEAN on each
 * side (`view`: names, not ids), and the databases number their rows far apart.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  for (let n = 0; ; n++) { const v = await fn(); if (ok(v) || n > 100) return v; await new Promise((r) => setTimeout(r, 100)); }
}

run("links without a foreign key", () => {
  const made: string[] = [], open: Sql[] = [];
  let admin: Sql;
  beforeAll(() => { admin = postgres(url!, { max: 1, onnotice: () => {} }); });
  afterAll(async () => {
    await Promise.all(open.map((c) => c.end()));
    const { closeDbs } = await import("../src/lib/db/client").then((m) => m as { closeDbs?: () => Promise<void> });
    await closeDbs?.();
    for (const n of made) await admin.unsafe(`drop database if exists ${n} with (force)`);
    await admin.end();
  }, 60_000);

  /** A migrated database whose rows are numbered from `first`, as node `node`. */
  async function database(label: string, node: string, first: number) {
    const name = `bo_lk${label}_${Date.now()}`;
    await admin.unsafe(`create database ${name}`);
    made.push(name);
    const db = postgres(dbUrl(name), { max: 2, onnotice: () => {} });
    open.push(db);
    const { migrateDatabase } = await import("../src/lib/db/migrate");
    const { setNode } = await import("../src/lib/sync/node");
    const { seedPermissionRegistry } = await import("../src/lib/services/provision");
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const s = await import("../src/lib/db/schema");
    await migrateDatabase(db);
    if (node !== "W") { await db`update sync_meta set value = 'L' where key = 'node'`; await setNode(db, node); }
    const orm = drizzle(db, { schema: s, casing: "snake_case" });
    await seedPermissionRegistry(orm as never);
    for (const { t } of await db<{ t: string }[]>`select c.table_name as t from information_schema.columns c join information_schema.columns o on o.table_name = c.table_name and o.column_name = 'origin_node'
      where c.table_schema = 'public' and c.column_name = 'id' and c.is_identity = 'YES'`) await db.unsafe(`alter table "${t}" alter column id restart with ${first}`);
    return { name, db, orm };
  }

  /** A business on the website. */
  async function business(orm: never, web: Sql, name: string) {
    const s = await import("../src/lib/db/schema");
    const { provisionBusiness } = await import("../src/lib/services/provision");
    const [b] = await (orm as ReturnType<typeof import("drizzle-orm/postgres-js").drizzle>).insert(s.businesses).values({ name } as never).returning();
    const bid = (b as { id: number }).id;
    await provisionBusiness(orm, bid);
    await web`insert into users (auth_user_id, business_id, username, first_name) values (gen_random_uuid(), ${bid}, ${`owner${bid}`}, 'Owner')`;
    for (const l of ["Main", "Godown"]) await web`insert into locations (business_id, name) values (${bid}, ${l})`;
    await web`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', 'Asha', '9800000001')`;
    return bid;
  }

  /** One of everything that holds such a link, made on node `k` (names start with it). */
  async function shop(db: Sql, bid: number, k: string) {
    const one = async (q: Promise<unknown>) => (await q as Array<{ id: number }>)[0]!.id;
    const u = await one(db`insert into users (auth_user_id, business_id, username, first_name) values (gen_random_uuid(), ${bid}, ${`${k}-staff-${bid}`}, ${`${k}-staff`}) returning id::int as id`);
    const main = await one(db`select id::int as id from locations where business_id = ${bid} and name = 'Main'`), godown = await one(db`select id::int as id from locations where business_id = ${bid} and name = 'Godown'`);
    const c = await one(db`select id::int as id from contacts where business_id = ${bid} and display_name = 'Asha'`), pm = await one(db`select id::int as id from payment_methods where business_id = ${bid} order by id limit 1`);
    const job = (no: string, from: number | null) => one(db`insert into repair_jobs (business_id, location_id, contact_id, job_no, public_token, created_by, reopened_from_job_id, qc)
      values (${bid}, ${main}, ${c}, ${`${k}-${no}`}, ${`${k}-${no}-${crypto.randomUUID()}`}, ${u}, ${from}, ${JSON.stringify({ by: u, ok: true })}::text::jsonb) returning id::int as id`);
    const j1 = await job("J1", null), j2 = await job("J2", j1);
    for (const [e, id] of [["repair_job", j1], ["contact", c], ["staff", u]] as const) await db`insert into attachments (business_id, entity, entity_id, storage_key, file_name, content_type, size) values (${bid}, ${e}, ${id}, ${`${k}-${e}`}, ${`${k}-${e}.jpg`}, 'image/jpeg', 1)`;
    await db`insert into video_evidence (business_id, entity, entity_id, stage, title, provider) values (${bid}, 'repair_job', ${j2}, 'before', ${`${k}-video`}, 'storage')`;
    await db`insert into feedback (business_id, source, source_id, subject, token) values (${bid}, 'repair', ${j1}, ${`${k}-J1`}, ${crypto.randomUUID()})`;
    await db`insert into payments (business_id, direction, payment_method_id, amount, paid_at, created_by, ref_type, ref_id, reference_no) values (${bid}, 'in', ${pm}, 50, now(), ${u}, 'repair_job', ${j2}, ${`${k}-advance`})`;
    await db`insert into audit_logs (business_id, user_id, entity, entity_id, action) values (${bid}, ${u}, 'repair_job', ${j1}, ${`${k}-made`})`;
    const doc = (type: string, no: string, meta: object, parent: number | null = null) => one(db`insert into documents (public_id, business_id, type, status, doc_no, doc_date, created_by, location_id, meta, parent_id)
      values (${`${k}-${no}-${bid}`}, ${bid}, ${type}, ${type === "stock_transfer" ? "received" : "final"}, ${`${k}-${no}`}, now(), ${u}, ${main}, ${JSON.stringify(meta)}::text::jsonb, ${parent}) returning id::int as id`);
    await doc("stock_transfer", "T1", { toLocationId: godown, receivedBy: u, receipts: [{ by: u, note: "half" }, { by: u }], freight: 5 });
    // returns and their bills: enough of them that some return comes before its bill in any copy
    for (let i = 0; i < 8; i++) await doc("sale_return", `R${i}`, {}, await doc("sale", `S${i}`, {}));
    const [ty] = await db<{ id: number }[]>`insert into hr_document_types (business_id, name) values (${bid}, ${`${k}-ID`}) returning id::int as id`;
    const paper = (n: string) => one(db`insert into staff_documents (business_id, user_id, document_type_id, number) values (${bid}, ${u}, ${ty!.id}, ${`${k}-${n}`}) returning id::int as id`);
    const old = await paper("P1"), now = await paper("P2");
    await db`update staff_documents set status = 'replaced', replaced_by_id = ${now} where id = ${old}`;
    const cat = (n: string) => one(db`insert into categories (business_id, name) values (${bid}, ${`${k}-${n}`}) returning id::int as id`);
    await db`insert into scale_devices (business_id, location_id, name, category_ids) values (${bid}, ${main}, ${`${k}-scale`}, ${JSON.stringify([await cat("Meat"), await cat("Fish")])}::text::jsonb)`;
    const al = await one(db`insert into hr_benefit_types (business_id, name, kind) values (${bid}, ${`${k}-Food`}, 'allowance') returning id::int as id`);
    await db`insert into hr_deduction_rules (business_id, name, base_parts, conditions) values (${bid}, ${`${k}-rule`}, ${["basic", `allowance:${al}`]}, ${JSON.stringify([{ field: "location", op: "is", value: [godown] }, { field: "months", op: "in", value: [3] }])}::text::jsonb)`;
    // a branch with its own payment accounts: the setup names the method and the account
    await db`insert into payment_accounts (business_id, name) values (${bid}, ${`${k}-Till`})`;
    await db`insert into payment_methods (business_id, name, code, kind) values (${bid}, ${`${k}-Pay`}, ${`${k}-pay`}, 'other')`;
    await db`insert into locations (business_id, name, default_payment_accounts) values (${bid}, ${`${k}-Branch`}, jsonb_build_object('own', true, 'methods', jsonb_build_array(jsonb_build_object('off', false,
      'methodId', (select id from payment_methods where name = ${`${k}-Pay`} and business_id = ${bid}), 'accountId', (select id from payment_accounts where name = ${`${k}-Till`} and business_id = ${bid})))))`;
    await db`insert into ecom_banners (business_id, image_key, title, link_type, link_ref) values (${bid}, 'x', ${`${k}-banner`}, 'category', (select id::text from categories where name = ${`${k}-Meat`} and business_id = ${bid}))`;
  }

  /** What every link means here, by name. */
  async function view(db: Sql, bid: number) {
    const list = async (q: Promise<unknown>) => (await q as Array<{ v: string }>).map((r) => r.v).sort();
    const user = (x: string) => db.unsafe(`(select first_name from users u where u.id = (${x})::bigint)`);
    return {
      jobs: await list(db`select j.job_no || ' from ' || coalesce(f.job_no, case when j.reopened_from_job_id is null then '-' else 'LOST' end) || ', checked by ' || coalesce(${user("j.qc->>'by'")}, 'LOST') as v from repair_jobs j left join repair_jobs f on f.id = j.reopened_from_job_id where j.business_id = ${bid}`),
      photos: await list(db`select a.file_name || ' of ' || coalesce(case a.entity when 'repair_job' then (select job_no from repair_jobs where id = a.entity_id) when 'contact' then (select display_name from contacts where id = a.entity_id) else (select first_name from users where id = a.entity_id) end, 'LOST') as v from attachments a where a.business_id = ${bid}`),
      videos: await list(db`select v.title || ' of ' || coalesce(j.job_no, 'LOST') as v from video_evidence v left join repair_jobs j on j.id = v.entity_id where v.business_id = ${bid}`),
      feedback: await list(db`select f.subject || ' on ' || coalesce(j.job_no, 'LOST') as v from feedback f left join repair_jobs j on j.id = f.source_id where f.business_id = ${bid}`),
      money: await list(db`select p.reference_no || ' for ' || coalesce(j.job_no, 'LOST') as v from payments p left join repair_jobs j on j.id = p.ref_id where p.business_id = ${bid}`),
      transfers: await list(db`select d.doc_no || ' to ' || coalesce(l.name, 'LOST') || ', received by ' || coalesce(${user("d.meta->>'receivedBy'")}, 'LOST') || ' / ' || coalesce(${user("d.meta->'receipts'->1->>'by'")}, 'LOST') || ' ' || (d.meta->>'freight') as v
        from documents d left join locations l on l.id = (d.meta->>'toLocationId')::bigint where d.business_id = ${bid} and d.type = 'stock_transfer'`),
      returns: await list(db`select d.doc_no || ' of ' || coalesce(p.doc_no, 'LOST') as v from documents d left join documents p on p.id = d.parent_id where d.business_id = ${bid} and d.type = 'sale_return'`),
      papers: await list(db`select d.number || ' now ' || coalesce(n.number, case when d.status = 'replaced' then 'LOST' else '-' end) as v from staff_documents d left join staff_documents n on n.id = d.replaced_by_id where d.business_id = ${bid}`),
      scales: await list(db`select s.name || ': ' || string_agg(coalesce(c.name, 'LOST'), ', ' order by c.name) as v from scale_devices s cross join jsonb_array_elements_text(s.category_ids) i left join categories c on c.id = i::bigint where s.business_id = ${bid} group by s.id, s.name`),
      rules: await list(db`select r.name || ' on ' || coalesce((select name from hr_benefit_types b where 'allowance:' || b.id = r.base_parts[2]), 'LOST') || ' at ' || coalesce((select name from locations l where l.id = (r.conditions->0->'value'->>0)::bigint), 'LOST') || ' ' || (r.conditions->1->'value')::text as v from hr_deduction_rules r where r.business_id = ${bid} and r.name like '%-rule'`),
      banners: await list(db`select b.title || ' → ' || coalesce(c.name, 'LOST') as v from ecom_banners b left join categories c on c.id::text = b.link_ref where b.business_id = ${bid}`),
      branches: await list(db`select l.name || ': ' || coalesce(m.name, 'LOST') || ' into ' || coalesce(a.name, 'LOST') as v from locations l cross join jsonb_array_elements(l.default_payment_accounts->'methods') x
        left join payment_methods m on m.id = (x->>'methodId')::bigint left join payment_accounts a on a.id = (x->>'accountId')::bigint where l.business_id = ${bid}`),
      settings: await list(db`select coalesce(l.name, 'LOST') as v from businesses b left join locations l on l.id = (b.settings->>'registeredLocationId')::bigint where b.id = ${bid}`),
    };
  }
  const log = (db: Sql, bid: number) => db<{ v: string }[]>`select distinct a.action || ' ' || coalesce(j.job_no, 'LOST') as v from audit_logs a left join repair_jobs j on j.id = a.entity_id where a.business_id = ${bid} and a.entity = 'repair_job' order by 1`.then((r) => r.map((x) => x.v));

  it("every synced column that looks like a link is known to sync", async () => {
    const { db } = await database("cat", "W", 1);
    const { readMeta, TYPED_REFS, JSON_REFS, SAME_ID_TABLES } = await import("../src/lib/sync/meta");
    const s = await import("../src/lib/db/schema");
    const meta = await readMeta(db);
    // columns that look like a link and are not one that must travel — say why
    const NOT_A_LINK: Record<string, string> = { "locations.invoice_scheme_id": "nothing writes it", "businesses.country_id": "countries have the same id everywhere" };
    const ints = await db<{ t: string; c: string }[]>`select table_name as t, column_name as c from information_schema.columns where table_schema = 'public' and udt_name in ('int8', 'int4', 'int2') and column_name ~ '(_id|_by)$'`;
    const unknown = ints.filter(({ t, c }) => {
      const m = meta.tables.get(t);
      return m && m.columns.includes(c) && !m.refs.some((r) => r.col === c) && !TYPED_REFS[t]?.some((r) => r.col === c) && !NOT_A_LINK[`${t}.${c}`];
    }).map((x) => `${x.t}.${x.c}`);
    expect(unknown, "an id column without a foreign key: add it to TYPED_REFS (src/lib/sync/meta.ts), or here with the reason").toEqual([]);

    // json and list columns: either JSON_REFS names the ids in them, or there are none
    const NO_IDS = new Set(["audit_logs.changes", "businesses.enabled_modules", "cash_registers.denominations", "cash_registers.summary", "contacts.custom_fields", "custom_field_definitions.options", "delivery_zones.pincodes",
      "delivery_zones.polygon", "display_screens.scope", "display_screens.settings", "document_lines.modifiers", "document_lines.serial_numbers", "document_lines.tax_breakup", "documents.custom_fields", "documents.delivery_address",
      "documents.other_charges", "documents.tax_breakup", "ecom_product_listings.image_keys", "feedback.aspects", "feedback.questions", "hr_deduction_rules.slabs", "hr_eos_rules.resign", "hr_eos_rules.tiers", "kitchen_stations.escalation_minutes",
      "label_templates.fields", "lanes.schedule", "locations.custom_fields", "locations.receipt_printer", "locations.targets" /* amounts by month */, "locations.zatca_address", "money_days.checks" /* names as they were */, "money_days.denominations", "payment_methods.options", "payroll_lines.attendance",
      "print_assignments.heading", "print_template_versions.settings", "print_templates.settings", "production_plans.snapshot" /* holds uids */, "products.custom_fields", "qr_menu_designs.clean" /* the cleaned design: no ids */, "rental_addons.tier_prices", "rental_lines.pricing_breakdown",
      "repair_charge_types.used_for", "repair_jobs.accessories_in", "repair_jobs.condition", "repair_jobs.item_details", "repair_jobs.missing_items", "repair_jobs.problems", "repair_jobs.risks", "repair_layout_versions.design",
      "repair_layouts.design", "scale_devices.sent_snapshot", "scale_devices.settings", "staff_benefits.notified", "staff_documents.notified", "staff_profiles.notified", "staff_profiles.week_off_days", "staff_reminders.notified",
      "sync_reviews.fields" /* uids */, "tax_rules.components", "trips.summary", "used_device_details.condition", "used_device_details.included", "used_device_details.specs", "variations.attribute_values", "variations.combo_items" /* nothing writes it */]);
    const json = await db<{ t: string; c: string }[]>`select table_name as t, column_name as c from information_schema.columns where table_schema = 'public' and (udt_name in ('jsonb', 'json') or data_type = 'ARRAY')`;
    expect(json.filter(({ t, c }) => meta.tables.has(t) && !JSON_REFS[t]?.[c] && !NO_IDS.has(`${t}.${c}`)).map((x) => `${x.t}.${x.c}`),
      "a json column: if it holds ids of other rows add them to JSON_REFS (src/lib/sync/meta.ts), else list it here").toEqual([]);

    // the lists name real columns and tables that sync, and every kind of record is covered
    const known = (t: string, to: string | Record<string, string>) => (typeof to === "string" ? [to] : Object.values(to)).filter((x) => !meta.tables.has(x)).map((x) => `${t} → ${x}`);
    const wrong = [
      ...Object.entries(TYPED_REFS).flatMap(([t, refs]) => refs.flatMap((r) => [...(meta.tables.get(t)?.columns.includes(r.col) ? [] : [`${t}.${r.col}`]), ...(r.when && !meta.tables.get(t)?.columns.includes(r.when) ? [`${t}.${r.when}`] : []), ...known(t, r.to)])),
      ...Object.entries(JSON_REFS).flatMap(([t, cols]) => Object.entries(cols).flatMap(([c, refs]) => [...(meta.tables.get(t)?.columns.includes(c) ? [] : [`${t}.${c}`]), ...refs.flatMap((r) => known(t, r.to))])),
    ];
    expect(wrong).toEqual([]);
    expect(Object.keys(TYPED_REFS.attachments![0]!.to).sort()).toEqual([...s.ATTACHMENT_ENTITIES].sort());
    expect(Object.keys(TYPED_REFS.video_evidence![0]!.to).sort()).toEqual([...s.VIDEO_ENTITIES].sort());
    expect(Object.keys(TYPED_REFS.feedback![0]!.to).sort()).toEqual([...s.FEEDBACK_SOURCES].sort());
    expect(SAME_ID_TABLES.has("countries")).toBe(true);
  }, 120_000);

  it("they mean the same on both sides, in both directions, and older versions can't break them", async () => {
    const { apply, collect, snapshot, SNAP_START, START } = await import("../src/lib/sync/engine");
    const [w, p] = await Promise.all([database("web", "W", 5000), database("pc", "S1", 1)]);
    const web = w.db, pc = p.db;
    // another company on the website: its rows must never be what a link of this one finds
    await shop(web, await business(w.orm as never, web, "Other"), "other");
    const bid = await business(w.orm as never, web, "Links Shop");
    await web`update businesses set settings = settings || jsonb_build_object('registeredLocationId', (select id from locations where name = 'Godown' and business_id = ${bid})) where id = ${bid}`;
    await shop(web, bid, "w");

    // website → PC, in small pages so that many rows come before what they point at
    let pcBid: number | null = null;
    for (let pos: typeof SNAP_START | null = SNAP_START; pos; ) { const page = await snapshot(web, bid, pos, 40); pcBid = (await apply(pc, "W", page.changes, pcBid)).businessId; pos = page.next; }
    const onWeb = await view(web, bid);
    expect(JSON.stringify(onWeb)).not.toContain("LOST");
    expect(await view(pc, pcBid!)).toEqual(onWeb);
    expect(await log(pc, pcBid!)).toEqual(["w-made w-J1"]);
    expect(await pc`select tbl, col from sync_links`).toEqual([]);
    expect(await pc`select error from sync_conflicts`).toEqual([]);

    // PC → website: made offline, sent in one go; a bill touched after its return goes out after it
    await shop(pc, pcBid!, "p");
    await pc`update documents set notes = 'later' where doc_no = 'p-S1'`;
    const out = await until(() => collect(pc, pcBid!, START, (o) => o === null, 10_000), (x) => x.changes.some((c) => c.t === "ecom_banners"));
    // the photo before its job: it waits, then lands with it. The transfer before the staff who received it: it lands, and is completed
    const early = out.changes.filter((c) => c.t === "attachments" || (c.t === "documents" && c.r!.doc_no === "p-T1"));
    const staff = out.changes.filter((c) => c.t === "users");
    expect(await apply(web, "S1", [...early.filter((c) => c.t === "attachments" && c.r!.entity === "repair_job")], bid)).toMatchObject({ applied: 0, waiting: 1 });
    const t1 = early.find((c) => c.t === "documents")!;
    await apply(web, "S1", [{ ...t1, r: { ...t1.r!, created_by: (await web`select uid::text as u from users where business_id = ${bid} limit 1`)[0]!.u } }], bid);
    const t1Meta = async () => (await web`select meta from documents where doc_no = 'p-T1'`)[0]!.meta as { toLocationId: number; receivedBy: number; receipts: Array<{ by: number }> };
    expect(await t1Meta()).toMatchObject({ receivedBy: -1, receipts: [{ by: -1, note: "half" }, { by: -1 }], freight: 5 });
    // sent on from there meanwhile, it says what the links will be
    const [relay] = (await collect(web, bid, START, () => true, 100_000)).changes.filter((c) => c.u === t1.u);
    expect((relay!.r!.meta_uids as Record<string, string>).receivedBy).toBe(staff[0]!.u);
    await apply(web, "S1", staff, bid);
    expect((await t1Meta()).receivedBy).toBeGreaterThan(5000);
    await apply(web, "S1", out.changes.filter((c) => c !== t1), bid);
    await apply(web, "S1", [t1], bid);
    const both = await view(pc, pcBid!);
    expect(both.photos.length).toBe(6);
    expect(JSON.stringify(both)).not.toContain("LOST");
    expect(await view(web, bid)).toEqual(both);
    expect(await log(web, bid)).toEqual(["p-made p-J1", "w-made w-J1"]);
    expect(await web`select tbl, error from sync_conflicts`).toEqual([]);
    expect(await web`select tbl, col from sync_links`).toEqual([]);

    // from an older PC: no uids. What is here keeps its links; what is new has none rather than a wrong one
    const strip = (c: (typeof out.changes)[number]) => ({ ...c, r: Object.fromEntries(Object.entries(c.r!).filter(([k]) => !/_uids?$/.test(k))) });
    const linked = new Set(["attachments", "feedback", "video_evidence", "repair_jobs", "documents", "payments", "staff_documents", "scale_devices", "hr_deduction_rules", "ecom_banners"]);
    const oldRows = out.changes.filter((c) => linked.has(c.t)).map(strip);
    expect(oldRows.length).toBeGreaterThan(20);
    await apply(web, "S1", oldRows, bid);
    expect(await view(web, bid)).toEqual(both);
    const fresh = oldRows.filter((c) => c.t === "attachments" || c.t === "staff_documents" || c.r!.doc_no === "p-T1").map((c) => { const u = crypto.randomUUID(); return { ...c, u, r: { ...c.r!, uid: u, ...(c.t === "documents" ? { public_id: `old-${bid}`, doc_no: "old-T1" } : {}) } }; });
    await apply(web, "S1", fresh, bid);
    expect(await web`select error from sync_conflicts`).toEqual([]);
    const bad = await web<{ n: number }[]>`select count(*)::int as n from attachments where uid = any(${fresh.map((f) => f.u)}::uuid[]) and entity_id > 0`;
    expect(bad[0]!.n).toBe(0);
    expect((await web`select meta from documents where doc_no = 'old-T1'`)[0]!.meta).toMatchObject({ toLocationId: -1, receivedBy: -1, freight: 5 });
    expect((await web`select count(replaced_by_id)::int as n from staff_documents where uid = any(${fresh.map((f) => f.u)}::uuid[])`)[0]!.n).toBe(0);

    // an older receiver ignores the uids: the columns themselves still hold plain ids, as before
    expect(typeof out.changes.find((c) => c.t === "attachments")!.r!.entity_id).toBe("string");

    // the same job asked for feedback on both sides while apart: one question, not a refused row
    for (const [x, id] of [[web, bid], [pc, pcBid!]] as const) await x`insert into feedback (business_id, source, source_id, subject, token) values (${id}, 'repair', (select id from repair_jobs where job_no = 'w-J2'), 'w-J2', ${crypto.randomUUID()})`;
    const asked = await until(() => collect(pc, pcBid!, out.next, (o) => o === null), (x) => x.changes.length > 0);
    await apply(web, "S1", asked.changes, bid);
    expect(await web`select kind, tbl from sync_conflicts`).toEqual([{ kind: "merged", tbl: "feedback" }]);

    // a link taken away stays away
    const [gone] = await pc<{ uid: string }[]>`update staff_documents set replaced_by_id = null, status = 'current' where number = 'p-P1' returning uid::text`;
    const last = await until(() => collect(pc, pcBid!, asked.next, (o) => o === null), (x) => x.changes.length > 0);
    await apply(web, "S1", last.changes, bid);
    expect((await web`select replaced_by_id from staff_documents where uid = ${gone!.uid}`)[0]!.replaced_by_id).toBeNull();
  }, 180_000);

  it("rows exchanged before this version are put right on the website and on every PC, once", async () => {
    const [w, a, b] = await Promise.all([database("rweb", "W", 5000), database("rpc", "S1", 1), database("rpc2", "S2", 90_000)]);
    process.env.DATABASE_URL = dbUrl(w.name); process.env.DATABASE_DIRECT_URL = dbUrl(w.name);
    const { privateKey } = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    process.env.LICENCE_PRIVATE_KEY = Buffer.from(await crypto.subtle.exportKey("pkcs8", privateKey)).toString("base64");
    const s = await import("../src/lib/db/schema");
    const { getControlDb } = await import("../src/lib/db/client");
    const lic = await import("../src/lib/services/licensing");
    const { syncPull, syncPush } = await import("../src/lib/services/sync");
    const { runSync } = await import("../src/lib/sync/client");
    const { TYPED_REFS, JSON_REFS } = await import("../src/lib/sync/meta");
    const web = w.db;
    const bid = await business(w.orm as never, web, "Repair Shop");
    await web`update businesses set settings = settings || jsonb_build_object('registeredLocationId', (select id from locations where name = 'Godown' and business_id = ${bid})) where id = ${bid}`;
    await shop(web, bid, "w");
    const db = await getControlDb();
    const [plan] = await db.insert(s.plans).values({ name: "Sync", setups: ["per_pc"], checkinDays: 30, graceDays: 15, devicesIncluded: 3 }).returning();
    await db.insert(s.subscriptions).values({ businessId: bid, planId: plan!.id, status: "active", periodEnd: new Date(Date.now() + 365 * 86400_000), devicesAllowed: 3 });
    const key = await lic.createActivationKey(bid, { usesAllowed: 3, expiresAt: null, note: null }, null);
    const tokens: string[] = [];
    for (const [n, x] of [a, b].entries()) {
      const d = await lic.activateWithKey(key, { machineHash: String(n + 1).repeat(64), name: `Till ${n + 1}`, platform: "win32", appVersion: "0.1.0" });
      expect(d.nodeCode).toBe(`S${n + 1}`);
      expect((await x.db`select value from sync_meta where key = 'node'`)[0]!.value).toBe(d.nodeCode);
      tokens.push(d.token);
    }
    let old = false; // the website still on the version before
    vi.stubGlobal("fetch", async (u: URL | string, init: RequestInit) => {
      const token = String((init.headers as Record<string, string>).Authorization).replace("Bearer ", ""), body = JSON.parse(String(init.body));
      try {
        if (old && body.refresh === "links") return Response.json({ ok: false, error: "Bad request" }, { status: 400 });
        const out = String(u).endsWith("/api/sync/pull") ? await syncPull(token, body) : String(u).endsWith("/api/sync/push") ? await syncPush(token, body.changes, old ? undefined : body.links, old ? undefined : body.linksDone) : null;
        if (!out) return Response.json({ ok: false, error: "no" }, { status: 404 });
        const j = JSON.parse(JSON.stringify(out));
        if (old) delete j.linksOk;
        return Response.json({ ok: true, ...j });
      } catch (e) { return Response.json({ ok: false, error: (e as Error).message }, { status: 400 }); }
    });
    const sync = async (n: number) => { let r = await runSync([a, b][n]!.db, { appUrl: "https://erp.example.test", token: tokens[n]! }); for (let i = 0; i < 20 && r.ok && (r.phase === "download" || r.more); i++) r = await runSync([a, b][n]!.db, { appUrl: "https://erp.example.test", token: tokens[n]! }); expect(r.error).toBeUndefined(); return r; };
    const state = async (x: Sql) => JSON.parse((await x<{ v: string }[]>`select value as v from sync_meta where key = 'sync.state'`)[0]!.v) as { refreshed: number; push: unknown };
    const views = async () => Promise.all([view(web, bid), view(a.db, (await a.db`select id::int as id from businesses`)[0]!.id), view(b.db, (await b.db`select id::int as id from businesses`)[0]!.id)]);

    // three nodes, each with rows of its own, all in step
    await sync(0); await sync(1);
    await shop(a.db, (await a.db`select id::int as id from businesses`)[0]!.id, "a"); await shop(b.db, (await b.db`select id::int as id from businesses`)[0]!.id, "b");
    await until(async () => { await sync(0); await sync(1); return views(); }, (v) => v.every((x) => x.jobs.length === 6));
    await sync(0); await sync(1);
    const right = (await views())[0];
    expect(JSON.stringify(right)).not.toContain("LOST");
    expect(await views()).toEqual([right, right, right]);

    // as the version before left them: each row holds, everywhere, the ids of the node that made it; a return lost its bill
    const cols = [...new Set([...Object.keys(TYPED_REFS), ...Object.keys(JSON_REFS)])].filter((t) => t !== "businesses").map((t) => [t, [...(TYPED_REFS[t] ?? []).map((r) => r.col), ...Object.keys(JSON_REFS[t] ?? {})]] as const);
    const dbs: Record<string, Sql> = { W: web, S1: a.db, S2: b.db };
    const outdated = async () => {
      for (const [from, src] of Object.entries(dbs)) for (const [to, dst] of Object.entries(dbs)) {
        if (from === to) continue;
        await dst.begin(async (tx) => {
          await tx`set local session_replication_role = replica`;
          for (const [t, cs] of cols) {
            const rows = await src.unsafe<{ j: string }[]>(`select jsonb_build_object('uid', uid, ${cs.map((c) => `'${c}', ${c}`).join(", ")})::text as j from ${t} where coalesce(origin_node, 'W') = $1`, [from]);
            await tx.unsafe(`update ${t} x set ${cs.map((c) => `${c} = r.${c}`).join(", ")} from jsonb_populate_recordset(null::${t}, $1::text::jsonb) r where r.uid = x.uid`, [`[${rows.map((r) => r.j).join(",")}]`]);
          }
          await tx`update documents set parent_id = null where type = 'sale_return' and doc_no like '%R3' and coalesce(origin_node, 'W') = ${from}`;
          if (from === "W") await tx`update businesses set settings = settings || jsonb_build_object('registeredLocationId', ${(await src`select settings->>'registeredLocationId' as v from businesses where id = ${bid}`)[0]!.v}::text::bigint)`;
          await tx`delete from sync_meta where key like 'links.ok.%'`;
          if (to !== "W") await tx`update sync_meta set value = jsonb_set(value::jsonb, '{refreshed}', '7')::text where key = 'sync.state'`;
        });
      }
    };
    await outdated();
    for (const v of await views()) expect(JSON.stringify(v)).toContain("LOST");

    // the PC updated first: nothing is asked of an older website, and bills still sync
    old = true;
    await sync(0);
    expect((await state(a.db)).refreshed).toBe(7);
    expect(await web`select 1 as x from sync_meta where key like 'links.ok.%'`).toHaveLength(0);
    // before S1's rows are put right the website does not vouch for them
    const { snapshot, SNAP_START } = await import("../src/lib/sync/engine");
    const copy = (await snapshot(web, bid, SNAP_START, 100_000)).changes.filter((c) => c.t === "attachments");
    expect(copy.map((c) => [c.r!.origin_node, !!c.r!.entity_uid]).filter(([o, has]) => (o === "W") !== has)).toEqual([]);
    old = false;

    // S1 updates: its own rows are right on the website, the website's are right on S1 — S2's not yet
    await sync(0);
    const [w1, a1] = await views();
    const of = (v: typeof w1, k: string) => Object.values(v).flat().filter((x) => x.startsWith(`${k}-`) && x !== `${k}-T1`);
    expect(of(w1!, "a")).toEqual(of(right, "a"));
    expect(of(a1!, "w")).toEqual(of(right, "w"));
    expect(a1!.settings).toEqual(["Godown"]);
    expect(of(w1!, "b").join()).toContain("LOST");
    expect((await state(a.db)).refreshed).toBe(14);

    // S2 updates; then everything is right everywhere
    await until(async () => { await sync(1); await sync(0); return views(); }, (v) => !JSON.stringify(v).includes("LOST"));
    expect(await views()).toEqual([right, right, right]);
    for (const x of Object.values(dbs)) { expect(await x`select tbl, error from sync_conflicts where kind = 'rejected'`).toEqual([]); expect(await x`select tbl, col from sync_links`).toEqual([]); }

    // only once: the next runs carry nothing
    await sync(0); await sync(1);
    expect(await sync(0)).toMatchObject({ pulled: 0, pushed: 0 });
    expect(await sync(1)).toMatchObject({ pulled: 0, pushed: 0 });
    vi.unstubAllGlobals();
  }, 240_000);
});
