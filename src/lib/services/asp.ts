import "server-only";
import { and, eq, sql } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { open } from "@/lib/db/secret-box";
import { AppError } from "@/lib/errors";
import { logEvent } from "@/lib/db/log";
import { taxWords } from "@/lib/tax-system";
import { einvScope } from "@/lib/uae/scope";
import { aspConfig, aspConfigProblems, genericConnector, type AspConnector, type AspOutcome } from "@/lib/uae/asp";
import { pintAeOfTx, type PintAeBusiness } from "./pint-ae";
import { accountWithProvider, assignmentOf, connectorForAccount, einvRoute, noteAccountHealth, type EinvRoute } from "./uae-einv";
import { chargesNow, recordUsage } from "./uae-einv-charges";
import { tenantById, withBusiness } from "@/lib/db/tenant";
import type { Tx } from "./stock";
import { sendAt, sendScheduleOf } from "@/lib/einv/send-schedule";

/**
 * UAE: a final B2B bill / credit note goes as PINT AE XML to the business's Accredited Service Provider
 * (docs/modules/tax-and-invoice-templates.md §UAE ASP connector). The `asp_send` job sends it and keeps what the ASP
 * said in documents.meta.pintAe (synced with the bill). UAE only.
 *
 * Which provider: Super admin's choice for the company (docs/37 §12, services/uae-einv.ts) — Quikpair's provider or
 * its own — else the set-up in Settings › UAE VAT & e-invoicing ("legacy"). The account a bill went through is kept on
 * the bill, so its status is asked there even after the company switches provider.
 */
export const ASP_JOB = "asp_send";

export type AspMeta = {
  /** fix = never sent: the file misses something a provider refuses (`errors` says what, services/pint-ae.ts); Send again after fixing.
   *  waiting = held: the company used all its e-invoices on "stop until bills are added" (docs/37 §12.6) */
  status: "queued" | "fix" | "waiting" | "sent" | "delivered" | "rejected" | "error";
  aspId?: string | null; aspStatus?: string | null; errors?: string[]; http?: number; at?: string; attempts?: number;
  /** einv_accounts.id it went through (absent = the business's own Settings set-up) */
  accountId?: number | null; provider?: string | null;
};
export const aspMetaOf = (meta: unknown): AspMeta | null => ((meta as Record<string, unknown> | null)?.pintAe as AspMeta | undefined) ?? null;

type Biz = { id?: number; countryId?: number | null; settings?: unknown; timeZone?: string | null } | null | undefined;
/** The business's own Settings set-up is complete and switched on (the "legacy" route). */
export const legacyAspOn = (b: Biz) => {
  if (!b || !taxWords(b).uae) return false;
  const c = aspConfig(b.settings);
  return c.enabled && aspConfigProblems(c, !!c.secretSealed).length === 0;
};

/** Ready to send: the route Super admin chose has no problems, or (no choice yet) the Settings set-up is complete. */
const routeReady = (b: Biz, r: EinvRoute) => (r.kind === "account" ? r.problems.length === 0 : r.kind === "legacy" ? legacyAspOn(b) : false);

/** Sending to a provider is on for this business (UAE, a provider chosen and ready). */
export async function aspOn(b: Biz): Promise<boolean> {
  if (!b || !taxWords(b).uae) return false;
  return routeReady(b, await einvRoute(b));
}

/** The Settings set-up's connector (configurable REST). */
export async function connectorFor(settings: unknown, f: typeof fetch = fetch): Promise<AspConnector> {
  const c = aspConfig(settings);
  const secret = c.secretSealed ? await open(c.secretSealed) : "";
  return genericConnector(c, secret, (url, init) => f(url, init));
}

/** The connector for a route, and what to note on the bill about it. */
async function connectorOfRoute(b: Biz, r: EinvRoute, f: typeof fetch): Promise<{ c: AspConnector; accountId: number | null; provider: string | null }> {
  if (r.kind === "account") return { c: await connectorForAccount(r.account, r.provider, f, r.companyRef), accountId: r.account.id, provider: r.provider.name };
  return { c: await connectorFor(b!.settings, f), accountId: null, provider: aspConfig(b!.settings).provider || null };
}

async function setMeta(db: Tx, documentId: number, m: AspMeta) {
  await db.update(s.documents).set({ meta: sql`coalesce(${s.documents.meta}, '{}'::jsonb) || jsonb_build_object('pintAe', ${JSON.stringify(m)}::jsonb)`, updatedAt: new Date() })
    .where(eq(s.documents.id, documentId));
}

/** Inside the bill's transaction: queue it for the ASP when it is a UAE B2B bill (the buyer has a TRN). */
export async function queueAspTx(tx: Tx, business: Biz, documentId: number, opts: { force?: boolean } = {}) {
  if (!business || !taxWords(business).uae) return false;
  const route = await einvRoute(business);
  if (!routeReady(business, route)) return false;
  const auto = route.kind === "account" ? route.autoSend : aspConfig(business.settings).auto;
  if (!opts.force && !auto) return false;
  const [d] = await tx.select({ id: s.documents.id, type: s.documents.type, status: s.documents.status, contactId: s.documents.contactId, meta: s.documents.meta }).from(s.documents).where(eq(s.documents.id, documentId));
  if (!d || !["sale", "sale_return"].includes(d.type) || d.status !== "final" || !d.contactId) return false;
  const [c] = await tx.select({ taxNumber: s.contacts.taxNumber, isDefault: s.contacts.isDefault, entityType: s.contacts.entityType, gstType: s.contacts.gstType,
    einvExcluded: s.contacts.einvExcluded }).from(s.contacts).where(eq(s.contacts.id, d.contactId));
  if (!einvScope(c).send) return false; // consumers, walk-in, same VAT tax group (lib/uae/scope.ts)
  const m = aspMetaOf(d.meta);
  if (m && ["sent", "delivered"].includes(m.status) && !opts.force) return false;
  const key = `asp:${documentId}`;
  await tx.execute(sql`delete from jobs where idempotency_key = ${key} and status in ('done', 'failed')`);
  // the business's send times (docs/37 §12.8) — not when someone pressed Send on the bill
  const runAfter = opts.force ? null : sendAt(sendScheduleOf(business!.settings, "uae"), business!.timeZone);
  await tx.insert(s.jobs).values({ kind: ASP_JOB, class: "light", payload: { documentId }, businessId: business!.id!, priority: 2, maxAttempts: 10, idempotencyKey: key, ...(runAfter ? { runAfter } : {}) }).onConflictDoNothing();
  await setMeta(tx, documentId, { ...(m ?? {}), status: "queued", at: new Date().toISOString() });
  return true;
}

const metaOf = (o: AspOutcome, attempts: number, via: { accountId: number | null; provider: string | null }): AspMeta => ({
  status: o.state === "delivered" ? "delivered" : o.state === "sent" ? "sent" : o.state === "rejected" ? "rejected" : "error",
  aspId: o.aspId, aspStatus: o.status, errors: o.errors, http: o.http, at: new Date().toISOString(), attempts, accountId: via.accountId, provider: via.provider,
});
/** Sign-in refused / signed in fine — kept on the account for Super admin. Network trouble says nothing about the keys. */
async function noteHealth(accountId: number | null, o: AspOutcome) {
  if (!accountId || o.http === 0 && o.state !== "rejected") return;
  if (o.http === 401 || o.http === 403 || /Sign-in to the ASP failed/.test(o.errors[0] ?? "")) await noteAccountHealth(accountId, false, o.errors[0]);
  else if (o.http >= 200 && o.http < 500) await noteAccountHealth(accountId, true);
}

type JobRow = typeof s.jobs.$inferSelect;
/** The `asp_send` job: one bill to the ASP. Refusals stay on the bill; network trouble and 5xx retry with back-off. */
export async function aspSendJob(job: JobRow, f: typeof fetch = fetch): Promise<{ done: true; result?: unknown }> {
  const raw = job as unknown as Record<string, unknown>;
  const documentId = Number((job.payload as { documentId?: number } | null)?.documentId);
  const attempts = Number(raw.attempts ?? 1), max = Number(raw.maxAttempts ?? raw.max_attempts ?? 10);
  const db = (await getDb()) as unknown as Tx;
  const [d] = await db.select({ businessId: s.documents.businessId, meta: s.documents.meta, status: s.documents.status }).from(s.documents).where(eq(s.documents.id, documentId));
  if (!d) return { done: true, result: { skipped: "no bill" } };
  // cancelled (or edited into a revision) while it waited for its send time: never sent — the bill reads "not sent", not rejected
  if (d.status !== "final") {
    await db.update(s.documents).set({ meta: sql`${s.documents.meta} - 'pintAe'`, updatedAt: new Date() }).where(eq(s.documents.id, documentId));
    return { done: true, result: { skipped: d.status } };
  }
  const m = aspMetaOf(d.meta);
  if (m && ["sent", "delivered"].includes(m.status)) return { done: true, result: { skipped: m.status } };
  const [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, d.businessId));
  const route = await einvRoute(b);
  if (!routeReady(b, route)) return { done: true, result: { skipped: route.kind === "off" ? route.reason : "ASP not set up" } };
  const doc = await pintAeOfTx(db, b as unknown as PintAeBusiness, documentId);
  if (!doc) { await setMeta(db, documentId, { status: "rejected", errors: ["No e-invoice for this customer (a consumer, the walk-in customer or the same VAT tax group)"], at: new Date().toISOString() }); return { done: true, result: { skipped: "not B2B" } }; }
  // checked before it leaves: a refused bill costs one of the company's e-invoices and says less about what to fix
  if (doc.problems.length) {
    await setMeta(db, documentId, { ...(m ?? {}), status: "fix", errors: doc.problems, at: new Date().toISOString() });
    return { done: true, result: { skipped: "needs fixing", problems: doc.problems } };
  }
  // Quikpair's provider with "stop until bills are added": past the limit the bill waits (released when bills are added)
  if (route.kind === "account" && route.mode === "quikpair") {
    const ch = await chargesNow(b!.id, b!.timeZone);
    if (ch && !ch.canSend) {
      await setMeta(db, documentId, { ...(m ?? {}), status: "waiting", errors: [WAITING_TEXT], at: new Date().toISOString() });
      return { done: true, result: { skipped: "waiting for bills" } };
    }
  }
  const via = await connectorOfRoute(b, route, f);
  const o = await via.c.send({ xml: doc.xml, docNo: doc.docNo, kind: doc.kind, buyerTrn: doc.buyerTrn, buyerEndpoint: doc.buyerEndpoint });
  await setMeta(db, documentId, metaOf(o, attempts, via));
  await noteHealth(via.accountId, o);
  if (route.kind === "account" && o.state !== "retry") await recordUsage(b!.id, via.accountId, new Date(), b!.timeZone, o.state !== "rejected");
  if (o.state !== "retry") await logEvent(db, { businessId: d.businessId, entity: "asp", entityId: documentId, action: o.state, changes: { http: o.http, aspId: o.aspId, errors: o.errors, provider: via.provider } });
  if (o.state === "retry" && attempts < max) throw new Error(`ASP ${o.http || "unreachable"}: ${o.errors.join("; ")}`);
  return { done: true, result: { state: o.state, http: o.http } };
}

export const WAITING_TEXT = "All e-invoices for this period are used — ask Quikpair to add bills, then it goes by itself";

/**
 * Bills added (or the limit lifted): send the bills that were waiting. Runs from Super admin, in the company's
 * database. Returns how many were queued again.
 */
export async function releaseWaitingBills(businessId: number): Promise<number> {
  const t = await tenantById(businessId);
  if (t?.kind === "offline") return 0;
  return withBusiness(t?.kind === "cloud" ? businessId : null, async () => {
    const db = (await getDb()) as unknown as Tx;
    const [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, businessId));
    if (!b) return 0;
    const rows = await db.select({ id: s.documents.id }).from(s.documents)
      .where(and(eq(s.documents.businessId, businessId), sql`${s.documents.meta}->'pintAe'->>'status' = 'waiting'`));
    let n = 0;
    for (const r of rows) if (await queueAspTx(db, b, r.id, { force: true })) n++;
    return n;
  });
}

/** Ask the ASP where a sent bill is now (sale page › Check status). */
export async function aspRefresh(businessId: number, documentId: number, f: typeof fetch = fetch): Promise<AspMeta> {
  const db = (await getDb()) as unknown as Tx;
  const [d] = await db.select({ meta: s.documents.meta }).from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, businessId)));
  const m = aspMetaOf(d?.meta);
  if (!m?.aspId) throw new AppError("The ASP has not given this bill an id yet");
  const [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, businessId));
  // the account that sent it, even if the company has moved to another provider since
  let via: { c: AspConnector; accountId: number | null; provider: string | null };
  if (m.accountId) {
    const r = await accountWithProvider(m.accountId);
    if (!r) throw new AppError("The provider account this bill went through was removed");
    via = { c: await connectorForAccount(r.account, r.provider, f, (await assignmentOf(businessId))?.providerCompanyRef ?? null), accountId: r.account.id, provider: r.provider.name };
  } else via = { c: await connectorFor(b!.settings, f), accountId: null, provider: m.provider ?? null };
  const o = await via.c.status(m.aspId);
  if (o.state === "retry") throw new AppError(o.errors.join(" ") || "The ASP could not be reached — try again later");
  const next = { ...metaOf({ ...o, aspId: o.aspId ?? m.aspId }, m.attempts ?? 1, via) };
  await setMeta(db, documentId, next);
  return next;
}

/** Settings › Test connection. */
export async function aspTest(settings: unknown, f: typeof fetch = fetch) {
  const c = aspConfig(settings);
  const problems = aspConfigProblems(c, !!c.secretSealed);
  if (problems.length) return { ok: false, message: `Fill in first: ${problems.join(", ")}.` };
  return (await connectorFor(settings, f)).test();
}

/** Settings › counts of bills by ASP status (last 90 days). */
export async function aspOverview(businessId: number) {
  const db = await getDb();
  const rows = await db.execute<{ status: string; n: number }>(sql`
    select coalesce(meta->'pintAe'->>'status', 'not sent') as status, count(*)::int as n from documents d
     where d.business_id = ${businessId} and d.type in ('sale', 'sale_return') and d.status = 'final' and d.doc_date >= now() - interval '90 days'
       and exists (select 1 from contacts c where c.id = d.contact_id and not c.is_default and not c.einv_excluded
                     and (c.tax_number ~ '^100[0-9]{12}$' or c.entity_type = 'business'))
     group by 1`);
  return Object.fromEntries(rows.map((r) => [r.status, r.n])) as Record<string, number>;
}
