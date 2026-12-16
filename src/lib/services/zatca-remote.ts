import "server-only";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { tenantById, withBusiness } from "@/lib/db/tenant";
import { seal } from "@/lib/db/secret-box";
import { AppError } from "@/lib/errors";
import { ACCEPTED_STATUSES, type DocUp, type ResultDown, type UnitUp, type ZatcaUpAnswer, type zatcaUpBody } from "@/lib/sync/zatca-wire";
import type { z } from "zod";
import { deviceForSync } from "./licensing";
import { ZATCA_JOB } from "./zatca";

/**
 * docs/36 §9 — the website's copy of each PC's ZATCA records (the PC is its own EGS unit; its key never leaves it).
 *   • A PC sends its units (with the production login, not the key), signed bills, replaced versions and sends after
 *     each sync run (lib/sync/zatca-up.ts). They are kept in the same tables with `node` = the PC, so Settings › ZATCA,
 *     the dashboard, the owner's emails, the bill page and every print on the website see every PC's bills.
 *   • Rows with `node` set never sign here (unitForShop, zatcaSignTx, MISSING_SQL read only this database's own).
 *   • A PC's bill still waiting CLOUD_SEND_AFTER_MINUTES after it was due (the PC is off or offline) is sent from here
 *     with that PC's login — the same signed XML, so ZATCA can never get two invoices (a second send answers 409). The
 *     answer goes back down to the PC on its next run, which then stops sending it.
 */
export const CLOUD_SEND_AFTER_MINUTES = 60;

type Body = z.output<typeof zatcaUpBody>;
type Db = Awaited<ReturnType<typeof getDb>>;
const date = (v: string | null) => (v ? new Date(v) : null);

export async function syncZatca(token: string, body: Body): Promise<ZatcaUpAnswer> {
  const { device, canWrite } = await deviceForSync(token);
  const t = await tenantById(device.businessId);
  if (t?.kind === "offline") throw new AppError("This business is set up offline-only — it has no cloud database to sync with");
  const bid = device.businessId, node = device.nodeCode!;
  return withBusiness(bid, async () => {
    const db = await getDb();
    const stored = { docs: 0, versions: 0, attempts: 0 };
    // a PC whose plan has ended may still download, not upload (as /api/sync/push) — its answers still come down
    if (canWrite) {
      const units = body.units?.length ? await storeUnits(db, bid, node, device.name ?? null, body.units) : await unitMap(db, bid, node);
      const docIds = await docIdsOf(db, bid, [...body.docs.map((d) => d.u), ...body.versions.map((v) => v.u), ...body.attempts.map((a) => a.u)]);
      // in order, stopping at the first row whose bill (or unit) hasn't arrived yet: the PC sends it again next time
      for (const d of body.docs) { const id = docIds.get(d.u), unit = units.get(d.unitId); if (!id || !unit) break; await storeDoc(db, bid, node, id, unit, d); stored.docs++; }
      for (const v of body.versions) {
        const id = docIds.get(v.u), unit = units.get(v.unitId); if (!id || !unit) break;
        await db.insert(s.zatcaVersions).values({ businessId: bid, documentId: id, unitId: unit, kind: v.kind, docType: v.docType, uuid: v.uuid, icv: v.icv, pih: v.pih, hash: v.hash, xml: v.xml,
          status: v.status, http: v.http, errors: v.errors, warnings: v.warnings, signedAt: new Date(v.signedAt), replacedAt: new Date(v.replacedAt) }).onConflictDoNothing();
        stored.versions++;
      }
      for (const a of body.attempts) {
        const id = docIds.get(a.u); if (!id) break;
        await db.insert(s.zatcaAttempts).values({ businessId: bid, documentId: id, uuid: a.uuid, mode: a.mode, http: a.http, status: a.status, ms: a.ms, warnings: a.warnings, errors: a.errors, at: new Date(a.at), node, remoteId: a.id }).onConflictDoNothing();
        stored.attempts++;
      }
    }
    // answers the PC has applied: told up to that answer (a newer one, made meanwhile, still goes down)
    for (const a of body.ack) {
      // ISO text, cast here: a Date inside raw sql loses its milliseconds and would never match the answer's time
      const at = new Date(a.at).toISOString();
      await db.execute(sql`update zatca_documents z set node_told_at = ${at}::timestamptz from documents d
        where d.id = z.document_id and d.uid = ${a.u}::uuid and d.business_id = ${bid} and z.node = ${node} and z.cloud_changed_at <= ${at}::timestamptz`);
    }
    return { stored, results: await resultsFor(db, bid, node) };
  }, { moving: true });
}

/** Upsert the PC's units (by its own ids) and return its id → this database's id. */
async function storeUnits(db: Db, bid: number, node: string, nodeName: string | null, units: UnitUp[]) {
  const locs = await uidMap(db, "locations", bid, units.map((u) => u.locationUid).filter((x): x is string => !!x));
  for (const u of units) {
    const row = {
      locationId: u.locationUid ? locs.get(u.locationUid) ?? null : null, env: u.env, commonName: u.commonName, serialNumber: u.serialNumber, orgUnit: u.orgUnit,
      invoiceTypes: u.invoiceTypes, status: u.status, icv: u.icv, lastHash: u.lastHash, lastError: u.lastError, certificate: u.certificate,
      certExpiresAt: date(u.certExpiresAt), productionToken: u.productionToken, nodeName, updatedAt: new Date(),
      ...(u.productionSecret ? { productionSecret: await seal(u.productionSecret) } : {}),
    };
    await db.insert(s.zatcaUnits).values({ ...row, businessId: bid, node, remoteId: u.id, privateKey: "", createdAt: new Date(u.createdAt) })
      .onConflictDoUpdate({ target: [s.zatcaUnits.businessId, s.zatcaUnits.node, s.zatcaUnits.remoteId], targetWhere: sql`node is not null`, set: row });
  }
  return unitMap(db, bid, node);
}

async function unitMap(db: Db, bid: number, node: string) {
  const rows = await db.select({ id: s.zatcaUnits.id, remoteId: s.zatcaUnits.remoteId }).from(s.zatcaUnits).where(and(eq(s.zatcaUnits.businessId, bid), eq(s.zatcaUnits.node, node)));
  return new Map(rows.map((r) => [Number(r.remoteId), r.id]));
}

async function uidMap(db: Db, table: "documents" | "locations", bid: number, uids: string[]) {
  const out = new Map<string, number>();
  if (!uids.length) return out;
  const rows = await db.execute<{ id: number; uid: string }>(sql`select id::int, uid::text from ${sql.identifier(table)} where business_id = ${bid} and uid::text in (${sql.join([...new Set(uids)].map((u) => sql`${u}`), sql`, `)})`);
  for (const r of rows) out.set(r.uid, Number(r.id));
  return out;
}
const docIdsOf = (db: Db, bid: number, uids: string[]) => uidMap(db, "documents", bid, uids);

/**
 * One signed bill from the PC. The PC's word wins, except that a send answer the website got and the PC hasn't heard
 * yet is kept, and an accepted bill never goes back to waiting. A bill the PC signed again (new UUID) replaces the old.
 * A bill this website signed itself (before docs/36 §9 stopped that) keeps its own signature.
 */
async function storeDoc(db: Db, bid: number, node: string, documentId: number, unitId: number, d: DocUp) {
  const [cur] = await db.select({ node: s.zatcaDocuments.node, uuid: s.zatcaDocuments.uuid, status: s.zatcaDocuments.status, http: s.zatcaDocuments.http, attempts: s.zatcaDocuments.attempts,
    warnings: s.zatcaDocuments.warnings, errors: s.zatcaDocuments.errors, clearedXml: s.zatcaDocuments.clearedXml, qr: s.zatcaDocuments.qr, submittedAt: s.zatcaDocuments.submittedAt,
    changed: s.zatcaDocuments.cloudChangedAt, told: s.zatcaDocuments.nodeToldAt }).from(s.zatcaDocuments).where(eq(s.zatcaDocuments.documentId, documentId));
  if (cur && !cur.node) return;
  const base = { businessId: bid, unitId, node, kind: d.kind, docType: d.docType, uuid: d.uuid, icv: d.icv, pih: d.pih, hash: d.hash, xml: d.xml, sendAfter: date(d.sendAfter), updatedAt: new Date() };
  const theirs = { status: d.status, http: d.http, attempts: d.attempts, warnings: d.warnings, errors: d.errors, clearedXml: d.clearedXml, qr: d.qr, submittedAt: date(d.submittedAt) };
  if (!cur) { await db.insert(s.zatcaDocuments).values({ ...base, ...theirs, documentId, createdAt: new Date(d.signedAt) }); return; }
  if (cur.uuid !== d.uuid) {
    // signed again on the PC (a fix after a rejection): the old version is in zatca_versions; start this one afresh
    await db.update(s.zatcaDocuments).set({ ...base, ...theirs, createdAt: new Date(d.signedAt), cloudChangedAt: null, nodeToldAt: null }).where(eq(s.zatcaDocuments.documentId, documentId));
    await db.execute(sql`delete from jobs where idempotency_key = ${`zatca:${documentId}`} and status in ('done', 'failed')`);
    return;
  }
  const acc = (x: string) => ACCEPTED_STATUSES.includes(x);
  const unheard = !!cur.changed && (!cur.told || cur.told < cur.changed);
  const keepOurs = !acc(d.status) && (acc(cur.status) || unheard);
  const status = keepOurs
    ? { status: cur.status, http: cur.http, attempts: Math.max(cur.attempts, d.attempts), warnings: cur.warnings, errors: cur.errors, submittedAt: cur.submittedAt }
    : { status: d.status, http: d.http, attempts: Math.max(cur.attempts, d.attempts), warnings: d.warnings, errors: d.errors, submittedAt: date(d.submittedAt) };
  // ZATCA's cleared XML (and its QR) from whichever side has it
  const cleared = d.clearedXml ? { clearedXml: d.clearedXml, qr: d.qr } : cur.clearedXml ? { clearedXml: cur.clearedXml, qr: cur.qr } : { clearedXml: null, qr: d.qr };
  await db.update(s.zatcaDocuments).set({ ...base, ...status, ...cleared }).where(eq(s.zatcaDocuments.documentId, documentId));
}

/** The website's answers for this PC's bills that the PC hasn't taken yet. */
async function resultsFor(db: Db, bid: number, node: string): Promise<ResultDown[]> {
  const rows = await db.execute<{ document_id: number; u: string; uuid: string; status: string; http: number | null; attempts: number; warnings: string[] | null; errors: string[] | null;
    cleared_xml: string | null; qr: string; submitted_at: Date | null; at: Date; told: Date | null }>(sql`
    select z.document_id::int, d.uid::text as u, z.uuid::text, z.status, z.http, z.attempts, z.warnings, z.errors, z.cleared_xml, z.qr, z.submitted_at, z.cloud_changed_at as at, z.node_told_at as told
      from zatca_documents z join documents d on d.id = z.document_id
     where z.business_id = ${bid} and z.node = ${node} and z.cloud_changed_at is not null and (z.node_told_at is null or z.node_told_at < z.cloud_changed_at)
     order by z.cloud_changed_at limit 30`);
  if (!rows.length) return [];
  const sends = await db.select({ documentId: s.zatcaAttempts.documentId, uuid: s.zatcaAttempts.uuid, mode: s.zatcaAttempts.mode, http: s.zatcaAttempts.http, status: s.zatcaAttempts.status, ms: s.zatcaAttempts.ms,
    warnings: s.zatcaAttempts.warnings, errors: s.zatcaAttempts.errors, at: s.zatcaAttempts.at }).from(s.zatcaAttempts)
    .where(and(eq(s.zatcaAttempts.businessId, bid), inArray(s.zatcaAttempts.documentId, rows.map((r) => Number(r.document_id))), sql`${s.zatcaAttempts.node} is null`));
  const iso = (v: Date | string | null) => (v == null ? null : new Date(v).toISOString());
  return rows.map((r) => ({
    u: r.u, uuid: r.uuid, status: r.status, http: r.http, attempts: r.attempts, warnings: r.warnings, errors: r.errors, clearedXml: r.cleared_xml, qr: r.qr,
    submittedAt: iso(r.submitted_at), at: iso(r.at)!,
    sends: sends.filter((a) => a.documentId === Number(r.document_id) && a.uuid === r.uuid && (!r.told || a.at > new Date(r.told)))
      .map((a) => ({ mode: a.mode, http: a.http, status: a.status, ms: a.ms, warnings: a.warnings, errors: a.errors, at: iso(a.at)! })),
  }));
}

/**
 * Every light-job tick (api/cron): queue the send of each PC bill that is overdue — still waiting CLOUD_SEND_AFTER_MINUTES
 * after it was signed (or after its send time). The ordinary zatca_submit job sends it with the PC's login.
 */
export async function queueOverduePcBills() {
  const db = await getDb();
  const r = await db.execute(sql`
    insert into jobs (kind, class, payload, business_id, priority, max_attempts, idempotency_key)
    select ${ZATCA_JOB}, 'light', jsonb_build_object('documentId', z.document_id), z.business_id, case when z.kind = 'standard' then 1 else 3 end, 10, 'zatca:' || z.document_id
      from zatca_documents z join zatca_units u on u.id = z.unit_id
     where z.node is not null and z.status in ('pending', 'error') and u.production_token is not null and u.production_secret is not null
       and greatest(z.created_at, coalesce(z.send_after, z.created_at)) < now() - make_interval(mins => ${CLOUD_SEND_AFTER_MINUTES})
    on conflict do nothing`);
  return { queued: (r as unknown as { count?: number }).count ?? 0 };
}

/** For the screens: is any unit here a PC's copy (then labels say where each device is). */
export async function hasPcUnits(businessId: number) {
  const db = await getDb();
  const [r] = await db.select({ id: s.zatcaUnits.id }).from(s.zatcaUnits).where(and(eq(s.zatcaUnits.businessId, businessId), isNotNull(s.zatcaUnits.node))).limit(1);
  return !!r;
}
