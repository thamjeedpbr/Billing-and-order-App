import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";

/**
 * Decisions (docs/18 §7g) between "the website" (W) and "a PC" (S1): a customer edited on both while apart is not
 * silently overwritten — the PC keeps its version, both go to sync_reviews (synced), and a person picks per field on
 * the website; the choice reaches the PC. A bill made on the PC can't be cancelled on the website — it asks, and when
 * the PC is gone the website takes the bill over; an offline edit the PC makes after that comes back as a decision.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  for (let n = 0; ; n++) { const v = await fn(); if (ok(v) || n > 100) return v; await new Promise((r) => setTimeout(r, 100)); }
}
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("sync reviews", () => {
  it("edits made apart wait for a person; bill requests and take over", async () => {
    const stamp = Date.now();
    const names = { web: `bo_rweb_${stamp}`, pc: `bo_rpc_${stamp}` };
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
    process.env.DATABASE_URL = dbUrl(names.web);
    process.env.DATABASE_DIRECT_URL = dbUrl(names.web);
    const web = postgres(dbUrl(names.web), { max: 2, onnotice: () => {} });
    const pc = postgres(dbUrl(names.pc), { max: 2, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { setNode } = await import("../src/lib/sync/node");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { getControlDb } = await import("../src/lib/db/client");
      const { apply, collect, snapshot, logPosition, SNAP_START, START } = await import("../src/lib/sync/engine");
      const { openReviews, decideEdit, requestBill, requestedBill, takeOverBill, billOwner } = await import("../src/lib/services/reviews");
      const { drizzle } = await import("drizzle-orm/postgres-js");
      const s = await import("../src/lib/db/schema");

      await migrateDatabase(web);
      await migrateDatabase(pc);
      await pc`update sync_meta set value = 'L' where key = 'node'`;
      await setNode(pc, "S1");
      const db = await getControlDb();
      await seedPermissionRegistry(db as never);
      await seedPermissionRegistry(drizzle(pc, { schema: s, casing: "snake_case" }) as never);
      const [biz] = await db.insert(s.businesses).values({ name: "Apart" }).returning();
      const bid = biz!.id;
      await provisionBusiness(db as never, bid);
      await db.insert(s.locations).values({ businessId: bid, name: "Shop" });
      await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: bid, username: "owner", firstName: "O" });
      const [ravi] = await web<{ uid: string }[]>`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', 'Ravi', '9876543210') returning uid::text`;
      let pull = await logPosition(web);
      let pcBid: number | null = null;
      for (let pos: typeof SNAP_START | null = SNAP_START; pos; ) {
        const page = await snapshot(web, bid, pos, 500);
        pcBid = (await apply(pc, "W", page.changes, pcBid)).businessId;
        pos = page.next;
      }
      let push = START; // how far the PC has pushed (client.ts st.push)
      let peer = await logPosition(web); // how far the PC has read the website (sync_peers)
      // one round as client.ts does it: pull (the website's changes, seen = what the PC pushed), then push
      const pullOnce = async (ready: (c: { t: string }[]) => boolean) => {
        const page = await until(() => collect(web, bid, pull, (o) => o !== "S1", 10_000), (x) => ready(x.changes));
        const r = await apply(pc, "W", page.changes, pcBid, { seen: push });
        pull = page.next; peer = page.next;
        return r;
      };
      const pushOnce = async (ready: (c: { t: string }[]) => boolean) => {
        const page = await until(() => collect(pc, pcBid!, push, (o) => o === null, 10_000), (x) => ready(x.changes));
        const r = await apply(web, "S1", page.changes, bid, { seen: peer });
        push = page.next;
        return r;
      };

      // 1. the same customer changed on both while apart
      await web`update contacts set display_name = 'Ravi Kumar', email = 'ravi@example.com' where uid = ${ravi!.uid}`;
      await pc`update contacts set display_name = 'Ravi K' where uid = ${ravi!.uid}`;
      const r1 = await pullOnce((c) => c.some((x) => x.t === "contacts"));
      expect(r1.reviews).toBe(1);
      expect((await pc`select display_name from contacts where uid = ${ravi!.uid}`)[0]!.display_name).toBe("Ravi K"); // kept, not overwritten
      const [rv] = await pc<{ fields: Record<string, { here: unknown; there: unknown }>; here_node: string; there_node: string }[]>`select fields, here_node, there_node from sync_reviews where kind = 'edit'`;
      expect(rv).toEqual({ here_node: "S1", there_node: "W", fields: { display_name: { here: "Ravi K", there: "Ravi Kumar" }, email: { here: null, there: "ravi@example.com" } } });

      // the PC's version and the review reach the website: one review there too. (Usually the website takes the PC's
      // version — it had sent its own — but on a busy server the PC may have read the row past its log position, and
      // then the website sees the clash as well: it keeps its own and brings the same review up to date.)
      await pushOnce((c) => c.some((x) => x.t === "sync_reviews") && c.some((x) => x.t === "contacts"));
      const onWeb = await openReviews(web, bid);
      expect(onWeb.map((r) => [r.kind, r.mine, r.fields.map((f) => f.col).sort()])).toEqual([["edit", true, ["display_name", "email"]]]);
      const vals = Object.fromEntries(onWeb[0]!.fields.map((f) => [f.col, [f.here, f.there]]));
      expect(new Set(vals.display_name)).toEqual(new Set(["Ravi K", "Ravi Kumar"]));

      // decided on the website: the PC's name, the website's email — it reaches the PC
      const take = onWeb[0]!.fields.filter((f) => (f.col === "display_name" ? f.there === "Ravi K" : f.there === "ravi@example.com")).map((f) => f.col);
      await decideEdit(web, bid, onWeb[0]!.id, take, "Owner");
      expect((await web`select display_name, email from contacts where uid = ${ravi!.uid}`)[0]).toEqual({ display_name: "Ravi K", email: "ravi@example.com" });
      const r3 = await pullOnce((c) => c.some((x) => x.t === "sync_reviews") && c.some((x) => x.t === "contacts"));
      expect(r3.reviews).toBe(0);
      expect((await pc`select display_name, email from contacts where uid = ${ravi!.uid}`)[0]).toEqual({ display_name: "Ravi K", email: "ravi@example.com" });
      expect((await pc`select status from sync_reviews`).map((r) => r.status)).toEqual(["done"]);

      // 2. a bill made on the PC: the website can't cancel it — it asks
      // the PC downloaded the business without number series (they are per machine): its first bill starts its own
      const { nextNumber } = await import("../src/lib/services/numbering");
      const at = new Date("2026-10-14T06:00:00Z");
      const docNo = await drizzle(pc, { schema: s, casing: "snake_case" }).transaction((tx) => nextNumber(tx as never, { businessId: pcBid!, docType: "sale", now: at }));
      expect(docNo).toBe("INV-26-S1-0001");
      expect(await drizzle(web, { schema: s, casing: "snake_case" }).transaction((tx) => nextNumber(tx as never, { businessId: bid, docType: "sale", now: at }))).toBe("INV-26-0001");
      const [user] = await pc<{ id: string }[]>`select id::text from users limit 1`;
      const [bill] = await pc<{ uid: string }[]>`insert into documents (public_id, business_id, type, status, doc_no, doc_date, created_by, grand_total)
        values (${`r-${stamp}`}, ${pcBid}, 'sale', 'final', ${docNo}, now(), ${user!.id}, '100') returning uid::text`;
      await pushOnce((c) => c.some((x) => x.t === "documents"));
      const [wBill] = await web<{ id: string }[]>`select id::text from documents where uid = ${bill!.uid}`;
      expect(await billOwner(web, bid, Number(wBill!.id))).toBe("S1");
      await requestBill(web, bid, Number(wBill!.id), "cancel", "billed twice", "refund", "Owner");
      await expect(requestBill(web, bid, Number(wBill!.id), "cancel", null, "refund", "Owner")).rejects.toThrow(/Already asked/);
      const asked = (await openReviews(web, bid)).find((r) => r.kind === "cancel")!;
      expect(asked).toMatchObject({ title: "Bill INV-26-S1-0001", owner: "S1", mine: false, note: "billed twice" });
      await expect(requestedBill(web, bid, asked.id)).rejects.toThrow(/Only PC S1/);
      // on the PC it is the PC's to approve
      await pullOnce((c) => c.some((x) => x.t === "sync_reviews"));
      const onPc = (await openReviews(pc, pcBid!)).find((r) => r.kind === "cancel")!;
      expect(onPc.mine).toBe(true);
      expect(await requestedBill(pc, pcBid!, onPc.id)).toMatchObject({ kind: "cancel", note: "billed twice", money: "refund" });

      // 3. the PC is "lost": the website takes the bill over; the PC, still offline, edits it meanwhile
      const peerBefore = peer;
      expect(await takeOverBill(web, bid, Number(wBill!.id), "Owner")).toMatchObject({ taken: true });
      expect(await billOwner(web, bid, Number(wBill!.id))).toBeNull();
      expect((await openReviews(web, bid)).find((r) => r.kind === "cancel")).toBeUndefined(); // closed as taken over
      await web`update documents set notes = 'checked' where id = ${wBill!.id}`; // its own now
      await pc`update documents set grand_total = '90' where uid = ${bill!.uid}`;
      peer = peerBefore;
      const r4 = await pushOnce((c) => c.some((x) => x.t === "documents"));
      expect(r4.reviews).toBe(1);
      expect((await web`select grand_total::text as g, origin_node from documents where id = ${wBill!.id}`)[0]).toEqual({ g: "100.0000", origin_node: "W" });
      const late = (await openReviews(web, bid)).find((r) => r.kind === "edit" && r.tbl === "documents")!;
      expect(late.fields.map((f) => [f.col, f.hereLabel, f.thereLabel]).sort()).toEqual([["grand_total", "100.0000", "90.0000"], ["notes", "checked", "—"]]);
      // the take-over reaches the PC: the bill is the website's there too
      await pullOnce((c) => c.some((x) => x.t === "documents"));
      expect((await pc`select origin_node from documents where uid = ${bill!.uid}`)[0]!.origin_node).toBe("W");
      await expect(pc`update documents set grand_total = '80' where uid = ${bill!.uid}`).rejects.toThrow(/SYNC_OWNER:W/);
    } finally {
      await web.end(); await pc.end();
      await new Promise((r) => setTimeout(r, 300));
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 180_000);
});
