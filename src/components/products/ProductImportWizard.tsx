"use client";
import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { Alert, Badge, Button, Card, Checkbox, Field, LinkButton, PageHeader, Select, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { parseCsv, toCsv } from "@/lib/csv";
import { IMPORT_ALIASES as ALIASES, IMPORT_COLUMNS, IMPORT_COLUMN_LABEL, SAMPLE_ROWS, type ImportColumn, type ProductImportRow } from "@/lib/product-import-shape";
import { importProductsAction, previewProductImportAction } from "@/app/(app)/products/import/actions";
import { saveBlob } from "@/lib/download";
import { isOldXls, isZip, readXlsx, writeXlsx } from "@/lib/xlsx";
import { ProductImportGuide } from "./ProductImportGuide";

type Preview = { rows: Array<{ row: number; name: string; sku: string; action: "create" | "update" | "error"; errors: string[]; warnings: string[] }>; create: number; update: number; errors: number };
type Done = Preview & { imported: Array<{ row: number; id: number; name: string; action: "create" | "update" }>; openingDoc: { id: number; docNo: string } | null; stockAdded: { products: number; purchases: number; qty: string } | null };


function download(name: string, rows: unknown[][]) {
  saveBlob(new Blob([toCsv(rows)], { type: "text/csv" }), name);
}

/** Products › Import: Excel or CSV → match columns → server check per row → import the valid rows in one go. */
export function ProductImportWizard({ locations, defaultLocationId }: { locations: Array<{ id: number; name: string }>; defaultLocationId: number | null }) {
  const [text, setText] = useState("");
  const [map, setMap] = useState<Record<number, ImportColumn | "">>({});
  const [updateExisting, setUpdateExisting] = useState(false);
  const [createMissing, setCreateMissing] = useState(false);
  const [locationId, setLocationId] = useState<number | null>(defaultLocationId);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const table = useMemo(() => parseCsv(text), [text]);
  const header = useMemo(() => table[0] ?? [], [table]);
  const body = useMemo(() => table.slice(1), [table]);
  const autoMap = useMemo(() => {
    const m: Record<number, ImportColumn | ""> = {}; const used = new Set<string>();
    header.forEach((h, i) => {
      const k = h.trim().toLowerCase();
      const f = IMPORT_COLUMNS.find((c) => !used.has(c) && (k === c || ALIASES[c].includes(k))) ?? IMPORT_COLUMNS.find((c) => !used.has(c) && ALIASES[c].some((a) => k.includes(a)));
      m[i] = f ?? ""; if (f) used.add(f);
    });
    return m;
  }, [header]);
  const mapping = header.map((_, i) => map[i] ?? autoMap[i] ?? "");
  const rows: ProductImportRow[] = useMemo(() => body.map((r) => { const o: ProductImportRow = {}; mapping.forEach((k, i) => { if (k && r[i]?.trim()) o[k] = r[i]!.trim(); }); return o; }), [body, mapping]);
  const ready = rows.length > 0 && mapping.includes("name") && (mapping.includes("unit") || updateExisting);
  const options = { updateExisting, createMissing, locationId };
  const reset = () => { setPreview(null); setErr(null); };

  const onFile = async (f: File | null) => {
    if (!f) return;
    setText(""); setMap({}); reset(); setDone(null);
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      if (isOldXls(bytes)) throw new Error("Old .xls files can't be read. Save it as .xlsx or CSV in Excel.");
      // an Excel sheet goes into the box as CSV, so it can be looked over and corrected like pasted rows
      setText(isZip(bytes) ? toCsv(await readXlsx(bytes)) : new TextDecoder().decode(bytes));
    } catch (e) { setErr((e as Error).message || "Could not read the file"); }
  };
  const check = () => start(async () => {
    setErr(null);
    const r = await previewProductImportAction({ rows, options });
    if (r.ok) setPreview(r.data); else setErr(r.error.message);
  });
  const run = () => start(async () => {
    setErr(null);
    const r = await importProductsAction({ rows, options });
    if (!r.ok) { setErr(r.error.message); return; }
    setDone(r.data); toast(`${r.data.create} added, ${r.data.update} updated`);
  });

  if (done) {
    const failed = done.rows.filter((r) => r.action === "error");
    return (
      <div>
        <PageHeader title="Import products" actions={<LinkButton href="/products" variant="secondary">Back</LinkButton>} />
        <Card>
          <h2>Result</h2>
          <div className="my-2 flex flex-wrap gap-4 text-[13px]"><span><b className="text-accent">{done.create}</b> added</span><span><b className="text-brand">{done.update}</b> updated</span><span><b className="text-red-700">{done.errors}</b> skipped (problems)</span>
            {done.openingDoc && <span>Opening stock: <Link href={`/inventory/opening-stock`} className="font-mono text-brand hover:underline">{done.openingDoc.docNo}</Link></span>}</div>
          {done.stockAdded && <p className="mb-2 text-[13px]">Track stock was turned on for {done.stockAdded.products} product{done.stockAdded.products === 1 ? "" : "s"} with past purchases: <b>{Number(done.stockAdded.qty)}</b> units already received are now in stock. Units already sold are not taken off, so count them and use Adjust stock.</p>}
          {failed.length > 0 && <Button variant="ghost" onClick={() => download("product-import-problems.csv", [["Row", "Problem", ...header], ...failed.map((r) => [r.row, r.errors.join("; "), ...(body[r.row - 1] ?? [])])])}>Download skipped rows</Button>}
          <p className="mt-2 text-[12px] text-ink-soft">{done.imported.slice(0, 12).map((r, i) => <span key={r.id}>{i ? ", " : ""}<Link href={`/products/${r.id}`} className="text-brand hover:underline">{r.name}</Link></span>)}{done.imported.length > 12 ? " …" : ""}</p>
          <div className="mt-3 flex gap-2"><LinkButton href="/products" variant="primary">Go to products</LinkButton><Button variant="secondary" onClick={() => { setDone(null); setText(""); setMap({}); reset(); }}>Import another file</Button></div>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Import products" subtitle="Upload an Excel or CSV file, match the columns, check every row, then import the good ones." actions={<LinkButton href="/products" variant="secondary" hotkey="Esc" data-hotkey="cancel">Back</LinkButton>} />
      <Card className="mb-3">
        <h2>1. File</h2>
        <div className="mt-2 grid gap-3 md:grid-cols-[1fr_280px]">
          <Textarea rows={7} value={text} onChange={(e) => { setText(e.target.value); setMap({}); reset(); }} placeholder={"Paste rows with a header line, e.g.\nname,sku,unit,selling_price\nBasmati Rice 5kg,RICE-5KG,pcs,450"} className="font-mono text-[12px]" />
          <div className="flex flex-col gap-2 text-[12.5px] text-ink-soft">
            <label className="block"><span className="mb-1 block font-semibold text-ink">Upload an Excel or CSV file</span><input type="file" accept=".xlsx,.xls,.csv,.txt,.tsv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={(e) => { void onFile(e.target.files?.[0] ?? null); e.target.value = ""; }} className="text-[12px]" /></label>
            <p>Required: <b>Name</b> and <b>Unit</b> (as on Products › Units). Tax = a tax name from Settings › Taxes. Prices: purchase before tax, selling with tax. Every column is explained in the guide below.</p>
            <Button type="button" variant="ghost" onClick={() => saveBlob(new Blob([writeXlsx(SAMPLE_ROWS) as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "product-import-sample.xlsx")}>Download sample Excel</Button>
            <Button type="button" variant="ghost" onClick={() => download("product-import-sample.csv", SAMPLE_ROWS)}>Download sample CSV</Button>
          </div>
        </div>
      </Card>
      <ProductImportGuide open={header.length === 0} />
      {header.length > 0 && <Card className="mb-3">
        <h2>2. Match columns</h2>
        <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {header.map((h, i) => <Field key={i} label={h || `Column ${i + 1}`} hint={body[0]?.[i] ? `e.g. ${body[0][i]}` : undefined}>
            <Select value={mapping[i]} onChange={(e) => { setMap((m) => ({ ...m, [i]: e.target.value as ImportColumn | "" })); reset(); }}><option value="">— skip —</option>{IMPORT_COLUMNS.map((c) => <option key={c} value={c}>{IMPORT_COLUMN_LABEL[c]}</option>)}</Select>
          </Field>)}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-4 text-[13px]">
          <Checkbox label="Update existing products by SKU" checked={updateExisting} onChange={(e) => { setUpdateExisting(e.target.checked); reset(); }} />
          <Checkbox label="Create missing categories and brands" checked={createMissing} onChange={(e) => { setCreateMissing(e.target.checked); reset(); }} />
          {mapping.includes("opening_qty") && <label className="flex items-center gap-2">Opening stock at
            <Select value={locationId ?? ""} onChange={(e) => { setLocationId(e.target.value ? Number(e.target.value) : null); reset(); }} className="!w-48"><option value="">— pick —</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></label>}
        </div>
        {!ready && <div className="mt-2"><Alert tone="info">Match at least <b>Name</b> and <b>Unit</b> to continue.</Alert></div>}
        {ready && !preview && <div className="mt-3 flex justify-end"><Button onClick={check} disabled={pending}>{pending ? "Checking…" : `Check ${rows.length} row${rows.length === 1 ? "" : "s"}`}</Button></div>}
      </Card>}
      {err && <div className="mb-3"><Alert>{err}</Alert></div>}
      {preview && <Card className="mb-3">
        <h2>3. Check <span className="text-ink-soft">— {preview.create} new, {preview.update} to update, {preview.errors} with problems</span></h2>
        <div className="mt-2 max-h-96 overflow-auto rounded-md border border-line">
          <table className="dt"><thead><tr><th>Row</th><th>Name</th><th>SKU</th><th>Result</th><th>Notes</th></tr></thead>
            <tbody>{preview.rows.slice(0, 500).map((r) => <tr key={r.row} className={r.action === "error" ? "bg-red-50" : ""}>
              <td className="text-ink-soft">{r.row}</td><td>{r.name}</td><td className="font-mono text-[12px]">{r.sku}</td>
              <td>{r.action === "error" ? <Badge tone="red">problem</Badge> : r.action === "update" ? <Badge tone="blue">update</Badge> : <Badge tone="green">new</Badge>}</td>
              <td className="text-[12px]">{r.errors.map((e, i) => <div key={i} className="text-red-700">{e}</div>)}{r.warnings.map((w, i) => <div key={i} className="text-accent-2">{w}</div>)}</td>
            </tr>)}</tbody></table>
          {preview.rows.length > 500 && <p className="px-3 py-2 text-[11.5px] text-ink-soft">Showing the first 500 of {preview.rows.length}.</p>}
        </div>
        <div className="mt-3 flex items-center justify-end gap-2">
          {preview.errors > 0 && <Button variant="ghost" onClick={() => download("product-import-problems.csv", [["Row", "Problem", ...header], ...preview.rows.filter((r) => r.action === "error").map((r) => [r.row, r.errors.join("; "), ...(body[r.row - 1] ?? [])])])}>Download problem rows</Button>}
          <span className="text-[12px] text-ink-soft">Rows with problems are skipped; the rest import together.</span>
          <Button onClick={run} disabled={pending || preview.create + preview.update === 0}>{pending ? "Importing…" : `Import ${preview.create + preview.update} product${preview.create + preview.update === 1 ? "" : "s"}`}</Button>
        </div>
      </Card>}
    </div>
  );
}
