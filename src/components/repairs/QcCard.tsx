"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Input } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { saveQcAction } from "@/app/(app)/repairs/actions";
import type { RepairQc } from "@/lib/services/repair-settings";
import { fmtDateTime } from "@/lib/format";
import { useTimeZone } from "@/components/phone/CountryContext";

/**
 * QC checklist before Ready (docs/30 §2): the technician ticks every check and saves; with "second user" on, someone
 * else signs it off. With "required" on, the job can't be marked Ready until it is done.
 */
export function QcCard({ jobId, items, qc, open, secondUser, required, names, me, canTick, canSign }: {
  jobId: number; items: string[]; qc: RepairQc; open: boolean; secondUser: boolean; required: boolean;
  names: { by: string | null; signedBy: string | null }; me: number; canTick: boolean; canSign: boolean;
}) {
  const router = useRouter();
  const tz = useTimeZone();
  const [checks, setChecks] = useState<Record<string, boolean>>(qc.checks ?? {});
  const [note, setNote] = useState(qc.note ?? "");
  const [pending, start] = useTransition();
  const all = items.every((i) => checks[i]);
  const run = (signOff: boolean) => start(async () => {
    const r = await saveQcAction({ jobId, checks, note, signOff });
    if (r.ok) { toast(signOff ? "Signed off" : r.data.done ? "QC passed" : "QC saved"); router.refresh(); } else toast(r.error.message, "error");
  });
  return (
    <Card className="flex flex-col gap-2 text-[13.5px]">
      <div className="flex items-center gap-2">
        <h2 className="flex-1 text-[15px] font-semibold">QC check{required ? " (before Ready)" : ""}</h2>
        {qc.at ? <Badge tone="blue">Passed · {names.by ?? "—"} · {fmtDateTime(qc.at, tz)}</Badge> : qc.by ? <Badge tone="amber">Not passed yet</Badge> : null}
        {secondUser && qc.at && (qc.signedAt ? <Badge tone="blue">Signed off · {names.signedBy ?? "—"}</Badge> : <Badge tone="amber">Needs sign-off</Badge>)}
      </div>
      <div className="grid gap-1 sm:grid-cols-2">
        {items.map((i) => (
          <label key={i} className="flex items-center gap-2">
            <input type="checkbox" checked={!!checks[i]} disabled={!open || !canTick} onChange={(e) => setChecks({ ...checks, [i]: e.target.checked })} />{i}
          </label>
        ))}
      </div>
      {open && canTick && <div className="flex flex-wrap items-center gap-2">
        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" className="!w-auto flex-1" aria-label="QC note" />
        <Button type="button" variant={all ? "primary" : "secondary"} disabled={pending} onClick={() => run(false)}>{all ? "Save — QC passed" : "Save"}</Button>
      </div>}
      {open && secondUser && qc.at && !qc.signedAt && canSign && qc.by !== me && <Button type="button" disabled={pending} onClick={() => run(true)} className="self-start">Sign off</Button>}
      {qc.note && !open && <div className="text-ink-soft">Note: {qc.note}</div>}
    </Card>
  );
}
