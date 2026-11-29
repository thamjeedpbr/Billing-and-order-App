import Decimal from "decimal.js";
import type { BankFileFormat, HrBankSettings } from "@/lib/db/schema/hrm";

/**
 * docs/32 H4 — salary files for the bank, from an approved payroll run. Pure (no database) so every format is
 * unit-tested (tests/bank-files.test.ts). Nothing is sent anywhere: the file is downloaded and uploaded to the bank.
 *
 *   ae_sif   UAE WPS Salary Information File. One EDR line per person (MOL personal number, their bank's routing
 *            code, IBAN, pay start / end, days, fixed and variable pay, leave days) and one SCR line (employer MOL
 *            number, the employer's bank routing code, file date / time, salary month MMYYYY, count, total, AED).
 *            File name = employer id + YYMMDDHHMMSS + .SIF. Written from general knowledge of the layout — check the
 *            first file with the bank.
 *   sa_csv   Saudi bank payroll upload (the Mudad / WPS columns): name, Iqama or national ID, IBAN, basic, housing,
 *            other earnings, deductions, net.
 *   in_neft  India bulk NEFT: beneficiary name, account number, IFSC, amount, narration.
 *   csv      Everything, for any other bank.
 *
 * People missing what the format needs are listed and left out — never guessed.
 */

export const BANK_FILE_LABELS: Record<BankFileFormat, string> = { ae_sif: "UAE WPS (SIF)", sa_csv: "Saudi bank payroll (CSV)", in_neft: "India bulk NEFT (CSV)", csv: "Plain CSV" };
export const bankFormatFor = (countryCode: string): BankFileFormat => (countryCode === "AE" ? "ae_sif" : countryCode === "SA" ? "sa_csv" : countryCode === "IN" ? "in_neft" : "csv");

export type BankRow = {
  userId: number; name: string; code: string | null;
  bankName: string | null; accountNo: string | null; iban: string | null; ifsc: string | null; routing: string | null;
  /** labour card / MOL personal number, Iqama / national ID — from the papers picked in the settings */
  labourNo: string | null; idNo: string | null;
  periodFrom: string; periodTo: string; days: number; leaveDays: number;
  basic: string; housing: string; otherEarnings: string; variable: string; deductions: string; net: string;
};
export type BankFile = { filename: string; type: string; body: string; included: number; total: string; missing: Array<{ userId: number; name: string; why: string }> };

const clean = (v: string | null | undefined) => (v ?? "").replace(/\s+/g, "").toUpperCase();
const money = (v: Decimal.Value) => new Decimal(v || 0).toFixed(2);
const cell = (v: string | number | null | undefined) => {
  const t = v == null ? "" : String(v);
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const csv = (rows: Array<Array<string | number | null>>) => rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
const pad = (n: number) => String(n).padStart(2, "0");

/** What a row is missing for a format (empty = fine). */
export function missingFor(format: BankFileFormat, r: BankRow, s: HrBankSettings): string | null {
  const iban = clean(r.iban), acct = clean(r.accountNo);
  if (new Decimal(r.net).lte(0)) return "nothing to pay";
  switch (format) {
    case "ae_sif":
      if (!/^\d{14}$/.test(clean(r.labourNo))) return s.labourPaperTypeId ? "no 14-digit labour card (MOL) number on their papers" : "pick the paper that holds the labour card number";
      if (!/^\d{9}$/.test(clean(r.routing))) return "no 9-digit bank routing code on their HR profile";
      if (!/^AE\d{21}$/.test(iban)) return "no UAE IBAN (AE + 21 digits)";
      return null;
    case "sa_csv":
      if (!/^SA\d{2}[0-9A-Z]{20}$/.test(iban)) return "no Saudi IBAN (SA + 22 characters)";
      if (!clean(r.idNo)) return s.idPaperTypeId ? "no Iqama / ID number on their papers" : "pick the paper that holds the Iqama / ID number";
      return null;
    case "in_neft":
      if (!acct) return "no bank account number";
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(clean(r.ifsc))) return "no IFSC (11 characters, e.g. HDFC0001234)";
      return null;
    default:
      return iban || acct ? null : "no IBAN or account number";
  }
}

export function buildBankFile(format: BankFileFormat, rows: BankRow[], s: HrBankSettings, o: { runNo: string; periodFrom: string; periodTo: string; now: Date; currency: string; label: string }): BankFile | { error: string } {
  const missing: BankFile["missing"] = [];
  const ok: BankRow[] = [];
  for (const r of rows) { const why = missingFor(format, r, s); if (why) missing.push({ userId: r.userId, name: r.name, why }); else ok.push(r); }
  const total = ok.reduce((a, r) => a.plus(r.net), new Decimal(0));
  const n = o.now;
  const ymd = `${n.getUTCFullYear()}-${pad(n.getUTCMonth() + 1)}-${pad(n.getUTCDate())}`;
  const stamp = `${String(n.getUTCFullYear()).slice(2)}${pad(n.getUTCMonth() + 1)}${pad(n.getUTCDate())}${pad(n.getUTCHours())}${pad(n.getUTCMinutes())}${pad(n.getUTCSeconds())}`;
  const base = { included: ok.length, total: total.toFixed(2), missing };
  if (!ok.length) return { error: missing.length ? "No one in this run has the details this format needs — see the list" : "No one to pay in this run" };

  if (format === "ae_sif") {
    const emp = clean(s.employerId), bank = clean(s.routingCode);
    if (!/^\d{13}$/.test(emp)) return { error: "Enter the employer's 13-digit MOL establishment number" };
    if (!/^\d{9}$/.test(bank)) return { error: "Enter your bank's 9-digit routing code" };
    const lines = ok.map((r) => {
      const variable = Decimal.min(new Decimal(r.variable), new Decimal(r.net));
      const fixed = new Decimal(r.net).minus(variable);
      return ["EDR", clean(r.labourNo), clean(r.routing), clean(r.iban), r.periodFrom, r.periodTo, r.days, money(fixed), money(variable), r.leaveDays].join(",");
    });
    const month = `${o.periodTo.slice(5, 7)}${o.periodTo.slice(0, 4)}`;
    lines.push(["SCR", emp, bank, ymd, `${pad(n.getUTCHours())}${pad(n.getUTCMinutes())}`, month, ok.length, total.toFixed(2), "AED", o.runNo].join(","));
    return { ...base, filename: `${emp}${stamp}.SIF`, type: "text/plain", body: lines.join("\r\n") + "\r\n" };
  }
  if (format === "sa_csv") {
    const body = csv([
      ["Employee name", "Employee code", "Iqama / ID", "IBAN", "Bank", "Basic", "Housing", "Other earnings", "Deductions", "Net salary", "Period"],
      ...ok.map((r) => [r.name, r.code, clean(r.idNo), clean(r.iban), r.bankName, money(r.basic), money(r.housing), money(new Decimal(r.otherEarnings).plus(r.variable)), money(r.deductions), money(r.net), `${r.periodFrom} to ${r.periodTo}`]),
    ]);
    return { ...base, filename: `salaries-${o.runNo}.csv`, type: "text/csv", body };
  }
  if (format === "in_neft") {
    const narration = `Salary ${o.label}`.slice(0, 30);
    const body = csv([
      ["Beneficiary name", "Account number", "IFSC", "Amount", "Narration", "Employee code"],
      ...ok.map((r) => [r.name.slice(0, 35), clean(r.accountNo), clean(r.ifsc), money(r.net), narration, r.code]),
    ]);
    return { ...base, filename: `neft-${o.runNo}.csv`, type: "text/csv", body };
  }
  const body = csv([
    ["Name", "Code", "Bank", "Account number", "IBAN", "IFSC", "Routing code", "Basic", "Allowances", "Overtime & extras", "Deductions", "Net", "Currency", "Period"],
    ...ok.map((r) => [r.name, r.code, r.bankName, clean(r.accountNo), clean(r.iban), clean(r.ifsc), clean(r.routing), money(r.basic), money(new Decimal(r.housing).plus(r.otherEarnings)), money(r.variable), money(r.deductions), money(r.net), o.currency, `${r.periodFrom} to ${r.periodTo}`]),
  ]);
  return { ...base, filename: `salaries-${o.runNo}.csv`, type: "text/csv", body };
}
