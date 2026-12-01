"use client";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Card, Checkbox, Choice, Field, Input, LinkButton, Select, Textarea } from "@/components/ui";
import { EditorLayout, SideSection } from "@/components/ui/EditorLayout";
import { toast } from "@/components/ui/toast";
import type { ScaleItem } from "@/lib/scales/items";
import { buildFile } from "@/lib/scales/file";
import { buildFrames, PLACEHOLDERS, templateProblems } from "@/lib/scales/template";
import { COLUMN_KEYS, COLUMN_LABELS, CONNECTIONS, DEFAULT_FILE_FORMAT, DEFAULT_TCP, FILE_PRESETS, fileFormatOf, tcpOf, type ColumnKey, type ScaleConnection, type ScaleFileFormat, type ScaleTcpSettings } from "@/lib/scales/types";
import type { ScaleDevice } from "@/lib/services/scales";
import { saveScaleDeviceAction } from "@/app/(app)/scales/actions";
import { DeleteScaleButton } from "./ScaleButtons";

type Opts = { locations: Array<{ id: number; name: string }>; priceGroups: Array<{ id: number; name: string }>; categories: Array<{ id: number; name: string; parentId: number | null }>; sample: ScaleItem[]; itemDigits: number };

/** Example items for the preview when the shop has none on the scales yet. */
const DEMO: ScaleItem[] = [
  { variationId: 0, productId: 0, plu: "101", name: "Tomato", sku: "TOM", barcode: null, categoryId: null, category: "Vegetables", price: "40", weighed: true, shelfDays: 3, tareG: null },
  { variationId: 0, productId: 0, plu: "200", name: "Chicken curry cut", sku: "CHK-CC", barcode: null, categoryId: null, category: "Meat", price: "240", weighed: true, shelfDays: 1, tareG: 10 },
  { variationId: 0, productId: 0, plu: "305", name: "Coconut", sku: "COC", barcode: null, categoryId: null, category: "Fruits", price: "35", weighed: false, shelfDays: null, tareG: null },
];

/** Control bytes shown so a person can read what is sent: STX → ␂, CR → ␍, LF → ␊, TAB → ⇥. */
const visible = (b: Uint8Array) => Array.from(b, (c) => c === 13 ? "␍" : c === 10 ? "␊\n" : c === 9 ? "⇥" : c < 32 ? String.fromCharCode(0x2400 + c) : c === 127 ? "␡" : String.fromCharCode(c)).join("");

/** docs/35 — add / set up one label scale: where it is, which items, and how they reach it. */
export function ScaleDeviceForm({ device, locations, priceGroups, categories, sample, itemDigits }: { device: ScaleDevice | null } & Opts) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [errs, setErrs] = useState<Record<string, string[] | undefined>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [f, setF] = useState(() => ({
    name: device?.name ?? "", section: device?.section ?? "", brand: device?.brand ?? "", model: device?.model ?? "",
    locationId: String(device?.locationId ?? locations[0]?.id ?? ""), connection: (device?.connection ?? "file") as ScaleConnection,
    ipAddress: device?.ipAddress ?? "", port: device?.port ? String(device.port) : "", folderPath: device?.folderPath ?? "",
    priceGroupId: device?.priceGroupId ? String(device.priceGroupId) : "", categoryIds: new Set(device?.categoryIds ?? []), isActive: device?.isActive ?? true,
  }));
  const [file, setFile] = useState<ScaleFileFormat>(() => device ? fileFormatOf(device.settings) : DEFAULT_FILE_FORMAT);
  const [tcp, setTcp] = useState<ScaleTcpSettings>(() => device ? tcpOf(device.settings) : DEFAULT_TCP);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const fe = (k: string) => errs[k];
  const items = sample.length ? sample : DEMO;

  const preview = useMemo(() => {
    if (f.connection === "tcp") {
      const bad = [tcp.line, tcp.header, tcp.footer, tcp.deleteLine].flatMap(templateProblems);
      if (bad.length) return { text: `Unknown ${[...new Set(bad)].join(", ")}`, error: true };
      if (!tcp.line.trim()) return { text: "Set the item line to see what is sent.", error: false };
      try { return { text: buildFrames(items, tcp.deleteLine.trim() ? ["999"] : [], tcp, { itemDigits }).map(visible).join(""), error: false }; }
      catch (e) { return { text: (e as Error).message, error: true }; }
    }
    return { text: buildFile(items, file, { itemDigits }), error: false };
  }, [f.connection, file, tcp, items, itemDigits]);

  const save = () => start(async () => {
    setErrs({}); setMsg(null);
    const r = await saveScaleDeviceAction({
      id: device?.id ?? null, name: f.name, locationId: f.locationId, section: f.section, brand: f.brand, model: f.model, connection: f.connection,
      ipAddress: f.ipAddress, port: f.port, folderPath: f.folderPath, priceGroupId: f.priceGroupId, categoryIds: [...f.categoryIds], isActive: f.isActive, file, tcp,
    });
    if (!r.ok) { setErrs(r.error.fieldErrors ?? {}); setMsg(r.error.message); return; }
    toast(device ? "Scale saved" : "Scale added");
    router.push("/scales"); router.refresh();
  });

  const setCol = (n: number, patch: Partial<ScaleFileFormat["columns"][number]>) => setFile((x) => ({ ...x, columns: x.columns.map((c, i) => (i === n ? { ...c, ...patch } : c)) }));
  const moveCol = (n: number, d: -1 | 1) => setFile((x) => { const c = [...x.columns]; const m = n + d; if (m < 0 || m >= c.length) return x; [c[n], c[m]] = [c[m]!, c[n]!]; return { ...x, columns: c }; });
  const fixed = file.delimiter === "fixed";

  return (
    <form onSubmit={(e) => { e.preventDefault(); save(); }} data-hotkey-form className="h-full">
      <EditorLayout backHref="/scales/devices" title={device ? `Set up ${device.name}` : "Add a scale"} subtitle="Where the scale is, which items it gets, and how they reach it" hints={[["Ctrl+S", "Save"], ["Esc", "Cancel"]]}
        side={<>
          <SideSection title="Status"><Checkbox label="This scale is in use" checked={f.isActive} onChange={(e) => set("isActive", e.target.checked)} /></SideSection>
          <SideSection title="What the shop PC does">
            <p className="text-[12.5px] text-ink-soft">{CONNECTIONS[f.connection].desc}</p>
            {f.connection !== "file" && <p className="mt-1 text-[12px] text-ink-soft">The PC is the shop&apos;s desktop app. When it works with the website it needs this shop&apos;s print-agent key (Settings › Printers › Print agents). It must be on the same network as the scale.</p>}
          </SideSection>
          {device && <SideSection title="Remove"><DeleteScaleButton id={device.id} name={device.name} /></SideSection>}
        </>}
        footer={<div className="grid grid-cols-5 gap-2"><LinkButton href="/scales/devices" variant="secondary" hotkey="Esc" data-hotkey="cancel" className="col-span-2">Cancel</LinkButton><Button type="submit" disabled={busy} hotkey="Ctrl+S" className="col-span-3">{busy ? "Saving…" : device ? "Save changes" : "Add scale"}</Button></div>}>
        <div className="flex flex-col gap-3">
          {msg && <Alert>{msg}</Alert>}
          <Card className="flex flex-col gap-3">
            <h2>The scale</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Field label="Name" required error={fe("name")}><Input autoFocus value={f.name} maxLength={60} onChange={(e) => set("name", e.target.value)} placeholder="Vegetable scale 1" /></Field>
              <Field label="Section" hint="Just a label"><Input value={f.section} maxLength={60} onChange={(e) => set("section", e.target.value)} placeholder="Vegetables" /></Field>
              <Field label="Make" hint="For your reference"><Input value={f.brand} maxLength={60} onChange={(e) => set("brand", e.target.value)} placeholder="Brand" /></Field>
              <Field label="Model"><Input value={f.model} maxLength={60} onChange={(e) => set("model", e.target.value)} /></Field>
            </div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Field label="Location" required error={fe("locationId")}><Select value={f.locationId} onChange={(e) => set("locationId", e.target.value)}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select></Field>
              <Field label="Prices from" error={fe("priceGroupId")}><Select value={f.priceGroupId} onChange={(e) => set("priceGroupId", e.target.value)}><option value="">Selling price</option>{priceGroups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</Select></Field>
            </div>
            <Field label="Items for this scale" hint="Tick categories to send only those (e.g. a meat scale gets Meat); none ticked = every scale item" error={fe("categoryIds")}>
              <div className="flex max-h-40 flex-wrap gap-x-4 gap-y-1 overflow-auto rounded border border-line p-2">
                {categories.length ? categories.map((c) => <Checkbox key={c.id} label={c.parentId ? `· ${c.name}` : c.name} checked={f.categoryIds.has(c.id)}
                  onChange={(e) => { const n = new Set(f.categoryIds); if (e.target.checked) n.add(c.id); else n.delete(c.id); set("categoryIds", n); }} />) : <span className="text-[12.5px] text-ink-soft">No categories yet</span>}
              </div>
            </Field>
          </Card>

          <Card className="flex flex-col gap-3">
            <h2>How items reach the scale</h2>
            <div className="grid gap-2 md:grid-cols-3">
              {(Object.keys(CONNECTIONS) as ScaleConnection[]).map((k) => (
                <Choice key={k} on={f.connection === k} onClick={() => set("connection", k)} tall><b className="block">{CONNECTIONS[k].label}</b><span className="block text-[12px] font-normal text-ink-soft">{CONNECTIONS[k].desc}</span></Choice>
              ))}
            </div>
            {f.connection === "tcp" && (
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Field label="Scale's IP address" required hint="On the scale's network / communication menu" error={fe("ipAddress")}><Input value={f.ipAddress} onChange={(e) => set("ipAddress", e.target.value.trim())} placeholder="192.168.1.50" inputMode="decimal" /></Field>
                <Field label="Port" required hint="In the scale's manual" error={fe("port")}><Input value={f.port} onChange={(e) => set("port", e.target.value.replace(/\D/g, "").slice(0, 5))} inputMode="numeric" /></Field>
              </div>
            )}
            {f.connection === "folder" && (
              <Field label="Folder on the shop PC" required hint="Where the scale's software imports from (its import / auto-import folder). Full path." error={fe("folderPath")}>
                <Input value={f.folderPath} onChange={(e) => set("folderPath", e.target.value)} placeholder="C:\ScaleSoftware\Import" />
              </Field>
            )}
          </Card>

          {f.connection !== "tcp" ? (
            <Card className="flex flex-col gap-3">
              <h2>File layout</h2>
              <p className="text-[12.5px] text-ink-soft">Match the columns to what the scale&apos;s software imports (its import screen or manual lists them). Start from a ready-made layout and change it.</p>
              <div className="flex flex-wrap gap-2">{Object.entries(FILE_PRESETS).map(([k, p]) => <Button key={k} type="button" variant="secondary" onClick={() => setFile({ ...p.format, fileName: file.fileName })}>{p.label}</Button>)}</div>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Field label="Columns split by"><Select value={file.delimiter} onChange={(e) => setFile({ ...file, delimiter: e.target.value as ScaleFileFormat["delimiter"] })}><option value=",">Comma ,</option><option value=";">Semicolon ;</option><option value={"\t"}>Tab</option><option value="|">Bar |</option><option value="fixed">Fixed width</option></Select></Field>
                <Field label="File name" error={fe("file.fileName")}><Input value={file.fileName} onChange={(e) => setFile({ ...file, fileName: e.target.value })} /></Field>
                <Field label="Ending"><Select value={file.extension} onChange={(e) => setFile({ ...file, extension: e.target.value as "csv" | "txt" })}><option value="csv">.csv</option><option value="txt">.txt</option></Select></Field>
                <Field label="Line ends"><Select value={file.lineEnding} onChange={(e) => setFile({ ...file, lineEnding: e.target.value as "crlf" | "lf" })}><option value="crlf">Windows (CR LF)</option><option value="lf">LF only</option></Select></Field>
                <Field label="Weighed items are marked" hint="Value of the 'Weighed or counted' column"><Input value={file.weighedCode} onChange={(e) => setFile({ ...file, weighedCode: e.target.value })} /></Field>
                <Field label="Counted items are marked"><Input value={file.countedCode} onChange={(e) => setFile({ ...file, countedCode: e.target.value })} /></Field>
              </div>
              <div className="flex flex-wrap gap-x-6">
                <Checkbox label="First line has the column names" checked={file.header} onChange={(e) => setFile({ ...file, header: e.target.checked })} />
                {!fixed && <Checkbox label="Put quotes round text with spaces" checked={file.quote} onChange={(e) => setFile({ ...file, quote: e.target.checked })} />}
              </div>
              <div className="overflow-x-auto rounded border border-line">
                <table className="dt">
                  <thead><tr><th>#</th><th>Column</th><th>Heading</th>{fixed && <th className="num">Width</th>}<th /></tr></thead>
                  <tbody>{file.columns.map((c, n) => (
                    <tr key={n}>
                      <td className="text-ink-soft">{n + 1}</td>
                      <td><Select value={c.key} onChange={(e) => setCol(n, { key: e.target.value as ColumnKey })}>{COLUMN_KEYS.map((k) => <option key={k} value={k}>{COLUMN_LABELS[k]}</option>)}</Select></td>
                      <td><Input value={c.header} maxLength={40} onChange={(e) => setCol(n, { header: e.target.value })} placeholder={COLUMN_LABELS[c.key]} /></td>
                      {fixed && <td className="num"><Input className="!w-20 text-right" inputMode="numeric" value={c.width || ""} onChange={(e) => setCol(n, { width: Number(e.target.value.replace(/\D/g, "")) || 0 })} /></td>}
                      <td className="whitespace-nowrap text-right">
                        <Button type="button" variant="ghost" onClick={() => moveCol(n, -1)} disabled={!n} aria-label="Move up">↑</Button>
                        <Button type="button" variant="ghost" onClick={() => moveCol(n, 1)} disabled={n === file.columns.length - 1} aria-label="Move down">↓</Button>
                        <Button type="button" variant="ghost" onClick={() => setFile({ ...file, columns: file.columns.filter((_, i) => i !== n) })} disabled={file.columns.length === 1}>Remove</Button>
                      </td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              {fe("file.columns") && <p className="text-[12.5px] text-red-700">{fe("file.columns")![0]}</p>}
              <div><Button type="button" variant="secondary" onClick={() => setFile({ ...file, columns: [...file.columns, { key: "sku", header: "", width: 0 }] })} disabled={file.columns.length >= 20}>Add a column</Button></div>
            </Card>
          ) : (
            <Card className="flex flex-col gap-3">
              <h2>What is sent to the scale</h2>
              <p className="text-[12.5px] text-ink-soft">Copy the item command from the scale&apos;s communication manual. Each item becomes one line; put the values in with the codes below. Not sure? Use <b>Folder on the shop PC</b> or <b>Export file only</b> with the scale&apos;s own software instead.</p>
              <Field label="Line for each item" required hint="e.g. {plu},{name},{cents},{weighed}" error={fe("tcp.line")}><Textarea rows={2} className="font-mono" value={tcp.line} onChange={(e) => setTcp({ ...tcp, line: e.target.value })} /></Field>
              <div className="grid gap-3 md:grid-cols-3">
                <Field label="Sent first (optional)" hint="{count} = how many items" error={fe("tcp.header")}><Input className="font-mono" value={tcp.header} onChange={(e) => setTcp({ ...tcp, header: e.target.value })} /></Field>
                <Field label="Sent last (optional)" error={fe("tcp.footer")}><Input className="font-mono" value={tcp.footer} onChange={(e) => setTcp({ ...tcp, footer: e.target.value })} /></Field>
                <Field label="Line to delete an item (optional)" hint="For items taken off the scales; uses {plu}" error={fe("tcp.deleteLine")}><Input className="font-mono" value={tcp.deleteLine} onChange={(e) => setTcp({ ...tcp, deleteLine: e.target.value })} /></Field>
              </div>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                <Field label="Each line ends with"><Select value={tcp.lineEnding} onChange={(e) => setTcp({ ...tcp, lineEnding: e.target.value as ScaleTcpSettings["lineEnding"] })}><option value="crlf">CR LF</option><option value="lf">LF</option><option value="cr">CR</option><option value="none">Nothing</option></Select></Field>
                <Field label="Letters as"><Select value={tcp.encoding} onChange={(e) => setTcp({ ...tcp, encoding: e.target.value as ScaleTcpSettings["encoding"] })}><option value="latin1">One byte each (most scales)</option><option value="utf8">UTF-8</option></Select></Field>
                <Field label="Wait for an answer up to (ms)"><Input inputMode="numeric" value={tcp.replyTimeoutMs} onChange={(e) => setTcp({ ...tcp, replyTimeoutMs: Number(e.target.value.replace(/\D/g, "")) || 0 })} /></Field>
                <Field label="Pause between lines (ms)"><Input inputMode="numeric" value={tcp.delayMs} onChange={(e) => setTcp({ ...tcp, delayMs: Number(e.target.value.replace(/\D/g, "")) || 0 })} /></Field>
              </div>
              <Checkbox label="The scale answers each line (wait for it; a NAK stops the send)" checked={tcp.waitReply} onChange={(e) => setTcp({ ...tcp, waitReply: e.target.checked })} />
              <details className="text-[12.5px] text-ink-soft">
                <summary className="cursor-pointer font-semibold text-ink">Codes you can use</summary>
                <ul className="mt-1 grid gap-x-6 gap-y-0.5 md:grid-cols-2">
                  <li><code>{"{plu}"}</code> scale code · <code>{"{itemcode}"}</code> code zero-padded as in the barcode</li>
                  <li><code>{"{name}"}</code> item name · <code>{"{category}"}</code> · <code>{"{sku}"}</code></li>
                  <li><code>{"{price}"}</code> 240.00 · <code>{"{cents}"}</code> 24000 (price × 100)</li>
                  <li><code>{"{unit}"}</code> kg / pcs · <code>{"{weighed}"}</code> 1 weighed, 0 counted</li>
                  <li><code>{"{shelf}"}</code> use-by days · <code>{"{tare}"}</code> grams · <code>{"{index}"}</code> 1, 2, 3…</li>
                  <li><code>{"{x:6}"}</code> pads to 6: numbers with zeros in front, text with spaces after</li>
                  <li>Bytes: <code>\x02</code> (STX), <code>\x03</code> (ETX), <code>\t</code>, <code>\r</code>, <code>\n</code></li>
                  <li>All codes: {PLACEHOLDERS.map((p) => `{${p}}`).join(" ")}</li>
                </ul>
              </details>
            </Card>
          )}

          <Card>
            <h2 className="mb-1">Preview</h2>
            <p className="mb-1 text-[12px] text-ink-soft">{sample.length ? "Your first items on the scales" : "Example items (none on the scales yet)"}{f.connection === "tcp" ? " — ␂ ␃ ␍ ␊ show the control bytes" : ""}.</p>
            <pre className={`max-h-64 overflow-auto whitespace-pre rounded bg-zebra p-2 font-mono text-[12px] ${preview.error ? "text-red-700" : ""}`}>{preview.text}</pre>
          </Card>
        </div>
      </EditorLayout>
    </form>
  );
}
