import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import type { BankFileFormat, HrBankSettings } from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { assertServerSession, type Session } from "@/lib/auth/session";
import { businessCountry } from "@/lib/countries";
import { logEvent } from "@/lib/db/log";
import { bankFormatFor, buildBankFile, missingFor, type BankRow } from "@/lib/bank-files";

/** docs/32 H4 — bank / WPS salary files from an approved payroll run (lib/bank-files.ts builds them). */

type Db = Awaited<ReturnType<typeof getDb>>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
const iso = (v: unknown) => String(v).slice(0, 10);
const D = (v: Decimal.Value | null | undefined) => new Decimal(v || 0);

export function bankSettings(session: Pick<Session, "business">): HrBankSettings & { format: BankFileFormat } {
  const b = session.business!;
  const saved = ((b.settings ?? {}) as Record<string, unknown>).hrBank as HrBankSettings | undefined;
  return { ...saved, format: saved?.format ?? bankFormatFor(businessCountry(b).code) };
}

export async function saveBankSettingsTx(tx: Tx, session: Session, v: HrBankSettings) {
  const bid = session.business!.id;
  const clean: HrBankSettings = { format: v.format, employerId: v.employerId?.trim() || undefined, routingCode: v.routingCode?.trim() || undefined,
    debitAccount: v.debitAccount?.trim() || undefined, labourPaperTypeId: v.labourPaperTypeId ?? null, idPaperTypeId: v.idPaperTypeId ?? null };
  await tx.execute(sql`update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{hrBank}', ${JSON.stringify(clean)}::jsonb), updated_at = now() where id = ${bid}`);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "business", entityId: bid, action: "hr_bank_settings", changes: { format: clean.format } });
  return clean;
}

/** One row per person on the run, with bank details, paper numbers and the pay split the formats need. */
export async function bankRows(db: Db | Tx, bid: number, runId: number, st: HrBankSettings) {
  const [run] = await db.select().from(s.payrollRuns).where(and(eq(s.payrollRuns.id, runId), eq(s.payrollRuns.businessId, bid)));
  if (!run) throw new AppError("That payroll run was not found");
  if (run.status !== "approved" && run.status !== "paid") throw new AppError("Approve the run first — the bank file is made from the approved figures");
  const lines = await db.select({ l: s.payrollLines, name: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))`, p: s.staffProfiles })
    .from(s.payrollLines).innerJoin(s.users, eq(s.users.id, s.payrollLines.userId)).leftJoin(s.staffProfiles, eq(s.staffProfiles.userId, s.payrollLines.userId))
    .where(and(eq(s.payrollLines.runId, runId), eq(s.payrollLines.businessId, bid), isNull(s.payrollLines.cancelledAt))).orderBy(asc(s.users.firstName), asc(s.payrollLines.id));
  const ids = lines.map((x) => x.l.userId);
  const typeIds = [st.labourPaperTypeId, st.idPaperTypeId].filter((x): x is number => !!x);
  const papers = ids.length && typeIds.length ? await db.select({ userId: s.staffDocuments.userId, typeId: s.staffDocuments.documentTypeId, number: s.staffDocuments.number })
    .from(s.staffDocuments).where(and(eq(s.staffDocuments.businessId, bid), inArray(s.staffDocuments.userId, ids), inArray(s.staffDocuments.documentTypeId, typeIds), eq(s.staffDocuments.status, "current"))) : [];
  const num = (uid: number, t: number | null | undefined) => (t ? papers.find((x) => x.userId === uid && x.typeId === t && x.number)?.number ?? null : null);
  const from = iso(run.periodFrom), to = iso(run.periodTo);
  const periodDays = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  const rows: BankRow[] = lines.map(({ l, name, p }) => {
    const parts = l.breakdown ?? [];
    const sum = (f: (x: (typeof parts)[number]) => boolean) => parts.filter(f).reduce((a, x) => a.plus(x.amount), new Decimal(0));
    const housing = sum((x) => x.type === "allowance" && /hous|accommodation|hra/i.test(x.name));
    const other = sum((x) => x.type === "allowance" && !/hous|accommodation|hra/i.test(x.name));
    const variable = sum((x) => x.type === "overtime" || x.type === "earning");
    const basic = D(l.gross).minus(housing).minus(other).minus(variable);   // basic less unpaid leave, so the parts add up to gross
    const att = l.attendance;
    const days = l.basis === "daily" ? Number(l.units) : Math.max(0, periodDays - Number(l.unpaidDays));
    return { userId: l.userId, name, code: p?.employeeCode ?? null, bankName: p?.bankName ?? null, accountNo: p?.bankAccountNo ?? null, iban: p?.bankIban ?? null, ifsc: p?.bankIfsc ?? null,
      routing: p?.bankRouting ?? null, labourNo: num(l.userId, st.labourPaperTypeId), idNo: num(l.userId, st.idPaperTypeId),
      periodFrom: from, periodTo: to, days: Math.round(days), leaveDays: att ? Math.round(att.paidLeave + att.unpaidLeave) : Math.round(Number(l.unpaidDays)),
      basic: basic.toFixed(2), housing: housing.toFixed(2), otherEarnings: other.toFixed(2), variable: variable.toFixed(2),
      deductions: D(l.deductions).plus(l.advanceRecovery).toFixed(2), net: D(l.net).toFixed(2) };
  });
  return { run: { ...run, periodFrom: from, periodTo: to }, rows };
}

const monthLabel = (from: string, to: string) => from.endsWith("-01") && from.slice(0, 7) === to.slice(0, 7)
  ? new Date(`${from}T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }) : `${from} to ${to}`;

/** The Bank file box: who goes in, who is left out and why, and the total — for a format and settings. */
export async function bankFileCheck(session: Session, runId: number, format: BankFileFormat, st: HrBankSettings) {
  assertServerSession(session);
  const { rows } = await bankRows(await getDb(), session.business!.id, runId, st);
  const missing = rows.map((r) => ({ userId: r.userId, name: r.name, why: missingFor(format, r, st) })).filter((r) => r.why) as Array<{ userId: number; name: string; why: string }>;
  const ok = rows.filter((r) => !missingFor(format, r, st));
  return { people: rows.length, included: ok.length, total: ok.reduce((a, r) => a.plus(r.net), new Decimal(0)).toFixed(2), missing };
}

export async function bankFile(session: Session, runId: number, format: BankFileFormat) {
  assertServerSession(session);
  const st = bankSettings(session);
  const db = await getDb();
  const { run, rows } = await bankRows(db, session.business!.id, runId, st);
  const res = buildBankFile(format, rows, st, { runNo: run.runNo, periodFrom: run.periodFrom, periodTo: run.periodTo, now: new Date(), currency: session.business!.currencyCode ?? "", label: monthLabel(run.periodFrom, run.periodTo) });
  if (!("error" in res)) await logEvent(db as never, { businessId: session.business!.id, userId: session.user.id, entity: "payroll_run", entityId: runId, action: "bank_file", changes: { format, people: res.included, total: res.total } });
  return res;
}

/** Paper types to pick from (labour card, Iqama). */
export async function paperTypes(session: Session) {
  const db = await getDb();
  return db.select({ id: s.hrDocumentTypes.id, name: s.hrDocumentTypes.name }).from(s.hrDocumentTypes)
    .where(and(eq(s.hrDocumentTypes.businessId, session.business!.id), isNull(s.hrDocumentTypes.deletedAt))).orderBy(asc(s.hrDocumentTypes.sortOrder), asc(s.hrDocumentTypes.name));
}
