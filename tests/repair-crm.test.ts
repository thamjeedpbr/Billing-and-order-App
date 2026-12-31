import "../src/lib/env/load";
import { describe, it, expect, vi } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { cleanCrmFilter, crmCallSchema, crmCallTx, crmJob, crmMessageTx, crmReviewTx, listCrm } from "../src/lib/services/repair-crm";
import { cleanFeedbackFilter, feedbackSummary, listFeedback, submitFeedbackTx, submitSchema } from "../src/lib/services/feedback";
import { localDay } from "../src/lib/dates";

const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/** Repair CRM (modules/repair.md) against TEST_DATABASE_URL, each test rolled back. */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  try { await drizzle(client, { schema, casing: "snake_case" }).transaction(async (tx) => { h.tx = tx; await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; }); } finally { await client.end(); }
}

async function fixture(tx: Tx) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!, bid = business.id;
  const locs = await tx.execute<{ id: number }>(sql`select id::int as id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const L = locs[0]!.id, tag = `T-CRM-${Math.floor(Math.random() * 1e8)}`;
  const [other] = await tx.execute<{ id: number }>(sql`insert into locations (business_id, name) values (${bid}, ${tag}) returning id::int as id`);
  const user = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.businessId, bid) }))!;
  const session = (drop: string[] = [], extra: Partial<Session> = {}) => ({
    user, business: { ...business, enabledModules: { ...(business.enabledModules ?? {}), repair: true, feedback: true }, settings: { ...(business.settings ?? {}), feedback: { lowRating: { on: true, atOrBelow: 3, withinDays: 2 } } } },
    permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => k !== "repair.view_assigned_only" && !drop.includes(k))), denied: new Set<string>(), locationIds: [L], ...extra,
  }) as unknown as Session;
  const s = session();
  let n = 0;
  const job = async (o: { days?: number; status?: string; internal?: boolean; loc?: number; tech?: number | null; mobile?: string; walkIn?: boolean; optOut?: boolean } = {}) => {
    n += 1;
    // the shop's one walk-in customer, when it has one
    const [have] = o.walkIn ? await tx.execute<{ id: number }>(sql`select id::int as id from contacts where business_id = ${bid} and is_default limit 1`) : [];
    const [c] = have ? [have] : await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile, is_default, whatsapp_opt_out) values (${bid}, 'customer', ${`${tag} ${n}`}, ${o.mobile === undefined ? `90000${10000 + n}` : o.mobile}, ${!!o.walkIn}, ${!!o.optOut}) returning id::int as id`);
    const [j] = await tx.execute<{ id: number }>(sql`insert into repair_jobs (business_id, location_id, job_no, public_token, contact_id, device_type, brand, model, problems, status, delivered_at, technician_id, is_internal, created_by)
      values (${bid}, ${o.loc ?? L}, ${`${tag}-${n}`}, ${`${tag}-${n}`}, ${c!.id}, 'mobile', 'Acme', 'X1', '{Display}', ${o.status ?? "delivered"}, ${(o.status ?? "delivered") === "delivered" ? sql`now() - make_interval(days => ${o.days ?? 2})` : null}, ${o.tech ?? null}, ${!!o.internal}, ${user.id}) returning id::int as id`);
    return j!.id;
  };
  const ids = async (raw: Record<string, unknown> = {}, as = s) => (await listCrm(as, cleanCrmFilter({ q: tag, ...raw }))).rows.map((r) => r.id).sort((a, b) => a - b);
  const state = async (id: number) => (await crmJob(s, id))!.state;
  const call = (id: number, o: Record<string, unknown>, as = s) => tx.transaction((sp) => crmCallTx(sp, as, crmCallSchema.parse({ jobId: id, ...o })));
  const today = localDay(new Date(), business.timeZone);
  return { bid, L, other: other!.id, user, session, s, tag, job, ids, state, call, today };
}

describe("repair CRM filter", () => {
  it("keeps only what it knows", () => {
    expect(cleanCrmFilter({ tab: "x", tech: "1 or 1=1", from: "yesterday", q: " a " })).toEqual({ tab: "contact", q: "a", tech: "", from: null, to: null });
    expect(cleanCrmFilter({ tab: "callback", tech: "none", to: "2026-12-01" })).toMatchObject({ tab: "callback", tech: "none", to: "2026-12-01" });
  });
});

run("repair CRM", () => {
  it("lists delivered customer jobs only, the last 30 days unless dates are picked", () => inRollback(async (tx) => {
    const f = await fixture(tx);
    const a = await f.job(), old = await f.job({ days: 60 });
    await f.job({ status: "ready" }); await f.job({ internal: true });
    const walk = await f.job({ walkIn: true });
    expect(await f.ids({ tab: "all" })).toEqual([a]);
    expect(await f.ids({ tab: "all", from: "2000-01-01" })).toEqual([a, old]);
    expect(await crmJob(f.s, walk)).toBeNull();
    // an open call back stays listed however old the job is
    await f.call(old, { result: "later", nextAt: f.today });
    expect(await f.ids({ tab: "callback" })).toEqual([old]);
  }));

  it("shows only the jobs the user may see, and refuses calls on others", () => inRollback(async (tx) => {
    const f = await fixture(tx);
    const mine = await f.job({ tech: f.user.id }), free = await f.job(), far = await f.job({ loc: f.other });
    expect(await f.ids({ tab: "all" })).toEqual([mine, free, far]); // every branch
    const branch = f.session(["location.access_all"]);
    expect(await f.ids({ tab: "all" }, branch)).toEqual([mine, free]);
    await expect(f.call(far, { result: "no_answer" }, branch)).rejects.toThrow("not found");
    await expect(tx.transaction((sp) => crmMessageTx(sp, branch, far))).rejects.toThrow("not found");
    const tech = f.session(["repair.view_all", "repair.view_own"]); tech.permissions.add("repair.view_assigned_only");
    expect(await f.ids({ tab: "all" }, tech)).toEqual([mine]);
    expect(await crmJob(tech, free)).toBeNull();
    await expect(f.call(mine, { result: "no_answer" }, f.session(["feedback.follow_up"]))).rejects.toThrow("permission");
    expect(await f.ids({ tab: "all", tech: "none" })).toEqual([free, far]);
    expect(await f.ids({ tab: "all", tech: "me" })).toEqual([mine]);
  }));

  it("moves a customer through the tabs by what was said", () => inRollback(async (tx) => {
    const f = await fixture(tx);
    const a = await f.job(), b = await f.job(), c = await f.job(), d = await f.job();
    await f.call(a, { result: "no_answer" });
    expect(await f.state(a)).toBe("contact"); // still to contact, but the try is written down
    expect((await crmJob(f.s, a))!.history.map((x) => x.note)).toEqual(["No answer"]);
    await expect(f.call(a, { result: "answered" })).rejects.toThrow("stars");
    await expect(f.call(a, { result: "later" })).rejects.toThrow("Pick the day");
    await expect(f.call(a, { result: "later", nextAt: "2020-01-01" })).rejects.toThrow("later day");
    await f.call(a, { result: "answered", rating: 5, note: "Works well" });
    expect(await crmJob(f.s, a)).toMatchObject({ state: "done", rating: 5, comment: "Works well", answered: true });
    await f.call(b, { result: "answered", rating: 2, note: "Screen flickers" });
    expect(await crmJob(f.s, b)).toMatchObject({ state: "callback", rating: 2 });
    await f.call(c, { result: "answered", noRating: true });
    expect(await crmJob(f.s, c)).toMatchObject({ state: "done", rating: null, answered: false });
    const r = await listCrm(f.s, cleanCrmFilter({ q: f.tag }));
    expect(r.counts).toMatchObject({ contact: 1, waiting: 0, callback: 1, done: 2, all: 4 });
    expect(r.rows.map((x) => x.id)).toEqual([d]);
    // the call back is settled; the customer's stars stay
    await expect(f.call(b, { result: "answered" })).rejects.toThrow("what the customer said");
    await f.call(b, { result: "answered", rating: 5, note: "Fixed free", close: true });
    expect(await crmJob(f.s, b)).toMatchObject({ state: "done", rating: 2, comment: "Screen flickers" });
  }));

  it("sends the link once asked, and takes the customer's own answer", () => inRollback(async (tx) => {
    const f = await fixture(tx);
    const a = await f.job(), none = await f.job({ mobile: "" }), out = await f.job({ optOut: true });
    const send = (id: number) => tx.transaction((sp) => crmMessageTx(sp, f.s, id));
    const { path } = await send(a);
    expect(path).toMatch(/^\/f\/.+/); expect(await f.state(a)).toBe("waiting");
    expect((await send(a)).path).toBe(path); // again: the same link
    await expect(send(none)).rejects.toThrow("no mobile"); await expect(send(out)).rejects.toThrow("not to get messages");
    expect(await f.state(none)).toBe("contact");
    await submitFeedbackTx(tx, path.slice(3), submitSchema.parse({ rating: 4 }));
    expect(await f.state(a)).toBe("done");
    await expect(send(a)).rejects.toThrow("already gave");
    // would not rate on a call, then gives a low rating by the link: a call back opens
    const b = await f.job(); const link = (await send(b)).path.slice(3);
    await f.call(b, { result: "answered", noRating: true });
    await submitFeedbackTx(tx, link, submitSchema.parse({ rating: 1 }));
    expect(await f.state(b)).toBe("callback");
  }));

  it("sends the Google review link without moving the customer", () => inRollback(async (tx) => {
    const f = await fixture(tx);
    const a = await f.job(), out = await f.job({ optOut: true }), none = await f.job({ mobile: "" });
    const link = "https://g.page/r/abc/review";
    const withLink = { ...f.s, business: { ...f.s.business!, settings: { feedback: { googleReviewUrl: link, googleAsk: false } } } } as Session;
    const ask = (id: number, as = withLink) => tx.transaction((sp) => crmReviewTx(sp, as, id));
    await expect(ask(a, f.s)).rejects.toThrow("review link");
    await expect(ask(out)).rejects.toThrow("not to get messages"); await expect(ask(none)).rejects.toThrow("no mobile");
    expect((await ask(a)).url).toBe(link);
    expect(await f.state(a)).toBe("contact");
    expect((await crmJob(f.s, a))!.history.map((x) => x.note)).toEqual(["Google review link sent"]);
    // someone who already rated can be asked too
    await f.call(a, { result: "answered", rating: 2, note: "Slow" });
    await ask(a);
    expect(await f.state(a)).toBe("callback");
  }));

  it("a call back without an answer is on the Feedback page too, and its count agrees", () => inRollback(async (tx) => {
    const f = await fixture(tx);
    const before = (await feedbackSummary(tx, f.s, { from: null, to: null })).tabs;
    await f.call(await f.job(), { result: "later", nextAt: f.today }); await f.call(await f.job(), { result: "answered", noRating: true });
    const after = (await feedbackSummary(tx, f.s, { from: null, to: null })).tabs;
    expect(after.follow_up - before.follow_up).toBe(1); expect(after.waiting - before.waiting).toBe(1);
    expect((await listFeedback(tx, f.s, cleanFeedbackFilter({ tab: "follow_up", q: f.tag }))).total).toBe(1);
    expect((await listFeedback(tx, f.s, cleanFeedbackFilter({ tab: "waiting", q: f.tag }))).total).toBe(1);
  }));
});
