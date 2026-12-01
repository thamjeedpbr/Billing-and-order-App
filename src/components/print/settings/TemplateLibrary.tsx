"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, EmptyState, Field, Input, LinkButton } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { createPrintTemplateAction, deletePrintTemplateAction } from "@/app/(app)/settings/print-templates/actions";
import type { Builtin } from "./AssignTable";

type MineRow = { id: number; name: string; baseKey: string; version: number; updatedAt: string | null };
const COUNTRY: Record<string, string> = { SA: "Saudi Arabia", AE: "UAE", IN: "India" };

/** The built-ins (Preview, Customise → a company copy) and the company's own templates (Edit, Delete). */
export function TemplateLibrary({ builtins, mine, canEdit, previewIds, country }: { builtins: Builtin[]; mine: MineRow[]; canEdit: boolean; previewIds: { pos: number | null; invoice: number | null }; country: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const { ask: confirm, confirmDialog } = useConfirm();
  const [copy, setCopy] = useState<{ baseKey: string; fromId?: number; name: string } | null>(null);
  const [err, setErr] = useState<string[] | undefined>();
  const nameOf = (k: string) => builtins.find((b) => b.key === k)?.name ?? k;
  const previewOf = (paper: string) => (paper === "thermal" ? previewIds.pos ?? previewIds.invoice : previewIds.invoice ?? previewIds.pos);

  const create = () => start(async () => {
    if (!copy) return;
    setErr(undefined);
    const r = await createPrintTemplateAction({ baseKey: copy.baseKey, name: copy.name, fromId: copy.fromId });
    if (r.ok) { setCopy(null); toast("Template made — change it here"); router.push(`/settings/print-templates/${r.data.id}`); }
    else { setErr(r.error.fieldErrors?.name ?? [r.error.message]); }
  });
  const remove = async (t: MineRow) => {
    if (!(await confirm({ title: `Delete "${t.name}"?`, message: "Documents set to it go back to their default. Bills already issued keep printing the same.", confirmLabel: "Delete", danger: true }))) return;
    start(async () => { const r = await deletePrintTemplateAction({ id: t.id }); if (r.ok) { toast("Template deleted"); router.refresh(); } else toast(r.error.message, "error"); });
  };
  // the business's country first
  const sorted = [...builtins].sort((a, b) => Number(b.country === country) - Number(a.country === country));

  return (
    <div className="flex flex-col gap-3">
      {confirmDialog}
      <Card>
        <h2 className="mb-2 font-bold">Your templates</h2>
        {!mine.length ? <EmptyState title="No templates of your own yet" hint={canEdit ? "Customise a built-in below to change its header, headings, footer, columns or colour." : undefined} /> : (
          <table className="dt">
            <thead><tr><th>Template</th><th>Based on</th><th>Version</th><th /></tr></thead>
            <tbody>{mine.map((t) => {
              const b = builtins.find((x) => x.key === t.baseKey);
              const sale = b ? previewOf(b.paper) : null;
              return (
                <tr key={t.id}>
                  <td className="font-medium">{t.name}</td>
                  <td className="text-ink-soft">{nameOf(t.baseKey)}</td>
                  <td className="tabular-nums">v{t.version}</td>
                  <td className="whitespace-nowrap text-right">
                    {sale && b && <LinkButton variant="ghost" href={`/print/doc/sale/${sale}?paper=${b.paper}&tid=${t.id}`} target="_blank" rel="noreferrer">Preview</LinkButton>}
                    {canEdit && <LinkButton variant="ghost" href={`/settings/print-templates/${t.id}`}>Edit</LinkButton>}
                    {canEdit && <Button type="button" variant="ghost" disabled={busy} onClick={() => { setErr(undefined); setCopy({ baseKey: t.baseKey, fromId: t.id, name: `${t.name} (copy)` }); }}>Duplicate</Button>}
                    {canEdit && <Button type="button" variant="ghost" disabled={busy} onClick={() => void remove(t)} className="!text-red-700">Delete</Button>}
                  </td>
                </tr>
              );
            })}</tbody>
          </table>
        )}
      </Card>

      <Card>
        <h2 className="mb-2 font-bold">Built-in templates</h2>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {sorted.map((b) => {
            const sale = previewOf(b.paper);
            return (
              <div key={b.key} className="flex flex-col gap-1 rounded-lg border border-line p-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold">{b.name}</span>
                  <Badge tone={b.paper === "a4" ? "blue" : "neutral"}>{b.paper === "a4" ? "A4" : "Thermal"}</Badge>
                  {b.country && <Badge tone={b.country === country ? "green" : "neutral"}>{COUNTRY[b.country] ?? b.country}</Badge>}
                </div>
                <p className="flex-1 text-ink-soft">{b.description}</p>
                <div className="flex gap-1">
                  {sale && <LinkButton variant="ghost" href={`/print/doc/sale/${sale}?paper=${b.paper}&template=${b.key}`} target="_blank" rel="noreferrer">Preview</LinkButton>}
                  {canEdit && <Button type="button" variant="ghost" onClick={() => { setErr(undefined); setCopy({ baseKey: b.key, name: `My ${b.name.split(" · ")[0]!.toLowerCase()} ${b.paper === "a4" ? "A4" : "receipt"}` }); }}>Customise</Button>}
                </div>
              </div>
            );
          })}
        </div>
        {!previewIds.invoice && !previewIds.pos && <p className="mt-2 text-ink-soft">Preview opens on your latest bill — none yet. Customise shows a sample instead.</p>}
      </Card>

      {copy && (
        <Modal title={copy.fromId ? "Duplicate template" : `Customise ${nameOf(copy.baseKey)}`} onClose={() => setCopy(null)}>
          <form onSubmit={(e) => { e.preventDefault(); create(); }} className="flex flex-col gap-3">
            <Field label="Name" error={err} required>
              <Input autoFocus value={copy.name} onChange={(e) => setCopy({ ...copy, name: e.target.value })} maxLength={80} />
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setCopy(null)}>Cancel</Button>
              <Button type="submit" disabled={busy || !copy.name.trim()}>{copy.fromId ? "Duplicate" : "Make my copy"}</Button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
