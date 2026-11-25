"use client";
import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { Alert, Badge, Button, Card, Field, LinkButton, PageHeader, Select, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { importContacts, type ImportResult, type ImportRow } from "@/lib/services/contacts";
import { downloadCsv } from "@/components/contacts/ContactListActions";

/** Fields a spreadsheet column can be mapped to. Header names are matched automatically when they look alike. */
const FIELDS: Array<{ key: keyof ImportRow; label: string; hint?: string; aliases: string[] }> = [
  { key: "name", label: "Name (person)", aliases: ["name", "customer", "supplier", "contact", "person", "first name"] },
  { key: "businessName", label: "Business name", aliases: ["business", "company", "firm", "shop"] },
  { key: "mobile", label: "Mobile *", aliases: ["mobile", "phone", "number", "contact no", "whatsapp"] },
  { key: "email", label: "Email", aliases: ["email", "mail"] },
  { key: "taxNumber", label: "Tax number (GSTIN / TRN / VAT)", aliases: ["gst", "gstin", "tax", "trn", "vat"] },
  { key: "code", label: "Code", hint: "blank = auto", aliases: ["code", "id", "ref"] },
  { key: "group", label: "Customer group (name)", aliases: ["group"] },
  { key: "creditLimit", label: "Credit limit", aliases: ["credit limit", "limit"] },
  { key: "payTermDays", label: "Pay term (days)", aliases: ["pay term", "terms", "credit days", "due days"] },
  { key: "openingBalance", label: "Opening balance", hint: "negative = we owe them", aliases: ["opening", "balance", "outstanding", "due"] },
  { key: "openingBalanceType", label: "Opening type", hint: "receivable / payable", aliases: ["balance type", "opening type"] },
  { key: "line1", label: "Address", aliases: ["address", "line1", "street"] },
  { key: "city", label: "City", aliases: ["city", "town", "place"] },
  { key: "state", label: "State", aliases: ["state"] },
  { key: "stateCode", label: "GST state code (India)", aliases: ["state code"] },
  { key: "zipCode", label: "PIN / postcode", aliases: ["pin", "zip", "postal", "postcode"] },
  { key: "notes", label: "Notes", aliases: ["note", "remark", "comment"] },
];

/** Small CSV parser: quotes, escaped quotes, commas / tabs / semicolons, CRLF. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = "", q = false;
  const sep = text.includes("\t") ? "\t" : (text.split("\n")[0]?.split(";").length ?? 0) > (text.split("\n")[0]?.split(",").length ?? 0) ? ";" : ",";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

export function ImportWizard({ kind }: { kind: "customer" | "supplier" }) {
  const [text, setText] = useState("");
  const [map, setMap] = useState<Record<number, keyof ImportRow | "">>({});
  const [results, setResults] = useState<ImportResult[] | null>(null);
  const [pending, start] = useTransition();
  const table = useMemo(() => parseCsv(text), [text]);
  const header = useMemo(() => table[0] ?? [], [table]);
  const body = useMemo(() => table.slice(1), [table]);

  // auto-map by header name
  const autoMap = useMemo(() => {
    const m: Record<number, keyof ImportRow | ""> = {};
    header.forEach((h, i) => { const k = h.trim().toLowerCase(); const f = FIELDS.find((x) => x.aliases.some((a) => k === a || k.includes(a))); m[i] = f?.key ?? ""; });
    return m;
  }, [header]);
  const mapping = header.map((_, i) => map[i] ?? autoMap[i] ?? "");
  const rows: ImportRow[] = useMemo(() => body.map((r) => { const o: ImportRow = {}; mapping.forEach((k, i) => { if (k && r[i]?.trim()) o[k] = r[i]!.trim(); }); return o; }), [body, mapping]);
  const problems = rows.map((r) => (!r.name && !r.businessName ? "no name" : (r.mobile ?? "").replace(/\D/g, "").length < 6 ? "no mobile" : null));
  const ready = rows.length > 0 && mapping.includes("mobile") && (mapping.includes("name") || mapping.includes("businessName"));

  const onFile = (f: File | null) => { if (!f) return; const rd = new FileReader(); rd.onload = () => { setText(String(rd.result ?? "")); setMap({}); setResults(null); }; rd.readAsText(f); };
  const run = () => start(async () => {
    try { const res = await importContacts(kind, rows); setResults(res); toast(`${res.filter((r) => r.ok).length} of ${res.length} imported`); }
    catch { toast("Import failed — check your permissions (contact.import)", "error"); }
  });
  const failed = results?.filter((r) => !r.ok) ?? [];

  return (
    <div>
      <PageHeader title={`Import ${kind}s`} subtitle="Paste from a spreadsheet or upload a CSV, match the columns, check the preview, import." actions={<LinkButton href={`/contacts/${kind}s`} variant="secondary" hotkey="Esc" data-hotkey="cancel">Back</LinkButton>} />
      {!results && <>
        <Card className="mb-3">
          <h2>1. Data</h2>
          <div className="mt-2 grid gap-3 md:grid-cols-[1fr_260px]">
            <Textarea rows={8} value={text} onChange={(e) => { setText(e.target.value); setMap({}); }} placeholder={"Paste rows here with a header line, e.g.\nName,Mobile,GSTIN,Credit limit\nRahul Traders,9876543210,32ABCDE1234F1Z5,20000"} className="font-mono text-[12px]" />
            <div className="flex flex-col gap-2 text-[12.5px] text-ink-soft">
              <label className="block"><span className="mb-1 block font-semibold text-ink">or upload a CSV</span><input type="file" accept=".csv,.txt,.tsv" onChange={(e) => onFile(e.target.files?.[0] ?? null)} className="text-[12px]" /></label>
              <p>First line must be the header. Columns can be in any order — you match them in step 2.</p>
              <p>Required: <b>Mobile</b> and a <b>Name</b> or <b>Business name</b>. Existing mobiles are skipped, not merged.</p>
              <Button type="button" variant="ghost" onClick={() => downloadCsv(`${kind}-import-template.csv`, FIELDS.map((f) => f.label.replace(" *", "")), [["Rahul", "Rahul Traders", "9876543210", "", "32ABCDE1234F1Z5", "", "", "20000", "15", "1500", "receivable", "12 Market Rd", "Kochi", "Kerala", "32", "682001", ""]])}>Download template</Button>
            </div>
          </div>
        </Card>
        {header.length > 0 && <Card className="mb-3">
          <h2>2. Match columns</h2>
          <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {header.map((h, i) => <Field key={i} label={h || `Column ${i + 1}`} hint={body[0]?.[i] ? `e.g. ${body[0][i]}` : undefined}>
              <Select value={mapping[i]} onChange={(e) => setMap((m) => ({ ...m, [i]: e.target.value as keyof ImportRow | "" }))}><option value="">— skip —</option>{FIELDS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</Select>
            </Field>)}
          </div>
          {!ready && <div className="mt-2"><Alert tone="info">Map at least <b>Mobile</b> and <b>Name</b> or <b>Business name</b> to continue.</Alert></div>}
        </Card>}
        {ready && <Card className="mb-3">
          <h2>3. Preview <span className="text-ink-soft">({rows.length} row{rows.length === 1 ? "" : "s"}{problems.filter(Boolean).length ? `, ${problems.filter(Boolean).length} with problems` : ""})</span></h2>
          <div className="mt-2 max-h-80 overflow-auto rounded-md border border-line">
            <table className="dt"><thead><tr><th>#</th><th>Name</th><th>Business</th><th>Mobile</th><th>Tax no.</th><th>Group</th><th className="num">Limit</th><th className="num">Opening</th><th>City</th><th>Check</th></tr></thead>
              <tbody>{rows.slice(0, 200).map((r, i) => <tr key={i} className={problems[i] ? "bg-red-50" : ""}><td className="text-ink-soft">{i + 1}</td><td>{r.name}</td><td>{r.businessName}</td><td className="tabular-nums">{r.mobile}</td><td className="font-mono text-[11px]">{r.taxNumber}</td><td>{r.group}</td><td className="num">{r.creditLimit}</td><td className="num">{r.openingBalance}</td><td>{r.city}</td><td>{problems[i] ? <Badge tone="red">{problems[i]}</Badge> : <Badge tone="green">ok</Badge>}</td></tr>)}</tbody></table>
            {rows.length > 200 && <p className="px-3 py-2 text-[11.5px] text-ink-soft">Showing the first 200 of {rows.length}; all rows are imported.</p>}
          </div>
          <div className="mt-3 flex items-center justify-end gap-2">
            <span className="text-[12px] text-ink-soft">Rows with problems are reported, the rest are imported.</span>
            <Button variant="primary" disabled={pending || rows.length === 0} onClick={run}>{pending ? "Importing…" : `Import ${rows.length} ${kind}${rows.length === 1 ? "" : "s"}`}</Button>
          </div>
        </Card>}
      </>}
      {results && <Card>
        <h2>Result</h2>
        <div className="my-2 flex flex-wrap gap-4 text-[13px]"><span><b className="text-accent">{results.filter((r) => r.ok).length}</b> imported</span><span><b className="text-accent-2">{results.filter((r) => r.skipped).length}</b> skipped (already exist)</span><span><b className="text-red-700">{results.filter((r) => !r.ok && !r.skipped).length}</b> failed</span></div>
        {failed.length > 0 && <>
          <div className="max-h-72 overflow-auto rounded-md border border-line"><table className="dt"><thead><tr><th>Row</th><th>Name</th><th>Problem</th></tr></thead><tbody>{failed.map((r) => <tr key={r.row}><td className="text-ink-soft">{r.row}</td><td>{r.name}</td><td className={r.skipped ? "text-accent-2" : "text-red-700"}>{r.error}</td></tr>)}</tbody></table></div>
          <div className="mt-2"><Button variant="ghost" onClick={() => downloadCsv(`${kind}-import-problems.csv`, ["Row", "Name", "Problem", ...header], failed.map((r) => [r.row, r.name, r.error, ...(body[r.row - 1] ?? [])]))}>Download problem rows</Button></div>
        </>}
        <div className="mt-3 flex gap-2"><LinkButton href={`/contacts/${kind}s`} variant="primary">Go to {kind}s</LinkButton><Button variant="secondary" onClick={() => { setResults(null); setText(""); setMap({}); }}>Import another file</Button></div>
        <p className="mt-2 text-[11.5px] text-ink-soft">Imported contacts: {results.filter((r) => r.ok).slice(0, 10).map((r) => <Link key={r.id} href={`/contacts/${r.id}`} className="text-brand hover:underline">{r.name}</Link>).reduce<React.ReactNode[]>((a, x, i) => (i ? [...a, ", ", x] : [x]), [])}{results.filter((r) => r.ok).length > 10 ? " …" : ""}</p>
      </Card>}
    </div>
  );
}
