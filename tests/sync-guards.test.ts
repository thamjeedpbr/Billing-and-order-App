import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";

/**
 * What the website refuses from a PC's upload (lib/sync/engine.ts apply), with the PC's node S1 as sender:
 * platform rights (is_super_admin) and a user's sign-in identity never come from a PC; a link sent as a raw id
 * (which would point at any business's row) is refused; a row with business_id always lands in the PC's business;
 * a new business row is refused; a bill signed for ZATCA keeps what it says (money on it still lands); a batch's
 * remaining quantity is rebuilt from its allocations; a barcode / username taken twice is renamed, not left waiting.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("sync guards", () => {
  it("refuses what a PC must not change", async () => {
    const name = `bo_sguard_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = dbUrl(name);
    process.env.DATABASE_DIRECT_URL = dbUrl(name);
    const web = postgres(dbUrl(name), { max: 2, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      const { seedPermissionRegistry, provisionBusiness } = await import("../src/lib/services/provision");
      const { getControlDb } = await import("../src/lib/db/client");
      const { apply } = await import("../src/lib/sync/engine");
      const s = await import("../src/lib/db/schema");
      await migrateDatabase(web);
      const db = await getControlDb();
      await seedPermissionRegistry(db as never);
      const [biz] = await db.insert(s.businesses).values({ name: "Mine" }).returning();
      const [other] = await db.insert(s.businesses).values({ name: "Other" }).returning();
      for (const b of [biz!, other!]) { await provisionBusiness(db as never, b.id); await db.insert(s.locations).values({ businessId: b.id, name: `${b.name} shop` }); }
      const [owner] = await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: biz!.id, username: "owner", firstName: "O" }).returning();
      const [theirs] = await db.insert(s.contacts).values({ businessId: other!.id, kind: "customer", displayName: "Their customer", mobile: "+966500000001" }).returning();
      const uidOf = async (t: string, id: number) => (await web.unsafe<{ u: string }[]>(`select uid::text as u from ${t} where id = $1`, [id]))[0]!.u;
      const bizUid = await uidOf("businesses", biz!.id);
      const errors = async () => (await web<{ tbl: string; error: string }[]>`select tbl, error from sync_conflicts where resolved_at is null order by id`).map((r) => `${r.tbl}: ${r.error}`);
      const push = (changes: Array<{ t: string; u: string; r?: Record<string, unknown> }>) => apply(web, "S1", changes, biz!.id);

      // 1. platform rights and sign-in identity never come from a PC
      const newUser = crypto.randomUUID();
      await push([{ t: "users", u: newUser, r: { uid: newUser, business_id: bizUid, username: "sneaky", first_name: "S", is_super_admin: true, auth_user_id: crypto.randomUUID() } }]);
      const ownerUid = await uidOf("users", owner!.id);
      await push([{ t: "users", u: ownerUid, r: { uid: ownerUid, business_id: bizUid, username: "owner", first_name: "O2", is_super_admin: true, auth_user_id: crypto.randomUUID() } }]);
      const users = await web<{ u: string; sa: boolean; auth: string; first: string; bid: number }[]>`select uid::text as u, is_super_admin as sa, auth_user_id::text as auth, first_name as first, business_id::int as bid from users order by id`;
      expect(users.every((u) => !u.sa)).toBe(true);
      expect(users.find((u) => u.u === ownerUid)).toMatchObject({ auth: owner!.authUserId, first: "O2" }); // the edit lands, the identity stays
      expect(users.find((u) => u.u === newUser)?.bid).toBe(biz!.id);

      // 2. a user with no business_id lands in this business, never as nobody's (platform staff)
      const loose = crypto.randomUUID();
      await push([{ t: "users", u: loose, r: { uid: loose, username: "loose", first_name: "L" } }]);
      expect((await web<{ bid: number }[]>`select business_id::int as bid from users where uid = ${loose}`)[0]?.bid).toBe(biz!.id);

      // 3. a link sent as a raw id is refused (it would point at the other business's customer)
      const pay = crypto.randomUUID(), addr = crypto.randomUUID();
      const r3 = await push([{ t: "contact_addresses", u: addr, r: { uid: addr, contact_id: theirs!.id, line1: "x" } }, { t: "users", u: pay, r: { uid: pay, business_id: other!.id, username: "raw", first_name: "R" } }]);
      expect(r3.conflicts).toBe(2);
      expect(await web`select 1 from contact_addresses where uid = ${addr}`).toHaveLength(0);
      expect(await web`select 1 from users where uid = ${pay}`).toHaveLength(0);

      // 4. a new business is refused
      const nb = crypto.randomUUID();
      await push([{ t: "businesses", u: nb, r: { uid: nb, name: "Made on a PC" } }]);
      expect(await web`select 1 from businesses where uid = ${nb}`).toHaveLength(0);
      expect((await errors()).filter((e) => e.startsWith("businesses:"))).toHaveLength(1);

      // 5. a bill signed for ZATCA here keeps what it says; money recorded on it still lands
      const [loc] = await db.select().from(s.locations).where((await import("drizzle-orm")).eq(s.locations.businessId, biz!.id));
      const [doc] = await web<{ id: number; u: string }[]>`insert into documents (public_id, business_id, location_id, type, status, doc_no, doc_date, created_by, grand_total, paid_total)
        values (${crypto.randomUUID()}, ${biz!.id}, ${loc!.id}, 'sale', 'final', 'INV-1', now(), ${owner!.id}, 100, 0) returning id::int, uid::text as u`;
      const [unit] = await web<{ id: number }[]>`insert into zatca_units (business_id, common_name, serial_number, org_unit, private_key) values (${biz!.id}, 'egs', '1-a|2-b|3-c', 'x', 'k') returning id::int`;
      await web`insert into zatca_documents (document_id, business_id, unit_id, kind, doc_type, uuid, icv, pih, hash, qr, xml) values (${doc!.id}, ${biz!.id}, ${unit!.id}, 'simplified', 'invoice', ${crypto.randomUUID()}, 1, 'p', 'h', 'q', '<x/>')`;
      const [d0] = await web<{ p: string; at: string }[]>`select public_id::text as p, doc_date::text as at from documents where id = ${doc!.id}`;
      const docRow = { uid: doc!.u, public_id: d0!.p, doc_date: d0!.at, business_id: bizUid, location_id: await uidOf("locations", loc!.id), created_by: ownerUid, type: "sale", status: "final", doc_no: "INV-1" };
      const r5 = await push([{ t: "documents", u: doc!.u, r: { ...docRow, status: "cancelled", grand_total: "100.0000" } }]);
      expect(r5.conflicts).toBe(1);
      expect((await web<{ st: string }[]>`select status as st from documents where id = ${doc!.id}`)[0]?.st).toBe("final");
      const r5b = await push([{ t: "documents", u: doc!.u, r: { ...docRow, grand_total: "100", notes: "paid by card" } }]);
      expect(r5b.conflicts).toBe(0); // the same total written another way, and a note: lands

      // 6. a batch sold from on two nodes: what is left is rebuilt from both allocations, not the last node's figure
      const [prod] = await db.insert(s.products).values({ businessId: biz!.id, name: "Rice", sku: "R1", unitId: (await web<{ id: number }[]>`select id::int from units where business_id = ${biz!.id} limit 1`)[0]!.id }).returning();
      const [v] = await db.insert(s.variations).values({ businessId: biz!.id, productId: prod!.id, sku: "R1", barcode: "8901" }).returning();
      const [layer] = await web<{ id: number; u: string }[]>`insert into stock_layers (business_id, location_id, variation_id, product_id, received_at, unit_cost, qty_in, qty_remaining)
        values (${biz!.id}, ${loc!.id}, ${v!.id}, ${prod!.id}, now(), 5, 10, 7) returning id::int, uid::text as u`;
      const [doc2] = await web<{ id: number }[]>`insert into documents (public_id, business_id, location_id, type, status, doc_date, created_by) values (${crypto.randomUUID()}, ${biz!.id}, ${loc!.id}, 'sale', 'final', now(), ${owner!.id}) returning id::int`;
      const [line] = await web<{ id: number; u: string }[]>`insert into document_lines (document_id, line_no, product_id, variation_id, quantity) values (${doc2!.id}, 1, ${prod!.id}, ${v!.id}, 3) returning id::int, uid::text as u`;
      await web`insert into stock_layer_allocations (layer_id, document_line_id, quantity, unit_cost) values (${layer!.id}, ${line!.id}, 3, 5)`; // sold here: 10 − 3 = 7
      // the PC sold 2 from the same batch and sends its allocation and its figure (10 − 2 = 8)
      const alloc = crypto.randomUUID();
      await push([
        { t: "stock_layers", u: layer!.u, r: { uid: layer!.u, business_id: bizUid, location_id: await uidOf("locations", loc!.id), variation_id: await uidOf("variations", v!.id), product_id: await uidOf("products", prod!.id), received_at: new Date().toISOString(), unit_cost: "5", qty_in: "10", qty_remaining: "8" } },
        { t: "stock_layer_allocations", u: alloc, r: { uid: alloc, layer_id: layer!.u, document_line_id: line!.u, quantity: "2", unit_cost: "5", qty_returned: "0" } },
      ]);
      expect((await web<{ q: string }[]>`select qty_remaining::text as q from stock_layers where id = ${layer!.id}`)[0]?.q).toBe("5.0000");

      // 7. a barcode / username taken on two nodes apart: saved with a changed one and listed, never left waiting
      const v2 = crypto.randomUUID(), u2 = crypto.randomUUID();
      const r7 = await push([
        { t: "variations", u: v2, r: { uid: v2, business_id: bizUid, product_id: await uidOf("products", prod!.id), sku: "R1-B", barcode: "8901" } },
        { t: "users", u: u2, r: { uid: u2, business_id: bizUid, username: "owner", first_name: "Twin" } },
      ]);
      expect(r7.waiting).toBe(0);
      expect((await web<{ b: string }[]>`select barcode as b from variations where uid = ${v2}`)[0]?.b).toBe("8901-S1");
      expect((await web<{ n: string }[]>`select username as n from users where uid = ${u2}`)[0]?.n).toBe("owner-S1");
      expect(await web`select 1 from sync_inbox`).toHaveLength(0);

      // 8. a bill the PC made, paid on the website meanwhile, then cancelled on the PC: the owner's cancel lands (no
      //    review), the payment fields stay the website's
      const [pcDoc] = await web<{ id: number; u: string }[]>`insert into documents (public_id, business_id, location_id, type, status, doc_no, doc_date, created_by, grand_total, paid_total, origin_node)
        values (${crypto.randomUUID()}, ${biz!.id}, ${loc!.id}, 'sale', 'final', 'S1-9', now(), ${owner!.id}, 50, 0, 'S1') returning id::int, uid::text as u`;
      const seen = await (await import("../src/lib/sync/engine")).logPosition(web);
      await web`update documents set paid_total = 50, payment_status = 'paid' where id = ${pcDoc!.id}`; // paid here, after the PC last read
      const [d8] = await web<{ p: string; at: string }[]>`select public_id::text as p, doc_date::text as at from documents where id = ${pcDoc!.id}`;
      const r8 = await apply(web, "S1", [{ t: "documents", u: pcDoc!.u, r: { uid: pcDoc!.u, public_id: d8!.p, doc_date: d8!.at, business_id: bizUid, location_id: await uidOf("locations", loc!.id), created_by: ownerUid, type: "sale", status: "cancelled", doc_no: "S1-9", grand_total: "50", origin_node: "S1" } }], biz!.id, { seen });
      expect(r8.reviews).toBe(0);
      expect((await web<{ st: string }[]>`select status as st from documents where id = ${pcDoc!.id}`)[0]?.st).toBe("cancelled");

      // 9. a deleted row of another business never goes to this business's PC
      const { collect, START } = await import("../src/lib/sync/engine");
      const [gone] = await web<{ u: string }[]>`insert into brands (business_id, name) values (${other!.id}, 'Gone brand') returning uid::text as u`;
      await web`delete from brands where uid = ${gone!.u}`;
      const pulled = await collect(web, biz!.id, START, () => true, 100000);
      expect(pulled.changes.some((c) => c.u === gone!.u)).toBe(false);

      // 10. a waiting row belongs to its business: another business's upload neither retries nor removes it
      const orphan = crypto.randomUUID(), missing = crypto.randomUUID();
      await push([{ t: "user_roles", u: orphan, r: { uid: orphan, user_id: missing, role_id: missing } }]);
      expect((await web<{ b: number }[]>`select business_id::int as b from sync_inbox where uid = ${orphan}`)[0]?.b).toBe(biz!.id);
      await apply(web, "S1", [], other!.id);
      expect(await web`select 1 from sync_inbox where uid = ${orphan}`).toHaveLength(1);
    } finally {
      await web.end();
      const { closeDb } = await import("../src/lib/db/client").then((m) => m as unknown as { closeDb?: () => Promise<void> });
      await closeDb?.().catch(() => {});
      await admin.unsafe(`drop database if exists ${name} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 120_000);
});
