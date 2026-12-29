import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { mapFileHeader, readPrice, samePrice } from "../src/lib/repair-price-shape";
import * as rp from "../src/lib/services/repair-prices";
import { addLine, addDeviceToBatch, addToBatchSchema, createJobs, createJobsSchema, lineInSchema, searchParts } from "../src/lib/services/repair";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/** Repairs › Repair prices: the list, its permissions, the ready-made phones, Excel, and what a job is charged. Rolled back. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
const ALL = PERMISSIONS.map((p) => p.key).filter((k) => k !== "repair.view_assigned_only");

type X = { bid: number; session: Session; labour: number; diag: number; b2b: number; customer: (group?: number | null, customerGroup?: number | null) => Promise<number>; without: (...keys: string[]) => Session; only: (...keys: string[]) => Session };
async function inRollback(fn: (tx: Tx, x: X) => Promise<void>, repair: Record<string, unknown> = {}) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => {
      h.tx = tx;
      const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!, bid = business.id;
      const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
      const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
      const make = (keys: string[]) => ({ user, business: { ...business, enabledModules: { ...(business.enabledModules ?? {}), repair: true }, settings: { ...(business.settings ?? {}), repair } }, permissions: new Set(keys), denied: new Set<string>(), locationIds: [Number(loc!.id)] }) as unknown as Session;
      const session = make(ALL);
      // this list starts empty whatever the test database holds
      await tx.execute(sql`delete from repair_model_charges where business_id = ${bid}`); await tx.execute(sql`delete from repair_models where business_id = ${bid}`); await tx.execute(sql`delete from repair_brands where business_id = ${bid}`);
      await tx.execute(sql`update repair_charge_types set deleted_at = now() where business_id = ${bid} and deleted_at is null`);
      await tx.execute(sql`update locations set default_price_group_id = null where business_id = ${bid} and default_price_group_id is not null`);
      const types = await rp.saveChargeTypes(tx, session, rp.saveChargeTypesSchema.parse({ charges: [{ name: "Labour" }, { name: "Diagnosis", onNewJobs: false }] }));
      const [g] = await tx.insert(schema.priceGroups).values({ businessId: bid, name: `B2B ${Math.random()}` }).returning();
      await fn(tx, { bid, session, labour: types[0]!.id, diag: types[1]!.id, b2b: g!.id,
        customer: async (group = null, customerGroup = null) => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, price_group_id, customer_group_id) values (${bid}, 'customer', 'RP', '9000077777', ${group}, ${customerGroup}) returning id`))[0]!.id),
        without: (...keys) => make(ALL.filter((k) => !keys.includes(k))), only: (...keys) => make(keys) });
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}
const save = (tx: Tx, session: Session, v: unknown) => rp.saveRepairPrices(tx, session, rp.saveRepairPricesSchema.parse(v));
const list = (tx: Tx, session: Session, q: Partial<rp.RepairPriceQuery> = {}) => rp.listRepairPrices(tx, session, { category: "phone", ...q });
const phone = (name: string, prices: Record<string, string> = {}) => ({ category: "phone", brand: "Apple", name, prices });
const jobs = (contactId: number, devices: Array<Record<string, unknown>>) => createJobsSchema.parse({ contactId, devices });
const lines = async (tx: Tx, jobId: number) => (await tx.execute<{ d: string; p: string }>(sql`select l.description as d, l.unit_price_inc::float::text as p from document_lines l join repair_jobs j on j.sale_document_id = l.document_id where j.id = ${jobId} order by l.line_no`)).map((r) => `${r.d} ${r.p}`);
const job = async (tx: Tx, id: number) => (await tx.select().from(schema.repairJobs).where(sql`id = ${id}`))[0]!;

describe("prices as typed and the Excel columns", () => {
  it("reads amounts and finds columns", () => {
    expect(readPrice("1,250.50")).toEqual({ ok: true, value: "1250.5" });
    expect(readPrice("")).toEqual({ ok: true, value: "" });
    for (const bad of ["abc", "-5", "1e30"]) expect(readPrice(bad).ok).toBe(false);
    expect(samePrice("450.0000", "450")).toBe(true); expect(samePrice("", "0")).toBe(false);
    const types = [{ id: 1, name: "Labour" }, { id: 2, name: "Screen - front" }], groups = [{ id: 0, name: "Normal" }, { id: 7, name: "B2B" }];
    expect(mapFileHeader(["ref", "Brand", "MODEL", "labour - normal", "Labour – B2B", "Screen – front – B2B", "Notes", "Labour"], types, groups)).toEqual(["ref", "brand", "model", "1:0", "1:7", "2:7", "", ""]);
  });
});

run("repair prices", () => {
  it("saves new, renamed, removed models and prices together", () => inRollback(async (tx, { session, labour, diag, b2b }) => {
    await save(tx, session, { add: [phone("iPhone 13", { [`${labour}:0`]: "500", [`${labour}:${b2b}`]: "400" }), phone("iPhone 5"), phone("Old")] });
    let r = await list(tx, session);
    expect(r.rows.map((m) => m.name)).toEqual(["iPhone 5", "iPhone 13", "Old"]); // numbers sort as numbers
    expect((await list(tx, session, { bare: true })).rows.map((m) => m.name)).toEqual(["iPhone 5", "Old"]);
    expect((await list(tx, session, { search: "apple 13" })).total).toBe(1);
    const id = (n: string) => r.rows.find((m) => m.name === n)!.id;
    await expect(save(tx, session, { add: [phone("IPHONE 13")] })).rejects.toThrow("already in the list");
    await save(tx, session, { add: [phone("Old", { [`${diag}:0`]: "99.5" })], change: [{ id: id("Old"), remove: true }, { id: id("iPhone 5"), name: "iPhone 5s", prices: { [`${labour}:0`]: "300" } }, { id: id("iPhone 13"), prices: { [`${labour}:${b2b}`]: null } }] });
    r = await list(tx, session);
    expect(r.rows.map((m) => [m.name, ...Object.values(m.prices)])).toEqual([["iPhone 5s", "300.0000"], ["iPhone 13", "500.0000"], ["Old", "99.5000"]]);
    expect(() => rp.saveRepairPricesSchema.parse({ add: [phone("X", { "1:0": "-1" })] })).toThrow();
  }));

  it("each kind of change has its own permission, and prices are hidden without theirs", () => inRollback(async (tx, { session, without, only, labour, b2b }) => {
    await save(tx, session, { add: [phone("iPhone 13", { [`${labour}:0`]: "500", [`${labour}:${b2b}`]: "400" })] });
    const [m] = (await list(tx, session)).rows, id = m!.id, { RP } = rp;
    const no = (key: string, v: unknown) => expect(save(tx, without(key), v)).rejects.toThrow(key);
    await no(RP.add, { add: [phone("New")] });
    await no(RP.rename, { change: [{ id, name: "Other" }] });
    await no(RP.remove, { change: [{ id, remove: true }] });
    await no(RP.change, { change: [{ id, prices: { [`${labour}:0`]: "1" } }] });
    await no(RP.groups, { change: [{ id, prices: { [`${labour}:${b2b}`]: "1" } }] });
    await no(RP.see, { change: [{ id, prices: { [`${labour}:0`]: "1" } }] });
    await no(RP.open, { change: [{ id, name: "Other" }] });
    await expect(list(tx, without(RP.open))).rejects.toThrow(RP.open);
    expect((await list(tx, without(RP.see))).rows[0]!.prices).toEqual({});
    expect((await list(tx, without(RP.groups))).rows[0]!.prices).toEqual({ [`${labour}:0`]: "500.0000" });
    expect((await rp.repairPriceOptions(tx, without(RP.groups))).groups).toEqual([{ id: 0, name: "Normal" }]);
    await expect(rp.renameBrand(tx, without(RP.rename), { id: m!.brandId, name: "X" })).rejects.toThrow(RP.rename);
    await expect(rp.removeBrand(tx, without(RP.remove), { id: m!.brandId })).rejects.toThrow(RP.remove);
    await expect(rp.saveChargeTypes(tx, without(RP.charges), { charges: [] })).rejects.toThrow(RP.charges);
    await expect(rp.addPhoneList(tx, without(RP.readyList), { brands: ["Apple"] })).rejects.toThrow(RP.readyList);
    await expect(rp.repairPriceExport(tx, without(RP.download), { category: "phone" })).rejects.toThrow(RP.download);
    await expect(rp.previewRepairFile(tx, without(RP.upload), [["Ref"], ["x"]])).rejects.toThrow(RP.upload);
    await expect(rp.quickAddBrand(tx, only("repair.create"), { name: "Zed" })).rejects.toThrow(RP.add);
    // another company sees and changes nothing
    const other = { ...session, business: { ...session.business!, id: -1 } } as Session;
    expect((await list(tx, other)).total).toBe(0);
    await expect(save(tx, other, { change: [{ id, name: "Mine" }] })).rejects.toThrow("removed meanwhile");
  }));

  it("the ready-made phones twice: no duplicates, and the shop's own changes stay", () => inRollback(async (tx, { session }) => {
    await save(tx, session, { add: [phone("IPHONE 13")] }); // typed by the shop before
    const first = await rp.addPhoneList(tx, session, { brands: ["Apple"] });
    expect(first.added).toBeGreaterThan(30);
    expect((await rp.addPhoneList(tx, session, { brands: ["Apple"] })).added).toBe(0);
    const all = (await list(tx, session, { pageSize: 200 })).rows, id = (n: string) => all.find((m) => m.name.toLowerCase() === n.toLowerCase())!.id;
    expect(all.filter((m) => m.name.toLowerCase() === "iphone 13").map((m) => m.name)).toEqual(["IPHONE 13"]);
    expect(all.every((m) => !Object.keys(m.prices).length)).toBe(true); // names only
    await save(tx, session, { add: [phone("My phone")], change: [{ id: id("iPhone 12"), name: "iPhone twelve" }, { id: id("iPhone 11"), remove: true }] });
    expect((await rp.addPhoneList(tx, session, { brands: ["Apple"] })).added).toBe(0);
    const names = (await list(tx, session, { pageSize: 200 })).rows.map((m) => m.name);
    expect(names).toEqual(expect.arrayContaining(["My phone", "iPhone twelve"]));
    expect(names).not.toContain("iPhone 12"); expect(names).not.toContain("iPhone 11");
    // the brand removed: it comes back only when ticked again, as it was
    await rp.removeBrand(tx, session, { id: all[0]!.brandId });
    expect((await rp.phoneListBrands(tx, session)).brands.find((b) => b.name === "Apple")!.removed).toBe(true);
    await rp.addPhoneList(tx, session, { brands: ["Apple"] });
    expect((await list(tx, session, { pageSize: 200 })).rows.map((m) => m.name).sort()).toEqual([...names].sort());
  }));

  it("the ready-made file has no doubles of its own", async () => {
    const { default: phones } = await import("../src/data/repair-phones.json");
    const keys = phones.brands.flatMap((b) => b.models.map((m) => rp.modelSeedKey(b.name, m)));
    expect(new Set(keys).size).toBe(keys.length);
    expect(phones.brands.every((b) => b.name.length <= 80 && b.models.every((m) => m.trim() === m && m.length <= 120))).toBe(true);
  });

  it("Excel: download, change, upload; twice makes no duplicates; problem rows are skipped", () => inRollback(async (tx, { session, without, labour, diag, b2b }) => {
    await save(tx, session, { add: [phone("iPhone 13", { [`${labour}:0`]: "500" }), phone("iPhone 14")] });
    const out = await rp.repairPriceExport(tx, session, { category: "phone" });
    const table = [out.header, ...out.rows].map((r) => r.map((c) => String(c ?? "")));
    expect((await rp.previewRepairFile(tx, session, table))).toMatchObject({ new: 0, change: 0, same: 2, problems: 0 });
    const col = (label: string) => table[0]!.findIndex((h) => h.startsWith(label)), row = (cells: Record<number, string>) => table[0]!.map((_, i) => cells[i] ?? "");
    table[1]![3] = "iPhone 13 (2021)"; table[1]![col("Labour – B2B")] = "450"; table[1]![col("Labour – Normal")] = ""; // emptied: stays
    const cat = table[1]![1]!;
    table[2] = row({ 1: cat, 2: "apple", 3: "IPHONE 14", [col("Labour – Normal")]: "600" }); // no Ref: found by name
    table.push(row({ 1: cat, 2: "Zed", 3: "One", [col("Diagnosis – Normal")]: "50" }), row({ 1: cat, 2: "Zed", 3: "Two", [col("Labour – Normal")]: "abc" }), row({ 1: "Spaceship", 2: "Zed", 3: "Three" }));
    const seen = await rp.previewRepairFile(tx, session, table);
    expect(seen).toMatchObject({ new: 1, change: 2, problems: 2 });
    expect((await list(tx, session)).rows.map((m) => m.name)).toEqual(["iPhone 13", "iPhone 14"]); // nothing saved yet
    await rp.applyRepairFile(tx, session, table);
    const after = async () => (await list(tx, session)).rows.map((m) => [m.brand, m.name, m.prices]);
    const want = [["Apple", "iPhone 13 (2021)", { [`${labour}:0`]: "500.0000", [`${labour}:${b2b}`]: "450.0000" }], ["Apple", "iPhone 14", { [`${labour}:0`]: "600.0000" }], ["Zed", "One", { [`${diag}:0`]: "50.0000" }]];
    expect(await after()).toEqual(want);
    expect(await rp.applyRepairFile(tx, session, table)).toMatchObject({ new: 0, change: 0, problems: 2 });
    expect(await after()).toEqual(want);
    // the rights count row by row; without "see prices" the file holds none
    const t2 = [table[0]!, row({ 1: cat, 2: "Zed", 3: "Four" }), row({ 1: cat, 2: "Zed", 3: "One", [col("Labour – Normal")]: "70" })];
    expect(await rp.previewRepairFile(tx, without(rp.RP.add), t2)).toMatchObject({ new: 0, change: 1, problems: 1 });
    expect(await rp.previewRepairFile(tx, without(rp.RP.change), t2)).toMatchObject({ new: 1, change: 0, problems: 1 });
    expect((await rp.repairPriceExport(tx, without(rp.RP.see), { category: "phone" })).header).toEqual(["Ref", "Category", "Brand", "Model"]);
    expect((await rp.repairPriceExport(tx, without(rp.RP.groups), { category: "phone" })).header.length).toBe(6);
  }));

  it("the customer's price: own group, customer group, branch, Normal", () => inRollback(async (tx, { bid, session, customer, labour, diag, b2b }) => {
    await save(tx, session, { add: [phone("iPhone 13", { [`${labour}:0`]: "500", [`${labour}:${b2b}`]: "400", [`${diag}:0`]: "100" })] });
    const [cg] = await tx.insert(schema.customerGroups).values({ businessId: bid, name: `CG ${Math.random()}`, priceGroupId: b2b }).returning();
    const loc = session.locationIds[0]!, ask = async (contactId: number, model = "iphone 13") => (await rp.jobCharges(tx, bid, { contactId, locationId: loc, brand: "apple", model, deviceType: "phone" })).charges.map((c) => [c.name, c.amount, c.normal, c.onNewJobs]);
    const plain = await customer(), group = [["Labour", "400", false, true], ["Diagnosis", "100", true, false]], normal = [["Labour", "500", false, true], ["Diagnosis", "100", false, false]];
    expect(await ask(plain)).toEqual(normal);
    expect(await ask(await customer(b2b))).toEqual(group);
    expect(await ask(await customer(null, cg!.id))).toEqual(group);
    expect(await ask(plain, "iPhone 99")).toEqual([]);
    await tx.execute(sql`update locations set default_price_group_id = ${b2b} where id = ${loc}`);
    expect(await ask(plain)).toEqual(group);
    await tx.execute(sql`update price_groups set is_active = false where id = ${b2b}`);
    expect(await ask(plain)).toEqual(normal);
  }));

  it("ticked charges go on the job's bill and make the estimate; the server decides the price", () => inRollback(async (tx, { session, without, only, customer, labour, diag, b2b }) => {
    await save(tx, session, { add: [phone("iPhone 13", { [`${labour}:0`]: "500", [`${labour}:${b2b}`]: "400" })] });
    const C = await customer(b2b), dev = { brand: "Apple", model: "iPhone 13", charges: [{ chargeTypeId: labour }] };
    const a = (await createJobs(tx, session, jobs(C, [dev]))).ids[0]!;
    expect(await lines(tx, a)).toEqual(["Labour 400"]); expect(Number((await job(tx, a)).estimate)).toBe(400);
    // front desk: only "create"; another amount doesn't count without repair.edit_price
    const desk = only("repair.create", "repair.view_all");
    const b = (await createJobs(tx, desk, jobs(C, [{ ...dev, estimate: "450" }]))).ids[0]!;
    expect(await lines(tx, b)).toEqual(["Labour 400"]); expect(Number((await job(tx, b)).estimate)).toBe(450);
    const low = (await createJobs(tx, desk, jobs(C, [{ ...dev, charges: [{ chargeTypeId: labour, amount: "1" }] }]))).ids[0]!;
    expect(await lines(tx, low)).toEqual(["Labour 400"]);
    const c = (await createJobs(tx, session, jobs(C, [{ ...dev, charges: [{ chargeTypeId: labour, amount: "350" }] }]))).ids[0]!;
    expect(await lines(tx, c)).toEqual(["Labour 350"]);
    await expect(createJobs(tx, session, jobs(C, [{ ...dev, charges: [{ chargeTypeId: diag }] }]))).rejects.toThrow("Enter the Diagnosis charge");
    // + Labour on the job, and an item added to the batch
    await addLine(tx, without("repair.edit_price"), lineInSchema.parse({ jobId: a, kind: "labour", chargeTypeId: labour, quantity: 2 }));
    expect(await lines(tx, a)).toEqual(["Labour 400", "Labour 400"]);
    const add = await addDeviceToBatch(tx, session, addToBatchSchema.parse({ jobId: b, device: dev })) as { id: number };
    expect(await lines(tx, add.id)).toEqual(["Labour 400"]);
    // a later price change leaves these jobs alone
    await save(tx, session, { change: [{ id: (await list(tx, session)).rows[0]!.id, prices: { [`${labour}:${b2b}`]: "999" } }] });
    expect(await lines(tx, b)).toEqual(["Labour 400"]);
  }));

  it("labour on a warranty job is free when the shop's rule says so", () => inRollback(async (tx, { session, customer, labour }) => {
    await save(tx, session, { add: [phone("iPhone 13", { [`${labour}:0`]: "500" })] });
    const C = await customer(), imei = "351234567890123";
    const old = (await createJobs(tx, session, jobs(C, [{ brand: "Apple", model: "iPhone 13", imei }]))).ids[0]!;
    await tx.execute(sql`update repair_jobs set status = 'delivered', delivered_at = now(), warranty_until = current_date + 30 where id = ${old}`);
    const again = (await createJobs(tx, session, jobs(C, [{ brand: "Apple", model: "iPhone 13", imei, warrantyClaim: true, charges: [{ chargeTypeId: labour }] }]))).ids[0]!;
    expect((await job(tx, again)).isWarranty).toBe(true);
    expect(await lines(tx, again)).toEqual(["Labour 0"]); expect((await job(tx, again)).estimate).toBeNull();
  }, { warrantyLabour: "free" }));

  it("a part on a job costs what the customer's price group pays", () => inRollback(async (tx, { bid, session, customer, b2b }) => {
    const [u] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
    const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, 'RP Screen', 'RPSCR', ${u!.id}, false) returning id`);
    const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, sell_price_exc) values (${bid}, ${p!.id}, 'RPSCR', 1000, 1000) returning id`);
    await tx.execute(sql`insert into variation_prices (variation_id, price_group_id, price_type, value) values (${v!.id}, ${b2b}, 'percentage', 10)`);
    const B = await customer(b2b), N = await customer(), loc = session.locationIds[0]!;
    const j = await createJobs(tx, session, jobs(B, [{ brand: "Apple" }])), n = await createJobs(tx, session, jobs(N, [{ brand: "Apple" }]));
    for (const id of [j.ids[0]!, n.ids[0]!]) await addLine(tx, session, lineInSchema.parse({ jobId: id, kind: "part", variationId: v!.id }));
    const price = async (id: number) => Number((await lines(tx, id))[0]!.split(" ").at(-1));
    expect([await price(j.ids[0]!), await price(n.ids[0]!)]).toEqual([900, 1000]);
    expect(Number((await searchParts(session, "RPSCR", loc, B))[0]!.price)).toBe(900);
    expect(Number((await searchParts(session, "RPSCR", loc))[0]!.price)).toBe(1000);
  }));
});
