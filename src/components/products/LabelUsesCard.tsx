"use client";
import { useState, useTransition } from "react";
import { Button, Card, Field, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { LABEL_USES, LABEL_USE_NAME, type LabelUses } from "@/lib/label-kinds";
import type { SavedLabelTemplate } from "@/lib/labels";
import { saveLabelUsesAction } from "@/app/(app)/products/labels/actions";

const HINT: Record<(typeof LABEL_USES)[number], string> = {
  usedTag: "Used devices › Print › Price tag — model, storage, grade, price, IMEI / serial barcode, UD no.",
  repairSticker: "Repair job › Sticker — job no. with its QR code, customer, device, problem, dates. A branch with its own sticker (Settings › Repair print layouts) prints that instead.",
};

/**
 * Settings › Labels › "Other labels": which template the used-phone price tag and the repair job sticker print on
 * (lib/label-kinds.ts). Automatic = the default template (a roll one first); Built-in = the fixed layout from before.
 */
export function LabelUsesCard({ uses, templates }: { uses: LabelUses; templates: SavedLabelTemplate[] }) {
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries(LABEL_USES.map((k) => [k, uses[k] == null ? "" : String(uses[k])])));
  const [busy, start] = useTransition();
  const save = () => start(async () => {
    const r = await saveLabelUsesAction(v);
    if (r.ok) toast("Saved"); else toast(r.error.fieldErrors ? Object.values(r.error.fieldErrors)[0]?.[0] ?? r.error.message : r.error.message, "error");
  });
  return (
    <Card className="mt-3">
      <h2 className="mb-1 font-bold">Other labels</h2>
      <p className="mb-2 text-[12px] text-ink-soft">These print on your label templates too — on a sheet, a roll, or straight to a label printer.</p>
      <div className="grid gap-3 md:grid-cols-2">
        {LABEL_USES.map((k) => (
          <Field key={k} label={LABEL_USE_NAME[k]} hint={HINT[k]}>
            <Select value={v[k] ?? ""} onChange={(e) => setV((x) => ({ ...x, [k]: e.target.value }))}>
              <option value="">Automatic — {templates.length ? "the default template (a roll one first)" : "built-in layout until you add templates"}</option>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.name}{t.isDefault ? " (default)" : ""} · {t.labelWMm} × {t.labelHMm} mm {t.media === "roll" ? "roll" : "sheet"}</option>)}
              <option value="builtin">Built-in layout (as before)</option>
            </Select>
          </Field>
        ))}
      </div>
      <div className="mt-2 flex justify-end"><Button type="button" onClick={save} disabled={busy}>Save</Button></div>
    </Card>
  );
}
