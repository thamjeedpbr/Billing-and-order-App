import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import net from "node:net";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import type { Tx } from "../src/lib/services/stock";
import type { Session } from "../src/lib/auth/session";
import { gtinCheckDigit } from "../src/lib/barcode/ean";
import { resolveScan, type ScaleBarcode } from "../src/lib/barcode/scan";
import { fingerprint, nextFreePlus, normalisePlu, pendingChanges, snapshotOf, type ScaleItem } from "../src/lib/scales/items";
import { buildFile } from "../src/lib/scales/file";
import { buildFrames, fill, templateProblems } from "../src/lib/scales/template";
import { FILE_PRESETS, fileFormatSchema, tcpSchema } from "../src/lib/scales/types";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));

/** docs/35 — Weighing scales: export file, network lines, what a scale is waiting for, and the send round trip. */
const item = (plu: string, name: string, price: string, weighed = true, extra: Partial<ScaleItem> = {}): ScaleItem =>
  ({ variationId: 1, productId: 1, plu, name, sku: `SKU${plu}`, barcode: null, categoryId: null, category: "Veg", price, weighed, shelfDays: 3, tareG: null, ...extra });
const text = (frames: Uint8Array[]) => frames.map((f) => Buffer.from(f).toString("latin1"));

describe("export file", () => {
  it("CSV with headings quotes names with spaces and prints prices to 2 places", () => {
    const out = buildFile([item("101", "Tomato", "40"), item("200", "Chicken, curry cut", "240.456")], FILE_PRESETS.csv!.format, { itemDigits: 5 });
    const rows = out.split("\r\n");
    expect(rows[0]).toBe(`PLU,Name,Price,Unit,"Use by days","Tare g","Item code"`);
    expect(rows[1]).toBe("101,Tomato,40.00,kg,3,0,00101");
    expect(rows[2]).toBe(`200,"Chicken, curry cut",240.46,kg,3,0,00200`);
    expect(out.endsWith("\r\n")).toBe(true);
  });
  it("fixed width pads numbers with zeros and text with spaces, and cuts long names", () => {
    const out = buildFile([item("7", "Very long name for a scale", "35.5", false)], FILE_PRESETS.fixed!.format);
    expect(out).toBe("000007Very long name for a sca000035501003\r\n");
  });
  it("tab text without headings, codes for weighed / counted", () => {
    const f = FILE_PRESETS.tab!.format;
    expect(buildFile([item("5", "Egg", "6", false)], f)).toBe("5\tEgg\t600\t1\t3\r\n");
    expect(buildFile([item("5", "Egg", "6", true)], { ...f, lineEnding: "lf" })).toBe("5\tEgg\t600\t0\t3\n");
  });
  it("a delimiter inside a name never breaks the columns", () => {
    const f = fileFormatSchema.parse({ delimiter: ";", quote: false, header: false, columns: [{ key: "plu" }, { key: "name" }] });
    expect(buildFile([item("1", "A;B", "1")], f)).toBe("1;A B\r\n");
  });
});

describe("network lines (template)", () => {
  it("fills codes, pads, escapes control bytes, adds header / footer and line ends", () => {
    const tcp = tcpSchema.parse({ header: "\\x02START {count:3}", line: "{plu:6}|{name:10}|{cents:7}|{weighed}|{shelf:3}", footer: "END\\x03", lineEnding: "crlf" });
    const lines = text(buildFrames([item("101", "Tomato", "40"), item("2", "Coconut", "35", false, { shelfDays: null })], [], tcp));
    expect(lines).toEqual(["\x02START 002\r\n", "000101|Tomato    |0004000|1|003\r\n", "000002|Coconut   |0003500|0|000\r\n", "END\x03\r\n"]);
  });
  it("delete lines go first for items taken off, only when set", () => {
    const tcp = tcpSchema.parse({ line: "PLU {plu}", deleteLine: "DEL {plu:4}", lineEnding: "lf" });
    expect(text(buildFrames([item("1", "A", "1")], ["33"], tcp))).toEqual(["DEL 0033\n", "PLU 1\n"]);
    expect(text(buildFrames([item("1", "A", "1")], ["33"], { ...tcp, deleteLine: "" }))).toEqual(["PLU 1\n"]);
  });
  it("latin1 sends one byte per letter, others become ?; utf8 keeps them", () => {
    const tcp = tcpSchema.parse({ line: "{name}", lineEnding: "none" });
    expect(Array.from(buildFrames([item("1", "Café ആ", "1")], [], tcp)[0]!)).toEqual([67, 97, 102, 0xe9, 32, 63]);
    expect(Buffer.from(buildFrames([item("1", "ആ", "1")], [], { ...tcp, encoding: "utf8" })[0]!).toString("utf8")).toBe("ആ");
  });
  it("unknown codes are reported, and a scale without an item line can't be sent to", () => {
    expect(templateProblems("{plu} {nmae} {price:4} {foo}")).toEqual(["{nmae}", "{foo}"]);
    expect(() => buildFrames([item("1", "A", "1")], [], tcpSchema.parse({}))).toThrow(/no item line/);
    expect(fill("{plu:3}{x}", { plu: "12345" })).toBe("345{x}"); // a too-long number keeps its last digits
  });
});

describe("what a scale is waiting for", () => {
  it("new and changed items, and codes it holds that are gone here", () => {
    const a = item("1", "Tomato", "40"), b = item("2", "Onion", "30");
    const sent = snapshotOf([a, b]);
    expect(pendingChanges([a, b], sent)).toMatchObject({ changed: [], removed: [], neverSent: false });
    const p = pendingChanges([{ ...a, price: "42" }, item("3", "Okra", "60")], sent);
    expect(p.changed.map((i) => i.plu)).toEqual(["1", "3"]);
    expect(p.removed).toEqual(["2"]);
    expect(pendingChanges([a], {}).neverSent).toBe(true);
    // the same price written differently is no change
    expect(fingerprint({ ...a, price: "40.0000" })).toBe(fingerprint(a));
  });
  it("codes: digits only without leading zeros, next free ones skip those in use", () => {
    expect(normalisePlu(" 00123 ")).toBe("123");
    expect(normalisePlu("0")).toBe("0");
    expect(normalisePlu("12a")).toBeNull();
    expect(normalisePlu("12345678")).toBeNull();
    expect(nextFreePlus(["1", "2", "4"], 1, 3)).toEqual(["3", "5", "6"]);
    expect(nextFreePlus([], 100, 2)).toEqual(["100", "101"]);
  });
});

describe("scale labels name the scale code first", () => {
  const cfg: ScaleBarcode = { enabled: true, prefix: "21", itemDigits: 5, valueDigits: 5, decimals: 3, value: "weight" };
  const ean = (b: string) => b + gtinCheckDigit(b);
  it("plu beats a SKU with the same digits; without a plu the SKU still works", () => {
    const items = [{ sku: "123", barcode: null, plu: null, n: "by sku" }, { sku: "TOM", barcode: null, plu: "123", n: "by plu" }];
    expect(resolveScan(ean("210012301250"), items, cfg)).toMatchObject({ via: "scale", value: 1.25, item: { n: "by plu" } });
    expect(resolveScan(ean("210012301250"), [items[0]!], cfg)).toMatchObject({ via: "scale", item: { n: "by sku" } });
  });
});

// ───────────────────────────── the database round trip (TEST_DATABASE_URL) ─────────────────────────────

const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try { await db.transaction(async (tx) => { h.tx = tx; await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; }); }
  finally { await client.end(); }
}

/** A pretend label scale: answers every line with ACK (or NAK for a line that says so) and keeps what it got. */
function fakeScale() {
  const got: string[] = [];
  let connections = 0;
  const server = net.createServer((sock) => {
    connections++;
    let buf = "";
    sock.on("data", (d) => {
      // byte by byte (latin1): the socket's Buffer type differs between @types/node setups, so no toString(encoding)
      buf += typeof d === "string" ? d : Array.from(d as Uint8Array, (b) => String.fromCharCode(b)).join("");
      let i;
      while ((i = buf.indexOf("\r\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2); got.push(line); sock.write(Buffer.from([line.includes("BAD") ? 0x15 : 0x06])); }
    });
  });
  return new Promise<{ port: number; got: string[]; connections: () => number; close: () => Promise<void> }>((res) => server.listen(0, "127.0.0.1", () => {
    res({ port: (server.address() as net.AddressInfo).port, got, connections: () => connections, close: () => new Promise((r) => server.close(() => r())) });
  }));
}

run("weighing scales in the database", () => {
  it("items on the scale get codes; a send goes to a scale over TCP, the scale's answers are kept, then only changes go", { timeout: 60000 }, async () => {
    const S = await import("../src/lib/services/scales");
    const { runScalePayload } = await import("../src/lib/scales/run");
    const { resolveLineScan } = await import("../src/lib/services/line-scan");
    const scale = await fakeScale();
    try {
      await inRollback(async (tx) => {
        const [biz] = await tx.execute<{ id: number }>(sql`select id from businesses order by id limit 1`);
        const bid = Number(biz!.id);
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} order by id limit 1`);
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
        const L = Number(loc!.id);
        const scaleCfg: ScaleBarcode = { enabled: true, prefix: "21", itemDigits: 5, valueDigits: 5, decimals: 3, value: "weight" };
        await tx.execute(sql`update businesses set enabled_modules = coalesce(enabled_modules, '{}'::jsonb) || '{"scales": true}'::jsonb where id = ${bid}`);
        const settings = { scaleBarcode: scaleCfg, scales: { pluStart: 9100, autoSend: false } };
        const session = { user: { id: 1 }, business: { id: bid, name: "Test shop", settings, enabledModules: { scales: true }, timeZone: "Asia/Kolkata" }, permissions: new Set<string>(), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        // the test business may already use codes from 9100: take them off so the numbers below are known
        await tx.execute(sql`update variations set scale_plu = null where business_id = ${bid} and scale_plu ~ '^9[0-9]{3}$'`);
        const product = async (name: string, sku: string, price: number, weighed = true) => {
          const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, sold_by_weight) values (${bid}, ${name}, ${sku}, ${unit!.id}, ${weighed}) returning id`);
          const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc, sell_price_exc) values (${bid}, ${p!.id}, ${sku}, ${price}, ${price}) returning id`);
          return { p: Number(p!.id), v: Number(v!.id) };
        };
        const tom = await product("T-scale Tomato", "T-SC-TOM", 40);
        const chk = await product("T-scale Chicken", "T-SC-CHK", 240);
        const egg = await product("T-scale Egg", "T-SC-EGG", 6, false);

        // putting items on the scale gives each the next free code from Settings › first code
        const put = await S.setOnScale(tx, session, { productIds: [tom.p, chk.p, egg.p], on: true });
        expect(put).toMatchObject({ changed: 3, coded: 3 });
        const codes = Object.fromEntries((await tx.execute<{ id: number; plu: string }>(sql`select id, scale_plu as plu from variations where id in (${tom.v}, ${chk.v}, ${egg.v})`)).map((r) => [Number(r.id), r.plu]));
        expect(Object.values(codes).sort()).toEqual(["9100", "9101", "9102"]);
        // a code names one item: a second item can't take it
        await expect(S.editScaleItem(tx, session, { variationId: egg.v, plu: codes[tom.v]!, shelfDays: 2 })).rejects.toThrow(/already on T-scale Tomato/);
        await S.editScaleItem(tx, session, { variationId: egg.v, plu: "09150", shelfDays: 2 });
        expect((await tx.execute<{ plu: string }>(sql`select scale_plu as plu from variations where id = ${egg.v}`))[0]!.plu).toBe("9150");

        // a scale label with the item's code finds it at the counter
        const ean = (b: string) => b + gtinCheckDigit(b);
        const hit = await resolveLineScan({ ...session, business: { ...session.business!, settings } } as Session, ean(`21${codes[chk.v]!.padStart(5, "0")}01250`), { kind: "sale" });
        expect(hit).toMatchObject({ via: "scale", quantity: "1.25" });
        expect(hit && "variation" in hit && hit.variation.variationId).toBe(chk.v);

        // a network scale on this machine (the fake one)
        const dev = await S.saveScaleDevice(tx, session, S.scaleDeviceSchema.parse({
          name: "T-scale Veg 1", locationId: L, connection: "tcp", ipAddress: "127.0.0.1", port: scale.port,
          file: FILE_PRESETS.csv!.format, tcp: { line: "PLU {plu:6} {name:16} {cents:7} {weighed}", footer: "END", deleteLine: "DEL {plu:6}", waitReply: true, replyTimeoutMs: 2000 },
        }));
        // a network scale needs an address and an item line
        expect(S.scaleDeviceSchema.safeParse({ name: "x", locationId: L, connection: "tcp", file: {}, tcp: {} }).success).toBe(false);

        const first = await S.queueScaleSend(tx, session, { scaleId: dev.id, mode: "changes" }); // never sent: everything goes
        const mine = { businessId: bid, locationId: L };
        const claimed = await S.claimScaleJobs(tx, mine);
        const job = claimed.find((j) => j.id === first.jobId)!;
        expect(job.payload.connection).toBe("tcp");
        const r = await runScalePayload(job.payload);
        expect(r).toMatchObject({ ok: true });
        expect(r.reply).toContain("06");
        expect(scale.got.filter((l) => l.startsWith("PLU")).length).toBe(first.count);
        expect(scale.got).toContain(`PLU ${codes[tom.v]!.padStart(6, "0")} T-scale Tomato   0004000 1`);
        expect(scale.got).toContain("PLU 009150 T-scale Egg      0000600 0");
        expect(scale.got.at(-1)).toBe("END");
        expect(await S.ackScaleJob(tx, mine, job.id, r.ok, r.error, r.reply)).toBe(true);
        expect(await S.ackScaleJob(tx, mine, job.id, true)).toBe(false); // only once

        let d = (await S.getScaleDevice(tx, bid, dev.id))!;
        expect(d.lastStatus).toBe("sent");
        expect((await S.scaleStatus(tx, bid, d)).changed).toHaveLength(0);
        await expect(S.queueScaleSend(tx, session, { scaleId: dev.id, mode: "changes" })).rejects.toThrow(/up to date/);

        // a price change and an item taken off: only that line, and a delete line, go
        await tx.execute(sql`update variations set sell_price_inc = 260 where id = ${chk.v}`);
        await S.setOnScale(tx, session, { productIds: [egg.p], on: false });
        d = (await S.getScaleDevice(tx, bid, dev.id))!;
        const st = await S.scaleStatus(tx, bid, d);
        expect(st.changed.map((i) => i.variationId)).toEqual([chk.v]);
        expect(st.removed).toEqual(["9150"]);
        scale.got.length = 0;
        const second = await S.queueScaleSend(tx, session, { scaleId: dev.id, mode: "changes" });
        expect(second.count).toBe(1);
        const [j2] = await S.claimScaleJobs(tx, mine);
        const r2 = await runScalePayload(j2!.payload);
        expect(scale.got).toEqual(["DEL 009150", `PLU ${codes[chk.v]!.padStart(6, "0")} T-scale Chicken  0026000 1`, "END"]);
        await S.ackScaleJob(tx, mine, j2!.id, r2.ok, r2.error, r2.reply);
        d = (await S.getScaleDevice(tx, bid, dev.id))!;
        expect(Object.keys(d.sentSnapshot)).not.toContain("9150");
        expect((await S.scaleStatus(tx, bid, d)).changed).toHaveLength(0);

        // the scale says NAK: the send fails with why, and the scale shows it
        await tx.execute(sql`update products set name = 'T-scale BAD name' where id = ${tom.p}`);
        const third = await S.queueScaleSend(tx, session, { scaleId: dev.id, mode: "changes" });
        const [j3] = await S.claimScaleJobs(tx, mine);
        expect(j3!.id).toBe(third.jobId);
        const r3 = await runScalePayload(j3!.payload);
        expect(r3).toMatchObject({ ok: false, error: expect.stringMatching(/refused line 1/) });
        await S.ackScaleJob(tx, mine, j3!.id, r3.ok, r3.error, r3.reply);
        d = (await S.getScaleDevice(tx, bid, dev.id))!;
        expect(d).toMatchObject({ lastStatus: "failed" });
        // still waiting: the failed change was not recorded as on the scale
        expect((await S.scaleStatus(tx, bid, d)).changed.map((i) => i.variationId)).toEqual([tom.v]);

        // automatic sending: off → nothing; on → one send, then none while it waits
        expect(await S.queueAutoSends(tx, mine)).toBe(0);
        await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{scales}', '{"pluStart": 9100, "autoSend": true}'::jsonb) where id = ${bid}`);
        expect(await S.queueAutoSends(tx, mine)).toBe(0); // it failed less than 15 minutes ago
        await tx.execute(sql`update scale_jobs set created_at = now() - interval '20 minutes' where scale_id = ${dev.id}`);
        await tx.execute(sql`update products set name = 'T-scale Tomato' where id = ${tom.p}`);
        expect(await S.queueAutoSends(tx, mine)).toBe(0); // the name is back to what the scale holds: nothing to send
        await tx.execute(sql`update variations set sell_price_inc = 44 where id = ${tom.v}`);
        expect(await S.queueAutoSends(tx, mine)).toBe(1);
        expect(await S.queueAutoSends(tx, mine)).toBe(0);

        // a connection test opens the port and sends nothing
        const before = scale.connections();
        const t = await S.queueScaleTest(tx, session, dev.id);
        const tests = (await S.claimScaleJobs(tx, mine)).filter((j) => j.id === t.jobId);
        const rt = await runScalePayload(tests[0]!.payload);
        expect(rt.ok).toBe(true);
        await new Promise((r) => setTimeout(r, 50)); // the server sees the connection a tick later
        expect(scale.connections()).toBe(before + 1);
        // a closed port says so
        const closed = await runScalePayload({ connection: "tcp", ip: "127.0.0.1", port: 1, frames: [], waitReply: false, replyTimeoutMs: 500, delayMs: 0 });
        expect(closed).toMatchObject({ ok: false, error: expect.stringMatching(/refused|can't be reached/) });
      });
    } finally { await scale.close(); }
  });

  it("a folder scale gets the whole file written into the folder; file-only scales can't be sent to", { timeout: 60000 }, async () => {
    const S = await import("../src/lib/services/scales");
    const { runScalePayload } = await import("../src/lib/scales/run");
    const dir = mkdtempSync(path.join(tmpdir(), "scale-import-"));
    await inRollback(async (tx) => {
      const [biz] = await tx.execute<{ id: number }>(sql`select id from businesses order by id limit 1`);
      const bid = Number(biz!.id);
      const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} order by id limit 1`);
      const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} limit 1`);
      const L = Number(loc!.id);
      const session = { user: { id: 1 }, business: { id: bid, settings: {}, enabledModules: { scales: true } }, permissions: new Set<string>(), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
      await tx.execute(sql`update products set on_scale = false where business_id = ${bid}`);
      const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, sold_by_weight, on_scale, scale_shelf_days) values (${bid}, 'T-scale Okra', 'T-SC-OKR', ${unit!.id}, true, true, 4) returning id`);
      await tx.execute(sql`insert into variations (business_id, product_id, sku, sell_price_inc, sell_price_exc, scale_plu) values (${bid}, ${p!.id}, 'T-SC-OKR', 60, 60, '8801')`);

      const folder = await S.saveScaleDevice(tx, session, S.scaleDeviceSchema.parse({ name: "T-scale Folder", locationId: L, connection: "folder", folderPath: dir, file: FILE_PRESETS.csv!.format, tcp: {} }));
      const q = await S.queueScaleSend(tx, session, { scaleId: folder.id, mode: "changes" });
      const [j] = (await S.claimScaleJobs(tx, { businessId: bid, locationId: L })).filter((x) => x.id === q.jobId);
      const r = await runScalePayload(j!.payload);
      expect(r.ok).toBe(true);
      const written = readFileSync(path.join(dir, "scale-items.csv"), "utf8");
      expect(written.split("\r\n")[1]).toBe(`8801,"T-scale Okra",60.00,kg,4,0,08801`);
      expect(existsSync(path.join(dir, ".scale-items.csv.part"))).toBe(false);
      // a folder that doesn't exist on this PC is reported, not created
      expect(await runScalePayload({ connection: "folder", folder: path.join(dir, "missing"), fileName: "x.csv", data: "" })).toMatchObject({ ok: false, error: expect.stringMatching(/doesn't exist/) });
      expect(await runScalePayload({ connection: "folder", folder: "relative/dir", fileName: "x.csv", data: "" })).toMatchObject({ ok: false });

      const fileOnly = await S.saveScaleDevice(tx, session, S.scaleDeviceSchema.parse({ name: "T-scale File", locationId: L, connection: "file", file: FILE_PRESETS.tab!.format, tcp: {} }));
      await expect(S.queueScaleSend(tx, session, { scaleId: fileOnly.id, mode: "all" })).rejects.toThrow(/Export file only/);
      const exp = await S.buildExport(session, { scaleId: fileOnly.id });
      expect(exp).toMatchObject({ name: "scale-items.txt", count: 1 });
      expect(exp.content).toBe("8801\tT-scale Okra\t6000\t0\t4\r\n");
    });
  });
});
