import type { Sql } from "postgres";
import { open } from "@/lib/db/secret-box";
import { ACCEPTED_STATUSES, type AttemptUp, type DocUp, type ResultDown, type UnitUp, type VersionUp, type ZatcaUpAnswer, type ZatcaUpBody } from "./zatca-wire";

/**
 * docs/36 §9 — a PC's side of the ZATCA cloud copy, at the end of each sync run (lib/sync/client.ts): send this PC's
 * units, signed bills, replaced versions and sends up to the website, and apply the answers the website got for this
 * PC's bills (it sends one that waited too long). What went up is marked with `up_at`; a bill whose row changed since
 * (an answer, a cleared XML) goes up again. Units go up when they changed. The private key never leaves this PC.
 */
type Call = <T>(path: string, body: unknown) => Promise<T>;
const PATH = "/api/sync/zatca";
const DOCS = 10, VERSIONS = 10, ATTEMPTS = 300;
const iso = (v: Date | string | null) => (v == null ? null : new Date(v).toISOString());

export type ZatcaUpStatus = { sent: number; answers: number };

export async function zatcaUp(sql: Sql, call: Call, until: number): Promise<ZatcaUpStatus> {
  const out = { sent: 0, answers: 0 };
  const [any] = await sql<{ n: number }[]>`select count(*)::int as n from zatca_units`;
  if (!any?.n) return out; // no ZATCA device on this PC
  let ack = await getAck(sql);
  let units: UnitUp[] | undefined = await unitsIfChanged(sql);
  const sentIds = new Set<number>();
  for (let first = true; first || Date.now() < until; first = false) {
    const docs = await sql<(DocUp & { upd: string; did: number })[]>`
      select z.document_id::int as did, d.uid::text as u, z.unit_id::int as "unitId", z.kind, z.doc_type as "docType", z.uuid::text, z.icv::int, z.pih, z.hash, z.qr, z.xml, z.status, z.attempts, z.http,
             z.warnings, z.errors, z.cleared_xml as "clearedXml", z.submitted_at as "submittedAt", z.created_at as "signedAt", coalesce(z.updated_at, z.created_at)::text as upd,
             (select j.run_after from jobs j where j.idempotency_key = 'zatca:' || z.document_id and j.status = 'queued') as "sendAfter"
        from zatca_documents z join documents d on d.id = z.document_id
       where (z.up_at is null or z.up_at < coalesce(z.updated_at, z.created_at))
         and not (z.document_id = any(${[...sentIds]}::bigint[]))
       order by z.created_at, z.document_id limit ${DOCS}`;
    const versions = await sql<(VersionUp & { id: number })[]>`
      select v.id::int, d.uid::text as u, v.unit_id::int as "unitId", v.kind, v.doc_type as "docType", v.uuid::text, v.icv::int, v.pih, v.hash, v.xml, v.status, v.http,
             v.warnings, v.errors, v.signed_at as "signedAt", v.replaced_at as "replacedAt"
        from zatca_versions v join documents d on d.id = v.document_id where v.up_at is null order by v.id limit ${VERSIONS}`;
    // a send the website made (node "W") came from there — never sent back
    const attempts = await sql<AttemptUp[]>`
      select a.id::int, d.uid::text as u, a.uuid::text, a.mode, a.http, a.status, a.ms, a.warnings, a.errors, a.at
        from zatca_attempts a join documents d on d.id = a.document_id where a.up_at is null and a.node is null order by a.id limit ${ATTEMPTS}`;
    // the first call always goes (it brings the website's answers); later ones only with something to send or tell
    if (!first && !units && !docs.length && !versions.length && !attempts.length && !ack.length) break;
    const body: ZatcaUpBody = {
      ...(units ? { units } : {}),
      docs: docs.map(({ upd: _u, did: _d, ...d }) => ({ ...d, submittedAt: iso(d.submittedAt), signedAt: iso(d.signedAt)!, sendAfter: iso(d.sendAfter) })),
      versions: versions.map(({ id: _i, ...v }) => ({ ...v, signedAt: iso(v.signedAt)!, replacedAt: iso(v.replacedAt)! })),
      attempts: attempts.map((a) => ({ ...a, at: iso(a.at)! })),
      ack,
    };
    const r = await call<ZatcaUpAnswer>(PATH, body);
    if (units) { await setMeta(sql, "zatca.up.units", digest(units)); units = undefined; }
    // only what the website stored: the rest waits for its bill to arrive there (it goes up with the next sync)
    // `updated_at` is empty until a row is first changed: its version is created_at then
    for (const d of docs.slice(0, r.stored.docs)) {
      sentIds.add(d.did); // once per run — a row changed meanwhile goes up next run
      await sql`update zatca_documents set up_at = coalesce(updated_at, created_at) where document_id = ${d.did} and coalesce(updated_at, created_at)::text = ${d.upd}`;
    }
    if (r.stored.versions) await sql`update zatca_versions set up_at = now() where id = any(${versions.slice(0, r.stored.versions).map((v) => v.id)}::bigint[])`;
    if (r.stored.attempts) await sql`update zatca_attempts set up_at = now() where id = any(${attempts.slice(0, r.stored.attempts).map((a) => a.id)}::bigint[])`;
    out.sent += r.stored.docs;
    ack = [];
    for (const x of r.results) { await applyAnswer(sql, x); ack.push({ u: x.u, at: x.at }); out.answers++; }
    await setAck(sql, ack); // told with the next call (this run's, or the next run's)
    const stuck = r.stored.docs < docs.length || r.stored.versions < versions.length || r.stored.attempts < attempts.length;
    if (stuck && !ack.length) break;
  }
  return out;
}

/**
 * What the website got from ZATCA for one of this PC's bills. Taken only for the same signed version (UUID), and never
 * over an answer this PC already has; ZATCA's cleared XML and its QR replace ours. The bill's own send job stops.
 */
export async function applyAnswer(sql: Sql, x: ResultDown) {
  await sql.begin(async (tx) => {
    const [z] = await tx<{ id: number; status: string }[]>`select z.document_id::int as id, z.status from zatca_documents z join documents d on d.id = z.document_id
      where d.uid = ${x.u} and z.uuid = ${x.uuid} for update of z`;
    if (!z) return;
    for (const a of x.sends) {
      await tx`insert into zatca_attempts (business_id, document_id, uuid, mode, http, status, ms, warnings, errors, at, node, up_at)
        select business_id, document_id, uuid, ${a.mode}::text, ${a.http}::int, ${a.status}::text, ${a.ms}::int, ${a.warnings ? JSON.stringify(a.warnings) : null}::text::jsonb,
               ${a.errors ? JSON.stringify(a.errors) : null}::text::jsonb, ${a.at}::timestamptz, 'W', now() from zatca_documents where document_id = ${z.id}`;
    }
    if (ACCEPTED_STATUSES.includes(z.status)) return;
    await tx`update zatca_documents set status = ${x.status}, http = ${x.http}, attempts = greatest(attempts, ${x.attempts}),
        warnings = ${x.warnings ? JSON.stringify(x.warnings) : null}::text::jsonb, errors = ${x.errors ? JSON.stringify(x.errors) : null}::text::jsonb,
        submitted_at = ${x.submittedAt}, cleared_xml = coalesce(${x.clearedXml}, cleared_xml), qr = case when ${x.clearedXml}::text is not null then ${x.qr} else qr end, updated_at = now()
      where document_id = ${z.id}`;
    if (ACCEPTED_STATUSES.includes(x.status) || x.status === "rejected") {
      await tx`update jobs set status = 'done', finished_at = now(), result = ${JSON.stringify({ status: x.status, by: "website" })}::text::jsonb
        where idempotency_key = ${`zatca:${z.id}`} and status = 'queued'`;
    }
  });
}

/** This PC's units as they go up — with the production login (unsealed here, sealed again there), never the key. */
async function unitsIfChanged(sql: Sql): Promise<UnitUp[] | undefined> {
  const rows = await sql<{ id: number; location_uid: string | null; env: UnitUp["env"]; common_name: string; serial_number: string; org_unit: string; invoice_types: string; status: string;
    icv: number; last_hash: string | null; last_error: string | null; certificate: string | null; cert_expires_at: Date | null; production_token: string | null; production_secret: string | null; created_at: Date }[]>`
    select u.id::int, l.uid::text as location_uid, u.env, u.common_name, u.serial_number, u.org_unit, u.invoice_types, u.status, u.icv::int, u.last_hash, u.last_error,
           u.certificate, u.cert_expires_at, u.production_token, u.production_secret, u.created_at
      from zatca_units u left join locations l on l.id = u.location_id where u.node is null order by u.id`;
  const units: UnitUp[] = [];
  for (const u of rows) {
    let secret: string | null = null;
    try { secret = u.production_secret ? await open(u.production_secret) : null; } catch { secret = null; } // sealed with another key: the website can't send for it
    units.push({ id: u.id, locationUid: u.location_uid, env: u.env, commonName: u.common_name, serialNumber: u.serial_number, orgUnit: u.org_unit, invoiceTypes: u.invoice_types,
      status: u.status, icv: u.icv, lastHash: u.last_hash, lastError: u.last_error?.slice(0, 1000) ?? null, certificate: u.certificate, certExpiresAt: iso(u.cert_expires_at),
      productionToken: u.production_token, productionSecret: secret, createdAt: iso(u.created_at)! });
  }
  const [prev] = await sql<{ v: string }[]>`select value as v from sync_meta where key = 'zatca.up.units'`;
  return prev?.v === JSON.stringify(digest(units)) ? undefined : units;
}

/** Changes when anything about a unit changes (its counter moves with every bill). The secret is hashed, never kept. */
function digest(units: UnitUp[]) {
  let h = 0;
  const text = JSON.stringify(units);
  for (let i = 0; i < text.length; i++) h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  return `${units.length}:${text.length}:${h}`;
}

async function setMeta(sql: Sql, key: string, value: unknown) {
  await sql`insert into sync_meta (key, value) values (${key}, ${JSON.stringify(value)}) on conflict (key) do update set value = excluded.value`;
}
async function getAck(sql: Sql): Promise<Array<{ u: string; at: string }>> {
  const [r] = await sql<{ v: string }[]>`select value as v from sync_meta where key = 'zatca.up.ack'`;
  return r ? (JSON.parse(r.v) as Array<{ u: string; at: string }>) : [];
}
const setAck = (sql: Sql, ack: Array<{ u: string; at: string }>) => setMeta(sql, "zatca.up.ack", ack);
