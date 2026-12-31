import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { findHeading, isExample, matchColumns, readRepairRows, templateSheets, wholeNumber, type ImportWords } from "../src/lib/repair-import-shape";
import { readWorkbook, writeWorkbook, writeXlsx } from "../src/lib/xlsx";
import { parseCsv } from "../src/lib/csv";
import { countryByCode } from "../src/lib/countries";
import { checkRepairImport, importCustomer, importJobs, importJobsSchema, importMobile } from "../src/lib/services/repair-import";

const h = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/auth/session", async (orig) => {
  const m = await orig<typeof import("../src/lib/auth/session")>();
  return { ...m, requireSession: async () => h.session, requirePermission: async (p: string) => { if (!(h.session as Session).permissions.has(p)) throw new m.ForbiddenError(p); return h.session; } };
});

const type = (key: string, label: string, problems: string[], on = true) => ({ key, label, on, idLabel: key === "vehicle" ? "Registration no." : "IMEI / serial", id2Label: null, problems, accessories: ["Charger", "Box"] });
const W: ImportWords = { types: [type("phone", "Phone", ["Display", "Battery", "Clutch / gear"]), type("laptop", "Laptop", ["Hinge"]), type("vehicle", "Car / van", ["Engine"]), type("tv", "TV", [], false)] };
const read = (rows: string[][], customers = true) => { const { table, top } = findHeading(rows, W.types); return readRepairRows(table, matchColumns(table[0]!, W.types), W, { customers, top }); };

describe("repair import: reading the file", () => {
  it("knows the usual headings, in any order", () => {
    expect(matchColumns(["Phone Number", "Customer", "Make", "Device", "IMEI No.", "Complaint", "Amount"], W.types)).toEqual({ mobile: 0, name: 1, brand: 2, model: 3, imei: 4, problems: 5, estimate: 6 });
    expect(matchColumns(["Registration No", "Contact", "Contact name"], W.types)).toEqual({ imei: 0, mobile: 1, name: 2 });
  });
  it("reads the other company's job number under the shop's own name for it, and a comment", () => {
    const head = ["Model", "Samsung ref no", "Comment"], as = (label?: string) => matchColumns(head, W.types, label);
    expect(as("Samsung ref no")).toEqual({ model: 0, refNo: 1, notes: 2 });
    expect(as("")).toEqual({ model: 0, notes: 2 }); // the box is switched off
    expect(matchColumns(["Job card ref.", "Staff note"], W.types, "Samsung job card ref.")).toEqual({ refNo: 0, notes: 1 });
    const [l] = readRepairRows([["Model", "Job card ref.", "Comment"], ["A15", "4.178823901E+9", "Call first"]], matchColumns(["Model", "Job card ref.", "Comment"], W.types), W, { customers: false });
    expect(l!.item).toMatchObject({ refNo: "4178823901", notes: "Call first" });
    expect(templateSheets({ ...W, refLabel: "Samsung job card ref." }, { customers: true, dialCode: "91", phoneExample: "9876543210" })[0]!.rows[0]).toContain("Samsung job card ref.");
    expect(templateSheets({ ...W, refLabel: "" }, { customers: true, dialCode: "91", phoneExample: "9876543210" })[0]!.rows[0]).not.toContain("Job card ref.");
  });
  it("keeps long numbers whole, and says when Excel cut one", () => {
    expect(wholeNumber("3.56789012345674E+14")).toBe("356789012345674");
    expect(wholeNumber("3.5678901234567E14")).toBe("356789012345670");
    expect(wholeNumber("9876543210.0")).toBe("9876543210");
    expect(wholeNumber("'0501234567")).toBe("0501234567");
    expect(wholeNumber("3.56789E+14")).toBeNull();
    expect(wholeNumber("SN-1E5")).toBe("SN-1E5");
  });
  it("reads kinds, words, amounts and both IMEIs of one cell", () => {
    const [a, b, c, d] = read([["Name", "Mobile", "Type", "Brand", "Model", "IMEI", "Problem", "Estimate"],
      ["Rahul", "9876543210", "mobile", "Samsung", " A15 ", "356789012345674 / 353456789012348", "battery, clutch / gear, Broken lens, Battery", "₹1,500"],
      ["", "", "Laptop", "Dell", "XPS", "", "", ""],
      ["Anu", "9876543211", "Fridge", "LG", "", "356789012345674", "", "abc"],
      ["Anu", "9876543211", "TV", "LG", "", "", "", ""]]);
    expect(a!.item).toMatchObject({ deviceType: "phone", model: "A15", imei: "356789012345674", imei2: "353456789012348", problems: ["Battery", "Clutch / gear", "Broken lens"], estimate: "1500" });
    expect(a!.problems).toEqual([]);
    expect(b).toMatchObject({ row: 3, item: { deviceType: "laptop" }, customer: { name: "Rahul", mobile: "9876543210" } });
    expect(b!.notes[0]).toMatch(/row 2/);
    expect(c!.problems).toHaveLength(3); // kind, amount, the number of row 2 again
    expect(d!.problems).toHaveLength(1); // switched off in Settings
  });
  it("finds the headings under a title and keeps Excel's row numbers over empty rows", async () => {
    const sheet = writeXlsx([["Repairs of December"], [], ["Name", "Mobile", "Brand", "Model"], ["Rahul", 9876543210, "Samsung", "A15"], [], ["Anu", 9876543211, "", ""], ["Anu", 9876543211, "Apple", ""], []]);
    const lines = read((await readWorkbook(sheet, 1, true))[0]!);
    expect(lines.map((l) => l.row)).toEqual([4, 6, 7]);
    expect(lines[0]!.customer.mobile).toBe("9876543210");
    expect(lines[1]!.problems[0]).toMatch(/Nothing about the item/);
    expect((await readWorkbook(sheet, 1))[0]).toHaveLength(5);
    expect(read(parseCsv("Name,Mobile,Brand\n\nRahul,1,Dell\n", true)).map((l) => l.row)).toEqual([3]);
  });
  it("reads its own ready-made file, whose examples never become jobs", async () => {
    for (const customers of [true, false]) {
      const [sheet] = await readWorkbook(writeWorkbook(templateSheets(W, { customers, dialCode: "91", phoneExample: "9876543210" })), 1, true);
      const lines = read(sheet!, customers);
      expect(lines).toHaveLength(customers ? 3 : 2);
      expect(lines.flatMap((l) => [...l.problems, ...l.notes])).toEqual([]);
      expect(lines.every(isExample)).toBe(true);
    }
  });
  it("joins country code and mobile", () => {
    const IN = countryByCode("IN")!, ok = (m: string, c: string) => { const r = importMobile(m, c, IN); return r.ok ? r.value : `! ${r.message}`; };
    expect(ok("98765 43210", "")).toBe("+919876543210");
    expect(ok("9876543210", "91")).toBe("+919876543210");
    expect(ok("919876543210", "+91")).toBe("+919876543210");
    for (const code of ["+971", "00971", "971", "UAE", "AE", "United Arab Emirates"]) expect(ok("0501234567", code)).toBe("+971501234567");
    expect(ok("+971501234567", "91")).toBe("+971501234567");
    expect(ok("9876543210", "Narnia")).toMatch(/^! Country code/);
    expect(ok("12345", "91")).toMatch(/^! Must be/);
    expect(ok("", "91")).toMatch(/^! Mobile/);
    // Excel drops the leading 0 of a number typed as a number
    for (const [m, c] of [["08031234567", ""], ["8031234567", "234"], ["2348031234567", ""], ["8031234567", "+234"]] as const) { const r = importMobile(m, c, countryByCode("NG")!); expect(r.ok && r.value).toBe("+2348031234567"); }
  });
});

/** Against TEST_DATABASE_URL, each test rolled back. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  try { await drizzle(client, { schema, casing: "snake_case" }).transaction(async (tx) => { h.tx = tx; await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; }); } finally { await client.end(); }
}
async function fixture(tx: Tx, repair: Record<string, unknown> = {}) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!, bid = business.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id::int as id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
  const session = (drop: string[] = []) => ({ user, business: { ...business, enabledModules: { ...(business.enabledModules ?? {}), repair: true }, settings: { ...(business.settings ?? {}), repair } },
    permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => k !== "repair.view_assigned_only" && !drop.includes(k))), denied: new Set<string>(), locationIds: [loc!.id] }) as unknown as Session;
  const contact = async (name: string, mobile: string, kind = "customer") => (await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, ${kind}, ${name}, ${mobile}) returning id::int as id`))[0]!.id;
  const row = (n: number, o: Record<string, string> = {}) => ({ row: n, name: "", countryCode: "", mobile: "", imei: "", brand: "", model: "", deviceType: "phone", ...o });
  const go = async (s: Session, o: Record<string, unknown>) => { h.session = s; const i = importJobsSchema.parse({ contactId: null, customer: null, locationId: loc!.id, together: true, waUpdates: true, ...o }); const c = await importCustomer(s, i); return { ...c, ...(await importJobs(tx, s, c.id, i)) }; };
  const jobs = (ids: number[]) => tx.execute<{ batch_no: string | null; contact_id: number; estimate: string | null; wa: boolean }>(sql`select batch_no, contact_id::int as contact_id, round(estimate)::text as estimate, wa_updates as wa from repair_jobs where id in ${ids} order by id`);
  return { bid, L: loc!.id, session, contact, row, go, jobs };
}

run("repair import: customers and jobs", () => {
  it("finds customers by mobile, also ones saved without a code, never a supplier", () => inRollback(async (tx) => {
    const f = await fixture(tx), a = await f.contact("Asha", "+919712300001"), old = await f.contact("Old", "97123 00002"); await f.contact("Supplier", "+919712300003", "supplier");
    const r = await checkRepairImport(f.session(), { customers: true, rows: [f.row(2, { mobile: "9712300001" }), f.row(3, { mobile: "9712300002", countryCode: "91" }), f.row(4, { mobile: "9712300003" }), f.row(5, { mobile: "12" }), f.row(6, { mobile: "509876500", countryCode: "971" })] });
    expect(r.map((x) => x.customer?.id ?? null)).toEqual([a, old, null, null, null]);
    expect(r.map((x) => x.mobile)).toEqual(["+919712300001", "+919712300002", "+919712300003", null, "+971509876500"]);
    expect(r[3]!.mobileProblem).toBeTruthy();
  }));

  it("adds a new customer once, with one batch, and says the item is in the shop", () => inRollback(async (tx) => {
    const f = await fixture(tx), s = f.session(), customer = { name: "Ravi Kumar", mobile: "+971509876543" };
    const r = await f.go(s, { customer, waUpdates: false, devices: [{ brand: "Samsung", model: "A15", imei: "356789012345674", problems: ["Battery"], estimate: "1500" }, { brand: "Apple" }] });
    expect(r.added).toBe(true);
    const rows = await f.jobs(r.ids);
    expect(rows.map((j) => j.batch_no)).toEqual([r.jobNos[0], r.jobNos[0]]);
    expect(rows[0]).toMatchObject({ contact_id: r.id, estimate: "1500", wa: false });
    const again = await f.go(s, { customer, devices: [{ brand: "Nokia" }] });
    expect([again.id, again.added]).toEqual([r.id, false]);
    const [c] = await checkRepairImport(s, { customers: true, rows: [f.row(2, { mobile: "0509876543", countryCode: "971", imei: "3567 8901 2345 674" })] });
    expect(c).toMatchObject({ customer: { id: r.id, name: "Ravi Kumar" }, openJob: { id: r.ids[0], jobNo: r.jobNos[0] } });
  }));

  it("makes separate jobs when items are not kept together", () => inRollback(async (tx) => {
    const f = await fixture(tx), id = await f.contact("Asha", "+919712300001");
    const r = await f.go(f.session(), { contactId: id, together: false, devices: [{ brand: "A" }, { brand: "B" }] });
    expect((await f.jobs(r.ids)).map((j) => j.batch_no)).toEqual([null, null]);
  }));

  it("puts the shop's charge for the problem on the bill", () => inRollback(async (tx) => {
    const f = await fixture(tx), id = await f.contact("Asha", "+919712300001");
    const [t] = await tx.execute<{ id: number }>(sql`insert into repair_charge_types (business_id, name, on_new_jobs) values (${f.bid}, 'T-Imp display', false) returning id::int as id`);
    await tx.execute(sql`insert into repair_charge_defaults (business_id, charge_type_id, amount) values (${f.bid}, ${t!.id}, 700)`);
    const r = await f.go(f.session(), { contactId: id, devices: [{ brand: "Samsung", model: "A15", problems: ["t-imp display"] }, { brand: "Samsung", model: "A15", problems: ["Other"] }] });
    expect((await f.jobs(r.ids)).map((j) => j.estimate)).toEqual(["700", null]);
  }));

  it("needs the add-customer permission for a new one, and refuses names off the list", () => inRollback(async (tx) => {
    const f = await fixture(tx, { brandModel: "list" });
    await expect(f.go(f.session(["contact.customer.create"]), { customer: { name: "X", mobile: "+919712300009" }, devices: [{ problems: ["Battery"] }] })).rejects.toThrow(/permission/);
    const [c] = await checkRepairImport(f.session(), { customers: true, rows: [f.row(2, { mobile: "9712300001", brand: "Nobrand", model: "X" })] });
    expect(c!.nameProblem).toMatch(/not in the brand list/);
  }));
});
