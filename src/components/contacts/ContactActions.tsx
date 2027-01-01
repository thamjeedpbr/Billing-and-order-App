"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useMessages } from "@/components/messages/MessageTemplates";
import { Button } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { setContactActive } from "@/lib/services/contacts";
import { statementForPdf, type LedgerRow } from "@/lib/services/ledger";
import { downloadCsv } from "@/components/contacts/ContactListActions";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { printPage } from "@/lib/desktop";
import { WhatsAppSendModal } from "@/components/phone/WhatsAppSend";
import { saveBlob } from "@/lib/download";


/**
 * Payment reminder over WhatsApp (click-to-chat, modules/contacts.md §Sharing): the message carries the balance, the
 * oldest unpaid bill and the statement link. Nothing is sent by the server — the cashier reviews it in WhatsApp.
 */
export function ReminderButton({ name, mobile, alternate, due, sym, businessName, oldest, statementUrl, optOut }: { name: string; mobile: string | null; alternate?: string | null; due: number; sym: string; businessName: string; oldest: { docNo: string | null; date: string | Date } | null; statementUrl: string | null; optOut: boolean }) {
  const tz = useTimeZone(), { fill } = useMessages();
  const [open, setOpen] = useState(false);
  if (due <= 0.005) return null;
  const text = fill("contact.reminder", { customer: name, shop: businessName, due: `${sym}${due.toFixed(2)}`, oldest_line: oldest ? ` (oldest bill ${oldest.docNo ?? ""} of ${fmtDate(oldest.date, tz)})` : "", statement_line: statementUrl ? ` Statement: ${statementUrl}` : "" });
  return (<>
    <Button variant="secondary" title={optOut ? "This contact opted out of WhatsApp messages" : "Check the number and message, then open WhatsApp"} disabled={optOut} onClick={() => setOpen(true)}>
      Send reminder
    </Button>
    {open && <WhatsAppSendModal title={`Payment reminder — ${name}`} to={[{ label: "Mobile", value: mobile }, { label: "Alternate", value: alternate }]} message={text} optOut={optOut} onClose={() => setOpen(false)} />}
  </>);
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

/**
 * Statement → PDF, CSV (opens in Excel) and print. The PDF is read again on the server for the period on screen
 * (bill wise or item wise) and runs oldest entry first: opening balance on top, closing balance at the bottom.
 */
/** `loadRows`: the screen shows only some entries (statement modal pages) — the CSV fetches the whole period first. */
export function StatementExport({ contactId, from, to, items, rows, opening, closing, name, kind, loadRows }: { contactId: number; from: string | null; to: string | null; items: boolean; rows: LedgerRow[]; opening: string; closing: string; name: string; kind: "customer" | "supplier"; loadRows?: () => Promise<LedgerRow[]> }) {
  const tz = useTimeZone();
  const LABEL: Record<string, string> = { sale: "Invoice", sale_return: "Credit note", purchase: "Bill", purchase_return: "Debit note", payment: "Payment", refund: "Refund", investment: "Investment", journal: "Journal" };
  const [making, setMaking] = useState(false);
  const file = `statement-${name.replace(/\W+/g, "-")}-${from ?? "start"}-to-${to ?? new Date().toISOString().slice(0, 10)}`;
  const pdf = async () => {
    setMaking(true);
    try {
      const r = await statementForPdf({ contactId, side: kind, from, to, items });
      if (!r.ok) { toast(r.error.message, "error"); return; }
      const { statementPdf } = await import("@/lib/pdf/statement-pdf");
      saveBlob(await statementPdf(r.data), `${file}.pdf`);
      toast("Statement PDF downloaded");
    } catch { toast("Could not create the PDF", "error"); } finally { setMaking(false); }
  };
  return (
    <div className="ml-auto flex gap-1.5 print:hidden max-sm:w-full max-sm:[&>*]:flex-1 max-sm:[&>*]:!px-2">
      <Button variant="primary" disabled={making} onClick={() => void pdf()} title="The period shown, first entry on top">{making ? "Preparing…" : <>⬇ <span className="max-sm:hidden">Download </span>PDF</>}</Button>
      <Button variant="ghost" onClick={async () => { const all = loadRows ? await loadRows().catch(() => null) : rows; if (!all) { toast("Could not export", "error"); return; } downloadCsv(`${file}.csv`,
        ["Date", "Type", "Reference", "Details", "Qty", "Rate", kind === "customer" ? "Billed" : "Bill", kind === "customer" ? "Received" : "Paid", "Balance"],
        [["", "Opening balance", "", "", "", "", "", "", opening],
          ...all.flatMap((r) => [[fmtDate(r.at, tz), LABEL[r.kind] ?? r.kind, r.ref, r.method ?? r.note, "", "", r.debit, r.credit, r.balance],
            ...(r.lines ?? []).map((l) => ["", "Item", r.ref, l.name, `${Number(l.qty)}${l.unit ? ` ${l.unit}` : ""}`, l.rate, l.amount, "", ""])]),
          ["", "Closing balance", "", "", "", "", "", "", closing]]); }}><span className="max-sm:hidden">Export </span>CSV</Button>
      <Button variant="ghost" onClick={() => printPage()}>Print</Button>
    </div>
  );
}

/** `?pay=1` from the list's "Receive payment" action opens the payment sheet straight away. */
export function AutoOpen({ when, selector }: { when: boolean; selector: string }) {
  const done = useRef(false);
  useEffect(() => { if (when && !done.current) { done.current = true; (document.querySelector(selector) as HTMLButtonElement | null)?.click(); } }, [when, selector]);
  return null;
}
