import "server-only";
import { and, eq, sql, type SQL } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { PAGE_SIZE } from "@/lib/list-params";
import { FIRST_PIH } from "@/lib/zatca/ubl";
import { pcLabel } from "@/lib/zatca/labels";
import { CERT_WARN_DAYS, MISSING_SQL, TEST_SIGNED_SQL, zatcaSettings } from "./zatca";

/**
 * Settings › ZATCA › Monitor and Bills (docs/modules/tax-and-invoice-templates.md §ZATCA › Monitor): how many bills
 * each device (EGS unit) signed and ZATCA accepted, what is waiting or rejected and why, whether each device can still
 * reach ZATCA, and the alerts that need someone. Read-only; "Send now" is services/zatca.ts zatcaSubmitOne.
 */

/** ZATCA statuses as the screens group them. */
export const ACCEPTED = ["reported", "cleared", "warning"] as const;
export type BillTab = "all" | "waiting" | "accepted" | "warning" | "rejected" | "b2b_waiting" | "not_signed";
export const BILL_TABS: BillTab[] = ["all", "waiting", "accepted", "warning", "rejected", "b2b_waiting", "not_signed"];
/** A simplified bill must reach ZATCA within 24 h of the sale; warn well before. */
export const OVERDUE_HOURS = 12;
/**
 * A bill that is only waiting for the business's send time (docs/36 §7): its job is queued, not tried yet, and its
 * time hasn't come. Not overdue — that time is never more than LATEST_SEND_HOURS after the sale. Needs `z` = zatca_documents.
 */
export const WAITING_FOR_ITS_TIME = sql`exists (select 1 from jobs w where w.idempotency_key = 'zatca:' || z.document_id and w.status = 'queued' and w.attempts = 0 and w.run_after > now())`;
/** HTTP answers that mean the device can't talk to ZATCA (network, refused certificate, ZATCA down) — not a bad bill. */
const LINK_DOWN = sql`(z.http is null or z.http = 0 or z.http in (401, 403, 429) or z.http >= 500)`;

export type Range = { from: string; to: string };
/** Bills signed in the range, in the business's time zone ('' = open end). */
const inRange = (r: Range, tz: string, col: SQL = sql`z.created_at`) => sql`${r.from ? sql`(${col} at time zone ${tz})::date >= ${r.from}::date` : sql`true`} and ${r.to ? sql`(${col} at time zone ${tz})::date <= ${r.to}::date` : sql`true`}`;

export async function zatcaStats(businessId: number, r: Range, tz: string) {
  const db = await getDb();
  const [row] = await db.execute<{ signed: number; reported: number; cleared: number; warning: number; pending: number; rejected: number; oldest_hours: number | null }>(sql`
    select count(*)::int as signed,
           count(*) filter (where z.status = 'reported')::int as reported, count(*) filter (where z.status = 'cleared')::int as cleared,
           count(*) filter (where z.status = 'warning')::int as warning, count(*) filter (where z.status in ('pending', 'error'))::int as pending,
           count(*) filter (where z.status = 'rejected')::int as rejected,
           (select extract(epoch from now() - min(p.created_at)) / 3600 from zatca_documents p where p.business_id = ${businessId} and p.status in ('pending', 'error'))::float as oldest_hours
      from zatca_documents z where z.business_id = ${businessId} and ${inRange(r, tz)}`);
  const [miss] = await db.execute<{ n: number }>(sql`select count(*)::int as n from documents d where ${MISSING_SQL(businessId)}`);
  return { ...row!, notSigned: miss?.n ?? 0 };
}

export type DeviceHealth = "working" | "failing" | "unused" | "test" | "retired";

/** Every device that is or was in use, with what it did in the range and whether it can reach ZATCA. */
export async function zatcaDevices(businessId: number, r: Range, tz: string) {
  const db = await getDb();
  const rows = await db.execute<{
    id: number; location_id: number | null; shop: string | null; env: string; status: string; common_name: string; serial_number: string; icv: number;
    cert_expires_at: Date | null; last_error: string | null; in_range: number; waiting: number; rejected: number; warnings: number;
    last_doc_no: string | null; last_bill_at: Date | null; last_ok_at: Date | null; down_since: Date | null; down_http: number | null; down_msg: string | null;
    node: string | null; node_name: string | null; copied_at: Date | null;
  }>(sql`
    select u.id::int, u.location_id::int, l.name as shop, u.env, u.status, u.common_name, u.serial_number, u.icv::int, u.cert_expires_at, u.last_error,
           u.node, u.node_name, case when u.node is not null then u.updated_at end as copied_at,
           (select count(*) from zatca_documents z where z.unit_id = u.id and ${inRange(r, tz)})::int as in_range,
           (select count(*) from zatca_documents z where z.unit_id = u.id and z.status in ('pending', 'error'))::int as waiting,
           (select count(*) from zatca_documents z where z.unit_id = u.id and z.status = 'rejected')::int as rejected,
           (select count(*) from zatca_documents z where z.unit_id = u.id and z.status = 'warning' and ${inRange(r, tz)})::int as warnings,
           last.doc_no as last_doc_no, last.created_at as last_bill_at,
           (select max(z.submitted_at) from zatca_documents z where z.unit_id = u.id and z.status in ('reported', 'cleared', 'warning')) as last_ok_at,
           down.since as down_since, down.http as down_http, down.msg as down_msg
      from zatca_units u
      left join locations l on l.id = u.location_id
      left join lateral (select d.doc_no, z.created_at from zatca_documents z join documents d on d.id = z.document_id where z.unit_id = u.id order by z.icv desc limit 1) last on true
      -- the device is "failing" while bills sent after its last accepted one keep failing for link reasons
      left join lateral (
        select min(z.submitted_at) as since, (array_agg(z.http order by z.submitted_at desc))[1]::int as http, (array_agg(z.errors->>0 order by z.submitted_at desc))[1] as msg
          from zatca_documents z
         where z.unit_id = u.id and z.status in ('pending', 'error') and z.submitted_at is not null and ${LINK_DOWN}
           and z.submitted_at > coalesce((select max(o.submitted_at) from zatca_documents o where o.unit_id = u.id and o.status in ('reported', 'cleared', 'warning')), '-infinity'::timestamptz)
      ) down on true
     where u.business_id = ${businessId}
       and (u.status <> 'retired' or exists (select 1 from zatca_documents z where z.unit_id = u.id and z.status in ('pending', 'error', 'rejected')))
     order by u.status = 'retired', u.node is not null, u.node, u.location_id is not null, l.name, u.id desc`);
  return rows.map((u) => {
    const health: DeviceHealth = u.status === "retired" ? "retired" : u.down_since ? "failing" : u.env !== "production" ? "test" : u.last_ok_at ? "working" : "unused";
    const certDays = u.cert_expires_at ? Math.floor((new Date(u.cert_expires_at).getTime() - Date.now()) / 86_400_000) : null;
    return { ...u, health, certDays };
  });
}
export type DeviceRow = Awaited<ReturnType<typeof zatcaDevices>>[number];

export type ZatcaAlert = { tone: "red" | "blue"; text: string; href?: string; link?: string };

/** What needs someone now, most urgent first. */
export async function zatcaAlerts(businessId: number, settings: unknown, devices: DeviceRow[], queue?: { stale: boolean; stuck: number; failed7: number; lastTick: Date | null }): Promise<ZatcaAlert[]> {
  const db = await getDb();
  const out: ZatcaAlert[] = [];
  const [c] = await db.execute<{ rejected: number; overdue: number; b2b: number }>(sql`
    select count(*) filter (where z.status = 'rejected' and z.created_at > now() - interval '30 days')::int as rejected,
           count(*) filter (where z.status in ('pending', 'error') and z.kind = 'simplified' and z.created_at < now() - make_interval(hours => ${OVERDUE_HOURS}) and not ${WAITING_FOR_ITS_TIME})::int as overdue,
           count(*) filter (where z.kind = 'standard' and z.cleared_xml is null and z.status in ('pending', 'error') and not ${WAITING_FOR_ITS_TIME})::int as b2b
      from zatca_documents z where z.business_id = ${businessId}`);
  const [miss] = await db.execute<{ n: number }>(sql`select count(*)::int as n from documents d where ${MISSING_SQL(businessId)}`);
  const bills = (tab: BillTab) => `/settings/zatca?tab=bills&status=${tab}`;
  if (c!.rejected) out.push({ tone: "red", text: `${c!.rejected} bill${c!.rejected === 1 ? "" : "s"} rejected by ZATCA in the last 30 days — not valid tax invoices until billed again.`, href: bills("rejected"), link: "See why" });
  if (c!.overdue) out.push({ tone: "red", text: `${c!.overdue} B2C bill${c!.overdue === 1 ? "" : "s"} waiting more than ${OVERDUE_HOURS} hours — ZATCA's limit is 24 hours after the sale.`, href: bills("waiting"), link: "Send now" });
  for (const d of devices.filter((x) => x.health === "failing")) out.push({ tone: "red", text: `${d.common_name} (${d.shop ?? "whole business"}) can't reach ZATCA${d.down_http ? ` — HTTP ${d.down_http}` : ""}${d.down_http === 401 ? ", certificate refused" : ""}. ${d.waiting} bill${d.waiting === 1 ? "" : "s"} waiting.`, href: "/settings/zatca?tab=monitor#devices", link: "Open device" });
  // docs/36 M5: the background run that sends bills has stopped (only matters once a live device has bills to send)
  const live = devices.some((d) => d.status === "active" && d.env === "production");
  if (queue && live && queue.stale) out.push({ tone: "red", text: `Bills are not being sent: the background run ${queue.lastTick ? "has not run for over 2 hours" : "has not run yet"}. Contact support.`, href: "/settings/zatca#queue", link: "Sending queue" });
  if (queue && live && (queue.stuck || queue.failed7)) out.push({ tone: "red", text: `The sending queue has ${[queue.stuck && `${queue.stuck} stuck`, queue.failed7 && `${queue.failed7} given up in the last 7 days`].filter(Boolean).join(" and ")} — use "Queue waiting and rejected bills again" or contact support.`, href: "/settings/zatca#queue", link: "Sending queue" });
  if (c!.b2b) out.push({ tone: "red", text: `${c!.b2b} B2B invoice${c!.b2b === 1 ? "" : "s"} not yet cleared — don't hand ${c!.b2b === 1 ? "it" : "them"} to the buyer until ZATCA clears ${c!.b2b === 1 ? "it" : "them"}.`, href: bills("b2b_waiting"), link: "Open" });
  if (miss?.n) out.push({ tone: "red", text: `${miss.n} bill${miss.n === 1 ? "" : "s"} made after a device was set up ${miss.n === 1 ? "is" : "are"} not signed.`, href: bills("not_signed"), link: "Sign them" });
  // bills signed on a test device while the shop now signs on Production: not with the live ZATCA (zatcaResignTestBills)
  const [ts] = await db.execute<{ n: number }>(sql`select count(*)::int as n from zatca_documents z join documents d on d.id = z.document_id where ${TEST_SIGNED_SQL(businessId)}`);
  if (ts?.n) out.push({ tone: "red", text: `${ts.n} bill${ts.n === 1 ? " was" : "s were"} signed on a test device (sandbox / simulation) and ${ts.n === 1 ? "is" : "are"} not with the live ZATCA.`, href: "/settings/zatca?tab=devices#test-bills", link: "Sign again on Production" });
  for (const d of devices.filter((x) => x.status === "active" && x.certDays != null && x.certDays <= CERT_WARN_DAYS)) out.push({ tone: "red", text: `The certificate of ${d.common_name} (${d.shop ?? "whole business"}) ${d.certDays! < 0 ? "has run out" : `runs out in ${d.certDays} day${d.certDays === 1 ? "" : "s"}`}.`, href: "/settings/zatca?tab=devices", link: "Renew" });
  const z = zatcaSettings(settings);
  const active = devices.filter((d) => d.status === "active");
  if (z.phase2 && active.some((d) => d.env !== "production")) out.push({ tone: "blue", text: `${active.filter((d) => d.env !== "production").map((d) => d.common_name).join(", ")} ${active.filter((d) => d.env !== "production").length === 1 ? "is" : "are"} in a test mode — bills signed there are not legal tax invoices. Set up a Production device before going live.`, href: "/settings/zatca?tab=devices", link: "Devices" });
  if (!z.phase2 && active.length) out.push({ tone: "blue", text: "Phase 2 is off: new bills carry the Phase 1 QR only and are not sent to ZATCA.", href: "/settings/zatca?tab=seller", link: "Turn on" });
  return out;
}

/** ZATCA's messages over the range, grouped by code, with what to do. */
export async function zatcaProblems(businessId: number, r: Range, tz: string) {
  const db = await getDb();
  const rows = await db.execute<{ msg: string; status: string; n: number }>(sql`
    select m.msg, z.status, count(*)::int as n
      from zatca_documents z, lateral jsonb_array_elements_text(coalesce(z.errors, '[]'::jsonb) || coalesce(z.warnings, '[]'::jsonb)) as m(msg)
     where z.business_id = ${businessId} and z.status in ('rejected', 'warning', 'pending', 'error') and ${inRange(r, tz)}
     group by 1, 2 order by 3 desc limit 40`);
  const byCode = new Map<string, { code: string; message: string; bills: number; rejected: boolean }>();
  for (const x of rows) {
    const code = codeOf(x.msg);
    const g = byCode.get(code) ?? { code, message: x.msg, bills: 0, rejected: false };
    g.bills += x.n; g.rejected ||= x.status === "rejected"; byCode.set(code, g);
  }
  return [...byCode.values()].sort((a, b) => b.bills - a.bills).slice(0, 10).map((g) => ({ ...g, hint: hintFor(g.code, g.message) }));
}

/** "BR-KSA-63: …" → "BR-KSA-63"; "ZATCA 401: …" → "HTTP 401". */
export function codeOf(msg: string): string {
  const m = msg.match(/^\s*([A-Za-z][\w-]*?(?:-\d+)?)\s*:/);
  if (m && /\d|_/.test(m[1]!)) return m[1]!;
  const h = msg.match(/\b(?:HTTP|ZATCA)\s+(\d{3})\b/); if (h) return `HTTP ${h[1]}`;
  if (/unreachable|fetch failed|network/i.test(msg)) return "Unreachable";
  return msg.slice(0, 40);
}

/** What a ZATCA message means and what to do, in plain words — the common ones (XML Implementation Standard, BR-KSA-*). */
const HINTS: Array<[RegExp, string]> = [
  [/^BR-KSA-(63|10|67)\b/, "The B2B customer's address is incomplete (street, building no., district, city, 5-digit postal code). Fix it on the customer, then bill again."],
  [/^BR-KSA-42\b/, "The B2B customer has no name. Fix the customer, then bill again."],
  [/^BR-KSA-81\b/, "A B2B customer without a VAT number needs another ID (CR, national ID…). Add it on the customer."],
  [/^BR-KSA-(37|66|09)\b/, "The shop's national address is incomplete: 4-digit building number, 5-digit postal code, district. Fix it under Devices & setup › Shop addresses."],
  [/^BR-KSA-08\b/, "The seller ID is missing or wrong: enter the 10-digit commercial registration number under Seller details."],
  [/^BR-KSA-(39|40)\b/, "The VAT number must be 15 digits, starting and ending with 3 (Settings › Business)."],
  [/^BR-KSA-56\b/, "A credit note must name the original invoice. Make returns from the original bill."],
  [/^BR-KSA-17\b/, "A credit / debit note needs a reason. Write one in the return's note."],
  [/^BR-KSA-15\b/, "A B2B invoice needs the supply date."],
  [/^BR-KSA-(23|24|69|83)\b/, "A zero-rated / exempt line needs its VATEX code: name the code in the tax category (e.g. \"VAT 0% VATEX-SA-35\")."],
  [/^BR-KSA-19\b/, "A charge needs a reason code — update the app."],
  [/^HTTP 401$/, "ZATCA refused this device's certificate (expired or revoked). Renew it (Devices & setup › Renew certificate) with an OTP from the Fatoora portal; if it was revoked, set the device up again."],
  [/^HTTP 403$/, "ZATCA refused the request — the certificate may be for another environment. Check the device's mode."],
  [/^HTTP 429$/, "Too many requests at once — they are sent again automatically."],
  [/^HTTP 5\d\d$|^Unreachable$/, "ZATCA or the internet was down. Bills are sent again automatically; use Send now to try at once."],
  [/^HTTP 303$/, "ZATCA has turned clearance off for you: B2B invoices go through reporting instead."],
  [/invoiceTotal_QRCODE_INVALID|QRCODE/i, "The QR code values don't match the invoice — update the app."],
  [/PIH|previous invoice hash/i, "The invoice chain is broken (previous invoice hash). Run Check chain on the device."],
];
export function hintFor(code: string, message: string) {
  for (const [re, h] of HINTS) if (re.test(code) || re.test(message)) return h;
  return null;
}

export type BillFilter = { status: BillTab; q: string; from: string; to: string; loc: number | null; unit: number | null; kind: "" | "standard" | "simplified"; type: "" | "invoice" | "credit" | "debit" | "advance";
  /** docs/36 §9 — where it was signed: "" all, "here" this database's own devices, else a PC's node code (S1…) */
  node?: string };
export type BillRow = {
  /** the sale whose page shows this bill (a credit note shows on its sale's page) */
  sale_id: number;
  /** where "Open the bill" goes: the sale's page, or an advance invoice's print */
  bill_href: string;
  document_id: number; doc_no: string | null; doc_date: Date; customer: string | null; shop: string | null; unit: string | null; icv: number | null;
  kind: string | null; doc_type: string; grand_total: string; tax_amount: string; status: string; attempts: number; http: number | null;
  errors: string[] | null; warnings: string[] | null; signed_at: Date | null; submitted_at: Date | null; has_cleared: boolean;
  /** the PC that signed it (website only; null = signed here) */
  node: string | null; node_name: string | null;
};

export function cleanBillFilter(f: Record<string, unknown>): BillFilter {
  const s1 = (k: string) => (typeof f[k] === "string" ? (f[k] as string).trim() : "");
  const n = (k: string) => { const v = Number(f[k]); return Number.isInteger(v) && v > 0 ? v : null; };
  const date = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s1(k)) ? s1(k) : "");
  return {
    status: (BILL_TABS as string[]).includes(s1("status")) ? (s1("status") as BillTab) : "all",
    q: s1("q").slice(0, 80), from: date("from"), to: date("to"), loc: n("loc"), unit: n("unit"),
    kind: s1("kind") === "standard" || s1("kind") === "simplified" ? (s1("kind") as BillFilter["kind"]) : "",
    type: ["invoice", "credit", "debit", "advance"].includes(s1("type")) ? (s1("type") as BillFilter["type"]) : "",
    node: s1("node") === "here" || /^[A-Z][A-Z0-9]{0,7}$/.test(s1("node")) ? s1("node") : "",
  };
}

function statusSql(t: BillTab): SQL {
  switch (t) {
    case "waiting": return sql`z.status in ('pending', 'error')`;
    case "accepted": return sql`z.status in ('reported', 'cleared', 'warning')`;
    case "warning": return sql`z.status = 'warning'`;
    case "rejected": return sql`z.status = 'rejected'`;
    case "b2b_waiting": return sql`z.kind = 'standard' and z.cleared_xml is null and z.status <> 'rejected'`;
    default: return sql`true`;
  }
}

/** Signed bills (or, on "not_signed", bills that should be and aren't), newest first. */
export async function listZatcaBills(businessId: number, tz: string, f: BillFilter, page = 1, size = PAGE_SIZE) {
  const db = await getDb();
  const like = f.q ? `%${f.q}%` : null;
  const common = sql`
    ${like ? sql`and (d.doc_no ilike ${like} or c.display_name ilike ${like}${f.status === "not_signed" ? sql`` : sql` or z.uuid::text ilike ${like}`})` : sql``}
    ${f.loc ? sql`and d.location_id = ${f.loc}` : sql``}
    ${f.type === "credit" ? sql`and (d.type = 'sale_return' or (d.type = 'advance' and d.sub_type = 'refund'))` : f.type === "advance" ? sql`and d.type = 'advance' and coalesce(d.sub_type, '') <> 'refund'` : f.type === "debit" ? sql`and d.type = 'sale' and d.sub_type = 'debit'` : f.type === "invoice" ? sql`and d.type = 'sale' and coalesce(d.sub_type, '') <> 'debit'` : sql``}
    and ${inRange({ from: f.from, to: f.to }, tz, sql`d.doc_date`)}`;
  const offset = (Math.max(1, page) - 1) * size;
  if (f.status === "not_signed") {
    const where = sql`${MISSING_SQL(businessId)} ${common} ${f.node && f.node !== "here" ? sql`and false` : sql``}`;
    const rows = await db.execute<BillRow>(sql`
      select (case when d.type = 'sale_return' then coalesce(d.parent_id, d.id) else d.id end)::int as sale_id, case when d.type = 'advance' then '/print/doc/advance/' || d.id else '/sales/' || (case when d.type = 'sale_return' then coalesce(d.parent_id, d.id) else d.id end) end as bill_href, d.id::int as document_id, d.doc_no, d.doc_date, case when c.is_default then null else c.display_name end as customer, l.name as shop,
             null as unit, null::int as icv, null as kind, case when d.type = 'sale_return' or d.sub_type = 'refund' then 'credit' when d.type = 'advance' then 'advance' else 'invoice' end as doc_type,
             d.grand_total::text, d.tax_amount::text, 'not_signed' as status, 0 as attempts, null::int as http, null::jsonb as errors, null::jsonb as warnings,
             null::timestamptz as signed_at, null::timestamptz as submitted_at, false as has_cleared, null as node, null as node_name
        from documents d left join contacts c on c.id = d.contact_id left join locations l on l.id = d.location_id
       where ${where} order by d.doc_date desc, d.id desc limit ${size} offset ${offset}`);
    const [t] = await db.execute<{ n: number }>(sql`select count(*)::int as n from documents d left join contacts c on c.id = d.contact_id where ${where}`);
    return { rows: [...rows], total: t?.n ?? 0, page, pageSize: size };
  }
  const where = sql`z.business_id = ${businessId} and ${statusSql(f.status)} ${common}
    ${f.unit ? sql`and z.unit_id = ${f.unit}` : sql``} ${f.kind ? sql`and z.kind = ${f.kind}` : sql``}
    ${f.node === "here" ? sql`and z.node is null` : f.node ? sql`and z.node = ${f.node}` : sql``}`;
  const from = sql`from zatca_documents z join documents d on d.id = z.document_id left join contacts c on c.id = d.contact_id left join locations l on l.id = d.location_id join zatca_units u on u.id = z.unit_id`;
  const rows = await db.execute<BillRow>(sql`
    select (case when d.type = 'sale_return' then coalesce(d.parent_id, d.id) else d.id end)::int as sale_id, case when d.type = 'advance' then '/print/doc/advance/' || d.id else '/sales/' || (case when d.type = 'sale_return' then coalesce(d.parent_id, d.id) else d.id end) end as bill_href, z.document_id::int, d.doc_no, d.doc_date, case when c.is_default then null else c.display_name end as customer, l.name as shop, u.common_name as unit, z.icv::int,
           z.kind, z.doc_type, d.grand_total::text, d.tax_amount::text, z.status, z.attempts, z.http, z.errors, z.warnings, z.created_at as signed_at, z.submitted_at,
           (z.cleared_xml is not null) as has_cleared, u.node, u.node_name
      ${from} where ${where} order by z.created_at desc, z.document_id desc limit ${size} offset ${offset}`);
  const [t] = await db.execute<{ n: number }>(sql`select count(*)::int as n ${from} where ${where}`);
  return { rows: [...rows], total: t?.n ?? 0, page, pageSize: size };
}

/** Counts for the Bills tabs (same filters but the status). */
export async function zatcaBillCounts(businessId: number, tz: string, f: BillFilter): Promise<Record<BillTab, number>> {
  const out = {} as Record<BillTab, number>;
  await Promise.all(BILL_TABS.map(async (t) => { out[t] = (await listZatcaBills(businessId, tz, { ...f, status: t }, 1)).total; }));
  return out;
}

/** One bill's ZATCA story: ids, chain, every message with what to do. */
export async function zatcaBillDetail(businessId: number, documentId: number) {
  const db = await getDb();
  const [z] = await db.select({
    documentId: s.zatcaDocuments.documentId, kind: s.zatcaDocuments.kind, docType: s.zatcaDocuments.docType, uuid: s.zatcaDocuments.uuid, icv: s.zatcaDocuments.icv,
    pih: s.zatcaDocuments.pih, hash: s.zatcaDocuments.hash, status: s.zatcaDocuments.status, attempts: s.zatcaDocuments.attempts, http: s.zatcaDocuments.http,
    errors: s.zatcaDocuments.errors, warnings: s.zatcaDocuments.warnings, submittedAt: s.zatcaDocuments.submittedAt, createdAt: s.zatcaDocuments.createdAt,
    hasCleared: sql<boolean>`${s.zatcaDocuments.clearedXml} is not null`, unit: s.zatcaUnits.commonName, env: s.zatcaUnits.env, node: s.zatcaUnits.node, nodeName: s.zatcaUnits.nodeName, docNo: s.documents.docNo, docTypeRaw: s.documents.type, parentId: s.documents.parentId, contactId: s.documents.contactId,
  }).from(s.zatcaDocuments).innerJoin(s.zatcaUnits, eq(s.zatcaUnits.id, s.zatcaDocuments.unitId)).innerJoin(s.documents, eq(s.documents.id, s.zatcaDocuments.documentId))
    .where(and(eq(s.zatcaDocuments.documentId, documentId), eq(s.zatcaDocuments.businessId, businessId)));
  if (!z) throw new AppError("This bill is not signed for ZATCA");
  const msg = (list: string[] | null, level: "error" | "warning") => (list ?? []).map((m) => { const code = codeOf(m); return { level, code, message: m, hint: hintFor(code, m) }; });
  // the bill's history (docs/36 M7): each signed version and each send, oldest first
  const versions = await db.select({ icv: s.zatcaVersions.icv, uuid: s.zatcaVersions.uuid, unit: s.zatcaUnits.commonName, signedAt: s.zatcaVersions.signedAt, replacedAt: s.zatcaVersions.replacedAt })
    .from(s.zatcaVersions).innerJoin(s.zatcaUnits, eq(s.zatcaUnits.id, s.zatcaVersions.unitId))
    .where(and(eq(s.zatcaVersions.documentId, documentId), eq(s.zatcaVersions.businessId, businessId))).orderBy(s.zatcaVersions.signedAt);
  const sends = await db.select({ uuid: s.zatcaAttempts.uuid, mode: s.zatcaAttempts.mode, http: s.zatcaAttempts.http, status: s.zatcaAttempts.status, ms: s.zatcaAttempts.ms, errors: s.zatcaAttempts.errors, warnings: s.zatcaAttempts.warnings, at: s.zatcaAttempts.at })
    .from(s.zatcaAttempts).where(and(eq(s.zatcaAttempts.documentId, documentId), eq(s.zatcaAttempts.businessId, businessId))).orderBy(s.zatcaAttempts.at).limit(100);
  // grouped by signed version (signing → its sends → replaced), so the order never depends on clocks
  type H = { at: Date; what: string; said: string | null; http: number | null };
  const sent = (uuid: string): H[] => sends.filter((a) => a.uuid === uuid).map((a) => ({ at: a.at, what: `Sent (${a.mode})${a.ms != null ? ` · ${(a.ms / 1000).toFixed(1)} s` : ""}`,
    said: a.http === 0 ? "no answer" : [a.status, ...(a.errors ?? []).map(codeOf), ...(a.warnings ?? []).map(codeOf)].filter(Boolean).join(" · "), http: a.http }));
  const history = [
    ...versions.flatMap((v): H[] => [{ at: v.signedAt, what: `Signed · ${v.unit} counter ${v.icv}`, said: null, http: null }, ...sent(v.uuid), { at: v.replacedAt, what: `Signed again — counter ${v.icv} replaced`, said: null, http: null }]),
    { at: z.createdAt, what: `${versions.length ? "Signed again" : "Signed"} · ${z.unit} counter ${z.icv}`, said: null, http: null },
    ...sent(z.uuid),
  ].map((x) => ({ ...x, at: new Date(x.at).toISOString() }));
  return { ...z, history, messages: [...msg(z.errors, "error"), ...msg(z.warnings, "warning")], saleHref: z.docTypeRaw === "advance" ? `/print/doc/advance/${z.documentId}` : `/sales/${z.docTypeRaw === "sale_return" ? z.parentId ?? z.documentId : z.documentId}` };
}

/**
 * Check a device's chain: counters 1, 2, 3… with no gap or repeat, and each bill's previous-invoice hash equal to the
 * hash of the bill before it (the first one: ZATCA's hash of "0"). ZATCA penalises gaps.
 */
export async function zatcaChainCheck(businessId: number, unitId: number) {
  const db = await getDb();
  const [u] = await db.select({ id: s.zatcaUnits.id, icv: s.zatcaUnits.icv, lastHash: s.zatcaUnits.lastHash, name: s.zatcaUnits.commonName, node: s.zatcaUnits.node, nodeName: s.zatcaUnits.nodeName }).from(s.zatcaUnits).where(and(eq(s.zatcaUnits.id, unitId), eq(s.zatcaUnits.businessId, businessId)));
  if (!u) throw new AppError("Device not found");
  // a PC's device (docs/36 §9) is checked on the copy that PC has sent so far — bills it hasn't sent yet show as gaps
  if (u.node) u.name = `${u.name} on ${pcLabel(u.node, u.nodeName)} — as sent up so far`;
  // a bill signed again (docs/36 C1) left its rejected version in the chain: zatca_versions is read with the live bills
  const rows = await db.execute<{ icv: number; pih: string; hash: string; doc_no: string | null }>(sql`
    select x.icv::int, x.pih, x.hash, d.doc_no from (
      select document_id, icv, pih, hash from zatca_documents where unit_id = ${unitId}
      union all select document_id, icv, pih, hash from zatca_versions where unit_id = ${unitId}) x
    join documents d on d.id = x.document_id order by x.icv`).then((r) => r.map((x) => ({ icv: Number(x.icv), pih: x.pih, hash: x.hash, docNo: x.doc_no })));
  const problems: string[] = [];
  let prev = FIRST_PIH;
  rows.forEach((r, i) => {
    if (r.icv !== i + 1) problems.push(`Counter ${i + 1} expected, found ${r.icv} (bill ${r.docNo ?? "?"})`);
    if (r.pih !== prev) problems.push(`Bill ${r.docNo ?? r.icv} (counter ${r.icv}) does not point to the bill before it`);
    prev = r.hash;
  });
  if (rows.length && u.icv !== rows[rows.length - 1]!.icv) problems.push(`The device's counter is ${u.icv}, the last bill has ${rows[rows.length - 1]!.icv}`);
  if (rows.length && u.lastHash !== prev) problems.push("The device's last hash is not the last bill's hash");
  return { device: u.name, bills: rows.length, ok: problems.length === 0, problems: problems.slice(0, 20) };
}

/** A bill row as the client gets it (dates as ISO text). */
export function billRowView(r: BillRow) {
  const iso = (d: Date | string | null) => (d == null ? null : new Date(d).toISOString());
  return { ...r, doc_date: iso(r.doc_date)!, signed_at: iso(r.signed_at), submitted_at: iso(r.submitted_at) };
}
