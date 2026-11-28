"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Decimal from "decimal.js";
import { Alert, Badge, Button } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { parseCsv, toCsv } from "@/lib/csv";
import { saveBlob } from "@/lib/download";
import { cleanPrice, GROUP_SUFFIX, PRICE_HEAD } from "@/lib/price-update-shape";
import { isZip, readXlsx, writeXlsx } from "@/lib/xlsx";
import type { PriceListQuery, PriceRow } from "@/lib/services/price-update";
import { applyPriceFileAction, exportPricesAction, previewPriceFileAction, savePriceChangesAction } from "@/app/(app)/inventory/prices/actions";

/**
 * Inventory › Price update, client side (modules/pricing.md §Price update). The provider sits above the filters and the
 * grid, so edits survive a new search / filter / sort (the grid under it is re-rendered by the server): every edit is
 * kept here, marked in the grid, and saved together from the floating button (or Ctrl+S).
 */

/** A price field of a row: the purchase price, the selling price, or a price group (its id). */
export type PriceField = "purchase" | "sell" | `${number}`;
type Edit = { productId: number; values: Partial<Record<PriceField, string>> };
type Ctx = {
  sym: string;
  /** what the field shows now: the unsaved edit, else what was saved here, else the row's value */
  value: (r: PriceRow, f: PriceField) => string;
  edited: (r: PriceRow, f: PriceField) => boolean;
  invalid: (r: PriceRow, f: PriceField) => boolean;
  set: (r: PriceRow, f: PriceField, v: string) => void;
  revert: (r: PriceRow, f: PriceField) => void;
  hasEdits: boolean;
  /** forget what was saved here (the server list is fresh again) */
  resetSaved: () => void;
};
const PriceCtx = createContext<Ctx | null>(null);
export const usePriceEdits = () => { const c = useContext(PriceCtx); if (!c) throw new Error("PriceEditProvider missing"); return c; };

/** "450.0000" → "450" (how a stored price shows in a field). */
export const shown = (v: string | undefined | null) => (v == null || v === "" ? "" : new Decimal(v).toDecimalPlaces(4).toString());
const raw = (r: PriceRow, f: PriceField) => shown(f === "purchase" ? r.purchasePriceExc : f === "sell" ? r.sellPriceInc : r.prices[f]);
const same = (a: string, b: string) => { const x = cleanPrice(a), y = cleanPrice(b); if (!x.ok || !y.ok) return false; return x.value === "" || y.value === "" ? x.value === y.value : new Decimal(x.value).eq(y.value); };
const bad = (f: PriceField, v: string) => !cleanPrice(v).ok || ((f === "purchase" || f === "sell") && cleanPrice(v).ok && (cleanPrice(v) as { value: string }).value === "");

export function PriceEditProvider({ sym, children }: { sym: string; children: ReactNode }) {
  const [edits, setEdits] = useState<Record<number, Edit>>({});
  const [saved, setSaved] = useState<Record<number, Partial<Record<PriceField, string>>>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = useCallback((r: PriceRow, f: PriceField) => saved[r.variationId]?.[f] ?? raw(r, f), [saved]);
  const set = useCallback((r: PriceRow, f: PriceField, v: string) => {
    setError(null);
    setEdits((e) => {
      const cur = { ...(e[r.variationId]?.values ?? {}) };
      if (same(v, saved[r.variationId]?.[f] ?? raw(r, f))) delete cur[f]; else cur[f] = v;
      const n = { ...e };
      if (Object.keys(cur).length) n[r.variationId] = { productId: r.productId, values: cur }; else delete n[r.variationId];
      return n;
    });
  }, [saved]);
  const ctx = useMemo<Ctx>(() => ({
    sym,
    value: (r, f) => edits[r.variationId]?.values[f] ?? base(r, f),
    edited: (r, f) => edits[r.variationId]?.values[f] !== undefined,
    invalid: (r, f) => { const v = edits[r.variationId]?.values[f]; return v !== undefined && bad(f, v); },
    set, revert: (r, f) => set(r, f, base(r, f)),
    hasEdits: Object.keys(edits).length > 0,
    resetSaved: () => setSaved({}),
  }), [sym, edits, base, set]);

  const entries = Object.entries(edits);
  const products = new Set(entries.map(([, e]) => e.productId)).size;
  const invalidCount = entries.reduce((n, [, e]) => n + Object.entries(e.values).filter(([f, v]) => bad(f as PriceField, v!)).length, 0);

  // closing the tab / reloading with unsaved prices asks first
  useEffect(() => {
    if (!entries.length) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h); return () => window.removeEventListener("beforeunload", h);
  }, [entries.length]);

  const save = async () => {
    if (saving || !entries.length || invalidCount) return;
    setSaving(true); setError(null);
    const changes = entries.map(([vid, e]) => {
      const prices = Object.fromEntries(Object.entries(e.values).filter(([f]) => f !== "purchase" && f !== "sell").map(([g, v]) => [g, (cleanPrice(v) as { value: string }).value || null]));
      return {
        variationId: Number(vid),
        ...(e.values.purchase !== undefined ? { purchasePriceExc: e.values.purchase } : {}),
        ...(e.values.sell !== undefined ? { sellPriceInc: e.values.sell } : {}),
        ...(Object.keys(prices).length ? { prices } : {}),
      };
    });
    const r = await savePriceChangesAction({ changes });
    setSaving(false);
    if (!r.ok) { setError(r.error.message); return; }
    // the grid keeps showing what was just saved (no reload: the scroll position and loaded pages stay)
    setSaved((s) => { const n = { ...s }; for (const [vid, e] of entries) n[Number(vid)] = { ...n[Number(vid)], ...Object.fromEntries(Object.entries(e.values).map(([f, v]) => [f, shown((cleanPrice(v) as { value: string }).value || null)])) }; return n; });
    setEdits({});
    toast(`Prices saved — ${r.data.products} product${r.data.products === 1 ? "" : "s"}`);
  };

  return (
    <PriceCtx.Provider value={ctx}>
      {children}
      {entries.length > 0 && (
        <form data-hotkey-form onSubmit={(e) => { e.preventDefault(); void save(); }}
          className="fixed bottom-9 left-1/2 z-40 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 flex-wrap items-center gap-3 rounded-xl border border-line bg-white py-2 pr-2 pl-4 shadow-[0_12px_32px_rgba(16,24,40,.22)]">
          <span className="text-[13px] text-ink-soft">{error ? <span className="text-red-700">{error}</span> : invalidCount ? <span className="text-red-700">{invalidCount} price{invalidCount === 1 ? " is" : "s are"} not a number</span> : <>Unsaved edits are marked <span className="rounded bg-amber-100 px-1 text-ink">yellow</span></>}</span>
          {!saving && <button type="button" onClick={() => { setEdits({}); setError(null); }} className="rounded-md px-2 py-1 text-[12.5px] text-ink-soft hover:bg-zebra hover:text-ink">Discard</button>}
          <Button type="submit" disabled={saving || invalidCount > 0} className="min-w-44">
            {saving ? <span className="flex items-center gap-2"><span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />Saving…</span> : `Save changes (${products} product${products === 1 ? "" : "s"})`}
          </Button>
        </form>
      )}
    </PriceCtx.Provider>
  );
}

// ---------- Excel round trip ----------

type Preview = { ignored: string[]; rows: Array<{ row: number; sku: string; name: string; action: "change" | "same" | "error"; changes: Array<{ label: string; from: string; to: string }>; errors: string[] }>; change: number; same: number; errors: number };
type Done = Preview & { applied: { products: number; rows: number } };

export function PriceFileButton({ query, groups, canPurchase }: { query: PriceListQuery; groups: Array<{ id: number; name: string }>; canPurchase: boolean }) {
  const [open, setOpen] = useState(false);
  return (<>
    <Button type="button" variant="primary" onClick={() => setOpen(true)}>Update prices with Excel</Button>
    {open && <PriceFileModal query={query} groups={groups} canPurchase={canPurchase} onClose={() => setOpen(false)} />}
  </>);
}

function PriceFileModal({ query, groups, canPurchase, onClose }: { query: PriceListQuery; groups: Array<{ id: number; name: string }>; canPurchase: boolean; onClose: () => void }) {
  const router = useRouter();
  const { hasEdits, resetSaved } = usePriceEdits();
  const [busy, setBusy] = useState<"" | "xlsx" | "csv" | "read" | "check" | "apply">("");
  const [err, setErr] = useState<string | null>(null);
  const [file, setFile] = useState<{ name: string; table: string[][] } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const filtered = !!(query.search || query.categoryId || query.brandId || (query.status && query.status !== "active"));

  const download = async (kind: "xlsx" | "csv") => {
    setBusy(kind); setErr(null);
    const r = await exportPricesAction(query);
    setBusy("");
    if (!r.ok) { setErr(r.error.message); return; }
    const rows = [r.data.header, ...r.data.rows];
    const stamp = new Date().toISOString().slice(0, 10);
    if (kind === "csv") saveBlob(new Blob(["﻿" + toCsv(rows)], { type: "text/csv" }), `prices-${stamp}.csv`); // BOM: Excel reads it as UTF-8
    else saveBlob(new Blob([writeXlsx(rows, { sheet: "Prices", widths: r.data.header.map((h, i) => (i === 0 ? 34 : i === 1 ? 16 : Math.max(12, h.length + 2))) }) as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `prices-${stamp}.xlsx`);
    toast(`Downloaded ${r.data.rows.length} item${r.data.rows.length === 1 ? "" : "s"}`);
  };

  const onFile = async (f: File | null) => {
    if (!f) return;
    setBusy("read"); setErr(null); setPreview(null); setDone(null); setFile(null);
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const table = isZip(bytes) ? await readXlsx(bytes) : parseCsv(new TextDecoder().decode(bytes));
      if (table.length < 2) throw new Error("The file has no rows under the header");
      const width = table[0]!.length;
      const t = table.map((r) => r.slice(0, width).map((c) => c.slice(0, 500)));
      setFile({ name: f.name, table: t });
      setBusy("check");
      const r = await previewPriceFileAction({ table: t });
      if (r.ok) setPreview(r.data); else setErr(r.error.message);
    } catch (e) { setErr(/\.xls$/i.test(f.name) ? "Old .xls files can't be read — save it as .xlsx or CSV in Excel" : (e as Error).message || "Could not read the file"); }
    finally { setBusy(""); }
  };

  const apply = async () => {
    if (!file) return;
    setBusy("apply"); setErr(null);
    const r = await applyPriceFileAction({ table: file.table });
    setBusy("");
    if (!r.ok) { setErr(r.error.message); return; }
    setDone(r.data); resetSaved(); router.refresh();
    toast(`Prices updated — ${r.data.applied.products} product${r.data.applied.products === 1 ? "" : "s"}`);
  };

  const shownRows = (done ?? preview)?.rows ?? [];
  return (
    <Modal title="Update prices with Excel" onClose={busy === "apply" ? () => {} : onClose} width="w-[820px]">
      <div className="flex flex-col gap-3 text-[13px]">
        {!done && <section>
          <h3 className="mb-1 font-semibold">1. Download the current prices</h3>
          <p className="mb-2 text-ink-soft">
            {filtered ? "The items in the list as it is filtered now" : "Every active item"}: name, SKU, {canPurchase ? "purchase price (before tax), " : ""}selling price (with tax){groups.length ? ` and ${groups.length} price group${groups.length === 1 ? "" : "s"} (${groups.map((g) => g.name).join(", ")})` : ""}.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => void download("xlsx")} disabled={!!busy}>{busy === "xlsx" ? "Preparing…" : "Download Excel (.xlsx)"}</Button>
            <Button type="button" variant="secondary" onClick={() => void download("csv")} disabled={!!busy}>{busy === "csv" ? "Preparing…" : "Download CSV"}</Button>
          </div>
        </section>}
        {!done && <section>
          <h3 className="mb-1 font-semibold">2. Change the prices in Excel, then upload the file</h3>
          <p className="mb-2 text-ink-soft">Rows are matched on <b>SKU</b> — don&apos;t change it. Keep the column names. An empty {PRICE_HEAD.sell.toLowerCase()} is left as it is; an empty price-group cell ({`"…${GROUP_SUFFIX}"`}) means no special price (the default applies). Name, variation, category and brand are only there to help you; changing them does nothing.</p>
          <input type="file" accept=".xlsx,.csv,.txt,.tsv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" disabled={busy === "read" || busy === "check" || busy === "apply"}
            onChange={(e) => { void onFile(e.target.files?.[0] ?? null); e.target.value = ""; }} className="text-[12.5px]" />
          {(busy === "read" || busy === "check") && <span className="ml-2 inline-flex items-center gap-2 text-ink-soft"><span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-line border-t-brand" />Checking {file?.name ?? "the file"}…</span>}
          {hasEdits && <p className="mt-2 text-accent-2">You have unsaved edits in the grid — save or discard them first, or the file may overwrite them.</p>}
        </section>}
        {err && <Alert>{err}</Alert>}
        {(preview || done) && <section>
          <h3 className="mb-1 font-semibold">{done ? "Done" : "3. Check"} <span className="font-normal text-ink-soft">— {file?.name}</span></h3>
          <div className="mb-2 flex flex-wrap gap-4">
            <span><b className="text-brand">{(done ?? preview)!.change}</b> {done ? "updated" : "to change"}</span>
            <span><b>{(done ?? preview)!.same}</b> unchanged</span>
            <span><b className="text-red-700">{(done ?? preview)!.errors}</b> with problems{(done ?? preview)!.errors ? " (skipped)" : ""}</span>
          </div>
          {(done ?? preview)!.ignored.length > 0 && <p className="mb-2 text-[12px] text-ink-soft">Columns not used: {(done ?? preview)!.ignored.join(", ")}</p>}
          {shownRows.length > 0 && <div className="max-h-80 overflow-auto rounded-md border border-line">
            <table className="dt"><thead><tr><th>Row</th><th>SKU</th><th>Item</th><th>{done ? "Result" : "What changes"}</th></tr></thead>
              <tbody>{shownRows.slice(0, 500).map((r) => <tr key={r.row} className={r.action === "error" ? "bg-red-50" : ""}>
                <td className="text-ink-soft">{r.row}</td><td className="font-mono text-[12px]">{r.sku}</td><td>{r.name}</td>
                <td className="text-[12px]">
                  {r.action === "error" ? <><Badge tone="red">problem</Badge>{r.errors.map((e, i) => <div key={i} className="text-red-700">{e}</div>)}</>
                    : r.changes.map((c, i) => <div key={i} className="whitespace-nowrap"><span className="text-ink-soft">{c.label}:</span> <span className="line-through opacity-60">{c.from}</span> → <b>{c.to}</b></div>)}
                </td></tr>)}</tbody></table>
            {shownRows.length > 500 && <p className="px-3 py-2 text-[11.5px] text-ink-soft">Showing the first 500 of {shownRows.length}.</p>}
          </div>}
          {preview && !done && preview.errors > 0 && <Button type="button" variant="ghost" className="mt-2" onClick={() => saveBlob(new Blob(["﻿" + toCsv([["Row", "SKU", "Problem"], ...preview.rows.filter((r) => r.action === "error").map((r) => [r.row, r.sku, r.errors.join("; ")])])], { type: "text/csv" }), "price-update-problems.csv")}>Download problem rows</Button>}
        </section>}
        <div className="flex items-center justify-end gap-2 border-t border-line-soft pt-3">
          {done ? <Button type="button" onClick={onClose}>Close</Button> : <>
            <Button type="button" variant="secondary" onClick={onClose} disabled={busy === "apply"}>Cancel</Button>
            {preview && <Button type="button" onClick={() => void apply()} disabled={!!busy || preview.change === 0}>
              {busy === "apply" ? <span className="flex items-center gap-2"><span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />Updating…</span> : preview.change ? `Update ${preview.change} item${preview.change === 1 ? "" : "s"}` : "Nothing to change"}
            </Button>}
          </>}
        </div>
      </div>
    </Modal>
  );
}
