"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge, Button } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { InfiniteTable, type Col, type Page } from "@/components/ui/InfiniteTable";
import { MoreMenu } from "@/components/ui/RowMenu";
import { toast } from "@/components/ui/toast";
import { fmtDateTime, money } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { zatcaBillDetailAction, zatcaSendNowAction, zatcaSignMissingAction } from "./actions";

export type BillRowView = {
  sale_id: number; document_id: number; doc_no: string | null; doc_date: string; customer: string | null; shop: string | null; unit: string | null; icv: number | null;
  kind: string | null; doc_type: string; grand_total: string; tax_amount: string; status: string; attempts: number; http: number | null;
  errors: string[] | null; warnings: string[] | null; signed_at: string | null; submitted_at: string | null; has_cleared: boolean;
};
type Detail = Extract<Awaited<ReturnType<typeof zatcaBillDetailAction>>, { ok: true }>["data"];

const WAITING = ["pending", "error"];
export const STATUS_LABEL: Record<string, string> = { reported: "Reported", cleared: "Cleared", warning: "Warning", pending: "Waiting", error: "Waiting", rejected: "Rejected", not_signed: "Not signed" };

function StatusPill({ r }: { r: Pick<BillRowView, "status" | "kind" | "has_cleared" | "attempts"> }) {
  if (r.status === "rejected") return <Badge tone="red">Rejected</Badge>;
  if (r.status === "not_signed") return <Badge tone="red">Not signed</Badge>;
  if (WAITING.includes(r.status)) return <Badge tone="neutral">{r.kind === "standard" ? "Awaiting clearance" : "Waiting"}{r.attempts ? ` · try ${r.attempts}` : ""}</Badge>;
  if (r.status === "warning") return <Badge tone="amber">Accepted · warning</Badge>;
  return <Badge tone="blue">{STATUS_LABEL[r.status] ?? r.status}</Badge>;
}

/** Settings › ZATCA › Bills: every signed bill (or the unsigned ones) with what ZATCA said; a row opens its details. */
export function ZatcaBills({ initial, loadMore, empty, sym }: { sym: string; initial: Page<BillRowView>; loadMore: (page: number) => Promise<{ rows: BillRowView[]; total: number }>; empty: React.ReactNode }) {
  const tz = useTimeZone();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [detail, setDetail] = useState<Detail | null>(null);

  const open = (r: BillRowView) => {
    if (r.status === "not_signed") { router.push(`/sales/${r.sale_id}`); return; }
    start(async () => { const x = await zatcaBillDetailAction({ documentId: r.document_id }); if (x.ok) setDetail(x.data); else toast(x.error.message, "error"); });
  };
  const send = (id: number) => start(async () => {
    const x = await zatcaSendNowAction({ documentId: id });
    if (!x.ok) { toast(x.error.message, "error"); return; }
    const st = x.data.status ?? x.data.skipped;
    toast(st ? `ZATCA: ${STATUS_LABEL[st] ?? st}${x.data.http ? ` (HTTP ${x.data.http})` : ""}` : x.data.error ?? "Sent", st && ["reported", "cleared", "warning"].includes(st) ? "success" : "error");
    setDetail(null); router.refresh();
  });
  const signMissing = () => start(async () => { const x = await zatcaSignMissingAction({}); if (x.ok) toast(`Signed ${x.data.signed} of ${x.data.of}`); else toast(x.error.message, "error"); router.refresh(); });

  const cols: Col<BillRowView>[] = [
    { key: "date", label: "Date", render: (r) => <span className="whitespace-nowrap text-[12.5px]">{fmtDateTime(r.doc_date, tz)}</span> },
    { key: "bill", label: "Bill", render: (r) => <button type="button" onClick={() => open(r)} className="whitespace-nowrap font-medium text-brand hover:underline">{r.doc_no ?? r.document_id}</button> },
    { key: "customer", label: "Customer", render: (r) => r.customer ?? <span className="text-ink-soft">Walk-in</span> },
    { key: "where", label: "Shop · device · counter", render: (r) => <span className="text-[12px]">{[r.shop, r.unit, r.icv != null ? `#${r.icv}` : null].filter(Boolean).join(" · ") || "—"}</span> },
    { key: "kind", label: "Kind", render: (r) => <span className="text-[12px]">{r.kind ? (r.kind === "standard" ? "B2B" : "B2C") : ""} {r.doc_type === "credit" ? "credit note" : "invoice"}</span> },
    { key: "amount", label: "Amount", align: "right", render: (r) => <span className="tabular-nums">{money(r.grand_total, sym)}</span> },
    { key: "vat", label: "VAT", align: "right", render: (r) => <span className="tabular-nums">{money(r.tax_amount, sym)}</span> },
    { key: "status", label: "Status", render: (r) => <StatusPill r={r} /> },
    { key: "says", label: "ZATCA says", render: (r) => <span className="line-clamp-2 max-w-[340px] text-[12px]">{[...(r.errors ?? []), ...(r.warnings ?? [])].join(" · ") || "—"}</span> },
    { key: "act", label: "", render: (r) => r.status === "not_signed" ? null : (
      <MoreMenu items={[
        ...(WAITING.includes(r.status) ? [{ label: "Send now", icon: "upload", onClick: () => send(r.document_id) }] : []),
        { label: "Details", icon: "eye", onClick: () => open(r) },
        { label: "Open the bill", icon: "invoice", href: `/sales/${r.sale_id}` },
        { label: "XML sent to ZATCA", icon: "download", href: `/api/zatca/${r.document_id}?v=own` },
        ...(r.has_cleared ? [{ label: "Cleared XML (ZATCA's)", icon: "download", href: `/api/zatca/${r.document_id}` }] : []),
      ]} />
    ) },
  ];

  return (
    <>
      {initial.rows.some((r) => r.status === "not_signed") && <div className="mb-2"><Button variant="secondary" onClick={signMissing} disabled={pending}>Sign these bills now</Button></div>}
      <InfiniteTable columns={cols} initial={initial} loadMore={loadMore} rowKey={(r) => r.document_id} empty={empty}
        rowClassName={(r) => (r.status === "rejected" ? "bg-stop-soft" : undefined)} />
      {detail && (
        <Modal title={`${detail.docNo ?? detail.documentId} · ${detail.kind === "standard" ? "B2B" : "B2C"} ${detail.docType === "credit" ? "credit note" : "invoice"}`} onClose={() => setDetail(null)} width="w-[620px]">
          <div className="flex flex-col gap-3 p-4 text-[13px]">
            <div className="flex flex-wrap items-center gap-2"><StatusPill r={{ status: detail.status, kind: detail.kind, has_cleared: detail.hasCleared, attempts: detail.attempts }} />
              {detail.status === "rejected" && <b className="text-stop">Not a valid tax invoice</b>}
              {detail.kind === "standard" && !detail.hasCleared && detail.status !== "rejected" && <span className="text-ink-soft">Don&apos;t hand it to the buyer until ZATCA clears it.</span>}</div>
            <dl className="grid grid-cols-[130px_1fr] gap-x-3 gap-y-1 text-[12.5px]">
              <dt className="text-ink-soft">Device</dt><dd>{detail.unit} · counter #{detail.icv}{detail.env !== "production" ? ` · ${detail.env} (test)` : ""}</dd>
              <dt className="text-ink-soft">Signed</dt><dd>{fmtDateTime(detail.createdAt, tz)}</dd>
              <dt className="text-ink-soft">Sent</dt><dd>{detail.submittedAt ? `${fmtDateTime(detail.submittedAt, tz)} · ${detail.attempts} tr${detail.attempts === 1 ? "y" : "ies"}${detail.http ? ` · HTTP ${detail.http}` : ""}` : "not yet"}</dd>
              <dt className="text-ink-soft">UUID</dt><dd className="break-all font-mono text-[11.5px]">{detail.uuid}</dd>
              <dt className="text-ink-soft">Invoice hash</dt><dd className="break-all font-mono text-[11.5px]">{detail.hash}</dd>
              <dt className="text-ink-soft">Previous hash</dt><dd className="break-all font-mono text-[11.5px]">{detail.pih}</dd>
            </dl>
            {detail.messages.length === 0 && <div className="text-ink-soft">ZATCA had nothing to add.</div>}
            {detail.messages.map((m, i) => (
              <div key={i} className={`rounded border-l-[3px] px-2.5 py-1.5 ${m.level === "error" ? "border-stop bg-stop-soft" : "border-brand bg-brand-soft"}`}>
                <b>{m.code}</b> <span className="text-ink-soft">({m.level})</span><div className="text-[12.5px]">{m.message}</div>
                {m.hint && <div className="mt-1 text-[12.5px]"><b>What to do:</b> {m.hint}</div>}
              </div>
            ))}
            {detail.status === "rejected" && <div className="rounded bg-zebra px-2.5 py-1.5 text-[12.5px]">A rejected invoice was never valid, so no credit note is needed: fix the cause and bill again. It stays in this device&apos;s chain, as ZATCA expects.</div>}
            <div className="flex flex-wrap gap-2">
              {WAITING.includes(detail.status) && <Button onClick={() => send(detail.documentId)} disabled={pending}>Send now</Button>}
              <Link href={detail.saleHref} className="inline-flex h-[38px] items-center rounded-lg border border-line px-3 text-[13.5px]">Open the bill</Link>
              <a href={`/api/zatca/${detail.documentId}?v=own`} className="inline-flex h-[38px] items-center rounded-lg border border-line px-3 text-[13.5px]">XML sent</a>
              {detail.hasCleared && <a href={`/api/zatca/${detail.documentId}`} className="inline-flex h-[38px] items-center rounded-lg border border-line px-3 text-[13.5px]">Cleared XML</a>}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
