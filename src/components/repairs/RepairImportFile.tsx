"use client";
import { useMemo, useRef, useState } from "react";
import { Alert, Badge, Button, Field, Select } from "@/components/ui";
import { useBusinessCountry } from "@/components/phone/CountryContext";
import { Icon } from "@/components/shell/icons";
import { fmt } from "@/components/documents/money";
import { parseCsv } from "@/lib/csv";
import { saveBlob } from "@/lib/download";
import { isZip, readWorkbook, writeWorkbook } from "@/lib/xlsx";
import { findHeading, IMPORT_MAX, isExample, matchColumns, readRepairRows, repairFields, templateSheets, type ColumnMap, type ImportLine, type ImportWords, type RepairField } from "@/lib/repair-import-shape";
import { chipsFor, type RepairSettings } from "@/lib/services/repair-settings";
import type { ImportCheck } from "@/lib/services/repair-import";
import { checkRepairImportAction } from "@/app/(app)/repairs/actions";

/**
 * Repair jobs from Excel (modules/repair.md §Import from Excel): the file, its columns and its rows. Used by the import
 * page (many customers) and by "Import from Excel" on New job (the items of one customer).
 */
const importWords = (s: RepairSettings): ImportWords => ({ types: s.itemTypes.map((t) => { const c = chipsFor(s, t.key); return { key: t.key, label: t.label, on: t.on, idLabel: t.idLabel, id2Label: t.id2Label, problems: c.problems, accessories: c.accessories }; }), refLabel: s.refLabel });

export type CheckedLine = ImportLine & { check: ImportCheck | null; /** can't go in */ blocked: string[]; hints: string[]; on: boolean };

export function useRepairFile({ settings, customers }: { settings: RepairSettings; customers: boolean }) {
  const words = useMemo(() => importWords(settings), [settings]);
  const [file, setFile] = useState<{ name: string; table: string[][]; top: number } | null>(null);
  const [map, setMap] = useState<ColumnMap>({});
  const [checks, setChecks] = useState<Map<number, ImportCheck>>(new Map());
  const [ticks, setTicks] = useState<Record<number, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const missing = !file ? [] : [...(customers && map.mobile == null ? ["Mobile"] : []), ...(["brand", "model", "imei", "problems", "description"].some((k) => map[k as RepairField] != null) ? [] : ["Brand or Model"])];
  const lines = useMemo(() => (file && !missing.length ? readRepairRows(file.table, map, words, { customers, top: file.top }) : []), [file, map, words, customers, missing.length]);

  const check = async (f: { table: string[][]; top: number }, m: ColumnMap) => {
    setBusy(true); setError(null); setChecks(new Map());
    try {
      const found = readRepairRows(f.table, m, words, { customers, top: f.top }); if (!found.length) return;
      const r = await checkRepairImportAction({ customers, rows: found.map((l) => ({ row: l.row, name: l.customer.name.slice(0, 200), countryCode: l.customer.countryCode.slice(0, 60), mobile: l.customer.mobile.slice(0, 60), imei: l.item.imei.slice(0, 60), brand: l.item.brand.slice(0, 200), model: l.item.model.slice(0, 200), deviceType: l.item.deviceType })) });
      if (r.ok) setChecks(new Map(r.data.map((c) => [c.row, c]))); else setError(r.error.message);
    } catch { setError("Could not check the file. Look at your internet connection and upload it again."); }
    finally { setBusy(false); }
  };
  const open = async (f: File | null) => {
    if (!f) return;
    setFile(null); setTicks({}); setError(null); setChecks(new Map());
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const on = words.types.filter((t) => t.on);
      const { table, top } = findHeading((isZip(bytes) ? (await readWorkbook(bytes, 1, true))[0] : parseCsv(new TextDecoder().decode(bytes), true)) ?? [], on, words.refLabel);
      if (table.length < 2) throw new Error("The file has no rows under the headings");
      if (table.length - 1 > IMPORT_MAX) throw new Error(`Upload at most ${IMPORT_MAX} rows at a time. This file has ${table.length - 1}.`);
      const m = matchColumns(table[0]!, on, words.refLabel), next = { name: f.name, table, top };
      setFile(next); setMap(m); await check(next, m);
    } catch (e) { setError(/\.xls$/i.test(f.name) ? "Old .xls files can't be read. Save it as .xlsx or CSV in Excel." : (e as Error).message || "Could not read the file"); }
  };
  const setColumn = (k: RepairField, at: number | null) => { const m = { ...map }; if (at == null) delete m[k]; else { for (const x of Object.keys(m) as RepairField[]) if (m[x] === at) delete m[x]; m[k] = at; } setMap(m); setTicks({}); if (file) void check(file, m); };

  const checked: CheckedLine[] = lines.map((l) => {
    const c = checks.get(l.row) ?? null;
    // on New job a name that is not on the list can still be corrected on the form
    const blocked = [...l.problems, ...(customers && c?.nameProblem ? [c.nameProblem] : []), ...(isExample(l) ? ["This is an example row of the ready-made file"] : [])];
    const hints = [...l.notes, ...(!customers && c?.nameProblem ? [c.nameProblem] : []), ...(c?.openJob ? [`In the shop already as ${c.openJob.jobNo}. Tick it to add it again`] : [])];
    return { ...l, check: c, blocked, hints, on: !blocked.length && (ticks[l.row] ?? !c?.openJob) };
  });
  return { words, file, map, missing, lines: checked, busy, error, open, setColumn, ready: !busy && checks.size > 0,
    tick: (rows: number[], on: boolean) => setTicks((t) => ({ ...t, ...Object.fromEntries(rows.map((r) => [r, on])) })),
    reset: () => { setFile(null); setTicks({}); setChecks(new Map()); setError(null); } };
}
export type RepairFileApi = ReturnType<typeof useRepairFile>;

/** Steps 1 and 2: the ready-made file, the upload, and which column holds what. */
export function RepairFileStep({ api, customers, disabled = false }: { api: RepairFileApi; customers: boolean; disabled?: boolean }) {
  const home = useBusinessCountry(), input = useRef<HTMLInputElement>(null);
  const [columns, setColumns] = useState(false);
  const fields = repairFields(api.words.refLabel).filter((f) => customers || !f.customer), header = api.file?.table[0] ?? [];
  const unused = header.filter((h, i) => h.trim() && !Object.values(api.map).includes(i));
  const shown = columns || api.missing.length > 0;
  const template = () => saveBlob(new Blob([writeWorkbook(templateSheets(api.words, { customers, dialCode: home.dialCode, phoneExample: home.phoneValidation?.example ?? "501234567" })) as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), customers ? "repairs-import.xlsx" : "repair-items-import.xlsx");
  return (
    <div className="flex flex-col gap-3 text-[13.5px]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button type="button" disabled={disabled || api.busy} onClick={() => input.current?.click()}><Icon name="upload" className="h-4 w-4" />{api.file ? "Choose another file" : "Choose Excel file"}</Button>
        <input ref={input} type="file" tabIndex={-1} aria-label="Excel or CSV file" accept=".xlsx,.csv,.txt,.tsv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" disabled={disabled || api.busy}
          onChange={(e) => { setColumns(false); void api.open(e.target.files?.[0] ?? null); e.target.value = ""; }} className="sr-only" />
        <Button type="button" variant="secondary" onClick={template}>Download ready-made Excel</Button>
        {api.busy && <span className="text-ink-soft" role="status">Checking…</span>}
      </div>
      <p className="text-[12.5px] text-ink-soft">One row for each item, headings in the first row. {customers ? "Rows with the same mobile number belong to one customer. " : ""}Separate several problems with a comma.</p>
      {api.error && <Alert>{api.error}</Alert>}
      {api.file && <>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="min-w-0 truncate"><b>{api.file.name}</b></span>
          {unused.length > 0 && <span className="text-[12.5px] text-ink-soft">Columns not used: {unused.join(", ")}</span>}
          {!api.missing.length && <Button type="button" variant="ghost" aria-expanded={shown} disabled={disabled} onClick={() => setColumns(!columns)}>{columns ? "Hide columns" : "Match columns"}</Button>}
        </div>
        {api.missing.length > 0 && <Alert tone="info">Say which column has the {api.missing.join(" and the ")}.</Alert>}
        {shown && <div className="grid grid-cols-2 gap-2 rounded-[10px] border border-line p-3 md:grid-cols-4">
          {fields.map((f) => <Field key={f.key} label={f.label}>
            <Select value={api.map[f.key] ?? ""} disabled={disabled || api.busy} onChange={(e) => api.setColumn(f.key, e.target.value === "" ? null : Number(e.target.value))}><option value="">Not in the file</option>{header.map((h, i) => <option key={i} value={i}>{h.trim() || `Column ${i + 1}`}</option>)}</Select>
          </Field>)}
        </div>}
      </>}
    </div>
  );
}

/** The items read from the file, each with a tick. `saved`: rows that are jobs now. */
export function RepairFileRows({ api, lines, sym, disabled = false, saved }: { api: RepairFileApi; lines: CheckedLine[]; sym: string; disabled?: boolean; saved?: Map<number, string> }) {
  return (
    <ul className="divide-y divide-line-soft">
      {lines.map((l) => { const d = l.item, job = saved?.get(l.row), kind = api.words.types.find((t) => t.key === d.deviceType)?.label; return (
        <li key={l.row}>
          <label className={`flex items-start gap-2.5 px-3 py-2 text-[13.5px] ${l.blocked.length ? "bg-red-50" : "cursor-pointer hover:bg-sel"}`}>
            <input type="checkbox" checked={l.on || !!job} disabled={disabled || !!job || l.blocked.length > 0} onChange={(e) => api.tick([l.row], e.target.checked)} className="mt-0.5 h-[18px] w-[18px] shrink-0 accent-[var(--accent)]" />
            <span className="w-12 shrink-0 text-[12.5px] text-ink-soft">Row {l.row}</span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-baseline gap-x-2"><b className="font-semibold">{[d.brand, d.model].filter(Boolean).join(" ") || kind}</b>
                {d.imei && <span className="font-mono text-[12px] text-ink-soft">{d.imei}</span>}{d.colour && <span className="text-[12.5px] text-ink-soft">{d.colour}</span>}</span>
              {(d.problems.length > 0 || d.description) && <span className="block text-[12.5px] text-ink-soft">{[d.problems.join(", "), d.description].filter(Boolean).join(" · ")}</span>}
              {l.blocked.map((x) => <span key={x} className="block text-[12.5px] text-red-700">{x}</span>)}
              {!job && l.hints.map((x) => <span key={x} className="block text-[12.5px] text-accent-2">{x}</span>)}
            </span>
            {job ? <Badge tone="blue">{job}</Badge> : d.estimate && <span className="shrink-0 tabular-nums">{fmt(d.estimate, sym)}</span>}
          </label>
        </li>); })}
    </ul>
  );
}
