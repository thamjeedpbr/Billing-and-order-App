"use client";
import { useEffect, useRef, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { setContactActive } from "@/lib/services/contacts";
import type { LedgerRow } from "@/lib/services/ledger";
import { downloadCsv } from "@/components/contacts/ContactListActions";
import { fmtDate } from "@/lib/format";

/** Indian mobile → wa.me number: strip punctuation, drop a leading 0, assume +91 for a bare 10-digit number. */
export const waNumber = (mobile: string | null | undefined) => (mobile ?? "").replace(/\D/g, "").replace(/^0+/, "").replace(/^(\d{10})$/, "91$1");

/**
 * Payment reminder over WhatsApp (click-to-chat, modules/contacts.md §Sharing): the message carries the balance, the
 * oldest unpaid bill and the statement link. Nothing is sent by the server — the cashier reviews it in WhatsApp.
 */
export function ReminderButton({ name, mobile, due, sym, businessName, oldest, statementUrl, optOut }: { name: string; mobile: string | null; due: number; sym: string; businessName: string; oldest: { docNo: string | null; date: string | Date } | null; statementUrl: string | null; optOut: boolean }) {
  if (due <= 0.005 || !mobile) return null;
  const text = `Dear ${name}, a gentle reminder from ${businessName}: your balance due is ${sym}${due.toFixed(2)}${oldest ? ` (oldest bill ${oldest.docNo ?? ""} of ${fmtDate(oldest.date)})` : ""}.${statementUrl ? ` Statement: ${statementUrl}` : ""} Thank you.`;
  return (
    <Button variant="secondary" title={optOut ? "This contact opted out of WhatsApp messages" : "Open WhatsApp with a reminder message"} disabled={optOut}
      onClick={() => window.open(`https://wa.me/${waNumber(mobile)}?text=${encodeURIComponent(text)}`, "_blank", "noopener")}>
      Send reminder
    </Button>
  );
}

export function ActiveToggle({ id, name, isActive }: { id: number; name: string; isActive: boolean }) {
  const [pending, start] = useTransition(); const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  return (<>
    <Button variant={isActive ? "ghost" : "secondary"} disabled={pending} onClick={async () => {
      if (isActive && !(await ask({ title: "Deactivate contact", message: `Deactivate "${name}"? They will not appear in pickers; their history is kept.`, confirmLabel: "Deactivate" }))) return;
      start(async () => { await setContactActive(id, !isActive); toast(isActive ? "Contact deactivated" : "Contact activated"); router.refresh(); });
    }}>{isActive ? "Deactivate" : "Activate"}</Button>
    {confirmDialog}
  </>);
}

/** Statement → CSV (opens in Excel) and print (the page's print stylesheet hides the app chrome). */
export function StatementExport({ rows, opening, closing, name, kind }: { rows: LedgerRow[]; opening: string; closing: string; name: string; kind: "customer" | "supplier" }) {
  const LABEL: Record<string, string> = { sale: "Invoice", sale_return: "Credit note", purchase: "Bill", purchase_return: "Debit note", payment: "Payment", refund: "Refund" };
  return (
    <div className="flex gap-1.5 print:hidden">
      <Button variant="ghost" onClick={() => downloadCsv(`statement-${name.replace(/\W+/g, "-")}-${new Date().toISOString().slice(0, 10)}.csv`,
        ["Date", "Type", "Reference", "Details", kind === "customer" ? "Billed" : "Bill", kind === "customer" ? "Received" : "Paid", "Balance"],
        [["", "Opening balance", "", "", "", "", opening], ...rows.map((r) => [fmtDate(r.at), LABEL[r.kind] ?? r.kind, r.ref, r.method ?? r.note, r.debit, r.credit, r.balance]), ["", "Closing balance", "", "", "", "", closing]])}>Export CSV</Button>
      <Button variant="ghost" onClick={() => window.print()}>Print</Button>
    </div>
  );
}

/** `?pay=1` from the list's "Receive payment" action opens the payment sheet straight away. */
export function AutoOpen({ when, selector }: { when: boolean; selector: string }) {
  const done = useRef(false);
  useEffect(() => { if (when && !done.current) { done.current = true; (document.querySelector(selector) as HTMLButtonElement | null)?.click(); } }, [when, selector]);
  return null;
}
