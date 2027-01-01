import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { saveSaleTx, saleSchema } from "../src/lib/services/sale-post";
import { countryByCode } from "../src/lib/countries";
import { applyCountryPack, createCompanyTemplate, deleteCompanyTemplate, resolvePrint, restoreTemplateVersion, saveAssignment, saveCompanyTemplate, saveReceiptDarkness } from "../src/lib/services/print-templates";
import { buildPrintDoc } from "../src/lib/print/build/document";
import { saleReceiptFromDoc } from "../src/lib/services/sale-receipt";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("../src/lib/auth/session")>()), assertServerSession: () => {} }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/**
 * docs/33 P2–P5 over a real database: the country pack, a company template with its locks and versions, a per-document
 * assignment, the version frozen on a bill, other documents on the print route, and the text receipt. Rolled back.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

run("print templates (DB)", () => {
  it("pack → company template → assignment → frozen version on reprint; delivery note and credit note build", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    try {
      await db.transaction(async (tx) => {
        h.tx = tx;
        const bid = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!.id;
        await tx.execute(sql`select id from number_sequences where business_id = ${bid} order by id for update`);
        const SA = countryByCode("SA")!.id;
        await tx.execute(sql`update businesses set country_id = ${SA}, tax_number_1 = '310122393500003', tax_label_1 = 'VAT no.',
          settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{tax}', '{"system":"vat"}'::jsonb) where id = ${bid}`);
        const business = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
        const L = Number(loc!.id);
        const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
        const session = { user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L }, business: { ...business, transactionEditDays: 30, enabledModules: { ...(business.enabledModules ?? {}) } }, permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [L] } as unknown as Session;
        const [cash] = await tx.execute<{ id: number }>(sql`select id from payment_methods where business_id = ${bid} and kind = 'cash' and deleted_at is null limit 1`);
        const [pcs] = await tx.execute<{ id: number }>(sql`select id from units where business_id = ${bid} and short_name = 'pcs'`);
        const [p] = await tx.execute<{ id: number }>(sql`insert into products (business_id, name, sku, unit_id, manage_stock) values (${bid}, 'Print lamp', 'T-PT-1', ${pcs!.id}, false) returning id`);
        const [v] = await tx.execute<{ id: number }>(sql`insert into variations (business_id, product_id, sku, sell_price_inc) values (${bid}, ${p!.id}, 'T-PT-1', 115) returning id`);
        const sell = () => saveSaleTx(tx as Tx, session, saleSchema.parse({
          id: null, status: "final", subType: "invoice", contactId: null, locationId: L, docDate: null,
          lines: [{ variationId: Number(v!.id), quantity: 1, unitPrice: 115, priceMode: "inclusive" }], payments: [{ paymentMethodId: Number(cash!.id), accountId: null, amount: 115 }] }));

        // nothing chosen: Saudi Arabia's pack
        expect((await resolvePrint(tx, business, { locationId: L, kind: "sale_invoice", paper: "a4" })).key).toBe("a4.saudi");
        expect((await resolvePrint(tx, business, { locationId: L, kind: "quotation", paper: "a4" })).key).toBe("a4.minimal");
        await tx.execute(sql`delete from print_assignments where business_id = ${bid}`);
        expect((await applyCountryPack(tx as Tx, session)).added).toBeGreaterThan(5);
        expect((await applyCountryPack(tx as Tx, session)).added).toBe(0);

        // a company copy of Saudi boxed; a locked key is not stored and still wins
        const { id: tid } = await createCompanyTemplate(tx as Tx, session, { baseKey: "a4.saudi", name: "Our Saudi" });
        await expect(createCompanyTemplate(tx as Tx, session, { baseKey: "a4.saudi", name: "our saudi" })).rejects.toThrow(/exists/);
        const v2 = await saveCompanyTemplate(tx as Tx, session, { id: tid, name: "Our Saudi", version: 1, settings: { headings: { sale_invoice: { en: "Invoice v2" } }, party: { showTaxNo: false, showPhone: false } } });
        expect(v2.version).toBe(2);
        const [stored] = await tx.execute<{ settings: { party: Record<string, boolean> } }>(sql`select settings from print_templates where id = ${tid}`);
        expect(stored!.settings.party).toEqual({ showPhone: false });
        await expect(saveCompanyTemplate(tx as Tx, session, { id: tid, name: "Our Saudi", version: 1, settings: {} })).rejects.toThrow(/meanwhile/);

        // assign it to A4 invoices; a thermal template can't be put on A4
        await saveAssignment(tx as Tx, session, { locationId: null, docKind: "sale_invoice", paper: "a4", choice: `t:${tid}`, copies: 2, headingEn: "", headingAr: "" });
        await expect(saveAssignment(tx as Tx, session, { locationId: null, docKind: "sale_invoice", paper: "a4", choice: "t80.standard", copies: 1, headingEn: "", headingAr: "" })).rejects.toThrow(/thermal/);
        const r = await resolvePrint(tx, business, { locationId: L, kind: "sale_invoice", paper: "a4" });
        expect(r).toMatchObject({ key: "a4.saudi", templateId: tid, version: 2, copies: 2, source: "business" });
        expect(r.settings.headings.sale_invoice?.en).toBe("Invoice v2");
        expect(r.settings.party.showTaxNo).toBe(true);

        // a bill made now keeps version 2 after the template changes again
        const s1 = await sell();
        const [m] = await tx.execute<{ print: Record<string, { templateId: number; version: number }> }>(sql`select meta->'print' as print from documents where id = ${s1.id}`);
        expect(m!.print["sale_invoice:a4"]).toEqual({ templateId: tid, version: 2 });
        await saveCompanyTemplate(tx as Tx, session, { id: tid, name: "Our Saudi", version: 2, settings: { headings: { sale_invoice: { en: "Invoice v3" } } } });
        const doc = (await buildPrintDoc(session, "sale", s1.id))!;
        expect(doc.kind).toBe("sale_invoice");
        expect(doc.qr?.kind).toBe("zatca");
        const old = await resolvePrint(tx, business, { locationId: L, kind: "sale_invoice", paper: "a4", frozen: doc.source?.frozen });
        expect(old.settings.headings.sale_invoice?.en).toBe("Invoice v2");
        expect((await resolvePrint(tx, business, { locationId: L, kind: "sale_invoice", paper: "a4" })).settings.headings.sale_invoice?.en).toBe("Invoice v3");

        // restore and reset are new versions
        expect((await restoreTemplateVersion(tx as Tx, session, tid, 2)).version).toBe(4);
        expect((await restoreTemplateVersion(tx as Tx, session, tid, "builtin")).version).toBe(5);

        // other documents on the same route
        const dn = (await buildPrintDoc(session, "delivery", s1.id))!;
        expect(dn).toMatchObject({ kind: "delivery_note", partyRole: "Deliver to", paymentStatus: null, qr: null });
        expect(dn.flags.noPrices).toBe(true);
        expect(await buildPrintDoc(session, "quotation", s1.id)).toBeNull();
        expect(await buildPrintDoc(session, "nope", s1.id)).toBeNull();

        // the network receipt on the PrintDoc: Saudi thermal pack, ZATCA QR drawn by the printer
        const text = (await saleReceiptFromDoc(session, s1.id, L, 48))!;
        expect(text).toContain("SIMPLIFIED TAX INVOICE");
        expect(text).toContain("@@QR:");

        // the shop's print darkness: every receipt follows it, and the other print settings stay
        await tx.execute(sql`update businesses set settings = jsonb_set(settings, '{print}', '{"preview":true}'::jsonb) where id = ${bid}`);
        await saveReceiptDarkness(tx as Tx, session, "extra");
        const shop = (await tx.select().from(schema.businesses).where(sql`id = ${bid}`))[0]!;
        expect((shop.settings as { print: unknown }).print).toEqual({ preview: true, darkness: "extra" });
        expect((await resolvePrint(tx, business, { locationId: L, kind: "pos_bill", paper: "thermal" })).settings.style.darkness).toBe("dark");
        expect((await resolvePrint(tx, shop, { locationId: L, kind: "pos_bill", paper: "thermal" })).settings.style.darkness).toBe("extra");

        // deleting the template sends its documents back to the pack
        await deleteCompanyTemplate(tx as Tx, session, tid);
        expect((await resolvePrint(tx, business, { locationId: L, kind: "sale_invoice", paper: "a4" })).templateId).toBeNull();
        throw ROLLBACK;
      }).catch((e) => { if (e !== ROLLBACK) throw e; });
    } finally {
      await client.end();
    }
  }, 60_000);
});
