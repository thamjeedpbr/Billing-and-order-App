"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Alert, Button, Card, Checkbox, Choice, Field, Input, Select, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { CATEGORY_LABEL, DEFAULT_QUESTIONS, type QuestionCategory, type UsedDeviceSettings } from "@/lib/services/used-devices-config";
import { saveUsedDeviceSettings } from "@/app/(app)/used-devices/actions";
import { DeviceTypesEditor } from "./DeviceTypesEditor";

/** Settings › Used devices: product style, checklist and weights, grade bands, ID rule, pricing, warranty, margin scheme, declaration. */
export function UsedDeviceSettingsForm({ initial, typeCounts = {} }: { initial: UsedDeviceSettings; typeCounts?: Record<string, number> }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [pending, start] = useTransition();
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const set = <K extends keyof UsedDeviceSettings>(k: K, x: UsedDeviceSettings[K]) => setV((o) => ({ ...o, [k]: x }));
  const setQ = (i: number, patch: Partial<UsedDeviceSettings["questions"][number]>) => set("questions", v.questions.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  const save = () => start(async () => {
    setErrors({}); setMsg(null);
    const r = await saveUsedDeviceSettings(v);
    if (!r.ok) { setErrors(r.error.fieldErrors ?? {}); setMsg(r.error.message); toast(r.error.message, "error"); return; }
    toast("Settings saved"); router.refresh();
  });
  const errList = Object.entries(errors).map(([k, m]) => `${k}: ${m.join(", ")}`);
  return (
    <form className="flex flex-col gap-3 pb-10" data-hotkey-form onSubmit={(e) => { e.preventDefault(); save(); }}>
      {msg && <Alert>{msg}{errList.length ? <ul className="mt-1 list-disc pl-5 text-[12.5px]">{errList.map((x) => <li key={x}>{x}</li>)}</ul> : null}</Alert>}
      <Card className="flex flex-col gap-3">
        <div><h2 className="font-semibold">Device types</h2>
          <p className="text-[12.5px] text-ink-soft">What you buy — each type has its own numbers, spec boxes and checklist. Hide the ones you don&apos;t deal in.</p></div>
        <DeviceTypesEditor types={v.deviceTypes} onChange={(t) => set("deviceTypes", t)} mainQuestions={v.questions} counts={typeCounts} />
      </Card>
      <Card className="flex flex-col gap-3">
        <h2 className="font-semibold">Products</h2>
        <div className="grid gap-2 sm:grid-cols-2">
          <Choice tall on={v.productStyle === "generic"} onClick={() => set("productStyle", "generic")}>One product per brand<span className="text-[12px] font-normal text-ink-soft">“Used mobile – Apple”, “Used laptop – Dell”; model on the device</span></Choice>
          <Choice tall on={v.productStyle === "per_model"} onClick={() => set("productStyle", "per_model")}>One product per model<span className="text-[12px] font-normal text-ink-soft">“Apple iPhone 13 128GB – Used”: stock per model</span></Choice>
        </div>
      </Card>
      <Card className="flex flex-col gap-3">
        <h2 className="font-semibold">Buying</h2>
        <Checkbox label="Seller's ID proof is required" checked={v.idRequired} onChange={(e) => set("idRequired", e.target.checked)} />
        <Checkbox label="Margin scheme ticked by default (seller not GST-registered)" checked={v.marginSchemeDefault} onChange={(e) => set("marginSchemeDefault", e.target.checked)} />
        <Field label="Declaration on the buy slip" error={errors.declarationText}><Textarea rows={3} value={v.declarationText} onChange={(e) => set("declarationText", e.target.value)} /></Field>
      </Card>
      <Card className="flex flex-col gap-3">
        <h2 className="font-semibold">Pricing and warranty</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Asking price = paid + %" error={errors.marginPercent}><Input type="number" min={0} step="any" value={v.marginPercent} onChange={(e) => set("marginPercent", Number(e.target.value))} /></Field>
          <Field label="Minimum price = paid + %" error={errors.minMarginPercent}><Input type="number" min={0} step="any" value={v.minMarginPercent} onChange={(e) => set("minMarginPercent", Number(e.target.value))} /></Field>
          <Field label="Checking warranty on resale (days)" hint="0 = none; applies to new used products" error={errors.warrantyDays}><Input type="number" min={0} value={v.warrantyDays} onChange={(e) => set("warrantyDays", Number(e.target.value))} /></Field>
        </div>
      </Card>
      <Card className="flex flex-col gap-3">
        <h2 className="font-semibold">Grades</h2>
        <p className="text-[12.5px] text-ink-soft">The score starts at 100; each problem ticked “Yes” takes its weight off. A device gets the first grade whose minimum score it reaches.</p>
        <div className="grid gap-2 sm:grid-cols-4">
          {v.grades.map((g, i) => (
            <div key={g.grade} className="flex flex-col gap-1 rounded-lg border border-line-soft p-2">
              <b>Grade {g.grade}</b>
              <Field label="Label"><Input value={g.label} onChange={(e) => set("grades", v.grades.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} /></Field>
              <Field label="Minimum score"><Input type="number" min={0} max={100} value={g.minScore} onChange={(e) => set("grades", v.grades.map((x, j) => (j === i ? { ...x, minScore: Number(e.target.value) } : x)))} /></Field>
            </div>
          ))}
        </div>
      </Card>
      <Card className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <h2 className="flex-1 font-semibold">Main condition checklist <span className="text-[12.5px] font-normal text-ink-soft">phones, and any type without its own list</span></h2>
          <Button type="button" variant="ghost" onClick={() => set("questions", DEFAULT_QUESTIONS)}>Reset to default list</Button>
          <Button type="button" variant="secondary" onClick={() => set("questions", [...v.questions, { key: `q_${v.questions.length + 1}`, label: "", category: "functional", weight: 5 }])}>Add question</Button>
        </div>
        <div className="overflow-x-auto">
          <table className="dt">
            <thead><tr><th>Question (a problem — “Yes” = it is there)</th><th className="w-44">Group</th><th className="w-24">Weight</th><th className="w-40">Key</th><th className="w-10" /></tr></thead>
            <tbody>
              {v.questions.map((q, i) => (
                <tr key={i}>
                  <td><Input value={q.label} onChange={(e) => setQ(i, { label: e.target.value })} /></td>
                  <td><Select value={q.category} onChange={(e) => setQ(i, { category: e.target.value as QuestionCategory })}>{(Object.keys(CATEGORY_LABEL) as QuestionCategory[]).map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</Select></td>
                  <td><Input type="number" min={0} max={100} value={q.weight} onChange={(e) => setQ(i, { weight: Number(e.target.value) })} /></td>
                  <td><Input value={q.key} onChange={(e) => setQ(i, { key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} className="font-mono !text-[12.5px]" /></td>
                  <td><button type="button" onClick={() => set("questions", v.questions.filter((_, j) => j !== i))} className="rounded px-2 text-ink-soft hover:bg-zebra hover:text-stop" aria-label="Remove">✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-[12px] text-ink-soft">Changing a key stops old devices&apos; answers to that question from showing; change labels and weights freely.</p>
      </Card>
      <div className="sticky bottom-0 flex justify-end gap-2 border-t border-line bg-app py-2">
        <Button type="submit" disabled={pending} hotkey="Ctrl+S" data-hotkey="save">{pending ? "Saving…" : "Save settings"}</Button>
      </div>
    </form>
  );
}
