import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { addBrand, addModel, brandList, deleteModel, renameModel } from "../src/lib/services/brand-models";
import { addDeviceToBatch, addToBatchSchema, brandCatalog, createJobs, createJobsSchema, updateJob, updateJobSchema } from "../src/lib/services/repair";
import { repairSettings } from "../src/lib/services/repair-settings";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/** One brand and model list for products and repairs, and "Pick from the list only" on a job. Rolled back. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");

async function inRollback(brandModel: "free" | "list", fn: (tx: Tx, x: { session: Session; tag: string; customer: (n: string) => Promise<number>; job: (id: number) => Promise<typeof schema.repairJobs.$inferSelect> }) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => {
      h.tx = tx;
      const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!, bid = business.id;
      const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
      const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
      const settings = { ...(business.settings ?? {}), repair: { brandModel } };
      const session = { user, business: { ...business, enabledModules: { ...(business.enabledModules ?? {}), repair: true }, settings }, permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => k !== "repair.view_assigned_only")), denied: new Set<string>(), locationIds: [Number(loc!.id)] } as unknown as Session;
      const tag = String(Math.floor(Math.random() * 1e8));
      await fn(tx, { session, tag,
        customer: async (n) => Number((await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', ${n + tag}, '9000066666') returning id`))[0]!.id),
        job: async (id) => (await tx.select().from(schema.repairJobs).where(sql`id = ${id}`))[0]! });
      throw ROLLBACK;
    }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}
const jobs = (contactId: number, devices: Array<Record<string, unknown>>, more: Record<string, unknown> = {}) => createJobsSchema.parse({ contactId, devices, ...more });

run("brands and models", () => {
  it("adds each name once, renames and deletes a model, and stays inside the business", () => inRollback("free", async (tx, { session, tag }) => {
    const b = await addBrand(tx, session, { name: `Zed${tag}` });
    expect(await addBrand(tx, session, { name: `ZED${tag}` })).toMatchObject({ id: b.id, name: `Zed${tag}`, added: false });
    const m = await addModel(tx, session, { brandId: b.id, name: "One" });
    expect((await addModel(tx, session, { brandId: b.id, name: "one" })).id).toBe(m.id);
    const two = await addModel(tx, session, { brandId: b.id, name: "Two" });
    await expect(renameModel(tx, session, { id: two.id, name: "ONE" })).rejects.toThrow("already in the list");
    await renameModel(tx, session, { id: two.id, name: "Two Pro" });
    await deleteModel(tx, session, { id: m.id });
    expect((await brandList(session)).find((x) => x.id === b.id)?.models.map((x) => x.name)).toEqual(["Two Pro"]);
    expect((await addModel(tx, session, { brandId: b.id, name: "One" })).added).toBe(true); // a deleted name can come back
    const other = { ...session, business: { ...session.business!, id: -1 } } as Session;
    expect(await brandList(other)).toEqual([]);
    await expect(addModel(tx, other, { brandId: b.id, name: "X" })).rejects.toThrow("Pick the brand first");
    await expect(deleteModel(tx, other, { id: two.id })).rejects.toThrow("Model not found");
  }));

  it("typing freely keeps whatever is typed (the default)", () => inRollback("free", async (tx, { session, customer, job, tag }) => {
    expect(repairSettings({}).brandModel).toBe("free");
    expect((await brandCatalog(session)).only).toBe(false);
    const r = await createJobs(tx, session, jobs(await customer("Free"), [{ brand: `any${tag}`, model: "thing" }]));
    expect(await job(r.ids[0]!)).toMatchObject({ brand: `any${tag}`, model: "thing" });
  }));

  it("picking from the list only: saved as the list spells it, others refused", () => inRollback("list", async (tx, { session, customer, job, tag }) => {
    const C = await customer("List");
    const b = await addBrand(tx, session, { name: `Zed${tag}` }); await addModel(tx, session, { brandId: b.id, name: "One Pro" });
    const r = await createJobs(tx, session, jobs(C, [{ brand: `zed${tag}`, model: "one pro" }, {}]));
    expect(await job(r.ids[0]!)).toMatchObject({ brand: `Zed${tag}`, model: "One Pro" });
    expect(await job(r.ids[1]!)).toMatchObject({ brand: null, model: null }); // not filled in is still allowed
    await expect(createJobs(tx, session, jobs(C, [{ brand: `Nope${tag}` }]))).rejects.toMatchObject({ field: "brand" });
    await expect(createJobs(tx, session, jobs(C, [{ model: "One Pro" }]))).rejects.toThrow("Pick the brand first");
    await expect(createJobs(tx, session, jobs(C, [{}, { brand: `Zed${tag}`, model: "Nine" }]))).rejects.toMatchObject({ field: "devices.1.model" });
    // edit and "add an item to the batch" follow the same rule; other edits leave the names alone
    await expect(updateJob(tx, session, updateJobSchema.parse({ jobId: r.ids[0], model: "Nine" }))).rejects.toMatchObject({ field: "model" });
    await updateJob(tx, session, updateJobSchema.parse({ jobId: r.ids[1], brand: `ZED${tag}`, model: "ONE PRO" }));
    expect(await job(r.ids[1]!)).toMatchObject({ brand: `Zed${tag}`, model: "One Pro" });
    await expect(addDeviceToBatch(tx, session, addToBatchSchema.parse({ jobId: r.ids[0], device: { brand: `Zed${tag}`, model: "Nine" } }))).rejects.toMatchObject({ field: "model" });
  }));

  it("an item known from an earlier job keeps its names after the rule is switched on", () => inRollback("free", async (tx, { session, customer, job, tag }) => {
    const A = await customer("Known"), B = await customer("Other");
    const old = await createJobs(tx, session, jobs(A, [{ brand: `Old${tag}`, model: "Thing", imei: `35${tag}99` }]));
    const strict = { ...session, business: { ...session.business!, settings: { ...session.business!.settings, repair: { brandModel: "list" } } } } as Session;
    const item = { brand: `Old${tag}`, model: "Thing" };
    const again = await createJobs(tx, strict, jobs(A, [item]));
    expect(await job(again.ids[0]!)).toMatchObject(item);
    await createJobs(tx, strict, jobs(B, [{ ...item, imei: `35${tag}99` }])); // the same unit, now somebody else's
    await expect(createJobs(tx, strict, jobs(B, [{ ...item, model: "Thing 2" }]))).rejects.toMatchObject({ field: "brand" });
    await updateJob(tx, strict, updateJobSchema.parse({ jobId: old.ids[0], ...item, notes: "seen" }));
    expect((await job(old.ids[0]!)).notes).toBe("seen");
  }));

  it("each item keeps its own technician, or nobody", () => inRollback("free", async (tx, { session, customer, job }) => {
    const me = session.user.id;
    const r = await createJobs(tx, session, jobs(await customer("Tech"), [{ technicianId: me }, { technicianId: null }], { technicianId: null }));
    expect([(await job(r.ids[0]!)).technicianId, (await job(r.ids[1]!)).technicianId]).toEqual([me, null]);
  }));

  it("keeps each item's own technician, and \"Nobody yet\" for someone who sees every job", () => inRollback("free", async (tx, { session, customer, job }) => {
    const c = await customer("Tech "), me = session.user.id;
    const admin = { ...session, permissions: new Set([...session.permissions, "repair.view_assigned_only"]) } as Session; // Admin holds every key
    const { ids } = await createJobs(tx, admin, jobs(c, [{ brand: "A", technicianId: me }, { brand: "B", technicianId: null }]));
    expect([(await job(ids[0]!)).technicianId, (await job(ids[1]!)).technicianId]).toEqual([me, null]);
    // someone limited to their own jobs keeps the job they take in
    const tech = { ...admin, permissions: new Set([...admin.permissions].filter((k) => k !== "repair.view_all")) } as Session;
    const own = await createJobs(tx, tech, jobs(c, [{ brand: "C" }]));
    expect((await job(own.ids[0]!)).technicianId).toBe(me);
  }));
});
