"use client";
import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { saveBankSettings, checkBankFile } from "@/lib/services/bank-file-actions";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { num2 } from "@/lib/format";
import { BANK_FILE_LABELS } from "@/lib/bank-files";
import { BANK_FILE_FORMATS, type BankFileFormat, type HrBankSettings } from "@/lib/db/schema/hrm";

type Check = Awaited<ReturnType<typeof checkBankFile>>;

/** docs/32 H4 — Bank file on an approved payroll run: pick the format, save the employer's details once, download. */
export function BankFileButton(props: { runId: number; runNo: string; sym: string; settings: HrBankSettings & { format: BankFileFormat }; paperTypes: Array<{ id: number; name: string }> }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="secondary" onClick={() => setOpen(true)}>Bank file</Button>
    {open && <BankFileModal {...props} onClose={() => setOpen(false)} />}
  </>;
}

function BankFileModal({ runId, runNo, sym, settings, paperTypes, onClose }: { runId: number; runNo: string; sym: string; settings: HrBankSettings & { format: BankFileFormat }; paperTypes: Array<{ id: number; name: string }>; onClose: () => void }) {
  const [v, setV] = useState<HrBankSettings & { format: BankFileFormat }>(() => ({
    ...settings,
    // a first guess at the papers: "Labour card" / "Iqama"
    labourPaperTypeId: settings.labourPaperTypeId ?? paperTypes.find((p) => /labou?r|mol|work permit/i.test(p.name))?.id ?? null,
    idPaperTypeId: settings.idPaperTypeId ?? paperTypes.find((p) => /iqama|national id|emirates id|residen/i.test(p.name))?.id ?? null,
  }));
  const [check, setCheck] = useState<Check>(null);
  const [err, setErr] = useState<{ message: string; fieldErrors?: Record<string, string[]> } | null>(null);
  const [pending, start] = useTransition();
  const fe = (k: string) => err?.fieldErrors?.[k];
  const up = (p: Partial<HrBankSettings>) => setV((x) => ({ ...x, ...p }));
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => checkBankFile(runId, v.format, v).then((c) => { if (live) setCheck(c); }, () => {}), 250);
    return () => { live = false; clearTimeout(t); };
  }, [runId, v]);

  const download = () => start(async () => {
    const saved = await saveBankSettings(v as never);
    if (!saved.ok) { setErr(saved.error); return; }
    setErr(null);
    const res = await fetch(`/staff/payroll/${runId}/bank-file?format=${v.format}`);
    if (!res.ok) { setErr({ message: await res.text() }); return; }
    const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? `salaries-${runNo}.txt`;
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`Downloaded ${name}`);
  });
  const paperSelect = (label: string, key: "labourPaperTypeId" | "idPaperTypeId", hint: string) => (
    <Field label={label} hint={hint}><Select value={v[key] ?? ""} onChange={(e) => up({ [key]: e.target.value ? Number(e.target.value) : null })}>
      <option value="">— not kept —</option>{paperTypes.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </Select></Field>
  );

  return (
    <Modal title={`Bank file — ${runNo}`} onClose={onClose} width="w-[640px]">
      <div className="flex flex-col gap-3 p-4">
        {err && <Alert>{err.message}</Alert>}
        <Field label="Format">
          <div className="flex flex-wrap gap-1">{BANK_FILE_FORMATS.map((f) => (
            <button type="button" key={f} onClick={() => up({ format: f })} className={`rounded-md border px-3 py-1.5 text-[13px] font-medium ${v.format === f ? "border-brand bg-brand text-white" : "border-line bg-white text-ink-soft hover:bg-sel"}`}>{BANK_FILE_LABELS[f]}</button>
          ))}</div>
        </Field>
        {v.format === "ae_sif" && <div className="grid grid-cols-2 gap-3">
          <Field label="Employer ID (MOL establishment no.)" error={fe("employerId")} hint="13 digits — saved for next time"><Input className="font-mono" value={v.employerId ?? ""} onChange={(e) => up({ employerId: e.target.value })} /></Field>
          <Field label="Your bank's routing code" error={fe("routingCode")} hint="9 digits — saved for next time"><Input className="font-mono" value={v.routingCode ?? ""} onChange={(e) => up({ routingCode: e.target.value })} /></Field>
          {paperSelect("Labour card number is on the paper", "labourPaperTypeId", "Each person's 14-digit MOL personal number")}
        </div>}
        {v.format === "sa_csv" && <div className="grid grid-cols-2 gap-3">
          {paperSelect("Iqama / ID number is on the paper", "idPaperTypeId", "Saudis: national ID; others: Iqama")}
          <Field label="Paid from (your IBAN)" hint="optional, for your own reference"><Input className="font-mono" value={v.debitAccount ?? ""} onChange={(e) => up({ debitAccount: e.target.value })} /></Field>
        </div>}
        {check && (
          <div className="rounded-lg border border-line-soft text-[13px]">
            <div className="flex gap-2 px-3 py-1.5"><span className="w-4 font-bold text-accent">✓</span>{check.included} of {check.people} {check.people === 1 ? "person" : "people"} · {sym}{num2(check.total)} net</div>
            {check.missing.map((m) => (
              <div key={m.userId} className="flex gap-2 border-t border-line-soft px-3 py-1.5"><span className="w-4 font-bold text-stop">!</span><span className="flex-1">{m.name} — {m.why}</span>
                {m.why !== "nothing to pay" && <Link href={`/staff/${m.userId}`} target="_blank" className="font-semibold text-accent hover:underline">Open</Link>}</div>
            ))}
          </div>
        )}
        <p className="text-[12px] text-ink-soft">
          {v.format === "ae_sif" ? "An EDR line per person and the SCR total line. " : ""}People missing a detail are left out, never guessed. The file is not sent anywhere — upload it to your bank, then mark the run paid with Pay all.
          {v.format === "ae_sif" && " Check your first file with your bank."}
        </p>
        <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onClose}>Close</Button>
          <Button onClick={download} disabled={pending || !check?.included}>{pending ? "Making…" : `Download${check ? ` (${check.included} ${check.included === 1 ? "person" : "people"})` : ""}`}</Button></div>
      </div>
    </Modal>
  );
}
