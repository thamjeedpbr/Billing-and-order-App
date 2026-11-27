"use client";
import { useState } from "react";
import { Button, Checkbox, Field, Input, Select } from "@/components/ui";
import { CATEGORY_LABEL, DEFAULT_DEVICE_TYPES, type ConditionQuestion, type DeviceType, type QuestionCategory, type SpecField, type SpecKind } from "@/lib/services/used-devices-config";

const cx = (...c: Array<string | false | undefined | null>) => c.filter(Boolean).join(" ");
const slug = (v: string) => v.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
const KIND_LABEL: Record<SpecKind, string> = { text: "Text", pick: "Pick one", number: "Number" };

/**
 * Settings › Used devices › Device types (docs/30 §1, mock-up A1): which numbers each type asks for, its spec boxes, its
 * own condition checklist (or the main one), the "came with" chips and the product name. Part of the settings form:
 * the parent saves it with everything else.
 */
export function DeviceTypesEditor({ types, onChange, mainQuestions, counts }: {
  types: DeviceType[]; onChange: (t: DeviceType[]) => void; mainQuestions: ConditionQuestion[]; counts: Record<string, number>;
}) {
  const [sel, setSel] = useState(types[0]?.key ?? "phone");
  const i = Math.max(0, types.findIndex((t) => t.key === sel));
  const t = types[i]!;
  const patch = (p: Partial<DeviceType>) => onChange(types.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const move = (from: number, to: number) => { if (to < 0 || to >= types.length) return; const a = [...types]; const [x] = a.splice(from, 1); a.splice(to, 0, x!); onChange(a); };
  const add = () => {
    let key = "new_type", n = 2;
    while (types.some((x) => x.key === key)) key = `new_type_${n++}`;
    onChange([...types, { ...DEFAULT_DEVICE_TYPES.find((d) => d.key === "other")!, key, label: "New type", productWord: "device" }]);
    setSel(key);
  };
  const setSpec = (k: number, p: Partial<SpecField>) => patch({ specs: t.specs.map((f, j) => (j === k ? { ...f, ...p } : f)) });
  const qs = t.questions;
  const setQ = (k: number, p: Partial<ConditionQuestion>) => qs && patch({ questions: qs.map((q, j) => (j === k ? { ...q, ...p } : q)) });
  const used = counts[t.key] ?? 0;
  const builtIn = DEFAULT_DEVICE_TYPES.find((d) => d.key === t.key);

  return (
    <div className="grid gap-3 lg:grid-cols-[240px_minmax(0,1fr)]">
      <div className="flex flex-col gap-0.5 rounded-lg border border-line-soft p-1.5">
        {types.map((x, j) => (
          <div key={x.key} className={cx("flex items-center gap-1 rounded-md px-2 py-1.5 text-[14px]", x.key === sel ? "bg-brand-soft font-semibold text-accent-2" : "hover:bg-zebra", x.hidden && "text-ink-soft")}>
            <button type="button" className="flex flex-1 items-center gap-2 text-left" onClick={() => setSel(x.key)}>
              <span aria-hidden>{x.icon}</span>{x.label}
              <span className="ml-auto text-[12px] font-normal text-ink-soft">{x.hidden ? "hidden" : counts[x.key] ?? 0}</span>
            </button>
            <button type="button" className="px-1 text-ink-soft hover:text-ink" aria-label={`Move ${x.label} up`} onClick={() => move(j, j - 1)}>↑</button>
            <button type="button" className="px-1 text-ink-soft hover:text-ink" aria-label={`Move ${x.label} down`} onClick={() => move(j, j + 1)}>↓</button>
          </div>
        ))}
        <Button type="button" variant="secondary" className="mt-1" onClick={add}>+ Add a type</Button>
      </div>

      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Name"><Input value={t.label} onChange={(e) => patch({ label: e.target.value })} className="!w-48" /></Field>
          <Field label="Icon" hint="An emoji"><Input value={t.icon} onChange={(e) => patch({ icon: e.target.value })} className="!w-20" /></Field>
          <Field label="Products go under" hint={`“Used ${t.productWord || "device"} – Dell”`}><Input value={t.productWord} onChange={(e) => patch({ productWord: e.target.value })} className="!w-40" /></Field>
          <Field label="Asking margin %" hint="Blank = the shop's"><Input type="number" min={0} step="any" value={t.marginPercent ?? ""} onChange={(e) => patch({ marginPercent: e.target.value === "" ? null : Number(e.target.value) })} className="!w-28" /></Field>
          {!builtIn && used === 0 && <Field label="Key" hint="Can't change once used"><Input value={t.key} onChange={(e) => { const k = slug(e.target.value); if (k && !types.some((x, j) => j !== i && x.key === k)) { patch({ key: k }); setSel(k); } }} className="!w-36 font-mono !text-[12.5px]" /></Field>}
          <span className="flex-1" />
          <Checkbox label="Show on Buy" checked={!t.hidden} onChange={(e) => patch({ hidden: !e.target.checked })} />
          {!builtIn && used === 0 && <Button type="button" variant="ghost" onClick={() => { onChange(types.filter((_, j) => j !== i)); setSel(types[0]!.key); }}>Remove</Button>}
        </div>

        <div className="grid gap-3 xl:grid-cols-2">
          <div className="flex flex-col gap-3">
            <div className="rounded-lg border border-line-soft p-3">
              <h3 className="mb-2 font-semibold">Numbers to ask for</h3>
              <div className="grid gap-2 sm:grid-cols-2">
                <Field label="Main number">
                  <Select value={t.idKind} onChange={(e) => patch({ idKind: e.target.value as DeviceType["idKind"], idLabel: e.target.value === "imei" ? "IMEI 1" : t.idLabel === "IMEI 1" ? "Serial no." : t.idLabel })}>
                    <option value="imei">IMEI (15 digits, checked)</option><option value="serial">Serial / any number</option>
                  </Select>
                </Field>
                <Field label="Called"><Input value={t.idLabel} onChange={(e) => patch({ idLabel: e.target.value })} /></Field>
                <Field label="Second number" hint="Blank = don't ask"><Input value={t.extraIdLabel ?? ""} onChange={(e) => patch({ extraIdLabel: e.target.value || null })} placeholder="IMEI 2, Service tag…" /></Field>
              </div>
              <p className="mt-1 text-[12px] text-ink-soft">The main number is always required and can&apos;t be in stock twice.</p>
            </div>

            <div className="rounded-lg border border-line-soft p-3">
              <div className="mb-2 flex items-center gap-2"><h3 className="flex-1 font-semibold">Spec boxes</h3>
                <Button type="button" variant="secondary" onClick={() => patch({ specs: [...t.specs, { key: `spec_${t.specs.length + 1}`, label: "", kind: "text" }] })}>+ Spec box</Button></div>
              <table className="dt">
                <thead><tr><th>Box</th><th className="w-32">Kind</th><th>Choices / unit</th><th className="w-8" /></tr></thead>
                <tbody>
                  {t.specs.map((f, k) => (
                    <tr key={k}>
                      <td><Input value={f.label} onChange={(e) => setSpec(k, { label: e.target.value, ...(f.key.startsWith("spec_") || !f.key ? { key: slug(e.target.value) || f.key } : {}) })} aria-label="Spec name" /></td>
                      <td><Select value={f.kind} onChange={(e) => setSpec(k, { kind: e.target.value as SpecKind })} aria-label="Kind">{(Object.keys(KIND_LABEL) as SpecKind[]).map((x) => <option key={x} value={x}>{KIND_LABEL[x]}</option>)}</Select></td>
                      <td>{f.kind === "pick"
                        ? <Input value={(f.choices ?? []).join(", ")} onChange={(e) => setSpec(k, { choices: e.target.value.split(",").map((c) => c.trim()).filter(Boolean) })} placeholder="8GB, 16GB, 32GB" aria-label="Choices" />
                        : f.kind === "number" ? <Input value={f.unit ?? ""} onChange={(e) => setSpec(k, { unit: e.target.value || undefined })} placeholder="unit, e.g. in" aria-label="Unit" className="!w-28" /> : <span className="text-[12px] text-ink-soft">typed; earlier answers are suggested</span>}</td>
                      <td><button type="button" onClick={() => patch({ specs: t.specs.filter((_, j) => j !== k) })} className="rounded px-2 text-ink-soft hover:bg-zebra hover:text-stop" aria-label="Remove">✕</button></td>
                    </tr>
                  ))}
                  {!t.specs.length && <tr><td colSpan={4} className="text-ink-soft">No spec boxes — only brand and model are asked.</td></tr>}
                </tbody>
              </table>
            </div>

            <div className="rounded-lg border border-line-soft p-3">
              <h3 className="mb-2 font-semibold">Came with</h3>
              <Input value={t.included.join(", ")} onChange={(e) => patch({ included: e.target.value.split(",").map((c) => c.trim()).filter(Boolean) })} placeholder="charger, box, bill" aria-label="Came with" />
              <h3 className="mb-1 mt-3 font-semibold">Before you pay</h3>
              <Checkbox label="Must tick “Data wiped and the seller's accounts removed” to save" checked={t.requireWipe} onChange={(e) => patch({ requireWipe: e.target.checked })} />
              <Checkbox label="Ask “Checked it isn't reported stolen”" checked={t.stolenCheck} onChange={(e) => patch({ stolenCheck: e.target.checked })} />
            </div>
          </div>

          <div className="rounded-lg border border-line-soft p-3">
            <div className="mb-2 flex flex-wrap items-center gap-2"><h3 className="flex-1 font-semibold">Condition checklist</h3>
              {qs
                ? <>
                    <Button type="button" variant="ghost" onClick={() => patch({ questions: null })}>Use the main checklist</Button>
                    <Button type="button" variant="secondary" onClick={() => patch({ questions: [...qs, { key: `q_${qs.length + 1}`, label: "", category: "functional", weight: 5 }] })}>+ Question</Button>
                  </>
                : <Button type="button" variant="secondary" onClick={() => patch({ questions: builtIn?.questions ?? mainQuestions.map((q) => ({ ...q })) })}>Give it its own list</Button>}
            </div>
            {!qs ? <p className="text-[13px] text-ink-soft">Uses the main checklist below ({mainQuestions.length} questions, the phone list).</p> : (
              <table className="dt">
                <thead><tr><th>Problem (“Yes” = it is there)</th><th className="w-36">Group</th><th className="w-20">Points</th><th className="w-8" /></tr></thead>
                <tbody>
                  {qs.map((q, k) => (
                    <tr key={k}>
                      <td><Input value={q.label} onChange={(e) => setQ(k, { label: e.target.value, ...(q.key.startsWith("q_") ? { key: slug(e.target.value) || q.key } : {}) })} aria-label="Question" /></td>
                      <td><Select value={q.category} onChange={(e) => setQ(k, { category: e.target.value as QuestionCategory })} aria-label="Group">{(Object.keys(CATEGORY_LABEL) as QuestionCategory[]).map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</Select></td>
                      <td><Input type="number" min={0} max={100} value={q.weight} onChange={(e) => setQ(k, { weight: Number(e.target.value) })} aria-label="Points" /></td>
                      <td><button type="button" onClick={() => patch({ questions: qs.filter((_, j) => j !== k) })} className="rounded px-2 text-ink-soft hover:bg-zebra hover:text-stop" aria-label="Remove">✕</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
