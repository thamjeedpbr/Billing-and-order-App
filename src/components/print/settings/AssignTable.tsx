"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, Input, LinkButton, Select } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import type { DocKind, Paper } from "@/lib/print/doc";
import { applyCountryPackAction, saveAssignmentAction } from "@/app/(app)/settings/print-templates/actions";

export type Builtin = { key: string; name: string; description: string; paper: Paper; country: string | null; kinds: DocKind[] };
export type Mine = { id: number; name: string; baseKey: string };
type Kind = { kind: DocKind; label: string; papers: Paper[] };
type Assignment = { locationId: number | null; docKind: DocKind; paper: Paper; templateKey: string | null; templateId: number | null; copies: number; heading: { en: string; ar?: string } | null };

const PAPER = { a4: "A4", thermal: "Thermal" } as const;

/** One row per document × paper: the template it prints with, copies, and its own heading. */
export function AssignTable({ kinds, assignments, builtins, mine, defaults, locations, locationId, previewIds }: {
  kinds: Kind[]; assignments: Assignment[]; builtins: Builtin[]; mine: Mine[]; defaults: Record<string, string>;
  locations: Array<{ id: number; name: string }>; locationId: number | null; previewIds: { pos: number | null; invoice: number | null };
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const rowFor = (k: DocKind, p: Paper, loc: number | null) => assignments.find((a) => a.docKind === k && a.paper === p && a.locationId === loc) ?? null;
  const pack = () => start(async () => {
    const r = await applyCountryPackAction({});
    if (r.ok) { toast(r.data.added ? `${r.data.added} documents set to the country pack` : "Every document already has a template"); router.refresh(); }
    else toast(r.error.message, "error");
  });
  return (
    <div className="flex flex-col gap-3">
      <Card>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="font-bold">Documents</h2>
          <span className="text-ink-soft">Which template each document prints with.{locationId ? " Branch rows win over the business's." : ""}</span>
          <span className="flex-1" />
          {locations.length > 1 && (
            <Select aria-label="Branch" value={locationId ?? ""} onChange={(e) => router.push(`/settings/print-templates?tab=documents${e.target.value ? `&loc=${e.target.value}` : ""}`)} className="w-48">
              <option value="">Whole business</option>
              {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </Select>
          )}
          {!locationId && <Button type="button" variant="secondary" disabled={busy} onClick={pack}>Apply country pack</Button>}
        </div>
        <table className="dt">
          <thead><tr><th>Document</th><th>Paper</th><th>Template</th><th>Copies</th><th>Heading (English)</th><th>Heading (Arabic)</th><th /></tr></thead>
          <tbody>
            {kinds.flatMap((k) => k.papers.map((p) => {
              const own = rowFor(k.kind, p, locationId);
              const inherited = locationId ? rowFor(k.kind, p, null) : null;
              return <Row key={`${k.kind}:${p}:${locationId ?? 0}`} kind={k} paper={p} own={own} inherited={inherited} builtins={builtins} mine={mine} fallback={defaults[`${k.kind}:${p}`] ?? ""} locationId={locationId} previewIds={previewIds} />;
            }))}
          </tbody>
        </table>
        <p className="mt-2 text-ink-soft">Bills already issued keep printing with the template version they were issued under. Change the look itself under Library → Customise.</p>
      </Card>
    </div>
  );
}

const choiceOf = (a: Assignment | null) => (a ? (a.templateId ? `t:${a.templateId}` : a.templateKey ?? "") : "");

function Row({ kind, paper, own, inherited, builtins, mine, fallback, locationId, previewIds }: {
  kind: Kind; paper: Paper; own: Assignment | null; inherited: Assignment | null; builtins: Builtin[]; mine: Mine[]; fallback: string; locationId: number | null; previewIds: { pos: number | null; invoice: number | null };
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [choice, setChoice] = useState(choiceOf(own));
  const [copies, setCopies] = useState(String(own?.copies ?? 1));
  const [en, setEn] = useState(own?.heading?.en ?? "");
  const [ar, setAr] = useState(own?.heading?.ar ?? "");
  const dirty = choice !== choiceOf(own) || copies !== String(own?.copies ?? 1) || en !== (own?.heading?.en ?? "") || ar !== (own?.heading?.ar ?? "");
  const fits = builtins.filter((b) => b.paper === paper && b.kinds.includes(kind.kind));
  const fitKeys = new Set(fits.map((b) => b.key));
  const myFits = mine.filter((m) => fitKeys.has(m.baseKey));
  const nameOf = (c: string) => (c.startsWith("t:") ? mine.find((m) => `t:${m.id}` === c)?.name : builtins.find((b) => b.key === c)?.name) ?? c;
  const effective = choice || choiceOf(inherited) || fallback;
  const fallbackLabel = locationId && inherited ? `Business's: ${nameOf(choiceOf(inherited))}` : `Country default: ${nameOf(fallback)}`;
  const save = () => start(async () => {
    const r = await saveAssignmentAction({ locationId, docKind: kind.kind, paper, choice, copies: Number(copies), headingEn: en, headingAr: ar });
    if (r.ok) { toast(`${kind.label} (${PAPER[paper]}) saved`); router.refresh(); } else toast(r.error.message, "error");
  });
  const sale = kind.kind === "pos_bill" ? previewIds.pos ?? previewIds.invoice : kind.kind === "sale_invoice" ? previewIds.invoice ?? previewIds.pos : null;
  const pv = effective.startsWith("t:") ? `tid=${effective.slice(2)}` : `template=${effective}`;
  return (
    <tr>
      <td className="font-medium">{kind.label}</td>
      <td><Badge tone={paper === "a4" ? "blue" : "neutral"}>{PAPER[paper]}</Badge></td>
      <td>
        <Select aria-label={`${kind.label} ${PAPER[paper]} template`} value={choice} onChange={(e) => setChoice(e.target.value)} className="w-64">
          <option value="">{fallbackLabel}</option>
          <optgroup label="Built-in">{fits.map((b) => <option key={b.key} value={b.key}>{b.name}</option>)}</optgroup>
          {myFits.length > 0 && <optgroup label="Your templates">{myFits.map((m) => <option key={m.id} value={`t:${m.id}`}>{m.name}</option>)}</optgroup>}
        </Select>
      </td>
      <td>
        <Select aria-label="Copies" value={copies} onChange={(e) => setCopies(e.target.value)} className="w-20" disabled={paper === "thermal"}>
          {[1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
      </td>
      <td><Input aria-label="Heading in English" value={en} onChange={(e) => setEn(e.target.value)} placeholder="Template's" maxLength={80} className="w-44" /></td>
      <td><Input aria-label="Heading in Arabic" dir="rtl" value={ar} onChange={(e) => setAr(e.target.value)} placeholder="—" maxLength={80} className="w-36" disabled={!en} /></td>
      <td className="whitespace-nowrap text-right">
        {sale && <LinkButton variant="ghost" href={`/print/doc/sale/${sale}?paper=${paper}&${pv}`} target="_blank" rel="noreferrer">Preview</LinkButton>}
        <Button type="button" variant={dirty ? "primary" : "ghost"} disabled={busy || !dirty} onClick={save}>Save</Button>
      </td>
    </tr>
  );
}
