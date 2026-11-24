import "server-only";
import { and, eq, sql } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { open } from "@/lib/db/secret-box";
import { AppError } from "@/lib/errors";
import { logEvent } from "@/lib/db/log";
import { taxWords } from "@/lib/tax-system";
import { validTrn } from "@/lib/uae/pint-ae";
import { aspConfig, aspConfigProblems, genericConnector, type AspConnector, type AspOutcome } from "@/lib/uae/asp";
import { pintAeOfTx, type PintAeBusiness } from "./pint-ae";
import type { Tx } from "./stock";

/**
 * UAE: a final B2B bill / credit note goes as PINT AE XML to the business's Accredited Service Provider
 * (docs/modules/tax-and-invoice-templates.md §UAE ASP connector). The `asp_send` job sends it and keeps what the ASP
 * said in documents.meta.pintAe (synced with the bill). UAE only.
 */
export const ASP_JOB = "asp_send";

export type AspMeta = {
  status: "queued" | "sent" | "delivered" | "rejected" | "error";
  aspId?: string | null; aspStatus?: string | null; errors?: string[]; http?: number; at?: string; attempts?: number;
};
export const aspMetaOf = (meta: unknown): AspMeta | null => ((meta as Record<string, unknown> | null)?.pintAe as AspMeta | undefined) ?? null;

type Biz = { id?: number; countryId?: number | null; settings?: unknown } | null | undefined;
/** Sending to the ASP is on for this business (UAE, set up, and no missing settings). */
export const aspOn = (b: Biz) => {
  if (!b || !taxWords(b).uae) return false;
  const c = aspConfig(b.settings);
  return c.enabled && aspConfigProblems(c, !!c.secretSealed).length === 0;
};

/** One connector per ASP; all go through the configurable REST one until an ASP needs its own. */
export async function connectorFor(settings: unknown, f: typeof fetch = fetch): Promise<AspConnector> {
  const c = aspConfig(settings);
  const secret = c.secretSealed ? await open(c.secretSealed) : "";
  return genericConnector(c, secret, (url, init) => f(url, init));
}

async function setMeta(db: Tx, documentId: number, m: AspMeta) {
  await db.update(s.documents).set({ meta: sql`coalesce(${s.documents.meta}, '{}'::jsonb) || jsonb_build_object('pintAe', ${JSON.stringify(m)}::jsonb)`, updatedAt: new Date() })
    .where(eq(s.documents.id, documentId));
}

/** Inside the bill's transaction: queue it for the ASP when it is a UAE B2B bill (the buyer has a TRN). */
export async function queueAspTx(tx: Tx, business: Biz, documentId: number, opts: { force?: boolean } = {}) {
  if (!aspOn(business)) return false;
  if (!opts.force && !aspConfig(business!.settings).auto) return false;
  const [d] = await tx.select({ id: s.documents.id, type: s.documents.type, status: s.documents.status, contactId: s.documents.contactId, meta: s.documents.meta }).from(s.documents).where(eq(s.documents.id, documentId));
  if (!d || !["sale", "sale_return"].includes(d.type) || d.status !== "final" || !d.contactId) return false;
  const [c] = await tx.select({ trn: s.contacts.taxNumber, isDefault: s.contacts.isDefault }).from(s.contacts).where(eq(s.contacts.id, d.contactId));
  if (!c || c.isDefault || !validTrn(c.trn)) return false;
  const m = aspMetaOf(d.meta);
  if (m && ["sent", "delivered"].includes(m.status) && !opts.force) return false;
  const key = `asp:${documentId}`;
  await tx.execute(sql`delete from jobs where idempotency_key = ${key} and status in ('done', 'failed')`);
  await tx.insert(s.jobs).values({ kind: ASP_JOB, class: "light", payload: { documentId }, businessId: business!.id!, priority: 2, maxAttempts: 10, idempotencyKey: key }).onConflictDoNothing();
  await setMeta(tx, documentId, { ...(m ?? {}), status: "queued", at: new Date().toISOString() });
  return true;
}

const metaOf = (o: AspOutcome, attempts: number): AspMeta => ({
  status: o.state === "delivered" ? "delivered" : o.state === "sent" ? "sent" : o.state === "rejected" ? "rejected" : "error",
  aspId: o.aspId, aspStatus: o.status, errors: o.errors, http: o.http, at: new Date().toISOString(), attempts,
});

type JobRow = typeof s.jobs.$inferSelect;
/** The `asp_send` job: one bill to the ASP. Refusals stay on the bill; network trouble and 5xx retry with back-off. */
export async function aspSendJob(job: JobRow, f: typeof fetch = fetch): Promise<{ done: true; result?: unknown }> {
  const raw = job as unknown as Record<string, unknown>;
  const documentId = Number((job.payload as { documentId?: number } | null)?.documentId);
  const attempts = Number(raw.attempts ?? 1), max = Number(raw.maxAttempts ?? raw.max_attempts ?? 10);
  const db = (await getDb()) as unknown as Tx;
  const [d] = await db.select({ businessId: s.documents.businessId, meta: s.documents.meta }).from(s.documents).where(eq(s.documents.id, documentId));
  if (!d) return { done: true, result: { skipped: "no bill" } };
  const m = aspMetaOf(d.meta);
  if (m && ["sent", "delivered"].includes(m.status)) return { done: true, result: { skipped: m.status } };
  const [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, d.businessId));
  if (!aspOn(b)) return { done: true, result: { skipped: "ASP not set up" } };
  const doc = await pintAeOfTx(db, b as unknown as PintAeBusiness, documentId);
  if (!doc) { await setMeta(db, documentId, { status: "rejected", errors: ["Not a UAE B2B bill (the buyer has no TRN)"], at: new Date().toISOString() }); return { done: true, result: { skipped: "not B2B" } }; }
  const o = await (await connectorFor(b!.settings, f)).send({ xml: doc.xml, docNo: doc.docNo, kind: doc.kind, buyerTrn: doc.buyerTrn });
  await setMeta(db, documentId, metaOf(o, attempts));
  if (o.state !== "retry") await logEvent(db, { businessId: d.businessId, entity: "asp", entityId: documentId, action: o.state, changes: { http: o.http, aspId: o.aspId, errors: o.errors } });
  if (o.state === "retry" && attempts < max) throw new Error(`ASP ${o.http || "unreachable"}: ${o.errors.join("; ")}`);
  return { done: true, result: { state: o.state, http: o.http } };
}

/** Ask the ASP where a sent bill is now (sale page › Check status). */
export async function aspRefresh(businessId: number, documentId: number, f: typeof fetch = fetch): Promise<AspMeta> {
  const db = (await getDb()) as unknown as Tx;
  const [d] = await db.select({ meta: s.documents.meta }).from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, businessId)));
  const m = aspMetaOf(d?.meta);
  if (!m?.aspId) throw new AppError("The ASP has not given this bill an id yet");
  const [b] = await db.select().from(s.businesses).where(eq(s.businesses.id, businessId));
  const o = await (await connectorFor(b!.settings, f)).status(m.aspId);
  if (o.state === "retry") throw new AppError(o.errors.join(" ") || "The ASP could not be reached — try again later");
  const next = { ...metaOf({ ...o, aspId: o.aspId ?? m.aspId }, m.attempts ?? 1) };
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
       and exists (select 1 from contacts c where c.id = d.contact_id and not c.is_default and c.tax_number ~ '^100[0-9]{12}$')
     group by 1`);
  return Object.fromEntries(rows.map((r) => [r.status, r.n])) as Record<string, number>;
}
