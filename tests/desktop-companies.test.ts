import "../src/lib/env/load";
import { afterAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { companyDb, companyDir, newCompany, readRegistry, safeDbName, sameBusiness, writeRegistry } from "../desktop/src/companies-core";

/**
 * docs/39 (CO1) — more than one company on one desktop PC: an install from before reads as one company whose files stay
 * where they are; each added company has its own folder and database; one business is never added twice.
 */
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(path.join(tmpdir(), "qpco-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe("companies on this PC", () => {
  it("an install from before is company #1, its files where they always were", () => {
    const base = tmp();
    writeFileSync(path.join(base, "licence.txt"), "old licence");
    const r = readRegistry(base);
    expect(r.companies).toHaveLength(1);
    expect(r.companies[0]).toMatchObject({ id: "c1", legacy: true });
    expect(r.current).toBe("c1");
    expect(companyDir(base, r.companies[0]!)).toBe(base); // licence.txt, secrets.bin, config.json, backups/ — unmoved
    expect(companyDb(r.companies[0]!)).toBe("postgres");
  });

  it("adds a company with its own folder and database, and keeps the list", () => {
    const base = tmp();
    const r = readRegistry(base);
    const c = newCompany(base, r, 1000);
    r.companies.push(c);
    writeRegistry(base, r);
    expect(c).toMatchObject({ id: "c2", name: "New company", bid: null });
    expect(companyDir(base, c)).toBe(path.join(base, "companies", "c2"));
    expect(existsSync(companyDir(base, c))).toBe(true);
    expect(companyDb(c)).toBe("co_c2");
    expect(safeDbName("co_c2")).toBe(true);
    expect(safeDbName("co_c2; drop database postgres")).toBe(false);
    const again = readRegistry(base);
    expect(again.companies.map((x) => x.id)).toEqual(["c1", "c2"]);
    // a folder left behind by hand is never reused
    mkdirSync(path.join(base, "companies", "c3"));
    expect(newCompany(base, again).id).toBe("c4");
  });

  it("finds the same business already on this PC", () => {
    const base = tmp();
    const r = readRegistry(base);
    r.companies[0]!.bid = 5;
    const c = newCompany(base, r); r.companies.push(c);
    expect(sameBusiness(r, c.id, 5)?.id).toBe("c1");
    expect(sameBusiness(r, c.id, 6)).toBeNull();
    expect(sameBusiness(r, "c1", 5)).toBeNull(); // not itself
  });

  it("a broken list starts again from the install's own company (no data is touched)", () => {
    const base = tmp();
    writeFileSync(path.join(base, "companies.json"), "{ not json");
    expect(readRegistry(base).companies[0]).toMatchObject({ id: "c1", legacy: true });
    writeFileSync(path.join(base, "companies.json"), JSON.stringify({ v: 1, companies: [{ id: "c1", legacy: true, name: "A" }, { id: "c2", name: "B" }], current: "c9", askAtStart: true }));
    expect(readRegistry(base).current).toBe("c1"); // an unknown current company: the first one
  });
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
run("a company's own database", () => {
  it("is made once in the same PostgreSQL, and only with a company name", async () => {
    const { createCompanyDb } = await import("../scripts/desktop-boot");
    const name = `co_c${Date.now() % 1_000_000}`;
    const admin = postgres(url!, { max: 1, onnotice: () => {} });
    try {
      await createCompanyDb(url!, name);
      await createCompanyDb(url!, name); // again: nothing happens
      const [r] = await admin<{ n: number }[]>`select count(*)::int as n from pg_database where datname = ${name}`;
      expect(r!.n).toBe(1);
      await expect(createCompanyDb(url!, "billing; drop database x")).rejects.toThrow(/not a company database/);
    } finally {
      await admin.unsafe(`drop database if exists "${name}" with (force)`);
      await admin.end({ timeout: 5 });
    }
  });
});
