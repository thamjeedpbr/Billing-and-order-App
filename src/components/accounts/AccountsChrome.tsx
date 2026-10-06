import Link from "next/link";
import type { ReactNode } from "react";
import { Button, Segmented } from "@/components/ui";
import { fmt } from "@/components/documents/money";

/** Tabs across the accounts screens + a GET date filter (dates live in the URL). */
export function AccountsTabs({ current }: { current: "chart" | "pl" | "bs" }) {
  const href: Record<string, string> = { chart: "/accounts", pl: "/accounts/profit-loss", bs: "/accounts/balance-sheet" };
  return <Segmented value={current} href={(v) => href[v]!} options={[{ value: "chart", label: "Chart of accounts / Trial balance" }, { value: "pl", label: "Profit & Loss" }, { value: "bs", label: "Balance Sheet" }]} />;
}

export function DateFilter({ from, to, asOf, extra }: { from?: string | null; to?: string | null; asOf?: string | null; extra?: ReactNode }) {
  return (
    <form className="mb-3 flex flex-wrap items-end gap-2 print:hidden">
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
  );
}

/** Amount as Dr / Cr (Tally style): positive = debit. */
export function DrCr({ v, sym }: { v: string; sym: string }) {
  const n = Number(v);
  if (Math.abs(n) < 0.005) return <span className="text-ink-soft">—</span>;
  return <span className="tabular-nums">{fmt(Math.abs(n), sym)} <span className="text-[10.5px] font-semibold text-ink-soft">{n > 0 ? "Dr" : "Cr"}</span></span>;
}

export const ledgerHref = (key: string, from?: string | null, to?: string | null) =>
  `/accounts/ledger?key=${encodeURIComponent(key)}${from ? `&from=${from}` : ""}${to ? `&to=${to}` : ""}`;

export function LedgerLink({ k, name, from, to }: { k: string; name: string; from?: string | null; to?: string | null }) {
  return <Link href={ledgerHref(k, from, to)} className="text-brand hover:underline">{name}</Link>;
}
