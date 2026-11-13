"use client";
import { useState, useTransition } from "react";
import { Alert, Button, Card, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { SHARE_DEFAULTS, SHARE_KINDS, SHARE_KIND_LABEL, SHARE_PLACEHOLDERS, SHARE_PLACEHOLDER_HINT, fillTemplate, type ShareKind, type ShareTemplates } from "@/lib/share-templates";
import { saveShareTemplatesAction } from "@/app/(app)/settings/share-messages/actions";

/** Settings › Share messages: one text per kind, a list of placeholders, and a live preview with sample values. */
export function ShareTemplatesForm({ initial, shop, sym }: { initial: ShareTemplates; shop: string; sym: string }) {
  const [v, setV] = useState<ShareTemplates>(initial);
  const [err, setErr] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const sample = (k: ShareKind) => fillTemplate(v[k], { customer: "Rahul", docNo: k === "quote" ? "QT-0012" : k === "usedBought" ? "UD-26-0004" : "INV-0345", device: "Apple iPhone 13 128GB", imei: "356789012345678", amount: `${sym}1,250.00`, paid: `${sym}500.00`, due: `${sym}750.00`, dueAmount: 750, link: "https://…/i/ab12cd", shop, date: "13 Nov 2026" });
  const save = () => start(async () => {
    setErr(null);
    const r = await saveShareTemplatesAction(v);
    if (r.ok) toast("Share messages saved"); else setErr(r.error.fieldErrors ? Object.values(r.error.fieldErrors).flat().join(" ") : r.error.message);
  });
  return (
    <div className="grid gap-3 lg:grid-cols-[1fr_300px]">
      <div className="flex flex-col gap-3">
        {SHARE_KINDS.map((k) => (
          <Card key={k}>
            <div className="mb-1 flex items-center justify-between"><h2 className="font-bold">{SHARE_KIND_LABEL[k]}</h2>
              {v[k] !== SHARE_DEFAULTS[k] && <button type="button" className="text-[12px] text-brand hover:underline" onClick={() => setV((x) => ({ ...x, [k]: SHARE_DEFAULTS[k] }))}>Reset to default</button>}</div>
            <Textarea rows={4} value={v[k]} onChange={(e) => setV((x) => ({ ...x, [k]: e.target.value }))} className="text-[13px]" aria-label={`${SHARE_KIND_LABEL[k]} message`} />
            <div className="mt-2 whitespace-pre-wrap rounded-md bg-[#e7ffdb] px-3 py-2 text-[12.5px] text-ink">{sample(k)}</div>
          </Card>
        ))}
        {err && <Alert>{err}</Alert>}
        <div className="flex justify-end"><Button onClick={save} disabled={busy} hotkey="Ctrl+S">{busy ? "Saving…" : "Save"}</Button></div>
      </div>
      <Card className="h-fit">
        <h2 className="mb-2 font-bold">Placeholders</h2>
        <ul className="space-y-1 text-[12.5px]">
          {SHARE_PLACEHOLDERS.map((p) => <li key={p}><code className="rounded bg-zebra px-1 font-mono text-[12px]">{`{${p}}`}</code> <span className="text-ink-soft">{SHARE_PLACEHOLDER_HINT[p]}</span></li>)}
          <li><code className="rounded bg-zebra px-1 font-mono text-[12px]">{"{dueLine}"}</code> <span className="text-ink-soft">“— balance due …” only when something is due</span></li>
        </ul>
      </Card>
    </div>
  );
}
