import "../src/lib/env/load";
import { describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import type { Session } from "../src/lib/auth/session";
import { DEFAULT_HOME_SHORTCUTS, HOME_SHORTCUTS, homeKeys, homeShortcutsOf, homeShortcutsSchema, MAX_HOME_SHORTCUTS, shortcutOn } from "../src/lib/home-shortcuts";
import { saveHomeShortcuts } from "../src/lib/services/home-shortcuts";

vi.mock("server-only", () => ({}));
const hrefs = (x: Array<{ href: string }>) => x.map((k) => k.href);
const at = (href: string) => HOME_SHORTCUTS.find((x) => x.href === href)!;

describe("Home shortcuts", () => {
  it("nothing saved = the six Home always had, in that order", () => {
    const six = ["/pos", "/sales/new", "/money/receive", "/money/pay", "/expenses/new", "/purchases/new"];
    expect(DEFAULT_HOME_SHORTCUTS).toEqual(six);
    for (const s of [null, {}, { homeShortcuts: [] }, { homeShortcuts: "x" }]) expect(homeShortcutsOf(s)).toEqual(six);
  });
  it("offers each address once, with repair and rental among them", () => {
    expect(new Set(hrefs(HOME_SHORTCUTS)).size).toBe(HOME_SHORTCUTS.length);
    expect(hrefs(HOME_SHORTCUTS)).toEqual(expect.arrayContaining(["/repairs/new", "/repairs", "/rentals/new", "/rentals/calendar"]));
  });
  it("keeps the saved order and drops addresses that are gone or repeated", () => {
    expect(homeShortcutsOf({ homeShortcuts: ["/repairs/new", "/gone", 4, "/pos", "/repairs/new"] })).toEqual(["/repairs/new", "/pos"]);
  });
  it("a person sees only what they may open; the standard ones if that is nothing", () => {
    const saved = { homeShortcuts: ["/repairs/new", "/pos"] };
    expect(hrefs(homeKeys(saved, (x) => x.perm === "pos.access"))).toEqual(["/pos"]);
    expect(hrefs(homeKeys(saved, (x) => x.perm === "expense.create"))).toEqual(["/expenses/new"]);
    expect(homeKeys(saved, () => false)).toEqual([]);
  });
  it("a module's shortcuts are offered while it is on", () => {
    expect(shortcutOn(at("/repairs/new"), {})).toBe(false);
    expect(shortcutOn(at("/repairs"), { repair: true })).toBe(true);
    expect(shortcutOn(at("/pos"), {})).toBe(true);
  });
  it("refuses none, too many, twice the same and unknown addresses", () => {
    const ok = (shortcuts: string[]) => homeShortcutsSchema.safeParse({ shortcuts }).success;
    expect(ok(["/repairs/new"])).toBe(true);
    expect(ok([])).toBe(false);
    expect(ok(hrefs(HOME_SHORTCUTS).slice(0, MAX_HOME_SHORTCUTS + 1))).toBe(false);
    expect(ok(["/pos", "/pos"])).toBe(false);
    expect(ok(["https://example.com"])).toBe(false);
  });
});

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
(url ? describe : describe.skip)("saveHomeShortcuts", () => {
  it("saves the choice beside the other settings, and the standard set as empty", async () => {
    const client = postgres(url!, { prepare: false, max: 1 });
    const db = drizzle(client, { schema, casing: "snake_case" });
    const ROLLBACK = new Error("rollback");
    try {
      await db.transaction(async (tx) => {
        const business = (await tx.select().from(schema.businesses).limit(1))[0]!;
        const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, business.id) }))!;
        const session = { business, user } as unknown as Session;
        await tx.execute(sql`update businesses set settings = '{"keep": 1}'::jsonb where id = ${business.id}`);
        const read = async () => (await tx.execute<{ settings: Record<string, unknown> }>(sql`select settings from businesses where id = ${business.id}`))[0]!.settings;
        await saveHomeShortcuts(tx as never, session, { shortcuts: ["/repairs/new", "/pos"] });
        expect(await read()).toEqual({ keep: 1, homeShortcuts: ["/repairs/new", "/pos"] });
        await saveHomeShortcuts(tx as never, session, { shortcuts: DEFAULT_HOME_SHORTCUTS });
        expect(await read()).toEqual({ keep: 1, homeShortcuts: [] });
        throw ROLLBACK;
      });
    } catch (e) { if (e !== ROLLBACK) throw e; } finally { await client.end(); }
  });
});
