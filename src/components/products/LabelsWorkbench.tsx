"use client";
import { Fragment, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Alert, Button, Card, Field, Input, LinkButton, Select } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import {
  FALLBACK_TEMPLATE, MAX_LABELS_PER_ITEM, labelRunStorageKey, layoutLabel, pageOf, pagesFor, templateProblem,
  type LabelRunItem, type LabelTemplate, type SavedLabelTemplate,
} from "@/lib/labels";
import {
  generateBarcodesAction, labelCommandsAction, labelJobStatusAction, printLabelsOnPrinterAction, saveLabelTemplateAction, searchLabelItemsAction,
} from "@/app/(app)/products/labels/actions";
import type { LabelRow } from "@/lib/services/labels";
import { LabelPages, labelTotal } from "./LabelSheet";
import { LabelTemplateFields } from "./LabelTemplateFields";
import { num2, qty as fmtQty } from "@/lib/format";

type Row = LabelRow & { priceGroupId: number | null };
type Printer = { id: number; name: string; networked: boolean; profile: string };
/** A browser tab can't sensibly lay out more than this; a label printer repeats a label by itself, so it has no limit. */
const MAX_BROWSER_LABELS = 5000;
const MM_PX = 96 / 25.4;

const stripTemplate = (t: LabelTemplate & { id?: number | null; isDefault?: boolean }): LabelTemplate => { const { id: _i, isDefault: _d, ...rest } = t; void _i; void _d; return rest; };
const saveFile = (name: string, text: string) => {
  const url = URL.createObjectURL(new Blob([Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff)], { type: "application/octet-stream" }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
};

/**
 * Products › Print labels: the rows (item × how many, with a batch / expiry / price group of their own), the template
 * (and changes for this print only), a preview of the whole first page, what is wrong, and Print. Print sends exactly
 * what the preview shows.
 */
export function LabelsWorkbench({ initial, from, templates, startTemplateId, priceGroups, printers, canEditLayout, canGenerate, shop, sym, today }: {
  initial: LabelRow[]; from: string | null; templates: SavedLabelTemplate[]; startTemplateId: number | null; priceGroups: Array<{ id: number; name: string }>; printers: Printer[];
  canEditLayout: boolean; canGenerate: boolean; shop: string; sym: string; today: string;
}) {
  const [rows, setRows] = useState<Row[]>(() => initial.map((r) => ({ ...r, priceGroupId: null })));
  const [list, setList] = useState(templates);
  const first = list.find((t) => t.id === startTemplateId) ?? list.find((t) => t.isDefault) ?? list[0] ?? null;
  const [templateId, setTemplateId] = useState<number | null>(first?.id ?? null);
  const [t, setT] = useState<LabelTemplate>(() => (first ? stripTemplate(first) : FALLBACK_TEMPLATE));
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<LabelRow[]>([]);
  const [allN, setAllN] = useState("1");
  const [printerId, setPrinterId] = useState<number | null>(printers[0]?.id ?? null);
  const [saveAs, setSaveAs] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const seq = useRef(0);
  const ctx = useMemo(() => ({ shop, sym }), [shop, sym]);

  useEffect(() => {
    const term = q.trim(); const n = ++seq.current;
    if (!term) return;
    const h = setTimeout(async () => { const r = await searchLabelItemsAction({ q: term }); if (n === seq.current) setHits(r.ok ? r.data : []); }, 220);
    return () => clearTimeout(h);
  }, [q]);

  const saved = list.find((x) => x.id === templateId) ?? null;
  const dirty = saved ? JSON.stringify(stripTemplate(saved)) !== JSON.stringify(t) : false;
  const pickTemplate = (id: number) => { const x = list.find((y) => y.id === id); if (x) { setTemplateId(id); setT(stripTemplate(x)); } };

  const add = (v: LabelRow) => { setRows((xs) => (xs.some((x) => x.key === v.key) ? xs.map((x) => (x.key === v.key ? { ...x, qty: Math.min(MAX_LABELS_PER_ITEM, x.qty + 1) } : x)) : [...xs, { ...v, qty: 1, priceGroupId: null }])); setQ(""); setHits([]); };
  // a scanner types the code and presses Enter: the exact barcode / SKU is the first hit
  const addFirst = async () => { const term = q.trim(); if (!term) return; const r = hits.length ? hits : await searchLabelItemsAction({ q: term }).then((x) => (x.ok ? x.data : [])); if (r[0]) add(r[0]); else toast(`Nothing found for "${term}"`, "error"); };
  const patch = (key: string, p: Partial<Row>) => setRows((xs) => xs.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const clampQty = (n: number) => Math.max(0, Math.min(MAX_LABELS_PER_ITEM, Math.floor(n) || 0));
  const setAll = () => setRows((xs) => xs.map((x) => ({ ...x, qty: clampQty(Number(allN)) })));
  const useStock = () => setRows((xs) => xs.map((x) => (x.serial ? x : { ...x, qty: x.stock == null ? 0 : x.byWeight ? (Number(x.stock) > 0 ? 1 : 0) : clampQty(Math.ceil(Number(x.stock))) })));

  /** The rows as they print: the row's price group price in place of the normal price. */
  const items: LabelRunItem[] = useMemo(() => rows.map((r) => {
    const gp = r.priceGroupId != null ? r.groupPrices[String(r.priceGroupId)] : null;
    return {
      key: r.key, variationId: r.variationId, product: r.product, variation: r.variation, sku: r.sku, code: r.code, barcodeType: r.barcodeType ?? null,
      priceInc: gp?.inc ?? r.priceInc, priceExc: gp?.exc ?? r.priceExc, mrp: r.mrp ?? null, unit: r.unit ?? null, byWeight: !!r.byWeight,
      batch: r.batch || null, expiry: r.expiry || null, packed: r.packed || null, qty: r.qty,
    };
  }), [rows]);
  const total = labelTotal(items);
  const page = pageOf(t);
  const pages = pagesFor(t, total);
  const problem = templateProblem(t);

  // what is wrong, grouped: "Bars are thinner than 0.25 mm — Rice 5 kg, Sugar (+3 more)"
  const { warnings, foreign } = useMemo(() => {
    const by = new Map<string, string[]>();
    let foreign = 0;
    for (const it of items) {
      if (it.qty <= 0) continue;
      const l = layoutLabel(it, t, ctx);
      for (const w of l.warnings) by.set(w, [...(by.get(w) ?? []), it.variation ? `${it.product} - ${it.variation}` : it.product]);
      if (l.els.some((e) => e.kind === "text" && /[^\x20-\x7e]/.test(e.text))) foreign++;
    }
    return { warnings: [...by.entries()], foreign };
  }, [items, t, ctx]);

  const noBarcode = rows.filter((r) => !r.hasBarcode && !r.serial && r.variationId != null);
  const generate = () => start(async () => {
    const r = await generateBarcodesAction({ variationIds: noBarcode.map((x) => x.variationId!) });
    if (!r.ok) { toast(r.error.message, "error"); return; }
    setRows((xs) => xs.map((x) => (x.variationId != null && r.data[x.variationId] && !x.serial ? { ...x, code: r.data[x.variationId]!, hasBarcode: true } : x)));
    toast(`${Object.keys(r.data).length} barcode${Object.keys(r.data).length === 1 ? "" : "s"} made`);
  });

  const ready = () => {
    if (!total) { toast("Set how many labels to print", "error"); return false; }
    if (problem) { toast(problem.message, "error"); return false; }
    return true;
  };
  const print = () => {
    if (!ready()) return;
    if (total > MAX_BROWSER_LABELS) { toast(`That is ${total} labels — print up to ${MAX_BROWSER_LABELS} at a time from the browser`, "error"); return; }
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    try {
      // yesterday's runs are cleared; this one waits for its print tab
      for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k?.startsWith("labels.run.") && Date.now() - parseInt(k.slice(11, 19), 36) > 86_400_000) localStorage.removeItem(k); }
      localStorage.setItem(labelRunStorageKey(id), JSON.stringify({ template: t, items: items.filter((i) => i.qty > 0) }));
    } catch { toast("This browser would not keep the labels for the print tab — allow site storage and try again", "error"); return; }
    window.open(`/labels?run=${id}`, "_blank", "noopener");
  };
  const printer = printers.find((p) => p.id === printerId) ?? null;
  const toPrinter = () => {
    if (!ready() || !printer) return;
    start(async () => {
      setNote(null);
      const r = await printLabelsOnPrinterAction({ printerId: printer.id, template: t, items: items.filter((i) => i.qty > 0) });
      if (!r.ok) { toast(r.error.message, "error"); return; }
      if (r.data.skippedLines) setNote(`${r.data.skippedLines} line${r.data.skippedLines === 1 ? " was" : "s were"} left out: a label printer's own letters are English only. Use Print (browser) for labels in Malayalam, Hindi or Arabic.`);
      toast(`${r.data.labels} label${r.data.labels === 1 ? "" : "s"} sent to ${printer.name}`);
      for (let i = 0; i < 8; i++) {
        await new Promise((ok) => setTimeout(ok, 1500));
        const s = await labelJobStatusAction({ jobId: r.data.jobId });
        if (!s.ok || s.data.status === "printed") return;
        if (s.data.status === "failed" && s.data.error) { toast(`${printer.name}: ${s.data.error}`, "error"); return; }
      }
      toast(`${printer.name} has not taken the labels yet — is the shop PC (desktop app) running?`, "info");
    });
  };
  const download = () => {
    if (!ready() || !printer) return;
    start(async () => {
      const r = await labelCommandsAction({ printerId: printer.id, template: t, items: items.filter((i) => i.qty > 0) });
      if (r.ok) saveFile(r.data.fileName, r.data.commands); else toast(r.error.message, "error");
    });
  };

  const save = (name: string | null) => start(async () => {
    const r = await saveLabelTemplateAction(name == null && saved ? { ...t, id: saved.id } : { ...t, name: name ?? t.name });
    if (!r.ok) { toast(r.error.fieldErrors ? Object.values(r.error.fieldErrors)[0]?.[0] ?? r.error.message : r.error.message, "error"); return; }
    setList((xs) => [...xs.filter((x) => x.id !== r.data.id), r.data]);
    setTemplateId(r.data.id); setT(stripTemplate(r.data)); setSaveAs(null);
    toast(name == null ? "Template saved" : `Saved as "${r.data.name}"`);
  });

  // the preview: the whole first page, scaled to the panel
  const box = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(360);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => setBoxW(el.clientWidth));
    ro.observe(el); return () => ro.disconnect();
  }, []);
  const scale = Math.min(2.2, (boxW - 16) / (page.wMm * MM_PX));
  const sample: LabelRunItem = { key: "sample", variationId: null, product: "Sample product", variation: null, sku: "SKU0001", code: "2000000000015", priceInc: "120.00", priceExc: "101.69", batch: "B12", expiry: "2027-03-31", packed: today, qty: page.perPage };
  const shown = total ? items : [sample];

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_400px]">
      <Card>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="font-bold">Items</h2>
          <span className="text-[12px] text-ink-soft">{rows.length} item{rows.length === 1 ? "" : "s"} · {total} label{total === 1 ? "" : "s"}{from ? ` · from ${from}` : ""}</span>
          <span className="flex-1" />
          <span className="flex items-center gap-1 text-[12px] text-ink-soft">Set all to
            <Input type="number" min={0} max={MAX_LABELS_PER_ITEM} value={allN} onChange={(e) => setAllN(e.target.value)} className="!h-[28px] !w-16 text-right tabular-nums" aria-label="Labels for every item" />
            <Button type="button" variant="secondary" onClick={setAll} disabled={!rows.length}>Apply</Button>
          </span>
          <Button type="button" variant="secondary" onClick={useStock} disabled={!rows.length} title="As many labels as there is stock (weighed goods: one)">Use stock on hand</Button>
        </div>
        <div className="relative mb-2">
          <Input value={q} onChange={(e) => { setQ(e.target.value); if (!e.target.value.trim()) setHits([]); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addFirst(); } }}
            placeholder="Add a product — type its name or SKU, or scan its barcode" data-hotkey="search" />
          {hits.length > 0 && (
            <div className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-md border border-line bg-white shadow-lg">
              {hits.map((h) => <button key={h.key} type="button" onClick={() => add(h)} className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-sel">
                <span className="truncate">{h.product}{h.variation ? ` - ${h.variation}` : ""} <span className="font-mono text-[11px] text-ink-soft">{h.sku}</span></span><span className="tabular-nums text-ink-soft">{sym}{num2(h.priceInc)}</span>
              </button>)}
            </div>
          )}
        </div>
        {canGenerate && noBarcode.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-2 rounded border border-line bg-sel px-3 py-1.5 text-[12.5px]">
            <span>{noBarcode.length} item{noBarcode.length === 1 ? " has" : "s have"} no barcode — the SKU is printed in the bars instead.</span>
            <Button type="button" variant="secondary" onClick={generate} disabled={busy}>Generate for {noBarcode.length} item{noBarcode.length === 1 ? "" : "s"} without a barcode</Button>
          </div>
        )}
        {rows.length === 0 ? <p className="py-6 text-center text-[13px] text-ink-soft">No items yet. Tick products on the product list and choose Print labels, open a purchase and choose Print labels, or search above.</p> : (
          <table className="dt">
            <thead><tr><th>Item</th><th>In the bars</th><th className="text-right">Price</th><th className="text-right">Stock</th><th className="w-24 text-right">Labels</th><th className="w-16" /></tr></thead>
            <tbody>{rows.map((r) => {
              const it = items.find((x) => x.key === r.key)!;
              const name = r.variation ? `${r.product} - ${r.variation}` : r.product;
              const sub = [r.batch && `Batch ${r.batch}`, r.expiry && `Exp ${r.expiry}`, r.packed && `Pkd ${r.packed}`, r.priceGroupId != null && priceGroups.find((g) => g.id === r.priceGroupId)?.name].filter(Boolean).join(" · ");
              return (
                <Fragment key={r.key}>
                  <tr className={r.qty === 0 ? "opacity-55" : ""}>
                    <td>{name}{sub && <div className="text-[11px] text-ink-soft">{sub}</div>}</td>
                    <td className="font-mono text-[12px]">{r.code ? <>{r.code}{!r.hasBarcode && <span className="ml-1 font-sans text-[11px] text-ink-soft">SKU</span>}{r.serial && <span className="ml-1 font-sans text-[11px] text-ink-soft">IMEI / serial</span>}</> : <span className="font-sans text-red-700">nothing — add a SKU or barcode</span>}</td>
                    <td className="text-right tabular-nums">{sym}{num2(it.priceInc)}</td>
                    <td className="text-right tabular-nums text-ink-soft">{r.stock == null || r.serial ? "—" : fmtQty(r.stock)}</td>
                    <td className="text-right"><Input type="number" min={0} max={MAX_LABELS_PER_ITEM} value={r.qty} onChange={(e) => patch(r.key, { qty: clampQty(Number(e.target.value)) })} onFocus={(e) => e.currentTarget.select()} className="!w-20 text-right tabular-nums" aria-label={`Labels of ${name}`} title="0 = skip this item" /></td>
                    <td className="whitespace-nowrap text-right">
                      <button type="button" onClick={() => setOpen(open === r.key ? null : r.key)} aria-expanded={open === r.key} className="px-1.5 text-[12px] font-semibold text-accent hover:underline" title="Batch, expiry, packed-on date, price group for this row">{open === r.key ? "Done" : "Change"}</button>
                      <button type="button" onClick={() => setRows((xs) => xs.filter((x) => x.key !== r.key))} className="px-1 text-ink-soft hover:text-red-700" aria-label={`Remove ${name}`}>✕</button>
                    </td>
                  </tr>
                  {open === r.key && (
                    <tr><td colSpan={6} className="!bg-zebra">
                      <div className="grid grid-cols-2 gap-2 py-1 md:grid-cols-4">
                        <Field label="Batch / lot"><Input value={r.batch ?? ""} maxLength={60} onChange={(e) => patch(r.key, { batch: e.target.value })} /></Field>
                        <Field label="Expiry date"><Input type="date" value={r.expiry ?? ""} onChange={(e) => patch(r.key, { expiry: e.target.value })} /></Field>
                        <Field label="Packed on"><div className="flex gap-1"><Input type="date" value={r.packed ?? ""} onChange={(e) => patch(r.key, { packed: e.target.value })} /><Button type="button" variant="ghost" onClick={() => patch(r.key, { packed: today })}>Today</Button></div></Field>
                        {priceGroups.length > 0 && <Field label="Price from"><Select value={r.priceGroupId ?? ""} onChange={(e) => patch(r.key, { priceGroupId: e.target.value ? Number(e.target.value) : null })}>
                          <option value="">Normal price</option>{priceGroups.map((g) => <option key={g.id} value={g.id} disabled={!r.groupPrices[String(g.id)]}>{g.name}{r.groupPrices[String(g.id)] ? ` — ${sym}${num2(r.groupPrices[String(g.id)]!.inc)}` : " — not set"}</option>)}
                        </Select></Field>}
                      </div>
                      <p className="pb-1 text-[11.5px] text-ink-soft">These print only when the template has the Batch, Expiry date or Packed on line switched on.</p>
                    </td></tr>
                  )}
                </Fragment>
              );
            })}</tbody>
          </table>
        )}
      </Card>

      <div className="flex flex-col gap-3">
        <Card>
          <div className="mb-2 flex items-center gap-2"><h2 className="font-bold">Template</h2>{dirty && <span className="rounded bg-sel px-1.5 py-0.5 text-[11px] font-semibold text-accent">changed for this print</span>}</div>
          {list.length ? (
            <Select value={templateId ?? ""} onChange={(e) => pickTemplate(Number(e.target.value))} aria-label="Label template">
              {list.map((x) => <option key={x.id} value={x.id}>{x.name}{x.isDefault ? " (default)" : ""}</option>)}
            </Select>
          ) : <p className="text-[12.5px] text-ink-soft">No saved templates yet — this is a 50 × 25 mm roll label. {canEditLayout ? <a href="/settings/labels" className="font-semibold text-accent hover:underline">Add your label sizes</a> : "An admin can add the shop's label sizes in Settings › Labels."}</p>}
          <details className="mt-2 rounded border border-line">
            <summary className="cursor-pointer select-none px-3 py-1.5 text-[13px] font-semibold text-accent">Change for this print</summary>
            <div className="border-t border-line-soft p-3"><LabelTemplateFields value={t} onChange={setT} /></div>
          </details>
          {problem && <div className="mt-2"><Alert>{problem.message}</Alert></div>}
          {canEditLayout && (dirty || !saved) && (
            <div className="mt-2 flex flex-wrap gap-2">
              {saved && <Button type="button" variant="secondary" onClick={() => save(null)} disabled={busy || !!problem}>Save to “{saved.name}”</Button>}
              <Button type="button" variant="secondary" onClick={() => setSaveAs(saved ? `${saved.name} (2)` : "My labels")} disabled={busy || !!problem}>Save as template…</Button>
            </div>
          )}
          {!canEditLayout && dirty && <p className="mt-2 text-[11.5px] text-ink-soft">Your changes are used for this print only. Saving templates is for admins (Settings › Labels).</p>}
        </Card>

        <Card>
          <div className="mb-2 flex items-baseline gap-2"><h2 className="font-bold">Preview</h2>
            <span className="text-[12px] text-ink-soft">{total ? `page 1 of ${pages} · ${page.perPage} label${page.perPage === 1 ? "" : "s"} a ${t.media === "sheet" ? "page" : "row"}` : "a sample — add items to see yours"}</span>
          </div>
          <div ref={box} className="overflow-hidden rounded bg-zebra p-2">
            <div style={{ width: page.wMm * MM_PX * scale, height: page.hMm * MM_PX * scale }}>
              <div className="[&_.label-page]:shadow-sm [&_.label-slot]:outline [&_.label-slot]:outline-1 [&_.label-slot]:outline-dashed [&_.label-slot]:outline-slate-300" style={{ transform: `scale(${scale})`, transformOrigin: "top left", width: `${page.wMm}mm` }}>
                <LabelPages items={shown} t={t} ctx={ctx} onlyPage={0} />
              </div>
            </div>
          </div>
          {warnings.length > 0 && (
            <ul className="mt-2 flex flex-col gap-1 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-[12.5px] text-amber-900">
              {warnings.map(([w, names]) => <li key={w}><b>{w}</b> — {names.slice(0, 3).join(", ")}{names.length > 3 ? ` (+${names.length - 3} more)` : ""}</li>)}
            </ul>
          )}
          <div className="mt-3 flex flex-col gap-2">
            <Button type="button" className="w-full justify-center" onClick={print} disabled={!total} hotkey="Ctrl+P">Print {total || ""} label{total === 1 ? "" : "s"}</Button>
            {printers.length > 0 && (
              <div className="rounded border border-line p-2">
                <div className="mb-1 text-[12px] font-semibold text-ink-soft">Label printer</div>
                <div className="flex gap-1.5">
                  <Select value={printerId ?? ""} onChange={(e) => setPrinterId(Number(e.target.value))} aria-label="Label printer" className="min-w-0 flex-1">{printers.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.profile.toUpperCase()})</option>)}</Select>
                  <Button type="button" variant="money" onClick={toPrinter} disabled={busy || !total || t.media !== "roll" || !printer?.networked} title={!printer?.networked ? "This printer has no network address — use Download .prn" : undefined}>Print on it</Button>
                  <Button type="button" variant="secondary" onClick={download} disabled={busy || !total || t.media !== "roll"} title="The printer's commands as a file">Download .prn</Button>
                </div>
                {t.media !== "roll" && <p className="mt-1 text-[11.5px] text-ink-soft">A label printer needs a roll template — this one is a sheet.</p>}
                {t.media === "roll" && foreign > 0 && <p className="mt-1 text-[11.5px] text-amber-800">{foreign} item{foreign === 1 ? " has" : "s have"} words that are not in English letters (or the {sym} sign). A label printer&apos;s own letters can&apos;t print them: those lines are left out and the price prints with the currency code. The barcode and English lines print as shown. Use Print above for the full label.</p>}
                {note && <div className="mt-1"><Alert tone="info">{note}</Alert></div>}
              </div>
            )}
          </div>
        </Card>
      </div>

      {saveAs != null && (
        <Modal title="Save as a new template" onClose={() => setSaveAs(null)} width="w-[400px]">
          <form onSubmit={(e) => { e.preventDefault(); save(saveAs); }} className="flex flex-col gap-3">
            <Field label="Template name" required><Input value={saveAs} onChange={(e) => setSaveAs(e.target.value)} maxLength={60} autoFocus /></Field>
            <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => setSaveAs(null)}>Cancel</Button><Button type="submit" disabled={busy || !saveAs.trim()}>Save</Button></div>
          </form>
        </Modal>
      )}
      <LinkButton href="/settings/labels" variant="ghost" className={canEditLayout ? "lg:col-span-2 lg:justify-self-end" : "hidden"}>Label templates and scale labels (Settings)</LinkButton>
    </div>
  );
}
