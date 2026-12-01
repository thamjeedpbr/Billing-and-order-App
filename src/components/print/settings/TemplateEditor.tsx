"use client";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button, Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideMore } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { PrintPreview } from "@/components/print/auto-print";
import { TEMPLATES, type TemplateKey } from "@/components/print/templates";
import type { DocKind, PrintDoc } from "@/lib/print/doc";
import { resolveSettings, type TemplateOverrides, type TemplateSettings } from "@/lib/print/settings";
import { restorePrintTemplateAction, savePrintTemplateAction } from "@/app/(app)/settings/print-templates/actions";

type Version = { version: number; savedAt: string; by: string };
type Sec = Exclude<keyof TemplateSettings, "headings" | "labels" | "dateFormat">;

const KIND_LABEL: Partial<Record<DocKind, string>> = {
  sale_invoice: "Sales invoice", pos_bill: "POS bill", credit_note: "Credit note", debit_note: "Debit note", quotation: "Quotation", sales_order: "Sales order",
  delivery_note: "Delivery note", purchase_order: "Purchase order", goods_received: "Goods received", purchase_return: "Purchase return",
};
const LABELS: Array<[string, string]> = [["number", "Invoice no."], ["date", "Date"], ["due", "Due date"], ["reference", "Reference"], ["item", "Item"], ["qty", "Qty"], ["rate", "Rate"], ["grand", "Grand total"], ["words", "Amount in words"]];

/** A key the template's country fixes: greyed, with the reason. */
function Locked({ why, children }: { why?: string; children: ReactNode }) {
  return why ? <div title={why} className="opacity-60">{children}<p className="text-[12px] text-ink-soft">Fixed: {why}</p></div> : <>{children}</>;
}

/**
 * Settings › Print templates › a company template: the settings on the right, the template drawn live on a sample
 * (the latest bill, or a made-up one) in the middle. Save keeps a new version; locked keys show greyed with the reason.
 */
export function TemplateEditor({ id, baseKey, name: name0, version, settings, versions, sample, tz }: {
  id: number; baseKey: TemplateKey; name: string; version: number; settings: TemplateOverrides; versions: Version[]; sample: PrintDoc; tz: string;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const { ask: confirm, confirmDialog } = useConfirm();
  const def = TEMPLATES[baseKey];
  const [name, setName] = useState(name0);
  const [o, setO] = useState<TemplateOverrides>(settings);
  const [kind, setKind] = useState<DocKind>(def.kinds.includes(sample.kind) ? sample.kind : def.kinds[0]!);
  const [zoom, setZoom] = useState(def.paper === "a4" ? 0.7 : 1);
  const s = useMemo(() => resolveSettings(def.defaults, o, def.locks), [def, o]);
  const locked = (key: string) => def.locks.find((l) => l.key === key)?.reason;
  const dirty = name !== name0 || JSON.stringify(o) !== JSON.stringify(settings);

  const set = <S extends Sec, K extends keyof TemplateSettings[S]>(sec: S, key: K, value: TemplateSettings[S][K]) =>
    setO((p) => ({ ...p, [sec]: { ...(p[sec] as object | undefined), [key]: value } }));
  const setHeading = (k: DocKind, part: "en" | "ar", v: string) => setO((p) => {
    const cur = { en: s.headings[k]?.en ?? "", ar: s.headings[k]?.ar ?? "", ...(p.headings?.[k] ?? {}) };
    const next = { ...cur, [part]: v };
    const h = { ...(p.headings ?? {}) };
    if (!next.en && !next.ar) delete h[k]; else h[k] = { en: next.en, ...(next.ar ? { ar: next.ar } : {}) };
    return { ...p, headings: h };
  });
  const setLabel = (k: string, v: string) => setO((p) => { const l = { ...(p.labels ?? {}) }; if (v) l[k] = v; else delete l[k]; return { ...p, labels: l }; });

  const save = () => start(async () => {
    const r = await savePrintTemplateAction({ id, name, settings: o, version });
    if (r.ok) { toast(`Saved — version ${r.data.version}`); router.refresh(); } else toast(r.error.fieldErrors?.name?.[0] ?? r.error.message, "error");
  });
  const restore = async (v: number | "builtin") => {
    const ok = await confirm({ title: v === "builtin" ? "Reset to the built-in?" : `Go back to version ${v}?`, message: v === "builtin" ? "Every change is undone; it is saved as a new version, so you can come back." : "It is saved as a new version; nothing is lost.", confirmLabel: v === "builtin" ? "Reset" : "Restore", danger: false });
    if (!ok) return;
    start(async () => { const r = await restorePrintTemplateAction({ id, version: v }); if (r.ok) { toast(`Now version ${r.data.version}`); router.refresh(); } else toast(r.error.message, "error"); });
  };

  const doc: PrintDoc = { ...sample, kind };
  const { Component } = def;
  const isA4 = def.paper === "a4";

  const check = <S extends Sec>(sec: S, key: keyof TemplateSettings[S] & string, text: string) => (
    <Locked why={locked(`${sec}.${key}`)}>
      <Checkbox label={text} checked={Boolean(s[sec][key])} disabled={!!locked(`${sec}.${key}`)} onChange={(e) => set(sec, key, e.target.checked as TemplateSettings[S][typeof key])} />
    </Locked>
  );

  return (
    <EditorLayout backHref="/settings/print-templates?tab=library" title={name || "Template"} subtitle={`Based on ${def.name} · version ${version}`} hints={[["Ctrl+S", "Save"], ["Esc", "Back"]]}
      actions={(
        <div className="flex items-center gap-2">
          <Select aria-label="Preview as" value={kind} onChange={(e) => setKind(e.target.value as DocKind)} className="w-44">
            {def.kinds.map((k) => <option key={k} value={k}>{KIND_LABEL[k] ?? k}</option>)}
          </Select>
          {isA4 && (
            <Select aria-label="Zoom" value={zoom} onChange={(e) => setZoom(Number(e.target.value))} className="w-24">
              {[0.5, 0.6, 0.7, 0.85, 1].map((z) => <option key={z} value={z}>{Math.round(z * 100)}%</option>)}
            </Select>
          )}
        </div>
      )}
      side={(
        <form id="tpl" onSubmit={(e) => { e.preventDefault(); save(); }} onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); if (dirty) save(); } }}>
          {confirmDialog}
          <section className="flex flex-col gap-2 border-b border-line-soft p-3">
            <Field label="Template name" required><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
          </section>

          <SideMore title="Header" summary={s.header.mode === "letterhead" ? "Letterhead image" : `Logo · ${s.header.lines.length} extra line(s)`} defaultOpen>
            <Field label="Top of the page">
              <Select value={s.header.mode} onChange={(e) => set("header", "mode", e.target.value as "logo" | "letterhead")}>
                <option value="logo">Logo, name and address</option>
                <option value="letterhead">My letterhead image</option>
              </Select>
            </Field>
            {s.header.mode === "letterhead"
              ? <Field label="Letterhead image link" hint="A wide image, about 2100 × 380 px"><Input value={s.header.letterheadUrl ?? ""} onChange={(e) => set("header", "letterheadUrl", e.target.value)} placeholder="https://…" /></Field>
              : <Field label="Logo link" hint="Empty = the business logo"><Input value={s.header.logoUrl ?? ""} onChange={(e) => set("header", "logoUrl", e.target.value)} placeholder="https://…" /></Field>}
            <Field label="Name printed (English)" hint="Empty = the business name"><Input value={s.header.nameEn ?? ""} onChange={(e) => set("header", "nameEn", e.target.value)} maxLength={120} /></Field>
            <Field label="Name printed (Arabic)"><Input dir="rtl" value={s.header.nameAr ?? ""} onChange={(e) => set("header", "nameAr", e.target.value)} maxLength={120} /></Field>
            <Field label="Extra lines under the name" hint="One per line, up to 5 — a slogan, licence no., second address">
              <Textarea rows={3} value={s.header.lines.join("\n")} onChange={(e) => set("header", "lines", e.target.value.split("\n").slice(0, 5))} />
            </Field>
            {check("header", "useBranchAddress", "Print the branch's address")}
            {check("header", "showTaxNo", "Show our tax number")}
            {check("header", "showCrNo", "Show CR / registration no.")}
          </SideMore>

          <SideMore title="Headings" summary={`${KIND_LABEL[kind] ?? kind}: ${s.headings[kind]?.en || "the template's"}`}>
            <p className="text-[12.5px] text-ink-soft">Empty = the template&apos;s heading for the country (e.g. Tax Invoice). Per-document headings set under Documents win over these.</p>
            {def.kinds.map((k) => (
              <div key={k} className="grid grid-cols-2 gap-2">
                <Field label={`${KIND_LABEL[k] ?? k}`}><Input value={s.headings[k]?.en ?? ""} onChange={(e) => setHeading(k, "en", e.target.value)} maxLength={80} placeholder="Template's" /></Field>
                <Field label="Arabic"><Input dir="rtl" value={s.headings[k]?.ar ?? ""} onChange={(e) => setHeading(k, "ar", e.target.value)} maxLength={80} /></Field>
              </div>
            ))}
          </SideMore>

          <SideMore title="Labels and dates" summary={`Dates ${s.dateFormat}${Object.keys(s.labels).length ? ` · ${Object.keys(s.labels).length} label(s) changed` : ""}`}>
            <Field label="Date format">
              <Select value={s.dateFormat} onChange={(e) => setO((p) => ({ ...p, dateFormat: e.target.value as TemplateSettings["dateFormat"] }))}>
                <option value="dd MMM yyyy">01 Dec 2026</option><option value="dd/mm/yyyy">01/12/2026</option><option value="yyyy-mm-dd">2026-12-01</option>
              </Select>
            </Field>
            {LABELS.map(([k, ph]) => <Field key={k} label={ph}><Input value={s.labels[k] ?? ""} onChange={(e) => setLabel(k, e.target.value)} placeholder={ph} maxLength={60} /></Field>)}
          </SideMore>

          <SideMore title="Customer" summary="Address, tax number, phone">
            {check("party", "showAddress", "Show the customer's address")}
            {check("party", "showTaxNo", "Show the customer's tax number")}
            {check("party", "showPhone", "Show the customer's phone")}
            {check("party", "nationalAddress", "Saudi national address (building, district…)")}
          </SideMore>

          <SideMore title="Columns" summary="Which columns the items table has">
            {check("columns", "sku", "SKU / code")}
            {check("columns", "hsn", "HSN / SAC")}
            {check("columns", "discount", "Discount")}
            {check("columns", "serial", "Serial / IMEI under the item")}
            {check("columns", "unitPriceIncl", "Unit price including tax")}
            {check("columns", "taxPerLine", "Tax rate and amount per line")}
          </SideMore>

          <SideMore title="Totals and words" summary={`Words: ${s.totals.words}`}>
            <Field label="Amount in words">
              <Select value={s.totals.words} onChange={(e) => set("totals", "words", e.target.value as TemplateSettings["totals"]["words"])}>
                <option value="off">Off</option><option value="en">English</option><option value="ar">Arabic</option><option value="both">English and Arabic</option>
              </Select>
            </Field>
            {check("totals", "taxSummary", "Tax summary table")}
            {check("totals", "showPaidAndDue", "Show paid and balance due")}
          </SideMore>

          <SideMore title="Footer" summary={[s.footer.terms && "terms", s.footer.bank && "bank", s.footer.signature && "signature"].filter(Boolean).join(" · ") || "Nothing extra"}>
            <Field label="Terms and conditions"><Textarea rows={4} value={s.footer.terms ?? ""} onChange={(e) => set("footer", "terms", e.target.value)} maxLength={2000} /></Field>
            <Field label="Bank details"><Textarea rows={3} value={s.footer.bank ?? ""} onChange={(e) => set("footer", "bank", e.target.value)} maxLength={500} /></Field>
            <Field label="Footer text" hint="Empty = the business's invoice footer"><Textarea rows={2} value={s.footer.text ?? ""} onChange={(e) => set("footer", "text", e.target.value)} maxLength={500} /></Field>
            {check("footer", "signature", "Signature line")}
            {check("footer", "stamp", "Room for a stamp")}
          </SideMore>

          <SideMore title="QR code" summary={`${s.qr.kind} · ${s.qr.size}`}>
            <Locked why={locked("qr.kind")}>
              <Field label="QR">
                <Select value={s.qr.kind} disabled={!!locked("qr.kind")} onChange={(e) => set("qr", "kind", e.target.value as TemplateSettings["qr"]["kind"])}>
                  <option value="auto">As the country needs (ZATCA / e-invoice)</option><option value="zatca">ZATCA</option><option value="irn">India e-invoice (IRN)</option><option value="none">None</option>
                </Select>
              </Field>
            </Locked>
            <Field label="Size">
              <Select value={s.qr.size} onChange={(e) => set("qr", "size", e.target.value as TemplateSettings["qr"]["size"])}>
                <option value="small">Small</option><option value="normal">Normal</option><option value="large">Large</option>
              </Select>
            </Field>
          </SideMore>

          <SideMore title="Style" summary={`${s.style.accent} · ${s.style.density}${isA4 ? "" : ` · ${s.style.width} mm`}`}>
            <Field label="Colour">
              <div className="flex items-center gap-2">
                <input type="color" aria-label="Colour" value={s.style.accent} onChange={(e) => set("style", "accent", e.target.value)} className="h-[38px] w-14 rounded border border-line" />
                <Input value={s.style.accent} onChange={(e) => /^#[0-9a-fA-F]{0,6}$/.test(e.target.value) && set("style", "accent", e.target.value)} className="w-28 font-mono" />
              </div>
            </Field>
            <Field label="Text size">
              <Select value={s.style.density} onChange={(e) => set("style", "density", e.target.value as TemplateSettings["style"]["density"])}>
                <option value="compact">Compact</option><option value="normal">Normal</option><option value="large">Large</option>
              </Select>
            </Field>
            <Field label="Language">
              <Select value={s.style.language} onChange={(e) => set("style", "language", e.target.value as TemplateSettings["style"]["language"])}>
                <option value="en">English</option><option value="bilingual">English and Arabic</option><option value="ar">Arabic</option>
              </Select>
            </Field>
            {!isA4 && (
              <Field label="Paper width">
                <Select value={s.style.width} onChange={(e) => set("style", "width", Number(e.target.value) === 58 ? 58 : 80)}>
                  <option value={80}>80 mm</option><option value={58}>58 mm</option>
                </Select>
              </Field>
            )}
          </SideMore>

          <SideMore title="Versions" summary={`${versions.length} kept`}>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void restore("builtin")}>Reset to the built-in</Button>
            <ul className="flex flex-col">
              {versions.map((v) => (
                <li key={v.version} className="flex items-center gap-2 border-b border-line-soft py-1">
                  <span className="font-medium tabular-nums">v{v.version}</span>
                  <span className="flex-1 truncate text-[12.5px] text-ink-soft">{new Date(v.savedAt).toLocaleString(undefined, { timeZone: tz, dateStyle: "medium", timeStyle: "short" })}{v.by ? ` · ${v.by}` : ""}</span>
                  {v.version !== version ? <Button type="button" variant="ghost" disabled={busy} onClick={() => void restore(v.version)}>Restore</Button> : <span className="text-[12.5px] text-ink-soft">current</span>}
                </li>
              ))}
            </ul>
          </SideMore>
        </form>
      )}
      footer={(
        <div className="flex items-center gap-2">
          <span className="flex-1 text-[12.5px] text-ink-soft">{dirty ? "Not saved yet" : "Saved"}</span>
          <Button type="submit" form="tpl" disabled={busy || !dirty || !name.trim()} hotkey="Ctrl+S" data-hotkey="save">Save</Button>
        </div>
      )}>
      <div className="flex justify-center overflow-auto bg-[#e5e7eb] p-4">
        <div style={isA4 ? { zoom } : undefined} className={isA4 ? "" : "bg-white p-2 shadow"}>
          <PrintPreview><Component doc={doc} s={s} /></PrintPreview>
        </div>
      </div>
    </EditorLayout>
  );
}
