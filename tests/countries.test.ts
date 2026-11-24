import "../src/lib/env/load";
import { describe, it, expect } from "vitest";
import postgres from "postgres";

/**
 * The country master in a real database (docs/03 §2a): the migration fills `countries` with exactly the bundled list
 * (same ids everywhere), and a business created for the UAE gets AED, Asia/Dubai and a UAE first shop. A fresh database
 * is created and dropped here.
 */
const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };

run("country master", () => {
  it("the table equals the bundled list, and a UAE business gets the UAE defaults", async () => {
    const name = `bo_country_${Date.now()}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    const sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    try {
      const { migrateDatabase } = await import("../src/lib/db/migrate");
      await migrateDatabase(sql);
      const { COUNTRIES, countryByCode } = await import("../src/lib/countries");

      const rows = await sql<Array<Record<string, unknown>>>`select id::int, name, code, country_code, flag_icon, phone_validation, currency_code, currency_symbol,
        currency_name, currency_decimals, currency_position, time_zone, is_active, sort_order from countries order by id`;
      expect(rows.map((r) => ({ id: r.id, name: r.name, code: r.code, dialCode: r.country_code, flag: r.flag_icon, phoneValidation: r.phone_validation,
        currencyCode: r.currency_code, currencySymbol: r.currency_symbol, currencyName: r.currency_name, currencyDecimals: r.currency_decimals,
        currencyPosition: r.currency_position, timeZone: r.time_zone, isActive: r.is_active, sortOrder: r.sort_order }))).toEqual(COUNTRIES);
      // the identity sequence is past the fixed ids
      const [seq] = await sql<{ next: number }[]>`select nextval(pg_get_serial_sequence('countries', 'id'))::int as next`;
      expect(seq!.next).toBeGreaterThan(COUNTRIES.length);
      // countries are reference data: no sync capture columns
      const [uidCols] = await sql<{ n: number }[]>`select count(*)::int as n from information_schema.columns where table_name = 'countries' and column_name = 'uid'`;
      expect(uidCols!.n).toBe(0);

      // a business for the UAE, made the way Super admin › New business makes one in its own database
      const { createBusinessInDatabase } = await import("../src/lib/services/tenants");
      const AE = countryByCode("AE")!;
      await createBusinessInDatabase(dbUrl(name), { businessId: 7001, name: "Dubai Mobiles", shopName: "Deira", state: "", stateCode: "", countryId: AE.id,
        owner: { authUserId: crypto.randomUUID(), name: "Owner", email: "owner@dubai.test" } });
      const [b] = await sql`select country_id::int, currency_code, currency_symbol, currency_precision, time_zone, tax_label_1 from businesses where id = 7001`;
      expect(b).toMatchObject({ country_id: AE.id, currency_code: "AED", currency_symbol: "د.إ", currency_precision: 2, time_zone: "Asia/Dubai" });
      expect(b!.tax_label_1).toBe("TRN");
      // …and starts on the UAE VAT preset (tax-system.ts), not India's GST rates
      const cats = await sql`select name from tax_categories where business_id = 7001 order by name`;
      expect(cats.map((c) => c.name)).toEqual(["Exempt", "VAT 0% (zero-rated)", "VAT 5%", "VAT 5% reverse charge (imported goods)", "VAT 5% reverse charge (imported services)"]);
      const [loc] = await sql`select country, state, state_code from locations where business_id = 7001`;
      expect(loc).toMatchObject({ country: "AE", state: null, state_code: null });

      // without a country: India, as every business before the country master
      const fresh = `${name}_in`;
      await admin.unsafe(`create database ${fresh}`);
      try {
        await createBusinessInDatabase(dbUrl(fresh), { businessId: 7002, name: "Kochi Stall", shopName: "Main", state: "Kerala", stateCode: "32",
          owner: { authUserId: crypto.randomUUID(), name: "Owner", email: "owner@kochi.test" } });
        const x = postgres(dbUrl(fresh), { max: 1, onnotice: () => {} });
        const [bi] = await x`select c.code, b.currency_code, b.time_zone, b.tax_label_1 from businesses b join countries c on c.id = b.country_id where b.id = 7002`;
        await x.end();
        expect(bi).toMatchObject({ code: "IN", currency_code: "INR", time_zone: "Asia/Kolkata", tax_label_1: "GSTIN" });
      } finally {
        await admin.unsafe(`drop database if exists ${fresh} with (force)`);
      }
    } finally {
      await sql.end();
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end();
    }
  }, 120_000);
});
