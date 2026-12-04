import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { fmtDate } from "@/lib/format";
import type { ZipEntry } from "@/lib/zip";
import { zatcaBillCounts } from "./zatca-monitor";

/**
 * docs/36 L3 — the XML archive: every signed bill's XML for a period, one file per bill by shop, with index.csv.
 * ZATCA asks the seller to keep each e-invoice's XML for 6 years and show it on audit.
 * "zatca" = what ZATCA holds (the cleared XML for B2B, our signed XML for B2C); "own" = ours as signed; "both".
 */
export type ArchiveWhich = "zatca" | "own" | "both";
export type ArchiveFilter = { from: string; to: string; loc: number | null; unit: number | null; which: ArchiveWhich };
export const ARCHIVE_MAX = 10_000;

const date = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
const id = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
export function cleanArchiveFilter(f: Record<string, unknown>): ArchiveFilter {
  return { from: date(f.from), to: date(f.to), loc: id(f.loc), unit: id(f.unit), which: f.which === "own" || f.which === "both" ? f.which : "zatca" };
}

function whereOf(businessId: number, tz: string, f: ArchiveFilter): SQL {
  return sql`z.business_id = ${businessId}
    ${f.from ? sql`and (d.doc_date at time zone ${tz})::date >= ${f.from}::date` : sql``}
    ${f.to ? sql`and (d.doc_date at time zone ${tz})::date <= ${f.to}::date` : sql``}
    ${f.loc ? sql`and d.location_id = ${f.loc}` : sql``} ${f.unit ? sql`and z.unit_id = ${f.unit}` : sql``}`;
}

/** What the dialog shows before the download: how many bills, B2C/B2B, rejected, not signed, about how big. */
export async function zatcaArchiveSummary(businessId: number, tz: string, f: ArchiveFilter) {
  const db = await getDb();
  const [r] = await db.execute<{ n: number; b2b: number; b2c: number; rejected: number; own: number; cleared: number }>(sql`
    select count(*)::int as n, count(*) filter (where z.kind = 'standard')::int as b2b, count(*) filter (where z.kind <> 'standard')::int as b2c,
           count(*) filter (where z.status = 'rejected')::int as rejected,
           coalesce(sum(octet_length(z.xml)), 0)::bigint::float8 as own, coalesce(sum(octet_length(coalesce(z.cleared_xml, z.xml))), 0)::bigint::float8 as cleared
      from zatca_documents z join documents d on d.id = z.document_id where ${whereOf(businessId, tz, f)}`);
  const notSigned = (await zatcaBillCounts(businessId, tz, { status: "all", q: "", from: f.from, to: f.to, loc: f.loc, unit: null, kind: "", type: "" })).not_signed;
  const bytes = f.which === "own" ? Number(r?.own ?? 0) : f.which === "zatca" ? Number(r?.cleared ?? 0) : Number(r?.own ?? 0) + Number(r?.cleared ?? 0);
  return { bills: r?.n ?? 0, b2b: r?.b2b ?? 0, b2c: r?.b2c ?? 0, rejected: r?.rejected ?? 0, notSigned, bytes, tooMany: (r?.n ?? 0) > ARCHIVE_MAX };
}

type Row = {
  document_id: number; doc_no: string | null; doc_date: Date; shop: string | null; kind: string; doc_type: string; icv: number; uuid: string; hash: string;
  status: string; grand_total: string; tax_amount: string; xml: string; cleared_xml: string | null;
};

const KIND = (k: string) => (k === "standard" ? "B2B" : "B2C");
const STATUS: Record<string, string> = { reported: "Reported", cleared: "Cleared", warning: "Accepted with warning", rejected: "Rejected", pending: "Waiting", error: "Waiting" };
/** A safe file / folder name: no slashes or control characters, not empty. */
export const safeName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/^\.+/, "").trim().slice(0, 80) || "-";
const cell = (v: unknown) => { const t = String(v ?? ""); return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };

/** The cleared XML is stored decoded (zatca.ts); should an old row hold base64, archive it as XML text. */
function asXml(v: string): string {
  const t = v.trim();
  if (t.startsWith("<")) return v;
  try { const s = new TextDecoder().decode(Uint8Array.from(atob(t), (c) => c.charCodeAt(0))); return s.trimStart().startsWith("<") ? s : v; } catch { return v; }
}

/**
 * The archive's files, page by page from the database (so a big period does not sit in memory): one XML per bill
 * (two with "both"), then index.csv. Rejected bills are included and marked in the index.
 */
export async function* zatcaArchiveFiles(businessId: number, tz: string, f: ArchiveFilter, pageSize = 300): AsyncGenerator<ZipEntry> {
  const db = await getDb();
  const index = [["Bill", "Date", "Kind", "Type", "Counter (ICV)", "UUID", "Hash", "ZATCA status", "Total", "VAT", "File"].join(",")];
  const used = new Set<string>();
  let after = 0;
  let sent = 0;
  for (;;) {
    const rows: Row[] = [...await db.execute<Row>(sql`
      select z.document_id::int, d.doc_no, d.doc_date, l.name as shop, z.kind, z.doc_type, z.icv::int, z.uuid::text, z.hash, z.status,
             d.grand_total::text, d.tax_amount::text, z.xml, z.cleared_xml
        from zatca_documents z join documents d on d.id = z.document_id left join locations l on l.id = d.location_id
       where ${whereOf(businessId, tz, f)} and z.document_id > ${after}
       order by z.document_id limit ${pageSize}`)];
    for (const r of rows) {
      if (sent >= ARCHIVE_MAX) break;
      sent++;
      const folder = safeName(r.shop ?? "No shop");
      const base = safeName(`${r.doc_no ?? r.document_id}_${r.uuid}`);
      const at = new Date(r.doc_date);
      const files: { name: string; xml: string }[] = [];
      const theirs = r.kind === "standard" && r.cleared_xml ? asXml(r.cleared_xml) : null;
      if (f.which === "zatca") files.push({ name: `${base}.xml`, xml: theirs ?? r.xml });
      else if (f.which === "own") files.push({ name: `${base}.xml`, xml: r.xml });
      else { files.push({ name: `${base}.xml`, xml: r.xml }); if (theirs) files.push({ name: `${base}.cleared.xml`, xml: theirs }); }
      const names: string[] = [];
      for (const x of files) {
        let name = `${folder}/${x.name}`;
        for (let i = 2; used.has(name); i++) name = `${folder}/${x.name.replace(/(\.cleared)?\.xml$/, `-${i}$&`)}`;
        used.add(name); names.push(name);
        yield { name, data: x.xml, date: at };
      }
      index.push([r.doc_no ?? r.document_id, fmtDate(at, tz), KIND(r.kind), r.doc_type, r.icv, r.uuid, r.hash, STATUS[r.status] ?? r.status,
        Number(r.grand_total).toFixed(2), Number(r.tax_amount).toFixed(2), names.join(" ; ")].map(cell).join(","));
    }
    if (rows.length < pageSize || sent >= ARCHIVE_MAX) break;
    after = rows[rows.length - 1]!.document_id;
  }
  yield { name: "index.csv", data: `﻿${index.join("\r\n")}\r\n` };
}

export const archiveFileName = (f: ArchiveFilter) => `zatca-xml_${f.from || "start"}_${f.to || "today"}.zip`;
