"use client";
import { useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button, Checkbox, Field, Input, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideMore } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/useConfirm";
import { PrintPreview } from "@/components/print/auto-print";
import { templateDef, type TemplateKey } from "@/components/print/templates";
import type { DocKind, PrintDoc } from "@/lib/print/doc";
import { COLUMN_KEYS, COLUMN_LABEL, DARKNESS, DARKNESS_LABEL, FIELD_FLAG, FIELD_LABEL, SECTION_LABEL, arrangeMove, arrangeOwnRow, orderKeys, resolveSettings, toGrid, type ColumnKey, type Darkness, type SectionKey, type TemplateOverrides, type TemplateSettings } from "@/lib/print/settings";
import { PLACEHOLDERS } from "@/lib/print/html";
import { SortList, moveItem } from "./SortList";
import { ArrangeProvider, moveKey, type Align, type Drop } from "@/components/print/arrange";

/** Where the QR goes, on a sample bill that has none (the real one is drawn from the bill's ZATCA / e-invoice data). */
const QR_PLACEHOLDER = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="2" y="2" width="96" height="96" rx="4" fill="#f8fafc" stroke="#94a3b8" stroke-width="2" stroke-dasharray="6 4"/><g fill="#94a3b8"><rect x="12" y="12" width="22" height="22"/><rect x="66" y="12" width="22" height="22"/><rect x="12" y="66" width="22" height="22"/></g><text x="50" y="50" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700" fill="#475569">QR</text><text x="50" y="64" text-anchor="middle" font-family="sans-serif" font-size="8" fill="#64748b">prints here</text></svg>`;
import { restorePrintTemplateAction, savePrintTemplateAction } from "@/app/(app)/settings/print-templates/actions";

type Version = { version: number; savedAt: string; by: string };
type Sec = Exclude<keyof TemplateSettings, "headings" | "labels" | "dateFormat" | "layout">;
type Layout = TemplateSettings["layout"];

/** Column visibility that is a template switch (columns.*), not a Layout hide. */
const COLUMN_SWITCH: Partial<Record<ColumnKey, keyof TemplateSettings["columns"]>> = { sku: "sku", hsn: "hsn", discount: "discount", tax: "taxPerLine" };
const ALWAYS_COLUMNS: ColumnKey[] = ["item", "qty", "amount"];
const inOrder = <K extends string>(own: readonly K[], picked: readonly string[]): K[] => [...new Set([...(picked.filter((k) => (own as readonly string[]).includes(k)) as K[]), ...own])];

const KIND_LABEL: Partial<Record<DocKind, string>> = {
  sale_invoice: "Sales invoice", pos_bill: "POS bill", credit_note: "Credit note", debit_note: "Debit note", advance_invoice: "Advance invoice", quotation: "Quotation", sales_order: "Sales order",
  delivery_note: "Delivery note", purchase_order: "Purchase order", goods_received: "Goods received", purchase_return: "Purchase return",
};
const LABELS: Array<[string, string]> = [["number", "Invoice no."], ["date", "Date"], ["due", "Due date"], ["reference", "Reference"], ["item", "Item"], ["qty", "Qty"], ["rate", "Rate / price name (MRP, JRP…)"], ["grand", "Grand total"], ["words", "Amount in words"]];

/** A key the template's country fixes: greyed, with the reason. */
function Locked({ why, children }: { why?: string; children: ReactNode }) {
  return why ? <div title={why} className="opacity-60">{children}<p className="text-[12px] text-ink-soft">Fixed: {why}</p></div> : <>{children}</>;
}

/**
 * Settings › Print templates › a company template: the settings on the right, the template drawn live on a sample
 * (the latest bill, or a made-up one) in the middle. Save keeps a new version; locked keys show greyed with the reason.
 */
export function TemplateEditor({ id, baseKey, name: name0, version, settings, versions, sample, tz, shopDarkness }: {
  id: number; baseKey: TemplateKey; name: string; version: number; settings: TemplateOverrides; versions: Version[]; sample: PrintDoc; tz: string; /** Settings › Printers: what prints when the template has no darkness of its own */ shopDarkness: Darkness;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const { ask: confirm, confirmDialog } = useConfirm();
  const def = templateDef(baseKey);
  const [name, setName] = useState(name0);
  const [o, setO] = useState<TemplateOverrides>(settings);
  const [kind, setKind] = useState<DocKind>(def.kinds.includes(sample.kind) ? sample.kind : def.kinds[0]!);
  const [zoom, setZoom] = useState(def.paper === "a4" ? 0.7 : 1);
  // The whole width of an A4 page shows on a phone at 40%.
  useEffect(() => {
    if (def.paper !== "a4" || !window.matchMedia("(max-width: 639px)").matches) return;
    const f = requestAnimationFrame(() => setZoom(0.4));
    return () => cancelAnimationFrame(f);
  }, [def.paper]);
  const s = useMemo(() => resolveSettings(def.defaults, o, def.locks, shopDarkness), [def, o, shopDarkness]);
  const locked = (key: string) => def.locks.find((l) => l.key === key)?.reason;
  const dirty = name !== name0 || JSON.stringify(o) !== JSON.stringify(settings);

  const set = <S extends Sec, K extends keyof TemplateSettings[S]>(sec: S, key: K, value: TemplateSettings[S][K]) =>
    setO((p) => ({ ...p, [sec]: { ...(p[sec] as object | undefined), [key]: value } }));
  // "" = no darkness of its own: the shop's (Settings › Printers)
  const setDarkness = (v: string) => setO((p) => {
    const { darkness: _own, ...style } = p.style ?? {};
    void _own;
    return { ...p, style: v ? { ...style, darkness: v as Darkness } : style };
  });
  const setHeading = (k: DocKind, part: "en" | "ar", v: string) => setO((p) => {
    const cur = { en: s.headings[k]?.en ?? "", ar: s.headings[k]?.ar ?? "", ...(p.headings?.[k] ?? {}) };
    const next = { ...cur, [part]: v };
    const h = { ...(p.headings ?? {}) };
    if (!next.en && !next.ar) delete h[k]; else h[k] = { en: next.en, ...(next.ar ? { ar: next.ar } : {}) };
    return { ...p, headings: h };
  });
  const setLayout = <K extends keyof Layout>(key: K, value: Layout[K]) => setO((p) => ({ ...p, layout: { ...p.layout, [key]: value } }));
  const toggleIn = <K extends string>(list: readonly K[], k: K) => (list.includes(k) ? list.filter((x) => x !== k) : [...list, k]);

  // Layout: the template's sections and the items table's columns, in the company's order
  const sections = orderKeys<SectionKey>(def.sections, s.layout.order);
  const grid = toGrid<string>(sections, s.layout.join, s.layout.stack);
  const sectionItems = sections.map((k) => ({ key: k, label: SECTION_LABEL[k], shown: !s.layout.hidden.includes(k), fixed: def.required?.includes(k) ? "Always printed: the country needs it on this document" : undefined }));
  const saudiGrid = baseKey === "a4.saudi-grid" || baseKey === "a4.saudi-grid-ar";
  const ownColumns: readonly ColumnKey[] = def.paper === "thermal" ? ["item", "qty", "rate", "amount"] : baseKey === "a4.saudi" ? COLUMN_KEYS.filter((k) => k !== "sku" && k !== "hsn") : saudiGrid ? COLUMN_KEYS.filter((k) => k !== "hsn") : COLUMN_KEYS;
  const columns = inOrder<ColumnKey>(ownColumns, s.layout.columns);
  const columnItems = columns.map((k) => {
    const sw = COLUMN_SWITCH[k];
    const lock = sw ? locked(`columns.${sw}`) : undefined;
    const zatca = (baseKey === "a4.saudi" || saudiGrid) && (k === "tax" || k === "taxable") ? "ZATCA: VAT columns on a tax invoice" : undefined;
    return {
      key: k, label: COLUMN_LABEL[k],
      shown: sw ? Boolean(s.columns[sw]) : !s.layout.hiddenColumns.includes(k),
      fixed: ALWAYS_COLUMNS.includes(k) ? "Always printed" : lock ?? zatca,
    };
  });
  const toggleColumn = (k: ColumnKey) => {
    const sw = COLUMN_SWITCH[k];
    if (sw) set("columns", sw, !s.columns[sw]);
    else setLayout("hiddenColumns", toggleIn(s.layout.hiddenColumns, k));
  };
  const insertTag = (which: "header" | "footer", tag: string) => {
    const cur = (which === "header" ? s.header.html : s.footer.html) ?? "";
    set(which, "html", `${cur}{{${tag}}}`);
  };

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

  // the sample bill may have no QR (no ZATCA / e-invoice): show where it would print, marked as a placeholder
  const qrKind = s.qr.kind === "zatca" || s.qr.kind === "irn" ? s.qr.kind : sample.tax.zatca ? "zatca" : "irn";
  const doc: PrintDoc = { ...sample, kind, qr: sample.qr ?? (s.qr.kind === "none" ? null : { kind: qrKind, svg: QR_PLACEHOLDER }) };

  // drag and arrange on the preview itself (components/print/arrange.tsx)
  const hideField = (k: string) => {
    const flag = FIELD_FLAG[k];
    if (flag && !locked(`${flag[0]}.${flag[1]}`)) set(flag[0] as Sec, flag[1] as never, false as never);
    else if (!s.layout.hiddenFields.includes(k)) setLayout("hiddenFields", [...s.layout.hiddenFields, k]);
  };
  const arrange = {
    sectionLabel: (k: string) => SECTION_LABEL[k as SectionKey] ?? k,
    moveSection: (from: string, to: string, pos: Drop) => setO((p) => {
      const r = arrangeMove(sections, s.layout.join, s.layout.stack, from, to, pos);
      return { ...p, layout: { ...p.layout, ...r } };
    }),
    hideSection: (k: string) => setLayout("hidden", toggleIn(s.layout.hidden, k)),
    // the active one again = back to the template's own place
    alignSection: (k: string, a: Align) => { const next = { ...s.layout.align }; if (next[k] === a) delete next[k]; else next[k] = a; setLayout("align", next); },
    sectionAlign: (k: string) => s.layout.align[k] ?? null,
    joined: (k: string) => grid.some((row) => (row.length > 1 || row[0]!.length > 1) && row.some((col) => col.includes(k))),
    ownRow: (k: string) => setO((p) => ({ ...p, layout: { ...p.layout, ...arrangeOwnRow(sections, s.layout.join, s.layout.stack, k) } })),
    required: def.required ?? [],
    moveColumn: (from: string, to: string, after: boolean) => setLayout("columns", moveKey(columns, from as ColumnKey, to as ColumnKey, after)),
    hideColumn: (k: string) => toggleColumn(k as ColumnKey),
    fixedColumns: columnItems.filter((c) => c.fixed).map((c) => c.key),
    setColumnWidth: (k: string, pct: number | null) => { const next = { ...s.layout.widths }; if (pct === null) delete next[k]; else next[k] = pct; setLayout("widths", next); },
    hideField,
    fieldLabel: (k: string) => FIELD_LABEL[k] ?? k,
  };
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
          <Select aria-label="Preview as" value={kind} onChange={(e) => setKind(e.target.value as DocKind)} className="w-44 max-sm:!w-28">
            {def.kinds.map((k) => <option key={k} value={k}>{KIND_LABEL[k] ?? k}</option>)}
          </Select>
          {isA4 && (
            <Select aria-label="Zoom" value={zoom} onChange={(e) => setZoom(Number(e.target.value))} className="w-24 max-sm:!w-[84px]">
              {[0.4, 0.5, 0.6, 0.7, 0.85, 1].map((z) => <option key={z} value={z}>{Math.round(z * 100)}%</option>)}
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

          <SideMore title="Header" summary={s.header.mode === "letterhead" ? "Letterhead image" : s.header.mode === "html" ? "My own HTML" : `Logo · ${s.header.lines.length} extra line(s)`} defaultOpen>
            <Field label="Top of the page">
              <Select value={s.header.mode} onChange={(e) => set("header", "mode", e.target.value as TemplateSettings["header"]["mode"])}>
                <option value="logo">Logo, name and address</option>
                <option value="letterhead">My letterhead image</option>
                <option value="html">My own HTML</option>
              </Select>
            </Field>
            {s.header.mode === "letterhead" && <Field label="Letterhead image link" hint="A wide image, about 2100 × 380 px"><Input value={s.header.letterheadUrl ?? ""} onChange={(e) => set("header", "letterheadUrl", e.target.value)} placeholder="https://…" /></Field>}
            {s.header.mode === "html" && (
              <HtmlField value={s.header.html ?? ""} onChange={(v) => set("header", "html", v)} onTag={(t) => insertTag("header", t)}
                hint="Your header as HTML: tables, images (https links), inline styles. Scripts and forms are removed." />
            )}
            {s.header.mode !== "letterhead" && <Field label="Logo link" hint={s.header.mode === "html" ? "Used by {{logo}}. Empty = the business logo" : "Empty = the business logo"}><Input value={s.header.logoUrl ?? ""} onChange={(e) => set("header", "logoUrl", e.target.value)} placeholder="https://…" /></Field>}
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

          <SideMore title="Layout" summary={`${sectionItems.filter((i) => i.shown).length} sections · ${columnItems.filter((i) => i.shown).length} columns`} defaultOpen>
            <p className="text-[12.5px] text-ink-soft">Drag a row by ⠿ (or use ↑ ↓) to change the order on the page. Hide what you don&apos;t want printed.</p>
            <div className="text-[13px] font-semibold">Page sections</div>
            <SortList label="Page sections" items={sectionItems}
              onMove={(a, b) => setLayout("order", moveItem(sections, a, b))}
              onToggle={(k) => setLayout("hidden", toggleIn(s.layout.hidden, k as SectionKey))} />
            <div className="mt-2 text-[13px] font-semibold">Items table columns</div>
            <SortList label="Items table columns" items={columnItems}
              onMove={(a, b) => setLayout("columns", moveItem(columns, a, b))}
              onToggle={(k) => toggleColumn(k as ColumnKey)} />
            {check("columns", "serial", "Serial / IMEI under the item")}
            {!isA4 && check("columns", "category", "Category under the item")}
            {isA4 && check("columns", "unitPriceIncl", "Unit price including tax")}
            {Object.keys(s.layout.widths).length > 0 && (
              <Button type="button" variant="ghost" onClick={() => setLayout("widths", {})}>Column widths as the template</Button>
            )}
            {s.layout.join.length + s.layout.stack.length + Object.keys(s.layout.align).length > 0 && (
              <Button type="button" variant="ghost" onClick={() => setO((p) => ({ ...p, layout: { ...p.layout, join: [], stack: [], align: {} } }))}>Every section on its own row</Button>
            )}
            <div className="mt-2 text-[13px] font-semibold">Hidden fields</div>
            {s.layout.hiddenFields.length ? (
              <ul className="flex flex-col gap-1">
                {s.layout.hiddenFields.map((k) => (
                  <li key={k} className="flex items-center gap-2 rounded border border-line bg-white px-2 py-1 text-[13px]">
                    <span className="flex-1 truncate text-ink-soft line-through">{FIELD_LABEL[k] ?? k}</span>
                    <button type="button" className="rounded px-1.5 py-0.5 text-[12px] text-brand hover:bg-line-soft" onClick={() => setLayout("hiddenFields", s.layout.hiddenFields.filter((x) => x !== k))} aria-label={`Show ${FIELD_LABEL[k] ?? k}`}>Show</button>
                  </li>
                ))}
              </ul>
            ) : <p className="text-[12.5px] text-ink-soft">None. Point at a field on the page (customer phone, branch, a totals row…) and press its red − to take it off.</p>}
            {o.layout && Object.keys(o.layout).length > 0 && (
              <Button type="button" variant="ghost" onClick={() => setO((p) => { const { layout: _drop, ...rest } = p; void _drop; return rest; })}>Back to the template&apos;s layout</Button>
            )}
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

          <SideMore title="Footer" summary={[s.footer.html && "HTML", s.footer.terms && "terms", s.footer.bank && "bank", s.footer.signature && "signature"].filter(Boolean).join(" · ") || "Nothing extra"}>
            <Field label="Terms and conditions"><Textarea rows={4} value={s.footer.terms ?? ""} onChange={(e) => set("footer", "terms", e.target.value)} maxLength={2000} /></Field>
            <Field label="Bank details"><Textarea rows={3} value={s.footer.bank ?? ""} onChange={(e) => set("footer", "bank", e.target.value)} maxLength={500} /></Field>
            <Field label="Footer text" hint="Empty = the business's invoice footer"><Textarea rows={2} value={s.footer.text ?? ""} onChange={(e) => set("footer", "text", e.target.value)} maxLength={500} /></Field>
            <HtmlField label="Footer HTML" value={s.footer.html ?? ""} onChange={(v) => set("footer", "html", v)} onTag={(t) => insertTag("footer", t)}
              hint="Optional. When filled, it prints at the bottom in place of the footer text." />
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

          <SideMore title="Style" summary={`${s.style.accent} · ${s.style.font} · ${s.style.density}${isA4 ? "" : ` · ${s.style.width} mm · ${DARKNESS_LABEL[s.style.darkness]}`}${s.style.css ? " · own CSS" : ""}`}>
            {isA4 && (<>
              <Colour label="Main colour" hint="Heading, lines under the header, grand total" value={s.style.accent} onChange={(v) => set("style", "accent", v)} />
              <Colour label="Text" value={s.style.ink} onChange={(v) => set("style", "ink", v)} />
              <Colour label="Light text" value={s.style.muted} onChange={(v) => set("style", "muted", v)} />
              <Colour label="Lines and borders" value={s.style.line} onChange={(v) => set("style", "line", v)} />
              <Colour label="Table heading background" value={s.style.headBg} onChange={(v) => set("style", "headBg", v)} />
            </>)}
            <Field label="Font">
              <Select value={s.style.font} onChange={(e) => set("style", "font", e.target.value as TemplateSettings["style"]["font"])}>
                <option value="sans">Sans (clean)</option><option value="serif">Serif (classic)</option><option value="mono">Monospace (receipt)</option><option value="condensed">Condensed (narrow)</option>
              </Select>
            </Field>
            {isA4 && (
              <Field label="Page margin" hint="Millimetres, 4–30">
                <Input type="number" min={4} max={30} value={s.style.margin} onChange={(e) => { const v = Math.round(Number(e.target.value)); if (v >= 4 && v <= 30) set("style", "margin", v); }} className="w-28" />
              </Field>
            )}
            <Field label="Text size">
              <Select value={s.style.density} onChange={(e) => set("style", "density", e.target.value as TemplateSettings["style"]["density"])}>
                <option value="compact">Compact</option><option value="normal">Normal</option><option value="large">Large</option>
              </Select>
            </Field>
            <Locked why={locked("style.language")}>
              <Field label="Language">
                <Select value={s.style.language} disabled={!!locked("style.language")} onChange={(e) => set("style", "language", e.target.value as TemplateSettings["style"]["language"])}>
                  <option value="en">English</option><option value="bilingual">English and Arabic</option><option value="ar">Arabic</option>
                </Select>
              </Field>
            </Locked>
            {!isA4 && (
              <Field label="Paper width">
                <Select value={s.style.width} onChange={(e) => set("style", "width", Number(e.target.value) === 58 ? 58 : 80)}>
                  <option value={80}>80 mm</option><option value={58}>58 mm</option>
                </Select>
              </Field>
            )}
            {!isA4 && (
              <Field label="Print darkness" hint="Set it for every receipt under Settings › Printers. Pick one here only if this template needs its own.">
                <Select value={o.style?.darkness ?? ""} onChange={(e) => setDarkness(e.target.value)}>
                  <option value="">{`Same as Settings › Printers (${DARKNESS_LABEL[shopDarkness]})`}</option>
                  {DARKNESS.map((d) => <option key={d} value={d}>{DARKNESS_LABEL[d]}</option>)}
                </Select>
              </Field>
            )}
          </SideMore>

          <SideMore title="Custom CSS" summary={s.style.css ? `${s.style.css.split("\n").length} line(s)` : "None"}>
            <p className="text-[12.5px] text-ink-soft">For anything the settings above don&apos;t cover. Rules apply only inside the printed page, e.g. <code>.items th {"{"} background: #fde68a; {"}"}</code> or <code>.a4 {"{"} font-size: 13px; {"}"}</code>. Imports and scripts are removed.</p>
            <Textarea rows={8} value={s.style.css ?? ""} onChange={(e) => set("style", "css", e.target.value)} maxLength={20000} className="font-mono text-[12px]" spellCheck={false} />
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
      <div className="bg-[#e5e7eb]">
        <p className="px-4 pt-3 text-center max-sm:hidden text-[12.5px] text-ink-soft">Drag a part of the page onto another: its left or right edge = a new column beside it; its top or bottom half = above / below it (in the same column when it sits beside others). Pull the edge between columns, or the right edge of a table heading, for width. Point at a part for ⇤ ↔ ⇥ and Hide, at a field for its red −. All come back under Layout.</p>
        <div className="flex [justify-content:safe_center] overflow-auto p-4">
          <div style={isA4 ? { zoom } : undefined} className={isA4 ? "" : "bg-white p-2 shadow"}>
            <PrintPreview><ArrangeProvider value={arrange}><Component doc={doc} s={s} /></ArrangeProvider></PrintPreview>
          </div>
        </div>
      </div>
    </EditorLayout>
  );
}

/** A colour picker with its hex code. */
function Colour({ label, hint, value, onChange }: { label: string; hint?: string; value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  return (
    <Field label={label} hint={hint}>
      <div className="flex items-center gap-2">
        <input type="color" aria-label={label} value={value} onChange={(e) => { onChange(e.target.value); setText(e.target.value); }} className="h-[38px] w-14 rounded border border-line" />
        <Input aria-label={`${label} code`} value={text} onChange={(e) => { const v = e.target.value; if (/^#[0-9a-fA-F]{0,6}$/.test(v)) { setText(v); if (v.length === 7) onChange(v); } }} className="w-28 font-mono" />
      </div>
    </Field>
  );
}

/** The company's HTML (header / footer) with the fill-in fields it may use. */
function HtmlField({ label = "Header HTML", hint, value, onChange, onTag }: { label?: string; hint: string; value: string; onChange: (v: string) => void; onTag: (tag: string) => void }) {
  return (
    <Field label={label} hint={hint}>
      <div className="flex flex-col gap-1.5">
        <Textarea rows={8} value={value} onChange={(e) => onChange(e.target.value)} maxLength={60000} spellCheck={false} className="font-mono text-[12px]"
          placeholder={'<table style="width:100%"><tr>\n  <td><img src="{{logo}}" style="height:60px"></td>\n  <td style="text-align:right"><b>{{name}}</b><br>{{address}}<br>{{tax_label}}: {{tax_no}}</td>\n</tr></table>'} />
        <div className="flex flex-wrap gap-1">
          {PLACEHOLDERS.map(([k, what]) => (
            <button key={k} type="button" title={what} onClick={() => onTag(k)} className="rounded border border-line px-1.5 py-0.5 font-mono text-[11.5px] text-ink-soft hover:bg-line-soft">{`{{${k}}}`}</button>
          ))}
        </div>
      </div>
    </Field>
  );
}
