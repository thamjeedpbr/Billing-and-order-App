"use client";
import { useState } from "react";
import { Alert, Badge, Button } from "@/components/ui";
import { Modal } from "@/components/ui/Modal";
import { toast } from "@/components/ui/toast";
import { parseCsv, toCsv } from "@/lib/csv";
import { saveBlob } from "@/lib/download";
import { sortSheets } from "@/lib/repair-price-shape";
import { isZip, readWorkbook, writeWorkbook } from "@/lib/xlsx";
import type { RepairFileSummary } from "@/lib/services/repair-prices";
import { applyRepairFileAction, exportRepairPricesAction, previewRepairFileAction } from "@/app/(app)/repairs/prices/actions";
import { useRepairPrices } from "./RepairPriceEdits";

const BOM = "\uFEFF"; // Excel then reads the CSV as UTF-8
const KIND = { new: ["blue", "New"], change: ["neutral", "Change"], problem: ["red", "Problem"], same: ["neutral", "Same"] } as const;

/** Repair prices with Excel: download the listed models, change the file, check it, apply it. Nothing is saved before Apply. */
export function RepairFileModal({ onClose }: { onClose: () => void }) {
  const { query, options, rights, hasEdits, reload } = useRepairPrices();
  const [busy, setBusy] = useState<"" | "xlsx" | "csv" | "check" | "apply">("");
  const [err, setErr] = useState<string | null>(null);
  const [file, setFile] = useState<{ name: string; table: string[][]; issues: string[][] } | null>(null);
  const [check, setCheck] = useState<RepairFileSummary | null>(null);
  const [done, setDone] = useState(false);
  const cat = options.categories.find((c) => c.key === query.category)?.name, brand = options.brands.find((b) => b.id === query.brandId)?.name;

  const download = async (kind: "xlsx" | "csv") => {
    setBusy(kind); setErr(null);
    const r = await exportRepairPricesAction(query);
    setBusy("");
    if (!r.ok) { setErr(r.error.message); return; }
    const rows = [r.data.header, ...r.data.rows], name = `repair-prices-${new Date().toISOString().slice(0, 10)}`;
    if (kind === "csv") saveBlob(new Blob([BOM + toCsv(rows)], { type: "text/csv" }), `${name}.csv`);
    else saveBlob(new Blob([writeWorkbook([
      { rows, sheet: "Models", widths: r.data.header.map((h, i) => (i === 0 ? 38 : i === 3 ? 30 : Math.max(14, h.length + 2))) },
      ...(r.data.issues.length ? [{ rows: r.data.issues, sheet: "Issues", widths: r.data.issues[0]!.map((_, i) => (i === 0 ? 26 : i === 1 ? 34 : 14)) }] : []),
    ]) as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), `${name}.xlsx`);
    toast(`Downloaded ${r.data.rows.length} model${r.data.rows.length === 1 ? "" : "s"}`);
  };
  const onFile = async (f: File | null) => {
    if (!f) return;
    setBusy("check"); setErr(null); setCheck(null); setDone(false); setFile(null);
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const cut = (t: string[][]) => t.map((r) => r.slice(0, t[0]!.length).map((c) => c.slice(0, 500)));
      const read = sortSheets(isZip(bytes) ? await readWorkbook(bytes) : [parseCsv(new TextDecoder().decode(bytes))]);
      if (!read.table.length && !read.issues.length) throw new Error("The file has no rows under the header");
      const sheets = { table: cut(read.table), issues: cut(read.issues) };
      setFile({ name: f.name, ...sheets });
      const r = await previewRepairFileAction(sheets);
      if (r.ok) setCheck(r.data); else setErr(Object.values(r.error.fieldErrors ?? {})[0]?.[0] ?? r.error.message);
    } catch (e) { setErr(/\.xls$/i.test(f.name) ? "Old .xls files can't be read. Save it as .xlsx or CSV in Excel." : (e as Error).message || "Could not read the file"); }
    finally { setBusy(""); }
  };
  const apply = async () => {
    if (!file) return;
    setBusy("apply"); setErr(null);
    const r = await applyRepairFileAction({ table: file.table, issues: file.issues });
    setBusy("");
    if (!r.ok) { setErr(r.error.message); return; }
    setCheck(r.data); setDone(true); reload();
    toast(`Saved from Excel: ${r.data.new} new, ${r.data.change} changed`);
  };
  const todo = (check?.new ?? 0) + (check?.change ?? 0);
  return (
    <Modal title="Repair prices with Excel" onClose={busy === "apply" ? () => {} : onClose} width="w-[820px]">
      <div className="flex flex-col gap-4 text-[13px]">
        {rights.download && !done && <section>
          <h3 className="mb-1 text-[14px] font-semibold">1. Download</h3>
          <p className="mb-2 text-ink-soft">You get the models listed on the screen now ({[cat, brand, query.search && `“${query.search}”`, query.bare && "no price of its own"].filter(Boolean).join(", ")}). Filter first if you only want one brand. Sheet 2 has the issues with their default charges (Excel only, not CSV).</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => void download("xlsx")} disabled={!!busy}>{busy === "xlsx" ? "Preparing…" : "Download Excel (.xlsx)"}</Button>
            <Button type="button" variant="secondary" onClick={() => void download("csv")} disabled={!!busy}>{busy === "csv" ? "Preparing…" : "Download CSV"}</Button>
          </div>
        </section>}
        {rights.upload && !done && <section>
          <h3 className="mb-1 text-[14px] font-semibold">{rights.download ? "2. Upload the changed file" : "Upload a file"}</h3>
          <ul className="mb-2 list-disc pl-5 text-ink-soft">
            <li>Keep the column names and the <b>Ref</b>. Ref finds the model, so you can correct its name.</li>
            <li>For a new model leave Ref empty and fill Item, Brand and Model. A new brand is added too.</li>
            <li>An empty price stays as it is. Write <b>default</b> to go back to the default charge. Models missing from the file stay as they are.</li>
            <li>To add an issue, add a row to the Issues sheet. You can use it as a column in the Models sheet right away.</li>
          </ul>
          <input type="file" aria-label="Excel or CSV file" accept=".xlsx,.csv,.txt,.tsv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" disabled={busy === "check" || busy === "apply"}
            onChange={(e) => { void onFile(e.target.files?.[0] ?? null); e.target.value = ""; }} className="max-w-full text-[12.5px]" />
          {busy === "check" && <span className="ml-2 text-ink-soft" role="status">Checking…</span>}
          {hasEdits && <p className="mt-2 text-accent-2">You have unsaved changes in the list. Save or discard them first.</p>}
        </section>}
        {err && <Alert>{err}</Alert>}
        {check && <section>
          <p className="mb-2 text-[14px]"><b>{done ? "Saved: " : ""}{check.new} new, {check.change} changed, {check.problems} with a problem</b>{check.same > 0 && <span className="text-ink-soft">, {check.same} the same</span>} <span className="text-ink-soft">({file?.name})</span></p>
          {check.ignored.length > 0 && <p className="mb-2 text-[12px] text-ink-soft">Columns not used: {check.ignored.join(", ")}</p>}
          {check.rows.length > 0 && <div className="max-h-80 overflow-auto rounded-md border border-line">
            <table className="dt"><thead><tr><th>Row</th><th /><th>Model or issue</th><th>{done ? "Result" : "What will happen"}</th></tr></thead>
              <tbody>{check.rows.slice(0, 500).map((r) => <tr key={`${r.sheet}${r.row}`} className={r.kind === "problem" ? "bg-red-50" : ""}>
                <td className="whitespace-nowrap text-ink-soft">{r.sheet === "issues" ? `Issues ${r.row}` : r.row}</td><td><Badge tone={KIND[r.kind][0]}>{KIND[r.kind][1]}</Badge></td><td className="font-medium">{r.model}</td>
                <td className="text-[12px]">{r.kind === "problem" ? r.problems.map((x, i) => <div key={i} className="text-red-700">{x}</div>)
                  : r.what.length ? r.what.map((c, i) => <div key={i}><span className="text-ink-soft">{c.label}:</span> {c.from && <><span className="line-through opacity-60">{c.from}</span> → </>}<b>{c.to}</b></div>) : <span className="text-ink-soft">Name only, no prices</span>}</td></tr>)}</tbody></table>
            {check.rows.length > 500 && <p className="px-3 py-2 text-[11.5px] text-ink-soft">Showing the first 500 of {check.rows.length}.</p>}
          </div>}
          {check.problems > 0 && <Button type="button" variant="ghost" className="mt-2" onClick={() => saveBlob(new Blob([BOM + toCsv([["Sheet", "Row", "Name", "Problem"], ...check.rows.filter((r) => r.kind === "problem").map((r) => [r.sheet === "issues" ? "Issues" : "Models", r.row, r.model, r.problems.join("; ")])])], { type: "text/csv" }), "repair-prices-problems.csv")}>Download problem rows</Button>}
        </section>}
        <div className="flex items-center justify-end gap-2 border-t border-line-soft pt-3">
          {done ? <Button type="button" onClick={onClose}>Close</Button> : <>
            <Button type="button" variant="secondary" onClick={onClose} disabled={busy === "apply"}>Back</Button>
            {check && <Button type="button" onClick={() => void apply()} disabled={!!busy || !todo || hasEdits}>{busy === "apply" ? "Saving…" : todo ? `Apply ${todo} row${todo === 1 ? "" : "s"}` : "Nothing to change"}</Button>}
          </>}
        </div>
      </div>
    </Modal>
  );
}
