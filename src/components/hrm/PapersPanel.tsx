"use client";
import { payChoices } from "@/lib/payments/branch-accounts";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { addStaffDocument, updateStaffDocument, removeStaffDocument } from "@/lib/services/hrm-actions";
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { Attachments } from "@/components/shared/Attachments";
import type { AttachmentView } from "@/lib/services/attachments";
import { fmtDate } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";
import { dueWords } from "@/lib/hrm-labels";

export type PaperType = { id: number; name: string; hasExpiry: boolean; remindDays: number; isRequired: boolean };
export type Paper = {
  id: number; typeId: number; type: string; hasExpiry: boolean; typeRemind: number; number: string | null; issuedOn: string | null; expiresOn: string | null;
  issuedBy: string | null; remindDays: number | null; status: string; notes: string | null; expenseNo: string | null; fee: string | null; files: AttachmentView[];
};
export type FeeOptions = {
  categories: Array<{ id: number; name: string }>; methods: Array<{ id: number; name: string; kind: string; defaultAccountId: number | null }>;
  accounts: Array<{ id: number; name: string }>; locations: Array<{ id: number; name: string }>; defaultLocationId: number | null; sym: string;
};

const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** docs/32 §4 — a person's papers: current ones with their expiry state, scans, Renew / Edit / Remove; history underneath. */
export function PapersPanel({ userId, papers, types, today, canManage, fee }: { userId: number; papers: Paper[]; types: PaperType[]; today: string; canManage: boolean; fee: FeeOptions | null }) {
  const tz = useTimeZone();
  const router = useRouter();
  const { ask, confirmDialog } = useConfirm();
  const [, start] = useTransition();
  const [open, setOpen] = useState<{ mode: "add" | "renew" | "edit"; paper?: Paper; typeId?: number } | null>(null);
  const [history, setHistory] = useState(false);
  const current = papers.filter((p) => p.status === "current");
  const old = papers.filter((p) => p.status === "replaced");
  const missing = types.filter((t) => t.isRequired && !current.some((p) => p.typeId === t.id));

  const state = (p: Paper) => {
    if (!p.hasExpiry || !p.expiresOn) return <span className="text-[12px] text-ink-soft">no expiry</span>;
    const d = days(today, p.expiresOn), lead = p.remindDays ?? p.typeRemind;
    const words = dueWords({ kind: "document", daysLeft: d });
    return d < 0 ? <Badge tone="red">{words}</Badge> : d <= lead ? <Badge tone="amber">{words}</Badge> : <span className="text-[12px] text-green-700">✓ valid · {words}</span>;
  };
  const remove = async (p: Paper) => {
    if (!(await ask({ title: `Remove this ${p.type}?`, message: "Use this for a paper entered by mistake. If it replaced an older one, that one becomes current again. A fee stays in Expenses.", confirmLabel: "Remove paper", danger: true }))) return;
    start(async () => {
      const r = await removeStaffDocument({ id: p.id });
      if (r.ok) { toast("Paper removed"); router.refresh(); } else toast(r.error.message, "error");
    });
  };

  return (
    <Card className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h2>Papers</h2>
        {canManage && <Button variant="secondary" onClick={() => setOpen({ mode: "add" })}>Add paper</Button>}
      </div>
      {!current.length && !missing.length && <p className="text-[13px] text-ink-soft">No papers yet — add their passport, ID, visa, insurance… with the expiry date, and you&apos;ll be reminded before it runs out.</p>}
      {(current.length > 0 || missing.length > 0) && (
        <div className="overflow-x-auto">
          <table className="dt">
            <thead><tr><th>Paper</th><th>Number</th><th>Expiry</th><th>Scans</th><th className="w-40 text-right">Actions</th></tr></thead>
            <tbody>
              {current.map((p) => (
                <tr key={p.id}>
                  <td><div className="font-medium">{p.type}</div>{p.issuedBy && <div className="text-[11.5px] text-ink-soft">{p.issuedBy}</div>}</td>
                  <td className="font-mono text-[12.5px]">{p.number ?? "—"}</td>
                  <td><div className="text-[12.5px] tabular-nums">{p.expiresOn ? fmtDate(p.expiresOn, tz) : "—"}</div><div>{state(p)}</div></td>
                  <td className="min-w-[160px]"><Attachments entity="staff_document" entityId={p.id} initial={p.files} kinds={["document", "photo"]} canEdit={canManage} title="" compact /></td>
                  <td className="whitespace-nowrap text-right">
                    {canManage && <>
                      {p.hasExpiry && <button className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" onClick={() => setOpen({ mode: "renew", paper: p })}>Renew</button>}
                      <button className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" onClick={() => setOpen({ mode: "edit", paper: p })}>Edit</button>
                      <button className="rounded px-2 py-1 text-[12px] font-semibold text-accent-2 hover:bg-sel" onClick={() => remove(p)}>Remove</button>
                    </>}
                  </td>
                </tr>
              ))}
              {missing.map((t) => (
                <tr key={`m${t.id}`}>
                  <td className="font-medium">{t.name}</td><td>—</td><td><Badge tone="amber">missing</Badge></td><td />
                  <td className="text-right">{canManage && <button className="rounded px-2 py-1 text-[12px] font-semibold text-brand hover:bg-sel" onClick={() => setOpen({ mode: "add", typeId: t.id })}>Add</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {old.length > 0 && (
        <div>
          <button className="text-[12.5px] font-semibold text-accent hover:underline" onClick={() => setHistory((h) => !h)}>{history ? "Hide" : "Show"} earlier papers ({old.length})</button>
          {history && (
            <ul className="mt-1 divide-y divide-line-soft text-[12.5px]">{old.map((p) => (
              <li key={p.id} className="flex flex-wrap gap-x-3 py-1 text-ink-soft"><span className="font-medium text-ink">{p.type}</span><span className="font-mono">{p.number ?? "—"}</span>
                <span>{p.issuedOn ? fmtDate(p.issuedOn, tz) : "?"} → {p.expiresOn ? fmtDate(p.expiresOn, tz) : "?"}</span>{p.expenseNo && <span>fee {p.expenseNo}</span>}</li>
            ))}</ul>
          )}
        </div>
      )}
      {confirmDialog}
      {open && <PaperModal userId={userId} mode={open.mode} paper={open.paper} typeId={open.typeId} types={types} fee={fee} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); router.refresh(); }} />}
    </Card>
  );
}

function PaperModal({ userId, mode, paper, typeId, types, fee, onClose, onSaved }: {
  userId: number; mode: "add" | "renew" | "edit"; paper?: Paper; typeId?: number; types: PaperType[]; fee: FeeOptions | null; onClose: () => void; onSaved: () => void;
}) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<{ message: string; fieldErrors?: Record<string, string[]> } | null>(null);
  const [type, setType] = useState<number | "">(paper?.typeId ?? typeId ?? "");
  const [paid, setPaid] = useState(false);
  const [feeLoc, setFeeLoc] = useState(String(fee?.defaultLocationId ?? ""));
  const choices = payChoices(fee?.methods ?? [], fee?.accounts ?? [], Number(feeLoc) || null); // a branch's own payment accounts
  const methods = choices.methods.filter((m) => m.kind !== "credit");
  const [picked, setMethod] = useState<number | "">("");
  const method = methods.some((m) => m.id === picked) ? picked : methods[0]?.id ?? "";
  const t = types.find((x) => x.id === type);
  const edit = mode === "edit";
  const keep = edit ? paper : mode === "renew" ? { ...paper!, issuedOn: null, expiresOn: null } : undefined;
  const fe = (k: string) => err?.fieldErrors?.[k];

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); const g = (k: string) => String(fd.get(k) ?? "");
    const base = { number: g("number"), issuedOn: g("issuedOn"), expiresOn: g("expiresOn"), issuedBy: g("issuedBy"), remindDays: g("remindDays"), notes: g("notes") };
    start(async () => {
      const r = edit
        ? await updateStaffDocument({ ...base, id: paper!.id, userId } as never)
        : await addStaffDocument({ ...base, userId, documentTypeId: type, renewOfId: mode === "renew" ? paper!.id : null,
          fee: paid ? { amount: g("feeAmount"), categoryId: g("feeCategoryId"), paymentMethodId: method, accountId: g("feeAccountId"), locationId: g("feeLocationId") } : null } as never);
      if (r.ok) { toast(edit ? "Paper saved" : mode === "renew" ? "Renewed — the old one is kept in history" : "Paper added"); onSaved(); } else setErr(r.error);
    });
  }

  return (
    <Modal title={edit ? `Edit ${paper!.type}` : mode === "renew" ? `Renew ${paper!.type}` : "Add paper"} onClose={onClose} width="w-[560px]">
      <form onSubmit={submit} className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        {mode === "add" && (
          <Field label="Paper" required error={fe("documentTypeId")}>
            <Select value={type} onChange={(e) => setType(e.target.value ? Number(e.target.value) : "")} autoFocus><option value="">Pick…</option>{types.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>
          </Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Number" error={fe("number")}><Input name="number" defaultValue={keep?.number ?? ""} className="font-mono" autoFocus={mode !== "add"} /></Field>
          <Field label="Issued by" hint="Country or office"><Input name="issuedBy" defaultValue={keep?.issuedBy ?? ""} /></Field>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Issued on" error={fe("issuedOn")}><Input type="date" name="issuedOn" defaultValue={keep?.issuedOn ?? ""} /></Field>
          {(t?.hasExpiry ?? paper?.hasExpiry ?? true) && <Field label="Expires on" required error={fe("expiresOn")}><Input type="date" name="expiresOn" defaultValue={keep?.expiresOn ?? ""} /></Field>}
          {(t?.hasExpiry ?? paper?.hasExpiry ?? true) && <Field label="Remind days before" error={fe("remindDays")} hint={`Blank = ${t?.remindDays ?? paper?.typeRemind ?? 30}`}><Input type="number" min={0} max={365} name="remindDays" defaultValue={keep?.remindDays ?? ""} /></Field>}
        </div>
        <Field label="Notes"><Textarea name="notes" rows={2} defaultValue={edit ? paper!.notes ?? "" : ""} /></Field>
        {!edit && fee && methods.length > 0 && (
          <div className="rounded-md border border-line-soft p-3">
            <Checkbox label="We paid a fee for this (recorded as an expense for them)" checked={paid} onChange={(e) => setPaid(e.target.checked)} />
            {paid && (
              <div className="mt-2 grid grid-cols-2 gap-3">
                <Field label={`Amount (${fee.sym})`} required error={fe("fee")}><Input type="number" step="any" min={0} name="feeAmount" /></Field>
                <Field label="Expense category" hint="Blank = Staff papers & visas"><Select name="feeCategoryId" defaultValue=""><option value="">Staff papers &amp; visas</option>{fee.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
                <Field label="Paid by" required><Select value={method} onChange={(e) => setMethod(Number(e.target.value))}>{methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
                <Field label="From account" hint="Blank = the method's own"><Select key={choices.accounts.map((a) => a.id).join()} name="feeAccountId" defaultValue=""><option value="">—</option>{choices.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
                {fee.locations.length > 1 && <Field label="Location"><Select name="feeLocationId" value={feeLoc} onChange={(e) => setFeeLoc(e.target.value)}>{fee.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>}
              </div>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" disabled={pending}>{pending ? "Saving…" : edit ? "Save" : mode === "renew" ? "Renew" : "Add"}</Button></div>
      </form>
    </Modal>
  );
}
