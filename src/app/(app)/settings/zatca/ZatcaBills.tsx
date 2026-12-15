"use client";
import { pcLabel, zatcaDocLabel, zatcaPdfReady } from "@/lib/zatca/labels";
import { useEinvoicePdf } from "@/components/sales/EinvoicePdf";
import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button } from "@/components/ui";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { MoreMenu } from "@/components/ui/RowMenu";
import { toast } from "@/components/ui/toast";
import { fmtDateTime, money } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { DUE_SOON_HOURS, hoursLeft, leftWords } from "@/lib/zatca/deadline";
import { zatcaResignAction, zatcaSendNowAction, zatcaSignMissingAction } from "./actions";

export type BillRowView = {
  sale_id: number; bill_href: string; document_id: number; doc_no: string | null; doc_date: string; customer: string | null; shop: string | null; unit: string | null; icv: number | null; node: string | null; node_name: string | null;
  kind: string | null; doc_type: string; grand_total: string; tax_amount: string; status: string; attempts: number; http: number | null;
  errors: string[] | null; warnings: string[] | null; signed_at: string | null; submitted_at: string | null; has_cleared: boolean;
};

const WAITING = ["pending", "error"];
export const STATUS_LABEL: Record<string, string> = { reported: "Reported", cleared: "Cleared", warning: "Warning", pending: "Waiting", error: "Waiting", rejected: "Rejected", not_signed: "Not signed" };

export function StatusPill({ r }: { r: Pick<BillRowView, "status" | "kind" | "has_cleared" | "attempts"> & { signed_at?: string | null } }) {
  if (r.status === "rejected") return <Badge tone="red">Rejected</Badge>;
  if (r.status === "not_signed") return <Badge tone="red">Not signed</Badge>;
  if (WAITING.includes(r.status)) {
    // docs/36 M2: a B2C bill must reach ZATCA within 24 h of the sale
    const h = hoursLeft({ kind: r.kind, status: r.status, signed_at: r.signed_at ?? null });
    return <Badge tone={h != null && h < DUE_SOON_HOURS ? "red" : "neutral"}>{r.kind === "standard" ? "Awaiting clearance" : "Waiting"}{h != null ? ` · ${leftWords(h)}` : ""}{r.attempts ? ` · try ${r.attempts}` : ""}</Badge>;
  }
  if (r.status === "warning") return <Badge tone="amber">Accepted · warning</Badge>;
  return <Badge tone="blue">{STATUS_LABEL[r.status] ?? r.status}</Badge>;
}

/**
 * Settings › ZATCA › Bills: every signed bill (or the unsigned ones) with what ZATCA said. A bill opens in the side
 * panel: `detailHref` is the list's URL with `__ID__` where the bill goes (`?bill=`).
 */
export function ZatcaBills({ initial, loadMore, empty, sym, detailHref }: { sym: string; detailHref: string; initial: Page<BillRowView>; loadMore: (page: number) => Promise<{ rows: BillRowView[]; total: number }>; empty: React.ReactNode }) {
  const tz = useTimeZone();
  const router = useRouter();
  const [pending, start] = useTransition();
  const href = (r: BillRowView) => (r.status === "not_signed" ? r.bill_href : detailHref.replace("__ID__", String(r.document_id)));
  const send = useSend(() => router.refresh());
  const pdf = useEinvoicePdf();
  const resign = useResign(() => router.refresh());
  const signMissing = () => start(async () => { const x = await zatcaSignMissingAction({}); if (x.ok) toast(`Signed ${x.data.signed} of ${x.data.of}`); else toast(x.error.message, "error"); router.refresh(); });

  const cols: Col<BillRowView>[] = [
    { key: "date", label: "Date", mobile: "sub", render: (r) => <span className="whitespace-nowrap text-[12.5px]">{fmtDateTime(r.doc_date, tz)}</span> },
    { key: "bill", label: "Bill", mobile: "title", render: (r) => <Link href={href(r)} scroll={false} className="whitespace-nowrap font-medium text-brand hover:underline">{r.doc_no ?? r.document_id}</Link> },
    { key: "customer", label: "Customer", mobile: "sub", render: (r) => r.customer ?? <span className="text-ink-soft">Walk-in</span> },
    { key: "where", label: "Shop · device · counter", render: (r) => <span className="text-[12px]">{[r.shop, r.unit, r.icv != null ? `#${r.icv}` : null].filter(Boolean).join(" · ") || "—"}{r.node && <span className="block font-semibold text-brand">{pcLabel(r.node, r.node_name)}</span>}</span> },
    { key: "kind", label: "Kind", render: (r) => <span className="text-[12px]">{r.kind ? (r.kind === "standard" ? "B2B" : "B2C") : ""} {zatcaDocLabel(r.doc_type)}</span> },
    { key: "amount", label: "Amount", mobile: "value", align: "right", render: (r) => <span className="tabular-nums">{money(r.grand_total, sym)}</span> },
    { key: "vat", label: "VAT", align: "right", render: (r) => <span className="tabular-nums">{money(r.tax_amount, sym)}</span> },
    { key: "status", label: "Status", mobile: "badge", render: (r) => <StatusPill r={r} /> },
    { key: "says", label: "ZATCA says", render: (r) => <span className="line-clamp-2 max-w-[340px] text-[12px]">{[...(r.errors ?? []), ...(r.warnings ?? [])].join(" · ") || "—"}</span> },
    { key: "act", label: "", mobile: "actions", render: (r) => r.status === "not_signed" ? null : (
      <MoreMenu items={[
        ...(WAITING.includes(r.status) ? [{ label: "Send now", icon: "upload", onClick: () => send.run(r.document_id) }] : []),
        ...(r.status === "rejected" && !r.node ? [{ label: "Fix and sign again", icon: "upload", onClick: () => resign.run(r.document_id) }] : []),
        { label: "Details", icon: "eye", href: href(r) },
        { label: "Open the bill", icon: "invoice", href: r.bill_href },
        ...(zatcaPdfReady(r) ? [{ label: "E-invoice PDF (XML inside)", icon: "download", onClick: () => void pdf.download(r.document_id) }] : []),
        { label: "XML sent to ZATCA", icon: "download", href: `/api/zatca/${r.document_id}?v=own` },
        ...(r.has_cleared ? [{ label: "Cleared XML (ZATCA's)", icon: "download", href: `/api/zatca/${r.document_id}` }] : []),
      ]} />
    ) },
  ];

  return (
    <>
      {initial.rows.some((r) => r.status === "not_signed") && <div className="mb-2"><Button variant="secondary" onClick={signMissing} disabled={pending || send.pending}>Sign these bills now</Button></div>}
      <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.document_id} empty={empty}
        rowClassName={(r) => (r.status === "rejected" ? "bg-stop-soft" : undefined)} />
    </>
  );
}

/** Send one waiting bill now and say what ZATCA answered. */
function useSend(after: () => void) {
  const [pending, start] = useTransition();
  const run = (id: number) => start(async () => {
    const x = await zatcaSendNowAction({ documentId: id });
    if (!x.ok) { toast(x.error.message, "error"); return; }
    const st = x.data.status ?? x.data.skipped;
    toast(st ? `ZATCA: ${STATUS_LABEL[st] ?? st}${x.data.http ? ` (HTTP ${x.data.http})` : ""}` : x.data.error ?? "Sent", st && ["reported", "cleared", "warning"].includes(st) ? "success" : "error");
    after();
  });
  return { run, pending };
}

/** The side panel's Send now. */
export function SendNowButton({ documentId }: { documentId: number }) {
  const router = useRouter();
  const send = useSend(() => router.refresh());
  return <Button onClick={() => send.run(documentId)} disabled={send.pending}>{send.pending ? "Sending…" : "Send now"}</Button>;
}

/**
 * "Fix and sign again" (docs/36 C1): checks the details first (the message says what is still missing), then signs the
 * bill as a new entry in its device's chain and sends it.
 */
function useResign(after: () => void) {
  const [pending, start] = useTransition();
  const run = (id: number) => start(async () => {
    const x = await zatcaResignAction({ documentId: id });
    if (!x.ok) { toast(x.error.message, "error"); return; }
    const st = x.data.status;
    toast(st ? `Signed again — ZATCA: ${STATUS_LABEL[st] ?? st}${x.data.http ? ` (HTTP ${x.data.http})` : ""}` : "Signed again", st && ["reported", "cleared", "warning"].includes(st) ? "success" : "error");
    after();
  });
  return { run, pending };
}

/** The side panel's "Fix and sign again". */
export function ResignButton({ documentId }: { documentId: number }) {
  const router = useRouter();
  const r = useResign(() => router.refresh());
  return <Button onClick={() => r.run(documentId)} disabled={r.pending}>{r.pending ? "Signing…" : "Fix and sign again"}</Button>;
}
