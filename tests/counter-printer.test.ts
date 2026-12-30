import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import type { Tx } from "../src/lib/services/stock";
import type { Session } from "../src/lib/auth/session";
import { chosenPrinter, followJob, NOT_ANSWERING, NOT_COLLECTED, NOT_COLLECTED_BT, pagePrinter, printerCookie, receiptRoute, type JobState } from "../src/lib/print/counter";
import { BAND_ROWS, cutBands, pictureDots, picturePayload, toDots } from "../src/lib/print/picture";
import { pictureSchema } from "../src/lib/print/picture-schema";
import { jobBytes } from "../src/lib/print/bytes";
import { toPrinterBytes } from "../src/lib/print/escpos";
import { cleanChoice, missingPrinter, printError, printerState, testPageHtml } from "../desktop/src/printers-core";
import { printPage } from "../src/lib/desktop";

/**
 * "Printer for this counter" (docs/33 P5): where a receipt goes on each kind of device, the follow-up that never leaves
 * a second copy behind, the picture of the receipt, and what the server lets a counter print on.
 */
const printer = { id: 7, name: "Counter 2", paperWidthMm: 80 };

describe("where the receipt goes", () => {
  it("desktop app → its own printer; a chosen network printer → a picture; else the dialog", () => {
    expect(receiptRoute({ desktopApp: true, androidApp: false, printer: null })).toBe("desktop");
    expect(receiptRoute({ desktopApp: true, androidApp: false, printer })).toBe("desktop");
    expect(receiptRoute({ desktopApp: true, androidApp: false, printer: { ...printer, bluetooth: true } })).toBe("network"); // no driver needed
    expect(receiptRoute({ desktopApp: false, androidApp: false, printer })).toBe("network");
    expect(receiptRoute({ desktopApp: false, androidApp: false, printer: null })).toBe("dialog");
    expect(receiptRoute({ desktopApp: false, androidApp: true, printer })).toBe("network");
    expect(receiptRoute({ desktopApp: false, androidApp: true, printer: null })).toBe("none");
  });
  it("a saved bill's receipt (Print in Sales) goes to the same printer; otherwise its page prints as before", () => {
    const bt = { ...printer, bluetooth: true }, at = { desktopApp: false, androidApp: false, framed: false };
    expect(pagePrinter({ ...at, desktopApp: true, printer: bt })).toBe(bt);
    expect(pagePrinter({ ...at, androidApp: true, printer: bt })).toBe(bt);
    expect(pagePrinter({ ...at, printer })).toBe(printer);
    expect(pagePrinter({ ...at, desktopApp: true, printer })).toBeNull(); // the app's own installed printer
    expect(pagePrinter({ ...at, printer: null })).toBeNull();
    expect(pagePrinter({ ...at, framed: true, printer })).toBeNull(); // "Print here instead" at the counter: the dialog
  });
  it("remembers the choice for its own company only, and says when the printer is gone", () => {
    expect(chosenPrinter(printerCookie(5, 7), 5, [printer])).toEqual({ printer, gone: false });
    expect(chosenPrinter(printerCookie(5, 7), 6, [printer])).toEqual({ printer: null, gone: false });
    expect(chosenPrinter(printerCookie(5, 8), 5, [printer])).toEqual({ printer: null, gone: true });
    for (const bad of [undefined, "", "7", "5-x", printerCookie(5, null)]) expect(chosenPrinter(bad, 5, [printer])).toEqual({ printer: null, gone: false });
  });
});

describe("following a receipt", () => {
  /** A print queue that answers these states in turn (the last one stays). */
  const queue = (states: Array<JobState | null>, onCancel: JobState | null = { status: "cancelled", error: null }) => {
    let i = 0;
    const cancel = vi.fn(async () => onCancel);
    return { cancel, io: { status: async () => states[Math.min(i++, states.length - 1)]!, cancel, wait: async () => {} } };
  };
  const st = (status: string, error: string | null = null): JobState => ({ status, error });
  it("printed: done, nothing taken back", async () => {
    const q = queue([st("queued"), null, st("sent"), st("printed")]);
    expect(await followJob(q.io)).toEqual({ ok: true });
    expect(q.cancel).not.toHaveBeenCalled();
  });
  it("says it simply: no address or port at the counter", async () => {
    for (const e of ["Printer 192.168.1.50:9100 did not answer — is it on and connected?", "Printer 192.168.1.50:9100 refused the connection — check the port", "Printer 192.168.1.50:9100 can't be reached (EHOSTUNREACH)"])
      expect(await followJob(queue([{ status: "failed", error: e }]).io)).toEqual({ ok: false, reason: NOT_ANSWERING, maybe: false });
  });
  it("printer off: taken back first, with the printer's reason", async () => {
    const q = queue([st("queued"), st("failed", "Printer did not answer")]);
    expect(await followJob(q.io)).toEqual({ ok: false, reason: "Printer did not answer", maybe: false });
    expect(q.cancel).toHaveBeenCalledTimes(1);
  });
  it("nobody collects it: taken back after a while", async () => {
    expect(await followJob(queue([st("queued")]).io)).toEqual({ ok: false, reason: NOT_COLLECTED, maybe: false });
  });
  it("a Bluetooth printer nobody collects names the device it is paired with", async () => {
    expect(await followJob(queue([st("queued")]).io, NOT_COLLECTED_BT)).toEqual({ ok: false, reason: NOT_COLLECTED_BT, maybe: false });
  });
  it("picked up again while we took it back: keep following, and it printed", async () => {
    const q = queue([st("failed", "off"), st("sent", "off"), st("printed")], st("sent", "off"));
    expect(await followJob(q.io)).toEqual({ ok: true });
  });
  it("stuck at the shop PC: says it may still come out", async () => {
    expect(await followJob(queue([st("sent")], st("sent")).io)).toMatchObject({ ok: false, maybe: true });
  });
  it("no connection at all: not certain either", async () => {
    const q = queue([null], null);
    expect(await followJob(q.io)).toMatchObject({ ok: false, maybe: true });
  });
});

describe("the receipt as a picture", () => {
  it("is cut into bands that print one after another with nothing lost", () => {
    const w = pictureDots(80), h = BAND_ROWS * 2 + 10, dots = new Uint8Array(w * h);
    dots[0] = 1; dots[w * BAND_ROWS] = 1; dots[w * h - 1] = 1; // first dot, first of band 2, last dot
    const bands = cutBands(dots, w, h);
    expect(bands.map((b) => b.h)).toEqual([BAND_ROWS, BAND_ROWS, 10]);
    expect(pictureSchema.safeParse(bands).success).toBe(true);
    const bytes = Buffer.from(toPrinterBytes(picturePayload(bands), { profile: "escpos", cut: true }));
    const heads: number[] = [];
    for (let i = bytes.indexOf(Buffer.from([0x1d, 0x76, 0x30, 0])); i >= 0; i = bytes.indexOf(Buffer.from([0x1d, 0x76, 0x30, 0]), i + 1)) heads.push(i);
    expect(heads).toHaveLength(3);
    expect([...bytes.subarray(heads[0]! + 4, heads[0]! + 8)]).toEqual([72, 0, 0, 2]); // 72 bytes × 512 rows
    expect(bytes[heads[0]! + 8]).toBe(0x80);
    expect(bytes[heads[1]! + 8]).toBe(0x80);
    expect(bytes[heads[2]! + 8 + 720 - 1]).toBe(0x01);
    expect(bytes.includes(Buffer.from([0x1d, 0x56, 0x42, 0x00]))).toBe(true); // cut
  });
  it("refuses a picture whose size doesn't match, and one that is too long", () => {
    const [b] = cutBands(new Uint8Array(576 * 8), 576, 8);
    expect(pictureSchema.safeParse([{ ...b!, h: 9 }]).success).toBe(false);
    expect(pictureSchema.safeParse([{ ...b!, data: `${b!.data}\n@@QR:x` }]).success).toBe(false);
    expect(pictureSchema.safeParse(Array(25).fill(b)).success).toBe(false);
    expect(pictureSchema.safeParse([]).success).toBe(false);
  });
  it("58 mm paper is 384 dots; text is cut sharp, a logo's grey becomes a mix of dots", () => {
    expect(pictureDots(58)).toBe(384);
    const grey = new Uint8Array(32 * 16).fill(180);
    expect(toDots(grey, 32, 16).includes(1)).toBe(false);
    const n = toDots(grey, 32, 16, [{ x: 0, y: 0, w: 32, h: 16 }]).reduce((a, v) => a + v, 0);
    expect(n / grey.length).toBeGreaterThan(0.2); expect(n / grey.length).toBeLessThan(0.4);
  });
});

describe("the desktop app's printers", () => {
  const installed = [{ name: "EPSON", displayName: "EPSON TM-T20III" }, { name: "HP" }];
  it("lists them, takes only one this PC has, and says when the chosen one is gone", () => {
    expect(printerState({ receipt: "EPSON", document: null }, installed)).toEqual({ receipt: "EPSON", document: null, printers: [{ name: "EPSON", label: "EPSON TM-T20III" }, { name: "HP", label: "HP" }] });
    expect(cleanChoice("HP", installed)).toBe("HP");
    expect(cleanChoice(null, installed)).toBeNull();
    for (const bad of ["Other", undefined, 5, {}]) expect(cleanChoice(bad, installed)).toBeUndefined();
    expect(missingPrinter("Old", installed)).toContain("not on this computer any more");
    expect(missingPrinter("HP", installed)).toBeNull();
    expect(missingPrinter(null, installed)).toBeNull();
    expect(missingPrinter("HP", [])).toBeNull(); // the system didn't say: try it
    expect(printError("Old", "Invalid deviceName provided")).toContain("not on this computer any more");
    expect(printError("HP", "failed")).toContain("Check that it is on");
    expect(printError(null, "Print job canceled")).toBe("Print job canceled");
    expect(testPageHtml("receipt", "<b>x")).not.toContain("<b>x");
  });
  it("an older app without the printer list still prints as before", async () => {
    const print = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("document", { fonts: { ready: Promise.resolve() } });
    vi.stubGlobal("window", { desktop: { isDesktop: true, platform: "win32", print } });
    try { expect(await printPage("receipt")).toEqual({ ok: true }); expect(print).toHaveBeenCalledWith("receipt", undefined); } finally { vi.unstubAllGlobals(); }
  });
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
run("the server's side", () => {
  it("offers only this shop's network and Bluetooth receipt printers, queues the picture, takes it back, and forgets it once printed", async () => {
    const client = postgres(url!, { prepare: false, max: 1, onnotice: () => {} });
    const db = drizzle(client, { schema, casing: "snake_case" });
    const c = await import("../src/lib/services/counter-print");
    const { queueSaleReceiptTx } = await import("../src/lib/services/sale-receipt");
    const p = await import("../src/lib/services/print");
    try {
      await db.transaction(async (tx: Tx) => {
        const one = async (q: ReturnType<typeof sql>) => Number((await tx.execute<{ id: number }>(q))[0]!.id);
        const bid = await one(sql`select id from businesses order by id limit 1`);
        const L1 = await one(sql`select id from locations where business_id = ${bid} order by id limit 1`);
        const L2 = await one(sql`insert into locations (business_id, code, name) values (${bid}, ${"CP" + Date.now() % 1e6}, 'Second shop') returning id`);
        const uid = await one(sql`select id from users where business_id = ${bid} order by id limit 1`);
        const add = (name: string, o: { loc?: number | null; connection?: string; ip?: string | null; profile?: string; active?: boolean }) => one(sql`
          insert into printers (business_id, location_id, name, connection, ip_address, profile, is_active)
          values (${bid}, ${o.loc === undefined ? L1 : o.loc}, ${name}, ${o.connection ?? "network"}, ${o.ip === undefined ? "127.0.0.1" : o.ip}, ${o.profile ?? "escpos"}, ${o.active ?? true}) returning id`);
        const good = await add("Counter 1", {}), shared = await add("Any shop", { loc: null }), other = await add("Shop 2", { loc: L2 });
        const star = await add("Star", { profile: "star" }), bt = await add("Bluetooth", { connection: "bluetooth", ip: null });
        const btStar = await add("Bluetooth Star", { connection: "bluetooth", ip: null, profile: "star" });
        await add("No address", { ip: null }); await add("Label", { profile: "tspl" }); await add("Old", { active: false });
        const session = { business: { id: bid }, user: { id: uid }, locationIds: [L1], permissions: new Set(["sale.print", "sale.view_all"]), denied: new Set() } as unknown as Session;
        const mine = [good, shared, other, star, bt, btStar];
        const ids = async (s: Session, loc: number | null) => (await c.counterPrinters(tx, s, loc)).map((x) => x.id).filter((x) => mine.includes(x)).sort();
        expect(await ids(session, L1)).toEqual([good, shared, bt].sort());
        expect(await ids(session, null)).toEqual([good, shared, bt].sort()); // not the shop the user doesn't work in
        expect(await ids({ ...session, business: { id: bid + 9999 } } as unknown as Session, null)).toEqual([]);

        const sale = await one(sql`insert into documents (public_id, business_id, location_id, type, status, doc_no, doc_date, grand_total, created_by) values (gen_random_uuid(), ${bid}, ${L1}, 'sale', 'final', ${"CP-" + Date.now()}, now(), 10, ${uid}) returning id`);
        const dots = new Uint8Array(576 * 600); dots[5] = 1;
        const picture = cutBands(dots, 576, 600);
        const { jobId } = await queueSaleReceiptTx(tx, session, { id: sale, printerId: good, picture });
        const row = async (id: number) => (await tx.execute<{ status: string; payload: string; kind: string; location_id: number }>(sql`select status, payload, kind, location_id from print_jobs where id = ${id}`))[0]!;
        expect(await row(jobId)).toMatchObject({ status: "queued", kind: "bill" });
        expect((await row(jobId)).payload.split("\n")).toHaveLength(2);
        await expect(queueSaleReceiptTx(tx, session, { id: sale, printerId: star, picture })).rejects.toThrow("can't print pictures");
        await expect(queueSaleReceiptTx(tx, session, { id: sale, printerId: other, picture })).rejects.toThrow("another shop");
        await expect(c.queueCounterTest(tx, session, other, picture)).rejects.toThrow("no longer set up");

        // the shop PC takes it: it can't be taken back; printed: the picture is not kept
        expect((await p.claimNetworkJobs(tx, { agentId: 0, businessId: bid, locationId: null, printerIds: [good] })).map((j) => j.id)).toEqual([jobId]);
        expect((await c.cancelCounterJob(tx, bid, jobId)).status).toBe("sent");
        expect(await p.ackJob(tx, { businessId: bid }, jobId, true)).toBe(true);
        expect(await c.cancelCounterJob(tx, bid, jobId)).toMatchObject({ status: "printed" });
        expect((await row(jobId)).payload).toBe("");

        // one that failed keeps its picture for the next try; taken back, nobody prints it any more
        const test = await c.queueCounterTest(tx, session, good, picture);
        await p.claimNetworkJobs(tx, { agentId: 0, businessId: bid, locationId: null, printerIds: [good] });
        await p.ackJob(tx, { businessId: bid }, test, false, "Printer did not answer");
        expect((await row(test)).payload).toContain("@@IMG:");
        await expect(c.cancelCounterJob(tx, bid + 9999, test)).rejects.toThrow("not found"); // another company
        expect(await c.cancelCounterJob(tx, bid, test)).toEqual({ status: "cancelled", error: "Printer did not answer" });
        expect(await p.claimNetworkJobs(tx, { agentId: 0, businessId: bid, locationId: null, printerIds: [good] })).toEqual([]);

        // a Bluetooth printer: never the shop PC's; the device holding it gets the whole picture, and it is forgotten once printed
        expect((await c.counterPrinters(tx, session, L1)).filter((x) => x.bluetooth).map((x) => x.id)).toContain(bt);
        const b = await queueSaleReceiptTx(tx, session, { id: sale, printerId: bt, picture });
        expect((await p.claimNetworkJobs(tx, { agentId: 0, businessId: bid, locationId: null })).map((j) => j.id)).not.toContain(b.jobId);
        const held = await p.claimBluetoothJobs(tx, { businessId: bid }, [bt]);
        expect(held.map((j) => [j.id, j.kind])).toEqual([[b.jobId, "bill"]]);
        expect(jobBytes(held[0]!).length).toBeGreaterThan(72 * 600);
        expect(await p.ackJob(tx, { businessId: bid }, b.jobId, true)).toBe(true);
        expect(await row(b.jobId)).toMatchObject({ status: "printed", payload: "" });
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  });
});
