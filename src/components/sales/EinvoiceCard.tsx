"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import type { EinvoiceMeta } from "@/lib/services/einvoice";
import { cancelEwbAction, cancelIrnAction, einvoiceFileAction, ewbFileAction, saveEwbAction, saveIrnAction, saveTransportAction } from "@/app/(app)/sales/[id]/einvoice-actions";

export type EinvRow = { id: number; docNo: string | null; kind: "invoice" | "credit"; meta: EinvoiceMeta | null };

const download = (filename: string, json: string) => {
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const a = document.createElement("a"); a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
};
type R = { ok: true; data?: unknown } | { ok: false; error: { message: string; fieldErrors?: Record<string, string[]> } };

/**
 * Sale page › GST e-invoice (India): download the bill's JSON for the IRP portal, bring the IRN back; the e-way bill's
 * transport, its file and number. Shown only for a business in India with e-invoicing or e-way bills on.
 */
export function EinvoiceCard({ rows, einvoice, ewb, defaults, inLimit }: {
  rows: EinvRow[]; einvoice: boolean; ewb: boolean; inLimit: boolean;
  defaults: { mode: "1" | "2" | "3" | "4"; transporterId: string; transporterName: string };
}) {
  const router = useRouter();
  const tz = useTimeZone();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState<null | { kind: "irn" | "cancel" | "transport" | "ewb"; row: EinvRow }>(null);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const run = (p: () => Promise<R>, done: string | null, after?: (d: unknown) => void) => start(async () => {
    const r = await p();
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); toast(r.error.message, "error"); return; }
    setErrors({}); if (done) toast(done); after?.(r.data); if (done) { setOpen(null); router.refresh(); }
  });
  const inv = rows[0]!;

  return (
    <Card>
      <h2>GST e-invoice</h2>
      <ul className="divide-y divide-line-soft text-[12.5px]">
        {einvoice && rows.map((r) => {
          const m = r.meta;
          return (
            <li key={r.id} className="flex flex-col gap-1 py-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold">{r.docNo}</span>
                <span className="text-ink-soft">{r.kind === "invoice" ? "Invoice" : "Credit note"}</span>
                {m?.status === "generated" ? <Badge tone="green">IRN</Badge> : m?.status === "cancelled" ? <Badge tone="red">IRN cancelled</Badge> : <Badge tone="amber">no IRN yet</Badge>}
                <span className="ml-auto flex gap-2">
                  {m?.status !== "generated" && <button className="text-brand hover:underline" disabled={pending} onClick={() => run(() => einvoiceFileAction({ id: r.id }) as Promise<R>, null, (d) => { const f = d as { filename: string; json: string }; download(f.filename, f.json); toast("Upload it on einvoice1.gst.gov.in › e-Invoice › Bulk Upload"); })}>JSON</button>}
                  {m?.status !== "generated" && <button className="text-brand hover:underline" onClick={() => setOpen({ kind: "irn", row: r })}>Enter IRN</button>}
                  {m?.status === "generated" && <button className="text-red-700 hover:underline" onClick={() => setOpen({ kind: "cancel", row: r })}>Cancel IRN</button>}
                </span>
              </div>
              {m?.status === "generated" && <div className="break-all text-[11.5px] text-ink-soft">IRN {m.irn} · Ack {m.ackNo}{m.ackDate ? ` · ${fmtDateTime(m.ackDate, tz)}` : ""}{!m.signedQr && " · no signed QR (print shows the IRN only)"}</div>}
              {m?.status === "cancelled" && <div className="text-[11.5px] text-ink-soft">Cancelled {m.cancelledAt ? fmtDateTime(m.cancelledAt, tz) : ""} — this number can never be used again on the IRP.</div>}
            </li>
          );
        })}
        {ewb && inv.kind === "invoice" && (
          <li className="flex flex-col gap-1 py-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">E-way bill</span>
              {inv.meta?.ewbNo ? <Badge tone="green">{inv.meta.ewbNo}</Badge> : <Badge tone={inLimit ? "amber" : "neutral"}>{inLimit ? "needed (above the limit)" : "below the limit"}</Badge>}
              <span className="ml-auto flex gap-2">
                {!inv.meta?.ewbNo && <button className="text-brand hover:underline" onClick={() => setOpen({ kind: "transport", row: inv })}>{inv.meta?.transport ? "Transport ✓" : "Transport"}</button>}
                {!inv.meta?.ewbNo && inv.meta?.transport && <button className="text-brand hover:underline" disabled={pending} onClick={() => run(() => ewbFileAction({ id: inv.id }) as Promise<R>, null, (d) => {
                  const f = d as { filename: string; json: string; byIrn: boolean; belowLimit: boolean }; download(f.filename, f.json);
                  toast(f.byIrn ? "On the e-invoice portal: E-way bill › Generate by IRN" : "On ewaybillgst.gov.in: Generate bulk › upload this file");
                })}>JSON</button>}
                {!inv.meta?.ewbNo && <button className="text-brand hover:underline" onClick={() => setOpen({ kind: "ewb", row: inv })}>Enter EWB no</button>}
                {inv.meta?.ewbNo && <button className="text-red-700 hover:underline" disabled={pending} onClick={() => { if (confirm("Mark the e-way bill as cancelled? Cancel it on the portal first (within 24 hours).")) run(() => cancelEwbAction({ id: inv.id }) as Promise<R>, "E-way bill marked cancelled"); }}>Cancel EWB</button>}
              </span>
            </div>
            {inv.meta?.ewbNo && <div className="text-[11.5px] text-ink-soft">{inv.meta.ewbDate ? fmtDateTime(inv.meta.ewbDate, tz) : ""}{inv.meta.ewbValidTill ? ` · valid till ${fmtDateTime(inv.meta.ewbValidTill, tz)}` : ""}</div>}
          </li>
        )}
      </ul>
      {open?.kind === "irn" && <IrnModal row={open.row} errors={errors} pending={pending} onClose={() => setOpen(null)} onSave={(v) => run(() => saveIrnAction({ id: open.row.id, ...v }) as Promise<R>, "IRN saved")} />}
      {open?.kind === "cancel" && <CancelModal pending={pending} onClose={() => setOpen(null)} onSave={(v) => run(() => cancelIrnAction({ id: open.row.id, ...v }) as Promise<R>, "IRN marked cancelled")} />}
      {open?.kind === "transport" && <TransportModal row={open.row} defaults={defaults} errors={errors} pending={pending} onClose={() => setOpen(null)} onSave={(v) => run(() => saveTransportAction({ id: open.row.id, ...v }) as Promise<R>, "Transport saved")} />}
      {open?.kind === "ewb" && <EwbModal errors={errors} pending={pending} onClose={() => setOpen(null)} onSave={(v) => run(() => saveEwbAction({ id: open.row.id, ...v }) as Promise<R>, "E-way bill saved")} />}
    </Card>
  );
}

function IrnModal({ row, errors, pending, onClose, onSave }: { row: EinvRow; errors: Record<string, string[]>; pending: boolean; onClose: () => void; onSave: (v: { irn: string; ackNo: string; ackDate: string; signedQr: string }) => void }) {
  const [v, setV] = useState({ irn: "", ackNo: "", ackDate: "", signedQr: "" });
  return (
    <Modal title={`IRN for ${row.docNo}`} onClose={onClose}>
      <div className="flex flex-col gap-3 p-4">
        <p className="text-[12.5px] text-ink-soft">From the portal&apos;s result (after Bulk Upload) or its Excel download.</p>
        <Field label="IRN" required error={errors.irn}><Input value={v.irn} onChange={(e) => setV({ ...v, irn: e.target.value })} placeholder="64 letters and digits" autoFocus /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Ack no" required error={errors.ackNo}><Input value={v.ackNo} onChange={(e) => setV({ ...v, ackNo: e.target.value })} inputMode="numeric" /></Field>
          <Field label="Ack date" required error={errors.ackDate} hint="24/11/2026 14:05"><Input value={v.ackDate} onChange={(e) => setV({ ...v, ackDate: e.target.value })} /></Field>
        </div>
        <Field label="Signed QR code (optional)" error={errors.signedQr} hint="The long signed text, if you have it — the print then carries the IRP's QR."><Input value={v.signedQr} onChange={(e) => setV({ ...v, signedQr: e.target.value })} /></Field>
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={() => onSave(v)} disabled={pending}>Save</Button></div>
      </div>
    </Modal>
  );
}

function CancelModal({ pending, onClose, onSave }: { pending: boolean; onClose: () => void; onSave: (v: { reason: "1" | "2" | "3" | "4"; remark: string }) => void }) {
  const [v, setV] = useState({ reason: "2" as "1" | "2" | "3" | "4", remark: "" });
  return (
    <Modal title="Cancel the IRN" onClose={onClose}>
      <div className="flex flex-col gap-3 p-4">
        <p className="text-[12.5px] text-ink-soft">Cancel it on the e-invoice portal first — only within 24 hours. After that make a credit note instead. The bill number can&apos;t be used again on the IRP.</p>
        <Field label="Reason"><Select value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value as typeof v.reason })}><option value="1">Duplicate</option><option value="2">Data entry mistake</option><option value="3">Order cancelled</option><option value="4">Other</option></Select></Field>
        <Field label="Remark"><Input value={v.remark} maxLength={100} onChange={(e) => setV({ ...v, remark: e.target.value })} /></Field>
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Back</Button><Button variant="danger" onClick={() => onSave(v)} disabled={pending}>Mark cancelled</Button></div>
      </div>
    </Modal>
  );
}

function TransportModal({ row, defaults, errors, pending, onClose, onSave }: { row: EinvRow; defaults: { mode: "1" | "2" | "3" | "4"; transporterId: string; transporterName: string }; errors: Record<string, string[]>; pending: boolean; onClose: () => void;
  onSave: (v: { mode: "1" | "2" | "3" | "4"; distance: number; transporterId: string; transporterName: string; docNo: string; docDate: string; vehicleNo: string; vehicleType: "R" | "O"; exportPortPin: string }) => void }) {
  const t = row.meta?.transport;
  const [v, setV] = useState({
    mode: (t?.mode ?? defaults.mode) as "1" | "2" | "3" | "4", distance: t?.distance ?? 0, transporterId: t?.transporterId ?? defaults.transporterId, transporterName: t?.transporterName ?? defaults.transporterName,
    docNo: t?.docNo ?? "", docDate: t?.docDate ?? "", vehicleNo: t?.vehicleNo ?? "", vehicleType: (t?.vehicleType ?? "R") as "R" | "O", exportPortPin: t?.exportPortPin ?? "",
  });
  const txt = (k: "transporterId" | "transporterName" | "docNo" | "vehicleNo" | "exportPortPin") => ({ value: v[k], onChange: (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value }) });
  return (
    <Modal title="Transport for the e-way bill" onClose={onClose} width="w-[600px]">
      <div className="flex flex-col gap-3 p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Mode"><Select value={v.mode} onChange={(e) => setV({ ...v, mode: e.target.value as typeof v.mode })}><option value="1">Road</option><option value="2">Rail</option><option value="3">Air</option><option value="4">Ship</option></Select></Field>
          <Field label="Distance (km)" hint="0 = the portal works it out from the PIN codes" error={errors.distance}><Input type="number" min={0} max={4000} value={String(v.distance)} onChange={(e) => setV({ ...v, distance: Number(e.target.value) || 0 })} /></Field>
          <Field label="Vehicle no" hint="KL07AB1234 — own vehicle by road" error={errors.vehicleNo}><Input {...txt("vehicleNo")} /></Field>
          <Field label="Vehicle type"><Select value={v.vehicleType} onChange={(e) => setV({ ...v, vehicleType: e.target.value as "R" | "O" })}><option value="R">Regular</option><option value="O">Over-dimensional cargo</option></Select></Field>
          <Field label="Transporter ID" hint="GSTIN or TRANSIN" error={errors.transporterId}><Input {...txt("transporterId")} /></Field>
          <Field label="Transporter name" error={errors.transporterName}><Input {...txt("transporterName")} /></Field>
          <Field label="LR / RR / AWB / BL no" error={errors.docNo}><Input {...txt("docNo")} /></Field>
          <Field label="Its date" error={errors.docDate}><Input type="date" value={v.docDate} onChange={(e) => setV({ ...v, docDate: e.target.value })} /></Field>
          <Field label="Export: port PIN code" hint="Only for exports — where the goods leave India" error={errors.exportPortPin}><Input {...txt("exportPortPin")} inputMode="numeric" /></Field>
        </div>
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={() => onSave(v)} disabled={pending}>Save</Button></div>
      </div>
    </Modal>
  );
}

function EwbModal({ errors, pending, onClose, onSave }: { errors: Record<string, string[]>; pending: boolean; onClose: () => void; onSave: (v: { ewbNo: string; ewbDate: string; validTill: string }) => void }) {
  const [v, setV] = useState({ ewbNo: "", ewbDate: "", validTill: "" });
  return (
    <Modal title="E-way bill number" onClose={onClose}>
      <div className="flex flex-col gap-3 p-4">
        <Field label="EWB no" required error={errors.ewbNo}><Input value={v.ewbNo} onChange={(e) => setV({ ...v, ewbNo: e.target.value })} inputMode="numeric" autoFocus /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Generated on" hint="24/11/2026 10:30:00 AM — blank = now" error={errors.ewbDate}><Input value={v.ewbDate} onChange={(e) => setV({ ...v, ewbDate: e.target.value })} /></Field>
          <Field label="Valid till" hint="Blank = worked out from the distance" error={errors.validTill}><Input value={v.validTill} onChange={(e) => setV({ ...v, validTill: e.target.value })} /></Field>
        </div>
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={() => onSave(v)} disabled={pending}>Save</Button></div>
      </div>
    </Modal>
  );
}
