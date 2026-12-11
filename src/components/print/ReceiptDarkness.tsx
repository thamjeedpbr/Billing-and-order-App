"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { DARKNESS, DARKNESS_LABEL, type Darkness } from "@/lib/print/settings";
import { saveReceiptDarknessAction } from "@/lib/services/print-actions";

/**
 * Settings › Printers › Print darkness: how thick every 80 / 58 mm receipt prints, saved as soon as it is picked.
 * `own`: the company's receipt templates with a darkness of their own, which this choice doesn't change.
 */
export function ReceiptDarkness({ value, own, canEditTemplates }: { value: Darkness; own: Array<{ id: number; name: string; darkness: Darkness }>; canEditTemplates: boolean }) {
  const [v, setV] = useState(value);
  const [busy, start] = useTransition();
  const pick = (next: Darkness) => {
    const before = v;
    setV(next);
    start(async () => {
      const r = await saveReceiptDarknessAction({ darkness: next }).catch(() => null);
      if (r?.ok) toast(`Saved. Receipts now print ${DARKNESS_LABEL[next].toLowerCase()}`);
      else { setV(before); toast(r ? r.error.message : "Not saved. Check the connection and try again.", "error"); }
    });
  };
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[13.5px] text-ink-soft">For 80 mm and 58 mm receipts on every counter. Pick Extra dark if they print faint.</p>
      <Select aria-label="Print darkness" value={v} disabled={busy} onChange={(e) => pick(e.target.value as Darkness)} className="max-w-64">
        {DARKNESS.map((d) => <option key={d} value={d}>{DARKNESS_LABEL[d]}</option>)}
      </Select>
      <p className="text-[12.5px] text-ink-soft">Still faint on Extra dark? Raise Density or Darkness in the printer&apos;s own settings on the computer.</p>
      {own.map((t) => (
        <p key={t.id} className="text-[12.5px] text-ink-soft">
          {canEditTemplates ? <Link href={`/settings/print-templates/${t.id}`} className="font-medium text-accent">{t.name}</Link> : <b>{t.name}</b>} has its own darkness ({DARKNESS_LABEL[t.darkness]}) and keeps it. Change it in the template, under Style.
        </p>
      ))}
    </div>
  );
}
