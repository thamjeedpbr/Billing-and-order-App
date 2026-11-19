import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import type { Tx } from "../src/lib/services/stock";

/**
 * Bluetooth printers (kitchen-orders.md §3, "Bluetooth"): a printer set to Bluetooth is printed by the tablet / PC it is
 * paired with. That device collects only the jobs of the printers it holds — never a network printer's (the shop PC's
 * runner and print agents never take a Bluetooth printer's) — gets printer-ready bytes, and reports each job; a failure
 * is collected again (5 tries), a station screen unlocked with its PIN only gets its own location's jobs, and nobody
 * signed out gets anything.
 */
const h = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), getSession: async () => h.session }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("Bluetooth printers", () => {
  it("a device collects only the Bluetooth printers it holds, prints the bytes and reports back", async () => {
    const client = postgres(url!, { prepare: false, max: 1, onnotice: () => {} });
    const db = drizzle(client, { schema, casing: "snake_case" });
    const p = await import("../src/lib/services/print");
    const { claimBluetoothPrintsAction, ackBluetoothPrintAction } = await import("../src/lib/services/kitchen-actions");
    try {
      await db.transaction(async (tx: Tx) => {
        h.tx = tx;
        const [b] = await tx.execute<{ id: number }>(sql`select id from businesses order by id limit 1`);
        const bid = Number(b!.id);
        const [l1] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} order by id limit 1`);
        const [l2] = await tx.execute<{ id: number }>(sql`insert into locations (business_id, code, name) values (${bid}, ${"BT" + Date.now() % 1e6}, 'Second stall') returning id`);
        const L1 = Number(l1!.id), L2 = Number(l2!.id);
        const printer = async (name: string, connection: string, loc: number, ip: string | null = null) =>
          Number((await tx.execute<{ id: number }>(sql`insert into printers (business_id, location_id, name, connection, ip_address, cut) values (${bid}, ${loc}, ${name}, ${connection}, ${ip}, true) returning id`))[0]!.id);
        const bt1 = await printer("Cutting BT", "bluetooth", L1);
        const bt2 = await printer("Stall 2 BT", "bluetooth", L2);
        const net = await printer("Counter LAN", "network", L1, "127.0.0.1");
        const j1 = Number(await p.queueTestPrint(tx, bid, bt1));
        const j2 = Number(await p.queueTestPrint(tx, bid, bt2));
        const jn = Number(await p.queueTestPrint(tx, bid, net));
        expect((await tx.execute<{ preview_text: string }>(sql`select preview_text from print_jobs where id = ${j1}`))[0]!.preview_text).toContain("Connection: Bluetooth");

        // the shop PC's runner / print agents: network printers only
        const netJobs = await p.claimNetworkJobs(tx, { agentId: 0, businessId: bid, locationId: null });
        expect(netJobs.map((j) => j.id)).toContain(jn);
        expect(netJobs.map((j) => j.id)).not.toContain(j1);
        expect(netJobs.map((j) => j.id)).not.toContain(j2);

        // signed out, no station: nothing
        h.session = null;
        const none = await claimBluetoothPrintsAction({ printerIds: [bt1] });
        expect(none).toEqual({ ok: false, error: "Sign in to print" });

        // signed in on the device holding the cutting printer (and naming the LAN printer, which it can't print)
        h.session = { business: { id: bid }, user: { id: 1 } };
        const r = await claimBluetoothPrintsAction({ printerIds: [bt1, net] });
        expect(r.ok).toBe(true);
        const got = (r as { data: Array<{ id: number; printerId: number; printer: string; data: string }> }).data;
        expect(got.map((j) => [j.id, j.printerId, j.printer])).toEqual([[j1, bt1, "Cutting BT"]]);
        const bytes = Buffer.from(got[0]!.data, "base64");
        expect([...bytes.subarray(0, 2)]).toEqual([0x1b, 0x40]); // ESC/POS, ready for the printer
        expect(bytes.toString("latin1")).toContain("TEST PRINT");
        expect(bytes.includes(Buffer.from([0x1d, 0x56, 0x42, 0x00]))).toBe(true); // cut

        // handed out once: a second device (or round) doesn't get it again while it prints
        expect((await claimBluetoothPrintsAction({ printerIds: [bt1] }) as { data: unknown[] }).data).toEqual([]);

        // the printer was off: reported, and collected again on the next round
        expect(await ackBluetoothPrintAction({ jobId: j1, ok: false, error: "Can't reach Cutting BT — is it on?" })).toEqual({ ok: true });
        const [f] = await tx.execute<{ status: string; last_error: string; attempts: number }>(sql`select status, last_error, attempts from print_jobs where id = ${j1}`);
        expect(f).toMatchObject({ status: "failed", last_error: "Can't reach Cutting BT — is it on?", attempts: 1 });
        const again = await claimBluetoothPrintsAction({ printerIds: [bt1] }) as { data: Array<{ id: number }> };
        expect(again.data.map((j) => j.id)).toEqual([j1]);
        expect(await ackBluetoothPrintAction({ jobId: j1, ok: true })).toEqual({ ok: true });
        const [ok] = await tx.execute<{ status: string; printed_at: Date | null; last_error: string | null }>(sql`select status, printed_at, last_error from print_jobs where id = ${j1}`);
        expect(ok!.status).toBe("printed");
        expect(ok!.printed_at).not.toBeNull();
        expect(ok!.last_error).toBeNull();
        // a second report for the same job is refused (it isn't waiting any more)
        expect(await ackBluetoothPrintAction({ jobId: j1, ok: true })).toEqual({ ok: false, error: "That ticket isn't waiting for this device" });

        // 5 tries, then it stops being collected and shows on the counter's "not printed" list
        for (let i = 0; i < 5; i++) {
          const c = await p.claimBluetoothJobs(tx, { businessId: bid }, [bt2]);
          if (!c.length) break;
          await p.ackJob(tx, { businessId: bid }, c[0]!.id, false, "off");
        }
        expect(await p.claimBluetoothJobs(tx, { businessId: bid }, [bt2])).toEqual([]);
        expect((await p.printProblems(tx, bid, L2)).map((x) => x.id)).toContain(j2);

        // a station screen with its PIN: its own location only
        await tx.execute(sql`update print_jobs set status = 'queued', attempts = 0 where id = ${j2}`);
        expect(await p.claimBluetoothJobs(tx, { businessId: bid, locationId: L1 }, [bt2])).toEqual([]);
        expect((await p.claimBluetoothJobs(tx, { businessId: bid, locationId: L2 }, [bt2])).map((j) => j.id)).toEqual([j2]);

        // another business's printer id gets nothing
        expect(await p.claimBluetoothJobs(tx, { businessId: bid + 100000 }, [bt1, bt2])).toEqual([]);
        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) throw e; });
    } finally { h.tx = null; h.session = null; await client.end(); }
  });
});
