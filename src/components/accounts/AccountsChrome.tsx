import Link from "next/link";
import type { ReactNode } from "react";
import { Button, Segmented } from "@/components/ui";
import { FilterSheet, type SheetItem } from "@/components/ui/phone";
import { fmtDate } from "@/lib/format";
import { fmt } from "@/components/documents/money";

/** Tabs across the accounts screens + a GET date filter (dates live in the URL). */
export function AccountsTabs({ current, show }: { current: "chart" | "pl" | "bs" | "fa"; /** the tabs this user may open (account.view / report.profit_loss / report.balance_sheet) */ show: { chart: boolean; pl: boolean; bs: boolean } }) {
  const href: Record<string, string> = { chart: "/accounts", pl: "/accounts/profit-loss", bs: "/accounts/balance-sheet", fa: "/accounts/fixed-assets" };
  const options = ([{ value: "chart", label: "Chart of accounts" }, { value: "pl", label: "Profit & Loss" }, { value: "bs", label: "Balance Sheet" }, { value: "fa", label: "Fixed assets" }] as const).filter((o) => o.value === current || (o.value === "fa" ? show.chart : show[o.value]));
  return options.length > 1 ? <Segmented value={current} href={(v) => href[v]!} options={[...options]} /> : null;
}

export function DateFilter({ from, to, asOf, extra }: { from?: string | null; to?: string | null; asOf?: string | null; extra?: ReactNode }) {
  const day = (name: string, v: string | null | undefined, label: string): SheetItem => ({ k: "field", label, node: <input type="date" name={name} defaultValue={v ?? ""} className="border border-line bg-white px-3" aria-label={label} /> });
  const items = asOf !== undefined ? [day("asOf", asOf, "As of")] : [day("from", from, "From"), day("to", to, "To")];
  const now = asOf !== undefined ? (asOf ? `As of ${fmtDate(asOf)}` : "Choose the date") : from || to ? [from ? fmtDate(from) : "Start", to ? fmtDate(to) : "today"].join(" – ") : "All dates";
  return (<>
    <div className="mb-3 flex flex-col gap-1.5 print:hidden sm:hidden"><FilterSheet items={items} bar={now} />{extra}</div>
    <form className="mb-3 flex flex-wrap items-end gap-2 print:hidden max-sm:hidden">
      {asOf !== undefined ? (
        <label className="text-[12px] text-ink-soft">As of<input type="date" name="asOf" defaultValue={asOf ?? ""} className="ml-1.5 h-[30px] rounded-md border border-line bg-white px-2 text-[13px]" /></label>
      ) : (
        <>
          <label className="text-[12px] text-ink-soft">From<input type="date" name="from" defaultValue={from ?? ""} className="ml-1.5 h-[30px] rounded-md border border-line bg-white px-2 text-[13px]" /></label>
          <label className="text-[12px] text-ink-soft">To<input type="date" name="to" defaultValue={to ?? ""} className="ml-1.5 h-[30px] rounded-md border border-line bg-white px-2 text-[13px]" /></label>
        </>
      )}
      <Button type="submit" variant="secondary">Show</Button>
      {extra}
    </form>
  </>);
}

/** Amount as Dr / Cr (Tally style): positive = debit. */
export function DrCr({ v, sym }: { v: string; sym: string }) {
  const n = Number(v);
  if (Math.abs(n) < 0.005) return <span className="text-ink-soft">—</span>;
  return <span className="tabular-nums">{fmt(Math.abs(n), sym)} <span className="text-[10.5px] font-semibold text-ink-soft">{n > 0 ? "Dr" : "Cr"}</span></span>;
}

export const ledgerHref = (key: string, from?: string | null, to?: string | null) =>
  `/accounts/ledger?key=${encodeURIComponent(key)}${from ? `&from=${from}` : ""}${to ? `&to=${to}` : ""}`;

/** `href` overrides the ledger statement (a roll-up line opens the contact list). */
export function LedgerLink({ k, name, from, to, href }: { k: string; name: string; from?: string | null; to?: string | null; href?: string }) {
  return <Link href={href ?? ledgerHref(k, from, to)} className="text-brand hover:underline">{name}</Link>;
}

/** Pay / Receive straight from a ledger: opens the Money window with that ledger in row 1 (parties, cash / bank, expense heads, staff, chart ledgers). */
export function PayReceive({ k, compact }: { k: string; compact?: boolean }) {
  const kind = k.split(":")[0];
  if (!["contact", "account", "expense", "staff", "ledger"].includes(kind ?? "")) return null;
  const base = compact ? "rounded px-1.5 py-0.5 text-[11px] font-semibold" : "inline-flex h-[30px] items-center rounded-md border px-3 text-[13px] font-semibold";
  return (
    <span className="inline-flex gap-1 print:hidden">
      <Link href={`/money?tab=pay&party=${encodeURIComponent(k)}`} className={`${base} border-red-200 bg-red-50 text-red-700 hover:bg-red-100`}>↑ Pay</Link>
      {kind !== "expense" && <Link href={`/money?tab=receive&party=${encodeURIComponent(k)}`} className={`${base} border-[#c9d9f8] bg-brand-soft text-accent hover:bg-brand-soft`}>↓ Receive</Link>}
    </span>
  );
}
