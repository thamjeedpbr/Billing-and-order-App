import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { mapFileHeader, mapIssueHeader, readPrice, resolvePrice, samePrice, sortSheets } from "../src/lib/repair-price-shape";
import { readPlayList } from "../src/lib/repair-device-names";
import { repairSettings } from "../src/lib/services/repair-settings";
import * as rp from "../src/lib/services/repair-prices";
import { addLine, addDeviceToBatch, addToBatchSchema, createJobs, createJobsSchema, lineInSchema, saveRepairSettings, searchParts } from "../src/lib/services/repair";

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
      const types = [await issue(tx, session, { name: "Labour", onNewJobs: true }), await issue(tx, session, { name: "Diagnosis" })];
      const [g] = await tx.insert(schema.priceGroups).values({ businessId: bid, name: `B2B ${Math.random()}` }).returning();
      await fn(tx, { bid, session, labour: types[0]!.id, diag: types[1]!.id, b2b: g!.id,
        customer: async (group = null, customerGroup = null) => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, price_group_id, customer_group_id) values (${bid}, 'customer', 'RP', '9000077777', ${group}, ${customerGroup}) returning id`))[0]!.id),
        without: (...keys) => make(ALL.filter((k) => !keys.includes(k))), only: (...keys) => make(keys) });
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}
const issue = (tx: Tx, session: Session, v: unknown) => rp.saveIssue(tx, session, rp.saveIssueSchema.parse(v));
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

describe("the price order and the two sheets", () => {
  it("falls back place by place, and says from where", () => {
    const own: Record<string, string> = {}, def: Record<string, string> = {}, ask = (g: number | null, skip?: "own") => { const r = resolvePrice({ model: (k) => own[k], fallback: (k) => def[k] }, 1, g, skip); return r && `${r.value} ${r.from}`; };
    expect(ask(7)).toBeNull();
    def["1:0"] = "300"; expect(ask(7)).toBe("300 default_normal"); expect(ask(null)).toBe("300 default");
    def["1:7"] = "200"; expect(ask(7)).toBe("200 default");
    own["1:0"] = "500"; expect(ask(7)).toBe("500 model_normal"); expect(ask(null, "own")).toBe("300 default");
    own["1:7"] = "0"; expect(ask(7)).toBe("0 own"); expect(ask(7, "own")).toBe("500 model_normal"); // 0 is a price
  });
  it("knows each sheet by its columns", async () => {
    expect(mapIssueHeader(["issue", "USED FOR", "On every job", "normal", "B2B", "x"], [{ id: 0, name: "Normal" }, { id: 7, name: "B2B" }])).toEqual(["name", "usedFor", "everyJob", "g0", "g7", ""]);
    const { readWorkbook, writeWorkbook } = await import("../src/lib/xlsx");
    const models = [["Ref", "Item", "Brand", "Model"], ["", "Phone", "Apple", "iPhone"]], issues = [["Issue", "Normal"], ["Labour", "300"]];
    const back = await readWorkbook(writeWorkbook([{ rows: issues, sheet: "Issues" }, { rows: models, sheet: "Models" }]));
    expect(back).toEqual([issues, models]);
    expect(sortSheets(back)).toEqual({ table: models, issues }); expect(sortSheets([models])).toEqual({ table: models, issues: [] }); expect(sortSheets([issues])).toEqual({ table: [], issues });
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
    await expect(issue(tx, without(RP.charges), { name: "New" })).rejects.toThrow(RP.charges);
    await expect(issue(tx, without(RP.charges), { id: labour, name: "Labor", onNewJobs: true })).rejects.toThrow(RP.charges);
    await expect(rp.removeIssue(tx, without(RP.charges), { id: labour })).rejects.toThrow(RP.charges);
    await expect(issue(tx, without(RP.change), { name: "New", defaults: { 0: "10" } })).rejects.toThrow(RP.change);
    await expect(save(tx, without(RP.groups), { defaults: { [`${labour}:${b2b}`]: "1" } })).rejects.toThrow(RP.groups);
    await save(tx, session, { defaults: { [`${labour}:0`]: "300", [`${labour}:${b2b}`]: "200" } });
    expect((await rp.repairPriceOptions(tx, without(RP.see))).defaults).toEqual({});
    expect((await rp.repairPriceOptions(tx, without(RP.groups))).defaults).toEqual({ [`${labour}:0`]: "300" });
    await expect(rp.addDeviceList(tx, without(RP.readyList), { brands: ["Apple"] })).rejects.toThrow(RP.readyList);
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
    const first = await rp.addDeviceList(tx, session, { brands: ["Apple"] });
    expect(first.added).toBeGreaterThan(30);
    expect((await rp.addDeviceList(tx, session, { brands: ["Apple"] })).added).toBe(0);
    const all = (await list(tx, session, { pageSize: 200 })).rows, id = (n: string) => all.find((m) => m.name.toLowerCase() === n.toLowerCase())!.id;
    expect(all.filter((m) => m.name.toLowerCase() === "iphone 13").map((m) => m.name)).toEqual(["IPHONE 13"]);
    expect(all.every((m) => !Object.keys(m.prices).length)).toBe(true); // names only
    await save(tx, session, { add: [phone("My phone")], change: [{ id: id("iPhone 12"), name: "iPhone twelve" }, { id: id("iPhone 11"), remove: true }] });
    expect((await rp.addDeviceList(tx, session, { brands: ["Apple"] })).added).toBe(0);
    const names = (await list(tx, session, { pageSize: 200 })).rows.map((m) => m.name);
    expect(names).toEqual(expect.arrayContaining(["My phone", "iPhone twelve"]));
    expect(names).not.toContain("iPhone 12"); expect(names).not.toContain("iPhone 11");
    // the brand removed: it comes back only when ticked again, as it was
    await rp.removeBrand(tx, session, { id: all[0]!.brandId });
    expect((await rp.deviceListBrands(tx, session, "phone")).brands.find((b) => b.name === "Apple")!.removed).toBe(true);
    await rp.addDeviceList(tx, session, { brands: ["Apple"] });
    expect((await list(tx, session, { pageSize: 200 })).rows.map((m) => m.name).sort()).toEqual([...names].sort());
  }));

  it("a tablet list beside the phones: its own item, no doubles, and only new names from Google are added", () => inRollback(async (tx, { session, without }) => {
    await save(tx, session, { add: [{ category: "tablet", brand: "APPLE", name: "IPAD 2", prices: {} }] });
    const tablets = await rp.deviceList("tablet", false), withOne = { ...tablets, online: true, brands: rp.withNew(tablets.brands, [{ brand: "samsung", name: "Galaxy Tab S99" }, { brand: "Samsung", name: "galaxy TAB s9" }]) };
    expect(withOne.brands.find((b) => b.name === "Samsung")!.models.length).toBe(tablets.brands.find((b) => b.name === "Samsung")!.models.length + 1);
    await expect(rp.addDeviceList(tx, without(rp.RP.readyList), { kind: "tablet", brands: ["Apple"] })).rejects.toThrow(rp.RP.readyList);
    await rp.addDeviceList(tx, session, { kind: "tablet", brands: ["Apple", "Samsung"] }, withOne);
    expect((await rp.addDeviceList(tx, session, { kind: "tablet", brands: ["Apple", "Samsung"] }, withOne)).added).toBe(0);
    await rp.addDeviceList(tx, session, { brands: ["Apple"] });
    const brands = await rp.repairBrandList(tx, session.business!.id);
    expect(brands.map((b) => b.name)).toEqual(["APPLE", "Samsung"]); // one Apple, whatever its capitals
    const apple = brands[0]!.models;
    expect(apple.filter((m) => m.name.toLowerCase() === "ipad 2")).toEqual([{ name: "IPAD 2", kind: "tablet" }]);
    expect(apple.some((m) => m.name === "iPhone 13" && m.kind === "phone")).toBe(true);
    expect(brands[1]!.models.map((m) => m.name)).toContain("Galaxy Tab S99");
    const left = (await rp.deviceListBrands(tx, session, "tablet", withOne)).brands;
    expect(left.find((b) => b.name === "Apple")!.left).toBe(0); expect(left.find((b) => b.name === "Lenovo")!.left).toBeGreaterThan(50);
  }));

  it("a brand and model typed on a job join the list once; not without the permission, not with list only", () => inRollback(async (tx, { session, without, customer }) => {
    const c = await customer(), names = async () => (await rp.repairBrandList(tx, session.business!.id)).map((b) => [b.name, b.models.map((m) => `${m.kind} ${m.name}`)]);
    await createJobs(tx, without(rp.RP.add), jobs(c, [{ brand: "Zed", model: "One", deviceType: "phone" }]));
    expect(await names()).toEqual([]);
    await createJobs(tx, session, jobs(c, [{ brand: "Zed", model: "One", deviceType: "phone" }, { brand: "ZED ", model: "one", deviceType: "phone" }, { brand: "zed", model: "Slab", deviceType: "tablet" }, { brand: "-", model: "x" }]));
    await createJobs(tx, session, jobs(c, [{ brand: "zed", model: "ONE", deviceType: "phone" }]));
    expect(await names()).toEqual([["Zed", ["phone One", "tablet Slab"]]]);
  }));

  it("\"pick from the list only\" needs a list first", () => inRollback(async (tx, { session }) => {
    const value = { ...repairSettings(session.business!.settings), brandModel: "list" as const };
    await expect(saveRepairSettings(tx, session, value)).rejects.toThrow("first");
    await save(tx, session, { add: [phone("iPhone 13")] });
    // what other screens keep in the same place stays: time targets and message wording
    const kept = async () => (await tx.execute<{ t: unknown; m: unknown }>(sql`select settings #> '{repair,timeTargets}' as t, settings #> '{repair,messages}' as m from businesses where id = ${session.business!.id}`))[0]!;
    await saveRepairSettings(tx, session, value);
    const targets = (await kept()).t;
    await tx.execute(sql`update businesses set settings = jsonb_set(settings, '{repair,messages}', '{"ready":"Come and get it"}') where id = ${session.business!.id}`);
    await saveRepairSettings(tx, session, value);
    expect(await kept()).toEqual({ t: targets, m: { ready: "Come and get it" } });
  }));

  it("reads Google's names: brand once, tablets and watches apart, no model numbers", () => {
    const csv = ["Retail Branding,Marketing Name,Device,Model", '"Samsung","Galaxy A99 5G","a","b"', '"Samsung","Galaxy A99 5G","a2","b2"', '"Xiaomi","Xiaomi Pad 12","a","b"', '"vivo","iQOO Pad9","a","b"', '"Google","Pixel Watch 9","a","b"', '"Oppo","CPH2209","a","b"', '"Nobody","Phone 1","a","b"', '"Lenovo","Lenovo Tab K99 (8.8"" 2026)","a","b"'].join("\r\n");
    expect([...readPlayList(csv).values()].map((d) => `${d.kind}: ${d.brand} ${d.name}`)).toEqual(["phone: Samsung Galaxy A99 5G", "tablet: Xiaomi Pad 12", "tablet: iQOO Pad 9", "watch: Google Pixel Watch 9", "tablet: Lenovo Tab K99 (8.8 2026)"]);
  });

  it("the ready-made file has no doubles of its own", async () => {
    const { default: phones } = await import("../src/data/repair-phones.json");
    const keys = phones.brands.flatMap((b) => b.models.map((m) => rp.modelSeedKey(b.name, m)));
    expect(new Set(keys).size).toBe(keys.length);
    const { default: devices } = await import("../src/data/repair-devices.json");
    for (const [kind, brands] of Object.entries(devices.kinds)) {
      const own = brands.flatMap((b) => b.models.map((m) => rp.modelSeedKey(b.name, m, kind as "tablet")));
      expect(new Set(own).size).toBe(own.length);
      expect(brands.every((b) => b.models.every((m) => m.trim() === m && m.length <= 120))).toBe(true);
    }
    expect(devices.playSeen.length % 8).toBe(0);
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
    expect((await rp.repairPriceExport(tx, without(rp.RP.see), { category: "phone" })).header).toEqual(["Ref", "Item", "Brand", "Model"]);
    expect((await rp.repairPriceExport(tx, without(rp.RP.groups), { category: "phone" })).header.length).toBe(6);
  }));

  it("the customer's price: own group, customer group, branch, Normal", () => inRollback(async (tx, { bid, session, customer, labour, diag, b2b }) => {
    await save(tx, session, { add: [phone("iPhone 13", { [`${labour}:0`]: "500", [`${labour}:${b2b}`]: "400", [`${diag}:0`]: "100" })] });
    const [cg] = await tx.insert(schema.customerGroups).values({ businessId: bid, name: `CG ${Math.random()}`, priceGroupId: b2b }).returning();
    const loc = session.locationIds[0]!, ask = async (contactId: number, model = "iphone 13") => (await rp.jobCharges(tx, bid, { contactId, locationId: loc, brand: "apple", model, deviceType: "phone" })).charges.map((c) => [c.name, c.amount, c.from, c.onNewJobs]);
    const plain = await customer(), group = [["Labour", "400", "own", true], ["Diagnosis", "100", "model_normal", false]], normal = [["Labour", "500", "own", true], ["Diagnosis", "100", "own", false]];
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

  it("the price order: the model's own, its Normal, the group's default, the default Normal", () => inRollback(async (tx, { bid, session, customer, labour, diag, b2b }) => {
    await save(tx, session, { add: [phone("iPhone 13"), phone("iPhone 14", { [`${labour}:0`]: "500" }), phone("iPhone 15", { [`${labour}:0`]: "500", [`${labour}:${b2b}`]: "400" })], defaults: { [`${labour}:0`]: "300", [`${labour}:${b2b}`]: "200", [`${diag}:0`]: "100" } });
    const ask = async (contactId: number, model: string, deviceType = "phone") => (await rp.jobCharges(tx, bid, { contactId, locationId: session.locationIds[0]!, brand: "Apple", model, deviceType })).charges.map((c) => `${c.name} ${c.amount} ${c.from}`);
    const B = await customer(b2b), N = await customer();
    expect(await ask(B, "iPhone 15")).toEqual(["Labour 400 own", "Diagnosis 100 default_normal"]);
    expect(await ask(B, "iPhone 14")).toEqual(["Labour 500 model_normal", "Diagnosis 100 default_normal"]); // not the B2B default of 200
    expect(await ask(B, "iPhone 13")).toEqual(["Labour 200 default", "Diagnosis 100 default_normal"]);
    expect(await ask(N, "iPhone 13")).toEqual(["Labour 300 default", "Diagnosis 100 default"]);
    expect(await ask(N, "Not on the list")).toEqual(["Labour 300 default", "Diagnosis 100 default"]);
    // an issue is offered only for its own items
    const display = await issue(tx, session, { name: "Display change", usedFor: ["phone"], defaults: { 0: "1000" } });
    expect(await ask(N, "iPhone 13")).toContain("Display change 1000 default");
    expect((await ask(N, "MacBook", "laptop")).join()).not.toContain("Display");
    // clearing a default, and the server uses the default on the job's bill
    const j = (await createJobs(tx, session, jobs(B, [{ brand: "Apple", model: "iPhone 13", problems: ["Display change"], charges: [{ chargeTypeId: labour }, { chargeTypeId: display.id }] }]))).ids[0]!;
    expect(await lines(tx, j)).toEqual(["Labour 200", "Display change 1000"]); expect(Number((await job(tx, j)).estimate)).toBe(1200);
    await save(tx, session, { defaults: { [`${labour}:${b2b}`]: null } });
    expect(await ask(B, "iPhone 13")).toContain("Labour 300 default_normal");
  }));

  it("issues: add, change, remove; the same name twice is refused; not learned as a What's wrong word", () => inRollback(async (tx, { bid, session, customer, b2b }) => {
    const a = await issue(tx, session, { name: " Battery  change ", usedFor: ["phone", "tablet"], defaults: { 0: "500", [b2b]: "350" } });
    const now = async () => { const o = await rp.repairPriceOptions(tx, session); return { c: o.charges.find((c) => c.id === a.id), n: o.defaults[`${a.id}:0`], g: o.defaults[`${a.id}:${b2b}`] }; };
    expect(await now()).toEqual({ c: { id: a.id, name: "Battery change", onNewJobs: false, usedFor: ["phone", "tablet"] }, n: "500", g: "350" });
    await expect(issue(tx, session, { name: "BATTERY CHANGE" })).rejects.toThrow("already in the list");
    await expect(issue(tx, session, { name: "X", usedFor: ["spaceship"] })).rejects.toThrow("Pick the items");
    await issue(tx, session, { id: a.id, name: "Battery", usedFor: null, defaults: { [b2b]: null } });
    expect(await now()).toEqual({ c: { id: a.id, name: "Battery", onNewJobs: false, usedFor: null }, n: "500", g: undefined });
    const words = async () => JSON.stringify((await tx.execute<{ s: unknown }>(sql`select settings -> 'repair' -> 'problems' as s from businesses where id = ${bid}`))[0]!.s ?? []);
    await createJobs(tx, session, jobs(await customer(), [{ brand: "Apple", problems: ["Battery", "A word of its own"] }]));
    expect(await words()).toContain("A word of its own");
    await rp.removeIssue(tx, session, { id: a.id });
    expect(await now()).toEqual({ c: undefined, n: undefined, g: undefined });
    await expect(rp.removeIssue(tx, session, { id: a.id })).rejects.toThrow("removed already");
    // the name is free again; another company can't touch ours
    const again = await issue(tx, session, { name: "Battery" });
    await expect(rp.removeIssue(tx, { ...session, business: { ...session.business!, id: -1 } } as Session, { id: again.id })).rejects.toThrow("removed already");
  }));

  it("Excel: the Issues sheet adds and changes issues, and the Models sheet can use a new one at once", () => inRollback(async (tx, { session, without, labour, b2b }) => {
    await save(tx, session, { add: [phone("iPhone 13", { [`${labour}:0`]: "500" })], defaults: { [`${labour}:0`]: "300" } });
    const out = await rp.repairPriceExport(tx, session, { category: "phone" }), text = (t: Array<Array<string | number | null>>) => t.map((r) => r.map((c) => String(c ?? "")));
    const table = text([out.header, ...out.rows]), issues = text(out.issues), group = (await rp.repairPriceOptions(tx, session)).groups.find((g) => g.id === b2b)!.name;
    expect(issues[0]!.slice(0, 4)).toEqual(["Issue", "Used for", "On every job", "Normal"]);
    expect(issues[1]!.slice(0, 4)).toEqual(["Labour", "All", "Yes", "300"]);
    expect(await rp.previewRepairFile(tx, session, table, issues)).toMatchObject({ new: 0, change: 0, problems: 0 });
    const row = (name: string, items: string, every: string, normal: string, b = "") => issues[0]!.map((h, i) => [name, items, every, normal][i] ?? (h === group ? b : ""));
    const phoneName = table[1]![1]!;
    issues[1] = row("labour", "", "", "default", "250"); // back to no Normal default, and a new one for the group
    issues.push(row("Display change", phoneName, "no", "1000", "700"), row("Bad one", "Spaceship", "maybe", "abc"), row("Display change", "", "", ""));
    table[0]!.push("Display change – Normal", "Bad one – Normal"); table[1]!.push("1800", "5"); table[1]![table[0]!.indexOf("Labour – Normal")] = "default";
    const seen = await rp.previewRepairFile(tx, session, table, issues);
    expect(seen).toMatchObject({ new: 1, change: 2, problems: 2, ignored: ["Bad one – Normal"] });
    expect((await rp.repairPriceOptions(tx, session)).charges).toHaveLength(2); // nothing saved yet
    await rp.applyRepairFile(tx, session, table, issues);
    const o = await rp.repairPriceOptions(tx, session), display = o.charges.find((c) => c.name === "Display change")!;
    expect(display).toMatchObject({ usedFor: ["phone"], onNewJobs: false });
    expect(o.defaults).toEqual({ [`${labour}:${b2b}`]: "250", [`${display.id}:0`]: "1000", [`${display.id}:${b2b}`]: "700" });
    expect((await list(tx, session)).rows[0]!.prices).toEqual({ [`${display.id}:0`]: "1800.0000" });
    expect(await rp.applyRepairFile(tx, session, table, issues)).toMatchObject({ new: 0, change: 0 });
    // default prices need only the price permission, a new issue its own
    const two = [issues[0]!, row("Labour", "", "", "310"), row("New one", "", "", "")];
    expect(await rp.previewRepairFile(tx, without(rp.RP.charges), [], two)).toMatchObject({ change: 1, new: 0, problems: 1 });
    await rp.applyRepairFile(tx, without(rp.RP.charges), [], two);
    expect((await rp.repairPriceOptions(tx, session)).defaults[`${labour}:0`]).toBe("310");
  }));

  it("by name (AI connector): old and new price, everything wrong told at once, nothing half saved", () => inRollback(async (tx, { session, without, labour, b2b }) => {
    await save(tx, session, { add: [phone("iPhone 13", { [`${labour}:0`]: "500" }), phone("iPad"), { category: "tablet", brand: "Apple", name: "iPad", prices: {} }] });
    const o = await rp.repairPriceOptions(tx, session), group = o.groups.find((g) => g.id === b2b)!.name;
    const set = (v: unknown, s = session) => rp.setPricesByName(tx, s, rp.setPricesSchema.parse(v));
    const r = await set({ models: [{ brand: "apple", model: "IPHONE 13", issue: "labour", price: 600 }, { brand: "Apple", model: "iPhone 13", issue: "Labour", group: group.toUpperCase(), price: "450" }], defaults: [{ issue: "Labour", price: 300 }] });
    expect(r).toEqual({ saved: 3, changes: [{ model: "Apple iPhone 13", issue: "Labour", group: "Normal", before: "500", now: "600" }, { model: "Apple iPhone 13", issue: "Labour", group, before: null, now: "450" }, { issue: "Labour", group: "Normal", before: null, now: "300" }] });
    const err = await set({ models: [{ brand: "Apple", model: "iPhone 13", issue: "Labour", price: 1 }, { brand: "Apple", model: "iPhone 99", issue: "Screen", group: "VIP", price: 1 }, { brand: "Apple", model: "iPad", issue: "Labour", price: 1 }] }).catch((e: Error) => e.message);
    for (const x of ["Nothing was saved", "iPhone 99 is not in the list", 'no issue "Screen"', 'no price group "VIP"', "iPad is under more than one item"]) expect(err).toContain(x);
    const read = async () => rp.readPricesByName(tx, session, { item: "phone", issue: "Labour", search: "iphone 13", page: 1 });
    expect((await read()).models[0]).toMatchObject({ model: "iPhone 13", pays_now: { Normal: "600", [group]: "450" } });
    await set({ models: [{ brand: "Apple", model: "iPhone 13", issue: "Labour", price: null }, { brand: "Apple", model: "iPhone 13", issue: "Labour", group, price: null }] });
    expect((await read()).models[0]).toMatchObject({ own_prices: {}, pays_now: { Normal: "300", [group]: "300" } });
    await expect(set({ defaults: [{ issue: "Labour", price: 1 }] }, without(rp.RP.change))).rejects.toThrow(rp.RP.change);
    // issues: only what is given changes
    const one = (v: unknown, s = session) => rp.setIssueByName(tx, s, rp.setIssueSchema.parse(v));
    const phoneName = o.categories.find((c) => c.key === "phone")!.name;
    expect(await one({ issue: "Display change", used_for: [phoneName], defaults: [{ price: 1000 }, { group, price: 700 }] })).toMatchObject({ added: true });
    expect(await one({ issue: "display change", new_name: "Screen change", every_job: true })).toMatchObject({ added: false, name: "Screen change" });
    expect((await rp.repairPriceOptions(tx, session)).charges.at(-1)).toMatchObject({ name: "Screen change", usedFor: ["phone"], onNewJobs: true });
    await expect(one({ issue: "Fan", used_for: ["Spaceship"] })).rejects.toThrow('no item "Spaceship"');
    await expect(one({ issue: "Fan" }, without(rp.RP.charges))).rejects.toThrow(rp.RP.charges);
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
