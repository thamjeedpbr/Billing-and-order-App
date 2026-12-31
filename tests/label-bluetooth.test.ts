import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import type { Tx } from "../src/lib/services/stock";
import type { Session } from "../src/lib/auth/session";
import { labelTemplateSchema } from "../src/lib/labels";

/**
 * Bluetooth label printers (modules/products.md §Labels › Label printers): the labels are queued like a network
 * printer's, and only the device the printer is paired with collects them — the printer's own commands, unchanged.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("Bluetooth label printers", () => {
  it("queues labels for the device it is paired with, as plain TSPL; one with no way to print still says why", async () => {
    const client = postgres(url!, { prepare: false, max: 1, onnotice: () => {} });
    const L = await import("../src/lib/services/labels");
    const p = await import("../src/lib/services/print");
    const { jobBytes } = await import("../src/lib/print/bytes");
    try {
      await drizzle(client, { schema, casing: "snake_case" }).transaction(async (tx: Tx) => {
        const [b] = await tx.execute<{ id: number; name: string }>(sql`select id, name from businesses order by id limit 1`);
        const bid = Number(b!.id);
        const printer = async (name: string, connection: string) =>
          Number((await tx.execute<{ id: number }>(sql`insert into printers (business_id, name, connection, profile) values (${bid}, ${name}, ${connection}, 'tspl') returning id`))[0]!.id);
        const bt = await printer("BT labels", "bluetooth"), noIp = await printer("No address", "network"), usb = await printer("USB labels", "usb_local");
        const session = { business: { id: bid, name: b!.name, currencySymbol: "₹", currencyCode: "INR" }, user: { id: 1 }, permissions: new Set(["location.access_all"]), locationIds: [] } as unknown as Session;

        const options = (await L.labelPrinters(session, tx)).map(L.labelPrinterOption);
        expect([bt, noIp, usb].map((id) => options.find((o) => o.id === id)!.queued)).toEqual([true, false, false]);

        const template = labelTemplateSchema.parse({ name: "Roll", media: "roll", labelWMm: 50, labelHMm: 25, across: 1, rollGapMm: 2, fields: [{ key: "name", on: true, size: "M", bold: false }, { key: "barcode", on: true, size: "M", bold: false }] });
        const items = [{ key: "m", variationId: null, product: "Tea", variation: null, sku: "TEA250", code: "TEA250", priceInc: "120.00", priceExc: "114.29", qty: 3 }];
        const q = await L.queueLabelPrint(tx, session, { printerId: bt, template, items });
        expect(q.labels).toBe(3);
        await expect(L.queueLabelPrint(tx, session, { printerId: noIp, template, items })).rejects.toThrow(/no network address/);
        await expect(L.queueLabelPrint(tx, session, { printerId: usb, template, items })).rejects.toThrow(/plugged into a computer/);

        // never the shop PC's network runner; the device that holds it, once
        expect((await p.claimNetworkJobs(tx, { agentId: 0, businessId: bid, locationId: null, printerIds: [bt] }))).toEqual([]);
        const got = await p.claimBluetoothJobs(tx, { businessId: bid }, [bt]);
        expect(got.map((j) => j.id)).toEqual([q.jobId]);
        const out = Buffer.from(jobBytes(got[0]!)).toString("latin1");
        expect(out).toContain('"TEA250"');
        expect(out).toContain("PRINT 1,3");
        expect(out).not.toContain("\x1b@"); // no receipt-printer commands around it

        for (const what of ["test", "calibrate"] as const) expect((await L.queueLabelPrinterTool(tx, session, bt, what)).jobId).toBeGreaterThan(q.jobId);
        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) throw e; });
    } finally { await client.end(); }
  });
});
