import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import type { Session } from "../src/lib/auth/session";

/**
 * Production planning across sync (docs/18 §B3b, modules/production-planning.md): a plan approved on the website is
 * copied to a PC, where its integer ids are different. The PC must read the plan in its own ids, make its steps and
 * finalise them; the website then gets the productions and the plan's progress back. Two real databases.
 */
const h = vi.hoisted(() => ({ db: null as unknown, session: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.db }));
vi.mock("@/lib/auth/session", async (orig) => {
  const m = await orig<typeof import("../src/lib/auth/session")>();
  const get = async () => h.session as Session;
  return { ...m, assertServerSession: () => {}, getSession: get, requireSession: get, requirePermission: async (key: string, ctx?: { locationId?: number }) => {
    if (!m.can(h.session as Session, key, ctx)) throw new m.ForbiddenError(key);
    return h.session as Session;
  } };
});
vi.mock("next/cache", async (orig) => ({ ...(await orig<object>()), revalidatePath: () => {}, revalidateTag: () => {} }));

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  for (let n = 0; ; n++) { const v = await fn(); if (ok(v) || n > 100) return v; await new Promise((r) => setTimeout(r, 100)); }
}
const dbUrl = (name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };
function ok<T>(r: { ok: true; data: T } | { ok: false; error: { message: string } }): T {
  if (!r.ok) throw new Error(`action failed: ${r.error.message}`);
  return r.data;
}
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

run("production planning across sync", () => {
  it("a plan approved on the website is made on a PC and its progress comes back", async () => {
    const stamp = Date.now();
    const names = { web: `bo_pweb_${stamp}`, pc: `bo_ppc_${stamp}` };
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
      const { apply, collect, snapshot, logPosition, SNAP_START, START } = await import("../src/lib/sync/engine");
      const s = await import("../src/lib/db/schema");
      const { drizzle } = await import("drizzle-orm/postgres-js");
      const { PERMISSIONS } = await import("../src/lib/auth/permissions");
      const { saveRecipe, saveProduction } = await import("../src/lib/services/manufacturing");
      const { createPurchase } = await import("../src/lib/services/purchases");
      const { savePlan, getPlan, makeFromPlan } = await import("../src/lib/services/planning");

      await migrateDatabase(web);
      await migrateDatabase(pc);
      await pc`update sync_meta set value = 'L' where key = 'node'`;
      await setNode(pc, "S1");
      const wdb = drizzle(web, { schema: s, casing: "snake_case" }), pdb = drizzle(pc, { schema: s, casing: "snake_case" });
      await seedPermissionRegistry(wdb as never);
      await seedPermissionRegistry(pdb as never);

      // the website's business: a shop, an owner, two recipes (coconut → copra → oil), stock
      const [biz] = await wdb.insert(s.businesses).values({ name: "Oil Mill", enabledModules: { manufacturing: true, mfg_planning: true } }).returning();
      await provisionBusiness(wdb as never, biz!.id);
      await wdb.insert(s.locations).values({ businessId: biz!.id, name: "Mill" });
      await wdb.insert(s.users).values({ authUserId: crypto.randomUUID(), businessId: biz!.id, username: "owner", firstName: "O" });
      // a few unrelated rows first, so the PC's ids are not the website's
      for (const t of ["products", "variations", "recipes", "production_plans", "production_plan_targets", "documents", "document_lines"]) await pc.unsafe(`select setval(pg_get_serial_sequence('${t}', 'id'), 5000)`);

      const sessionFor = async (db: typeof wdb, bid: number): Promise<Session> => {
        const [b] = await db.select().from(s.businesses).where((await import("drizzle-orm")).eq(s.businesses.id, bid));
        const [loc] = await db.execute<{ id: number }>((await import("drizzle-orm")).sql`select id from locations where business_id = ${bid} order by id limit 1`);
        const user = (await db.query.users.findFirst({ where: (x, { eq }) => eq(x.businessId, bid) }))!;
        return { user: { ...user, maxSalesDiscountPercent: null, defaultLocationId: Number(loc!.id) }, business: { ...b!, enabledModules: { ...(b!.enabledModules as object), manufacturing: true, mfg_planning: true }, transactionEditDays: 30 },
          permissions: new Set(PERMISSIONS.map((p) => p.key)), denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
      };
      h.db = wdb; h.session = await sessionFor(wdb, biz!.id);
      const L = (h.session as Session).locationIds[0]!;
      const product = async (name: string) => {
        const [unit] = await web<{ id: number }[]>`select id from units where business_id = ${biz!.id} order by id limit 1`;
        const unitId = unit?.id ?? (await web<{ id: number }[]>`insert into units (business_id, name, short_name) values (${biz!.id}, 'Kg', 'kg') returning id`)[0]!.id;
        const [p] = await web<{ id: number }[]>`insert into products (business_id, name, sku, unit_id, manage_stock) values (${biz!.id}, ${name}, ${name}, ${unitId}, true) returning id`;
        const [v] = await web<{ id: number }[]>`insert into variations (business_id, product_id, sku, sell_price_inc, purchase_price_exc) values (${biz!.id}, ${p!.id}, ${name}, 100, 10) returning id`;
        return { productId: Number(p!.id), variationId: Number(v!.id) };
      };
      const coconut = await product("coconut"), copra = await product("copra"), oil = await product("oil");
      const [sup] = await web<{ id: number }[]>`insert into contacts (business_id, kind, display_name, mobile) values (${biz!.id}, 'supplier', 'Farm', '9800000001') returning id`;
      ok(await saveRecipe({ name: "copra", outputs: [{ ...copra, quantity: 40, isPrimary: true, isDefaultForVariation: true }], ingredients: [{ ...coconut, quantity: 100 }] }));
      const rOil = ok(await saveRecipe({ name: "oil", outputs: [{ ...oil, quantity: 6, isPrimary: true, isDefaultForVariation: true }], ingredients: [{ ...copra, quantity: 10 }] })) as { id: number };
      ok(await createPurchase({ contactId: Number(sup!.id), locationId: L, docDate: today, receiveNow: true, lines: [{ variationId: copra.variationId, quantity: 40, unitPrice: 95 }, { variationId: coconut.variationId, quantity: 400, unitPrice: 10 }] }));
      const plan = ok(await savePlan({ locationId: L, planDate: today, approve: true, targets: [{ variationId: oil.variationId, recipeId: rOil.id, quantity: 120 }] }));
      const [planRow] = await web<{ uid: string }[]>`select uid::text from production_plans where id = ${plan.id}`;

      // the PC's first copy
      const from = await logPosition(web);
      let pcBid: number | null = null;
      for (let pos: typeof SNAP_START | null = SNAP_START; pos; ) {
        const page = await snapshot(web, biz!.id, pos, 200);
        pcBid = (await apply(pc, "W", page.changes, pcBid)).businessId;
        pos = page.next;
      }
      expect(await pc`select tbl, error from sync_conflicts`).toEqual([]);
      const [pcPlan] = await pc<{ id: number }[]>`select id from production_plans where uid = ${planRow!.uid}`;
      const pcId = Number(pcPlan!.id);
      expect(pcId).not.toBe(plan.id);
      const [pcOil] = await pc<{ id: number }[]>`select v.id from variations v where v.sku = 'oil'`;
      const [pcCopra] = await pc<{ id: number }[]>`select v.id from variations v where v.sku = 'copra'`;

      // on the PC: the plan reads in the PC's own ids
      h.db = pdb; h.session = await sessionFor(pdb, pcBid!);
      const onPc = (await getPlan(pcId, h.session as Session))!;
      expect(onPc.status).toBe("approved");
      expect(onPc.steps.find((st) => st.kind === "target")!.variationId).toBe(Number(pcOil!.id));
      expect(onPc.materials.find((m) => m.variationId === Number(pcCopra!.id))?.make).toBeTruthy();
      expect(onPc.steps.find((st) => st.kind === "semi")!.ready).toBe(true); // the oil step waits for its copra

      // make and finalise on the PC
      const made = ok(await makeFromPlan({ id: pcId, stepKeys: null }));
      expect(made.made).toHaveLength(2);
      for (const m of made.made) {
        const [d] = await pc<{ meta: Record<string, unknown> }[]>`select meta from documents where id = ${m.id}`;
        const lines = await pc<{ product_id: number; variation_id: number; quantity: string; is_output: boolean }[]>`select product_id, variation_id, quantity::text, is_output from document_lines where document_id = ${m.id} order by line_no`;
        const meta = d!.meta as { recipeId: number; batchMultiplier: number };
        ok(await saveProduction({ id: m.id, status: "final", locationId: (h.session as Session).locationIds[0]!, docDate: today, recipeId: meta.recipeId, batchMultiplier: meta.batchMultiplier,
          outputs: lines.filter((l) => l.is_output).map((l) => ({ productId: Number(l.product_id), variationId: Number(l.variation_id), expectedQty: Number(l.quantity), quantity: Number(l.quantity), costSharePercent: 100, isPrimary: true })),
          ingredients: lines.filter((l) => !l.is_output).map((l) => ({ productId: Number(l.product_id), variationId: Number(l.variation_id), quantity: Number(l.quantity) })) }));
      }
      const donePc = (await getPlan(pcId, h.session as Session))!;
      expect(donePc.status).toBe("done");
      expect(Number(donePc.targets[0]!.made)).toBe(120);

      // back to the website: productions, links and the plan's status
      const out = await until(() => collect(pc, pcBid!, START, (o) => o === null, 10_000), (x) => x.changes.some((c) => c.t === "production_plan_links"));
      await apply(web, "S1", out.changes, biz!.id);
      expect(await web`select tbl, error from sync_conflicts`).toEqual([]);
      h.db = wdb; h.session = await sessionFor(wdb, biz!.id);
      const back = (await getPlan(plan.id, h.session as Session))!;
      expect(back.status).toBe("done");
      expect(Number(back.targets[0]!.made)).toBe(120);
      expect(back.steps.every((st) => st.productions.some((p) => p.status === "final"))).toBe(true);
      void from;
    } finally {
      await web.end(); await pc.end();
      await new Promise((r) => setTimeout(r, 300));
      for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
      await admin.end();
    }
  }, 240_000);
});
