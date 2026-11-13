import "../src/lib/env/load";
import { describe, it, expect, vi, afterEach } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import * as schema from "../src/lib/db/schema";
import { PERMISSIONS } from "../src/lib/auth/permissions";
import type { Session } from "../src/lib/auth/session";
import type { Tx } from "../src/lib/services/stock";
import { changeStatus, createJobs, createJobsSchema } from "../src/lib/services/repair";
import { whatsappSendJob, whatsappRentalScan, saveWhatsappSettings, sendTemplate } from "../src/lib/services/whatsapp";
import { whatsappSettings, waRecipient, autoRepairPrompts, WA_EVENTS } from "../src/lib/services/whatsapp-settings";
import { DEFAULT_COUNTRY } from "../src/lib/countries";
import { runLightJobs } from "../src/lib/jobs/queue";
import { seal } from "../src/lib/db/secret-box";
import { liveTopic } from "../src/lib/live";
import { pingRepairJobs } from "../src/lib/services/repair-live";

// the job runner and the live ping call getDb(): point it at the test's own rolled-back transaction
const h = vi.hoisted(() => ({ tx: null as unknown }));
vi.mock("@/lib/db/client", async (orig) => ({ ...(await orig<typeof import("../src/lib/db/client")>()), getDb: async () => h.tx }));

/**
 * WhatsApp Cloud API auto-messages (services/whatsapp.ts) and the live repair ping (services/repair-live.ts) against
 * TEST_DATABASE_URL, each test in a rolled-back transaction. `fetch` is always stubbed: the real Graph API is never called.
 */
const url = process.env.DATABASE_URL;
const run = url ? describe : describe.skip;
const ROLLBACK = new Error("rollback");
process.env.DB_CRED_KEY ??= Buffer.from(Array.from({ length: 32 }, (_, i) => i + 7)).toString("base64");

afterEach(() => { vi.unstubAllGlobals(); });

async function inRollback(fn: (tx: Tx) => Promise<void>) {
  const client = postgres(url!, { prepare: false, max: 1 });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    await db.transaction(async (tx) => { h.tx = tx; await fn(tx); throw ROLLBACK; }).catch((e) => { if (e !== ROLLBACK) throw e; });
  } finally { await client.end(); }
}

const allOn = Object.fromEntries(WA_EVENTS.map((e) => [e, { on: true, template: `t_${e}` }]));

async function fixture(tx: Tx, wa: Record<string, unknown> | null) {
  const business = (await tx.select().from(schema.businesses).orderBy(schema.businesses.id).limit(1))[0]!;
  const bid = business.id;
  const [loc] = await tx.execute<{ id: number }>(sql`select id from locations where business_id = ${bid} and deleted_at is null order by id limit 1`);
  const L = Number(loc!.id);
  const [usr] = await tx.execute<{ id: number }>(sql`select id from users where business_id = ${bid} order by id limit 1`);
  const userRow = (await tx.query.users.findFirst({ where: (u, { eq }) => eq(u.id, Number(usr!.id)) }))!;
  const settings = { ...(business.settings ?? {}), whatsapp: wa ? { ...wa, accessToken: await seal("TEST-TOKEN") } : undefined };
  // the runner reads the settings from the database (no session there)
  await tx.execute(sql`update businesses set settings = ${JSON.stringify(settings)}::jsonb where id = ${bid}`);
  const session = {
    user: { ...userRow, maxSalesDiscountPercent: null, defaultLocationId: L },
    business: { ...business, enabledModules: { ...(business.enabledModules ?? {}), repair: true }, settings },
    permissions: new Set(PERMISSIONS.map((p) => p.key).filter((k) => k !== "repair.view_assigned_only")), denied: new Set<string>(), locationIds: [L],
  } as unknown as Session;
  const tag = Math.floor(Math.random() * 1e8);
  const [cust] = await tx.execute<{ id: number }>(sql`insert into contacts (business_id, kind, display_name, mobile) values (${bid}, 'customer', ${"T-WA " + tag}, '98765 43210') returning id`);
  const C = Number(cust!.id);
  const newJob = () => createJobs(tx, session, createJobsSchema.parse({ contactId: C, devices: [{ brand: "Acme", model: "X1", problems: ["Display"] }] }));
  const waJobs = async (entityId: number) => tx.execute<{ id: number; idempotency_key: string; payload: Record<string, unknown>; status: string; attempts: number; last_error: string | null; result: unknown }>(sql`
    select id::int, idempotency_key, payload, status, attempts, last_error, result from jobs where kind = 'whatsapp_send' and business_id = ${bid} and (payload->>'entityId')::int = ${entityId} order by id`);
  const timeline = async (jobId: number) => (await tx.execute<{ note: string | null }>(sql`select note from repair_status_events where job_id = ${jobId} order by id`)).map((r) => r.note ?? "");
  const jobRow = async (id: number) => (await tx.select().from(schema.jobs).where(sql`id = ${id}`))[0]!;
  return { bid, L, C, session, newJob, waJobs, timeline, jobRow, usr: Number(usr!.id) };
}
const ON = { enabled: true, phoneNumberId: "1098765", language: "en", countryCode: "91", linkBase: "https://shop.example.test", events: allOn };

function graphOk(id = "wamid.TEST1") {
  return vi.fn(async (..._a: unknown[]) => new Response(JSON.stringify({ messaging_product: "whatsapp", messages: [{ id }] }), { status: 200, headers: { "Content-Type": "application/json" } }));
}

describe("whatsapp settings (pure)", () => {
  it("is off by default and keeps template names safe", () => {
    const w = whatsappSettings({});
    expect(w.enabled).toBe(false);
    expect(WA_EVENTS.every((e) => !w.events[e].on)).toBe(true);
    expect(whatsappSettings({ whatsapp: { events: { repair_ready: { on: true, template: "Bad Name!" } } } }).events.repair_ready.template).toBe("repair_ready");
    expect(autoRepairPrompts({ whatsapp: { ...ON, accessToken: "v1.x.y" } })).toEqual(["received", "waiting_approval", "ready", "delivered", "estimate", "in_progress", "waiting_parts", "cancelled", "general"]);
    expect(autoRepairPrompts({ whatsapp: { ...ON, accessToken: null } })).toEqual([]); // no token: nothing is automatic
  });
  it("normalises mobiles to WhatsApp numbers", () => {
    expect(waRecipient("98765 43210", DEFAULT_COUNTRY)).toBe("919876543210");
    expect(waRecipient("+44 7700 900123", DEFAULT_COUNTRY)).toBe("447700900123");
    expect(waRecipient("09876543210", DEFAULT_COUNTRY)).toBe("919876543210");
    expect(waRecipient("0000000000", DEFAULT_COUNTRY)).toBeNull();
    expect(waRecipient("-", DEFAULT_COUNTRY)).toBeNull();
  });
  it("sendTemplate posts the template to the Graph API and classifies failures", async () => {
    const f = graphOk();
    vi.stubGlobal("fetch", f);
    const ok = await sendTemplate({ phoneNumberId: "1098765", token: "TOK", to: "919876543210", template: "repair_ready", language: "en", params: ["Asha", "RJ-1"] });
    expect(ok).toEqual({ ok: true, messageId: "wamid.TEST1" });
    const [u, init] = f.mock.calls[0] as [string, RequestInit];
    expect(u).toBe("https://graph.facebook.com/v20.0/1098765/messages");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer TOK");
    expect(JSON.parse(String(init.body))).toEqual({
      messaging_product: "whatsapp", recipient_type: "individual", to: "919876543210", type: "template",
      template: { name: "repair_ready", language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: "Asha" }, { type: "text", text: "RJ-1" }] }] },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "Template name does not exist", code: 132001 } }), { status: 400 })));
    expect(await sendTemplate({ phoneNumberId: "1", token: "T", to: "91", template: "x", language: "en", params: [] })).toMatchObject({ ok: false, retry: false });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("busy", { status: 503 })));
    expect(await sendTemplate({ phoneNumberId: "1", token: "T", to: "91", template: "x", language: "en", params: [] })).toMatchObject({ ok: false, retry: true });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network down"); }));
    expect(await sendTemplate({ phoneNumberId: "1", token: "T", to: "91", template: "x", language: "en", params: [] })).toMatchObject({ ok: false, retry: true, status: 0 });
  });
});

run("whatsapp auto-messages", () => {
  it("queues nothing while switched off (the default)", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, null);
      const r = await f.newJob();
      await changeStatus(tx, f.session, { jobId: r.ids[0]!, to: "ready" });
      expect(await f.waJobs(r.ids[0]!)).toHaveLength(0);
    });
  });

  it("an event switched off queues nothing for that event only", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, { ...ON, events: { ...allOn, repair_ready: { on: false, template: "x" } } });
      const r = await f.newJob();
      await changeStatus(tx, f.session, { jobId: r.ids[0]!, to: "ready" });
      expect((await f.waJobs(r.ids[0]!)).map((j) => j.payload.event)).toEqual(["repair_received"]);
    });
  });

  it("queues one job per record + event when on (idempotent), with the template's variables", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, ON);
      const r = await f.newJob();
      const id = r.ids[0]!;
      let jobs = await f.waJobs(id);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]!.idempotency_key).toBe(`wa:${f.bid}:repair:${id}:repair_received`);
      const [rj] = await tx.execute<{ public_token: string; job_no: string }>(sql`select public_token, job_no from repair_jobs where id = ${id}`);
      expect(jobs[0]!.payload).toMatchObject({ entity: "repair_job", entityId: id, event: "repair_received", to: "919876543210", template: "t_repair_received", language: "en",
        params: [expect.stringContaining("T-WA"), rj!.job_no, "Acme X1", `https://shop.example.test/t/${rj!.public_token}`] });
      // ready → back → ready again: still one "ready" message
      await changeStatus(tx, f.session, { jobId: id, to: "ready" });
      await changeStatus(tx, f.session, { jobId: id, to: "in_progress" });
      await changeStatus(tx, f.session, { jobId: id, to: "ready" });
      jobs = await f.waJobs(id);
      // (work started is its own event and may send on every move; "ready" goes once)
      expect(jobs.map((j) => j.payload.event)).toEqual(["repair_received", "repair_ready", "repair_in_progress"]);
      expect(jobs[1]!.payload.params).toHaveLength(5);
    });
  });

  it("the job sends the right Graph payload and writes the result on the timeline", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, ON);
      const r = await f.newJob();
      const [j] = await f.waJobs(r.ids[0]!);
      const fetch = graphOk("wamid.OK");
      vi.stubGlobal("fetch", fetch);
      const row = await f.jobRow(j!.id);
      const out = await whatsappSendJob({ ...row, attempts: 1 });
      expect(out).toEqual({ done: true, result: { messageId: "wamid.OK" } });
      expect(fetch).toHaveBeenCalledTimes(1);
      const [u, init] = fetch.mock.calls[0] as [string, RequestInit];
      expect(u).toBe("https://graph.facebook.com/v20.0/1098765/messages");
      expect((init.headers as Record<string, string>).Authorization).toBe("Bearer TEST-TOKEN");
      const body = JSON.parse(String(init.body));
      expect(body).toMatchObject({ messaging_product: "whatsapp", to: "919876543210", type: "template", template: { name: "t_repair_received", language: { code: "en" } } });
      expect(body.template.components[0].parameters).toHaveLength(4);
      expect((await f.timeline(r.ids[0]!)).some((n) => n.startsWith("WhatsApp sent to 919876543210"))).toBe(true);
    });
  });

  it("switched off after queueing: the job is dropped without calling WhatsApp", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, ON);
      const r = await f.newJob();
      const [j] = await f.waJobs(r.ids[0]!);
      await tx.execute(sql`update businesses set settings = jsonb_set(settings, '{whatsapp,enabled}', 'false'::jsonb) where id = ${f.bid}`);
      const fetch = graphOk();
      vi.stubGlobal("fetch", fetch);
      expect(await whatsappSendJob(await f.jobRow(j!.id))).toEqual({ done: true, result: { skipped: "off" } });
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  it("a temporary failure is retried by the job runner; the last failure lands on the timeline", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, ON);
      // only this test's job is runnable (rolled back afterwards)
      await tx.execute(sql`update jobs set status = 'cancelled' where status = 'queued'`);
      const r = await f.newJob();
      const [j] = await f.waJobs(r.ids[0]!);
      const fetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: "Service unavailable", code: 2 } }), { status: 503 }));
      vi.stubGlobal("fetch", fetch);
      expect(await runLightJobs("test", 5)).toBe(1);
      let [after] = await f.waJobs(r.ids[0]!);
      expect(after, JSON.stringify(after)).toMatchObject({ status: "queued", attempts: 1 });
      expect(after!.last_error).toContain("Service unavailable");
      const [{ later }] = await tx.execute<{ later: boolean }>(sql`select run_after > now() as later from jobs where id = ${j!.id}`) as unknown as [{ later: boolean }];
      expect(later).toBe(true); // backed off
      expect((await f.timeline(r.ids[0]!)).some((n) => n.startsWith("WhatsApp"))).toBe(false);
      // the last allowed attempt fails too: the job ends failed and the timeline says why
      await tx.execute(sql`update jobs set attempts = max_attempts - 1, run_after = now() - interval '1 second' where id = ${j!.id}`);
      expect(await runLightJobs("test", 5)).toBe(1);
      [after] = await f.waJobs(r.ids[0]!);
      expect(after!.status).toBe("failed");
      expect((await f.timeline(r.ids[0]!)).some((n) => n.startsWith("WhatsApp not sent") && n.includes("Service unavailable"))).toBe(true);
      // and a retry that works
      await tx.execute(sql`update jobs set status = 'queued', attempts = 0, run_after = now() - interval '1 second' where id = ${j!.id}`);
      vi.stubGlobal("fetch", graphOk("wamid.LATER"));
      await runLightJobs("test", 5);
      [after] = await f.waJobs(r.ids[0]!);
      expect(after).toMatchObject({ status: "done", result: { messageId: "wamid.LATER" } });
    });
  });

  it("a permanent error (bad template) is not retried and is noted on the timeline", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, ON);
      const r = await f.newJob();
      const [j] = await f.waJobs(r.ids[0]!);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "Template name does not exist in the translation", code: 132001 } }), { status: 404 })));
      const out = await whatsappSendJob({ ...(await f.jobRow(j!.id)), attempts: 1 });
      expect(out.done).toBe(true);
      expect((await f.timeline(r.ids[0]!)).some((n) => n.includes("Template name does not exist"))).toBe(true);
    });
  });

  it("rentals: due back within 24 h and overdue are queued once per end time", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, ON);
      const mk = async (endHours: number, no: string) => {
        const [r] = await tx.execute<{ id: number }>(sql`insert into rental_orders (business_id, location_id, rent_no, contact_id, status, start_at, end_at, public_token, created_by, handed_over_at)
          values (${f.bid}, ${f.L}, ${no + Math.random().toString(36).slice(2, 8)}, ${f.C}, 'out', now() - interval '3 days', now() + make_interval(hours => ${endHours}), ${`${f.bid}-${Math.random().toString(36).slice(2)}`}, ${f.usr}, now() - interval '3 days') returning id::int`);
        return Number(r!.id);
      };
      const soon = await mk(5, "RS"), late = await mk(-5, "RL"), far = await mk(72, "RF");
      const biz = { id: f.bid, settings: f.session.business!.settings, currencySymbol: "₹", timeZone: "Asia/Kolkata" };
      expect(await whatsappRentalScan(tx, biz)).toEqual({ due: 1, overdue: 1 });
      expect(await whatsappRentalScan(tx, biz)).toEqual({ due: 1, overdue: 1 }); // counted, but the keys hold
      expect((await f.waJobs(soon)).map((j) => j.payload.event)).toEqual(["rental_due"]);
      expect((await f.waJobs(late)).map((j) => j.payload.event)).toEqual(["rental_overdue"]);
      expect(await f.waJobs(far)).toHaveLength(0);
      // extended (new end time) and late again: told again
      await tx.execute(sql`update rental_orders set end_at = end_at + interval '1 hour' where id = ${late}`);
      await whatsappRentalScan(tx, biz);
      expect(await f.waJobs(late)).toHaveLength(2);
    });
  });

  it("settings: the token is sealed, a blank token keeps it, and on needs the number ID", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, null);
      const base = { enabled: true, phoneNumberId: "555", accessToken: "SECRET", clearToken: false, language: "en", countryCode: "91", linkBase: "https://x.example.test", events: { repair_ready: { on: true, template: "ready_v2" } } };
      const v = await saveWhatsappSettings(tx, f.session, base);
      expect(v).toMatchObject({ enabled: true, hasToken: true, phoneNumberId: "555" });
      expect(JSON.stringify(v)).not.toContain("SECRET");
      const [b] = await tx.execute<{ s: Record<string, { accessToken: string }> }>(sql`select settings as s from businesses where id = ${f.bid}`);
      expect(b!.s.whatsapp!.accessToken).toMatch(/^v1\./);
      await saveWhatsappSettings(tx, f.session, { ...base, accessToken: "" });
      const [b2] = await tx.execute<{ s: Record<string, { accessToken: string }> }>(sql`select settings as s from businesses where id = ${f.bid}`);
      expect(b2!.s.whatsapp!.accessToken).toBe(b!.s.whatsapp!.accessToken);
      await expect(saveWhatsappSettings(tx, f.session, { ...base, phoneNumberId: "" })).rejects.toThrow(/phone number ID/);
    });
  });

  it("a repair change pings the job's location on its own repairs topic", { timeout: 60000 }, async () => {
    await inRollback(async (tx) => {
      const f = await fixture(tx, null);
      const r = await f.newJob();
      const env = { u: process.env.NEXT_PUBLIC_SUPABASE_URL, k: process.env.SUPABASE_SERVICE_ROLE_KEY, rt: process.env.APP_RUNTIME };
      process.env.NEXT_PUBLIC_SUPABASE_URL = "https://rt.example.test"; process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_test"; Reflect.deleteProperty(process.env, "APP_RUNTIME");
      try {
        const fetch = vi.fn(async (..._a: unknown[]) => new Response("{}", { status: 202 }));
        vi.stubGlobal("fetch", fetch);
        await pingRepairJobs(f.bid, r.ids);
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
        const [u, init] = fetch.mock.calls[0] as [string, RequestInit];
        expect(u).toBe("https://rt.example.test/realtime/v1/api/broadcast");
        const topic = JSON.parse(String(init.body)).messages[0].topic as string;
        expect(topic).toMatch(new RegExp(`^repairs-${f.L}-[0-9a-f]{32}$`));
        expect(topic).toBe((await liveTopic(f.L, "repairs")).topic);
        expect(topic).not.toBe((await liveTopic(f.L)).topic); // not the kitchen's
      } finally {
        process.env.NEXT_PUBLIC_SUPABASE_URL = env.u; process.env.SUPABASE_SERVICE_ROLE_KEY = env.k; if (env.rt) process.env.APP_RUNTIME = env.rt;
        if (env.u === undefined) Reflect.deleteProperty(process.env, "NEXT_PUBLIC_SUPABASE_URL");
        if (env.k === undefined) Reflect.deleteProperty(process.env, "SUPABASE_SERVICE_ROLE_KEY");
      }
    });
  });
});
