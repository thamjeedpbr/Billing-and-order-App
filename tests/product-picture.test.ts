import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import { eq } from "drizzle-orm";

/** modules/products.md — a product's picture is saved on its own. A database of its own on the test server. */
const dropped: string[] = [];
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }), headers: async () => new Headers({ host: "erp.example.com" }) }));
vi.mock("../src/lib/files/storage", () => ({ uploadFile: async (_b: string, key: string) => key, deleteFile: async (_b: string, key: string) => { dropped.push(key); }, readFile: async () => null, signedUrl: async () => "" }));

const testUrl = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || "";
const dbUrl = (name: string) => { const u = new URL(testUrl); u.pathname = `/${name}`; return u.toString(); };

(testUrl ? describe : describe.skip)("product picture", () => {
  const name = `bo_product_picture_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql;
  let svc: typeof import("../src/lib/services/product-picture"), s: typeof import("../src/lib/db/schema");
  let db: Awaited<ReturnType<typeof import("../src/lib/db/client").getControlDb>>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the service reads only these fields of a Session
  let me: any, other: any, a = 0, b = 0;
  const png = () => new File([new Uint8Array([1, 2, 3])], "x.png", { type: "image/png" });
  const row = async (id: number) => (await db.select().from(s.products).where(eq(s.products.id, id)))[0]!;

  beforeAll(async () => {
    admin = postgres(testUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${name}`);
    process.env.DATABASE_URL = process.env.DATABASE_DIRECT_URL = dbUrl(name);
    process.env.APP_URL = "https://erp.example.com/";
    sql = postgres(dbUrl(name), { max: 1, onnotice: () => {} });
    await (await import("../src/lib/db/migrate")).migrateDatabase(sql);
    db = await (await import("../src/lib/db/client")).getControlDb();
    s = await import("../src/lib/db/schema"); svc = await import("../src/lib/services/product-picture");
    const business = async (nm: string) => {
      const [x] = await db.insert(s.businesses).values({ name: nm }).returning();
      const [u] = await db.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: x!.id, username: nm, firstName: nm }).returning();
      return { user: { id: u!.id }, business: { id: x!.id } };
    };
    me = await business("Scoops"); other = await business("Rival");
    const [unit] = await db.insert(s.units).values({ businessId: me.business.id, name: "Piece", shortName: "pc" }).returning();
    const made = await db.insert(s.products).values(["A", "B"].map((n) => ({ businessId: me.business.id, name: n, sku: n, unitId: unit!.id }))).returning();
    a = made[0]!.id; b = made[1]!.id;
  }, 180_000);
  afterAll(async () => {
    await sql?.end();
    await admin?.unsafe(`drop database if exists ${name} with (force)`); await admin?.end();
  });

  it("saves an https link and changes nothing else on the product", async () => {
    const before = await row(a), { url } = await svc.setProductPicture(me, a, png()), after = await row(a);
    expect(url).toMatch(new RegExp(`^https://erp\\.example\\.com/api/store/v1/images/${me.business.id}/store/product/[0-9a-f-]{36}\\.png$`));
    expect({ ...after, imageUrl: null, updatedAt: null }).toEqual({ ...before, imageUrl: null, updatedAt: null });
    expect(after.imageUrl).toBe(url);
  });

  it("deletes the old file only when no other product uses it", async () => {
    const first = (await row(a)).imageUrl!;
    await db.update(s.products).set({ imageUrl: first }).where(eq(s.products.id, b));
    await svc.setProductPicture(me, a, png()); expect(dropped).toEqual([]);
    await svc.setProductPicture(me, b, null); expect(dropped).toEqual([first.split("/images/")[1]]);
    expect((await row(b)).imageUrl).toBeNull();
  });

  it("refuses another company's product and files that aren't pictures", async () => {
    await expect(svc.setProductPicture(other, a, png())).rejects.toThrow(/not found/);
    await expect(svc.setProductPicture(me, a, new File(["x"], "x.pdf", { type: "application/pdf" }))).rejects.toThrow(/Only JPG/);
  });
});
