import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import net from "node:net";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { toPrinterBytes } from "../src/lib/print/escpos";
import type { Tx } from "../src/lib/services/stock";

/**
 * Kitchen tickets on paper (kitchen-orders.md §3): Send queues a NEW ticket for a station with a printer (none for a
 * screen-only station), a later Send an ADDED one, a cancelled item a CANCEL slip; the desktop runner prints them to a
 * network printer (here a fake one on a local port), a dead printer leaves the job failed with the reason, Retry puts
 * it back, Reprint copies every ticket, and a print agent only collects its own location's jobs.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

/** A fake 9100 printer: collects what each connection sends. */
async function fakePrinter() {
  const got: string[] = [];
  const server = net.createServer((s) => { let buf = Buffer.alloc(0); s.on("data", (d) => { buf = Buffer.concat([buf, d]); }); s.on("end", () => got.push(buf.toString("latin1"))); });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as net.AddressInfo).port;
  return { port, got, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}

describe("ESC/POS bytes", () => {
  it("initialises, makes headers loud, feeds, cuts and beeps as configured", () => {
    const b = Buffer.from(toPrinterBytes("*** NEW ORDER ***\nToken: 7\n 2kg Chicken ₹", { profile: "escpos", cut: true, buzzer: true }));
    expect([...b.subarray(0, 2)]).toEqual([0x1b, 0x40]);
    expect(b.includes(Buffer.from([0x1d, 0x21, 0x01]))).toBe(true); // double height on the header
    expect(b.includes(Buffer.from([0x1d, 0x56, 0x42, 0x00]))).toBe(true); // cut
    expect(b.includes(Buffer.from([0x1b, 0x42, 0x03, 0x02]))).toBe(true); // buzzer
    expect(b.toString("latin1")).toContain(" 2kg Chicken ?"); // no ASCII → ?
    const plain = Buffer.from(toPrinterBytes("hello", { profile: "text", cut: true }));
    expect(plain.includes(Buffer.from([0x1d, 0x56]))).toBe(false);
  });
});

run("kitchen printing", () => {
  it("queues NEW / ADDED / CANCEL tickets, prints them, reports a dead printer, retries and reprints", async () => {
    const client = postgres(url!, { prepare: false, max: 1, onnotice: () => {} });
    const db = drizzle(client, { schema, casing: "snake_case" });
    const printer = await fakePrinter();
    const { sendToKitchen, voidKitchenLines } = await import("../src/lib/services/kitchen");
    const p = await import("../src/lib/services/print");
    const { printQueued } = await import("../src/lib/print/run");
    try {
      await db.transaction(async (tx: Tx) => {
        const [b] = await tx.execute<{ id: number }>(sql`select id from businesses order by id limit 1`);
        const bid = Number(b!.id);
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} order by id limit 1`);
        const L = Number(loc!.id);
        const [u] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`);
        const uid = Number(u!.id);
        const [unit] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} order by id limit 1`);
        const [pr] = await tx.execute<{ id: number }>(sql`insert into printers (business_id, location_id, name, connection, ip_address, port, cut, buzzer)
          values (${bid}, ${L}, 'Cutting printer', 'network', '127.0.0.1', ${printer.port}, true, true) returning id`);
        const [cut] = await tx.execute<{ id: number }>(sql`insert into kitchen_stations (business_id, location_id, name, has_display, printer_id) values (${bid}, ${L}, 'Cutting T', false, ${pr!.id}) returning id`);
        const [screen] = await tx.execute<{ id: number }>(sql`insert into kitchen_stations (business_id, location_id, name, has_display) values (${bid}, ${L}, 'Grill T', true) returning id`);
        const product = async (name: string, station: number) => {
          const [x] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, processing_station_id) values (${bid}, ${name}, ${name + Date.now()}, ${unit!.id}, ${station}) returning id`);
          const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku) values (${bid}, ${x!.id}, ${name + Date.now()}) returning id`);
          return { p: Number(x!.id), v: Number(v!.id) };
        };
        const chicken = await product("Chicken curry cut", Number(cut!.id)), grill = await product("Grill wings", Number(screen!.id)), liver = await product("Chicken liver", Number(cut!.id));
        const [doc] = await tx.execute<{ id: number }>(sql`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by, token_no, order_type)
          values (${crypto.randomUUID()}, ${bid}, ${L}, 'sales_order', 'confirmed', now(), ${uid}, 'T42', 'takeaway') returning id`);
        const D = Number(doc!.id);
        let lineNo = 1;
        const addLine = async (x: { p: number; v: number }, qty: string, note: string | null = null) => {
          await tx.execute(sql`insert into document_lines (document_id, line_no, product_id, variation_id, quantity, unit_id, is_kitchen_item, kitchen_note)
            values (${D}, ${lineNo++}, ${x.p}, ${x.v}, ${qty}, ${unit!.id}, true, ${note})`);
        };
        const jobs = () => tx.execute<{ id: number; kind: string; status: string; payload: string; last_error: string | null }>(sql`select id, kind, status, payload, last_error from print_jobs where business_id = ${bid} order by id`);

        // Send: the cutting station prints, the screen-only grill station doesn't
        await addLine(chicken, "1.5", "skinless");
        await addLine(grill, "4");
        await sendToKitchen(tx, D, bid, L, uid);
        let j = await jobs();
        expect(j.length).toBe(1);
        expect(j[0]!.kind).toBe("kot");
        expect(j[0]!.payload).toContain("*** NEW ORDER ***");
        expect(j[0]!.payload).toContain("Token: T42");
        expect(j[0]!.payload).toContain("Chicken curry cut");
        expect(j[0]!.payload).toContain("Note: skinless");
        expect(j[0]!.payload).not.toContain("Grill wings");

        // the desktop runner prints it on the network printer
        expect(await printQueued(tx as never)).toEqual({ printed: 1, failed: 0 });
        expect(printer.got.length).toBe(1);
        expect(printer.got[0]).toContain("NEW ORDER");
        expect(printer.got[0]).toContain("Chicken curry cut");
        expect((await jobs())[0]!.status).toBe("printed");

        // an item added later: an ADDED ticket with only that item
        await addLine(liver, "0.5");
        await sendToKitchen(tx, D, bid, L, uid);
        j = await jobs();
        expect(j.length).toBe(2);
        expect(j[1]!.payload).toContain("*** ADDED ***");
        expect(j[1]!.payload).toContain("Chicken liver");
        expect(j[1]!.payload).not.toContain("Chicken curry cut");

        // a cancelled item: a CANCEL slip listing only it
        const [tl] = await tx.execute<{ id: number }>(sql`select tl.id from kitchen_ticket_lines tl join document_lines dl on dl.id = tl.document_line_id where dl.product_id = ${liver.p}`);
        await voidKitchenLines(tx, [Number(tl!.id)], "customer changed mind", uid, bid);
        j = await jobs();
        expect(j.length).toBe(3);
        expect(j[2]!.kind).toBe("void");
        expect(j[2]!.payload).toContain("*** CANCEL ***");
        expect(j[2]!.payload).toContain("Chicken liver");

        // the printer is switched off: both jobs fail with a reason the counter can show
        await printer.close();
        expect(await printQueued(tx as never)).toEqual({ printed: 0, failed: 2 });
        j = await jobs();
        expect(j[1]!.status).toBe("failed");
        expect(j[1]!.last_error).toMatch(/can't be reached|refused/);
        // after 5 tries it is a problem on the counter; Retry puts it back in the queue
        await tx.execute(sql`update print_jobs set attempts = 5 where id = ${j[1]!.id}`);
        const problems = await p.printProblems(tx, bid, L);
        expect(problems.map((x) => x.id)).toContain(Number(j[1]!.id));
        expect(problems.find((x) => x.id === Number(j[1]!.id))!.token).toBe("T42");
        expect(await p.settlePrintJob(tx, bid, Number(j[1]!.id), "retry")).toBe(true);
        expect((await jobs())[1]!.status).toBe("queued");
        expect(await p.settlePrintJob(tx, bid, Number(j[0]!.id), "dismiss")).toBe(false); // already printed

        // Reprint: the order's printing tickets again — the screen-only grill ticket and the ADDED one whose only item
        // was cancelled have nothing to print
        expect(await p.reprintOrderKots(tx, bid, D)).toBe(1);
        expect((await jobs()).slice(-1)[0]!.payload).toContain("*** REPRINT ***");

        // print agents: a key names its business, and an agent only collects its own location's network jobs
        const key = await p.createPrintAgent(tx, bid, L, "Counter PC");
        expect(p.agentKeyBusiness(key)).toBe(bid);
        const agent = await p.agentForKey(tx, key);
        expect(agent).toMatchObject({ businessId: bid, locationId: L });
        const [other] = await tx.execute<{ id: number }>(sql`insert into locations (business_id, code, name) values (${bid}, ${"X" + Date.now() % 1e6}, 'Other shop') returning id`);
        expect((await p.claimNetworkJobs(tx, { agentId: agent!.id, businessId: bid, locationId: Number(other!.id) })).length).toBe(0);
        const mine = await p.claimNetworkJobs(tx, { agentId: agent!.id, businessId: bid, locationId: L });
        expect(mine.length).toBeGreaterThan(0);
        expect(mine[0]!.printer).toMatchObject({ ip: "127.0.0.1", port: printer.port, buzzer: true });
        await p.revokePrintAgent(tx, bid, agent!.id);
        expect(await p.agentForKey(tx, key)).toBeNull();

        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) throw e; });
    } finally {
      await printer.close().catch(() => {});
      await client.end();
    }
  });
});
